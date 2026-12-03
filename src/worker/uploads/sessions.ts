import { and, desc, eq, gt, inArray } from 'drizzle-orm'
import type { UploadTransport } from '../../shared/upload'
import { computePartSize } from '../../shared/upload'
import { getDb } from '../db/client'
import { files, uploadParts, uploads, type FileRow, type UploadRow } from '../db/schema'
import type { Env } from '../env'
import type { EntryRecord } from '../files/crud'
import { resolvePath } from '../files/crud'
import { dedupeName, joinPath, makeNameKey, validateEntryName } from '../files/paths'
import { ApiError } from '../http/errors'
import { getSiteSettings, getUploadMode } from '../settings'
import {
  abortMultipart,
  completeMultipart,
  createMultipart,
  listParts,
  presignPartUrl,
  presignPut,
} from './presign'

/**
 * Upload sessions: allocation, resumable listing, part URLs and completion.
 *
 * A session is created before any bytes move. It reserves the destination
 * parent and a deduped name, plus the R2 key the object will eventually use.
 * Sessions expire 24 hours after creation; an expired session is never listed
 * and can only be aborted (which frees its storage).
 */

/** Sessions older than this are expired. */
export const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000

/** R2/S3 multipart limit. */
const MAX_PARTS = 10_000

/** Maximum length of one path segment, in UTF-8 bytes. */
const MAX_NAME_BYTES = 255

/** Maximum stored `content_type` length. */
const MAX_CONTENT_TYPE_LENGTH = 255

/** Maximum stored fingerprint length. */
const MAX_FINGERPRINT_LENGTH = 512

/** Content type used when the client does not provide a valid one. */
const DEFAULT_CONTENT_TYPE = 'application/octet-stream'

/** Presigned URL lifetime for single uploads and individual parts. */
const PRESIGN_EXPIRES_SECONDS = 900

/**
 * Worker-proxied single PUTs go through the Worker request body path, which
 * Cloudflare caps at 100 MB. Leave headroom and force multipart above this
 * size even when the configured threshold is higher.
 */
const WORKER_SINGLE_MAX_BYTES = 90 * 1024 * 1024

/** D1 bound-parameter limit; keep `IN (...)` batches small. */
const D1_CHUNK = 50

const encoder = new TextEncoder()

export type CreateUploadResult =
  | { sessionId: string; mode: 'single'; transport: UploadTransport; url: string | null }
  | {
      sessionId: string
      mode: 'multipart'
      transport: UploadTransport
      partSize: number
      partCount: number
    }

export interface ActiveUpload {
  id: string
  name: string
  size: number
  kind: 'single' | 'multipart'
  partSize: number
  partCount: number
  fingerprint: string | null
  transport: UploadTransport
  uploadedParts: number[]
}

/** Lists the part numbers already stored for one S3 multipart upload. */
export type PartsLister = (
  env: Env,
  key: string,
  uploadId: string,
) => Promise<{ partNumber: number }[]>

/**
 * Overrides for `listActiveUploads`, used by tests to exercise the presigned
 * path without S3 credentials. Production callers pass nothing.
 */
export interface ActiveUploadOptions {
  transport?: UploadTransport
  listParts?: PartsLister
}

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function uploadNotFound(): ApiError {
  return new ApiError('UPLOAD_NOT_FOUND', 404, '上传会话不存在')
}

function uploadState(): ApiError {
  return new ApiError('UPLOAD_STATE', 409, '上传会话状态不允许此操作')
}

function uploadExpired(): ApiError {
  return new ApiError('UPLOAD_EXPIRED', 410, '上传会话已过期，请重新上传')
}

function invalidPart(message = '分片编号不正确'): ApiError {
  return new ApiError('INVALID_PART', 400, message)
}

function storageError(): ApiError {
  return new ApiError('STORAGE_ERROR', 500, '对象存储操作失败')
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Part count for a size, using the shared part-size rule. */
function partCountFor(size: number): number {
  return Math.max(1, Math.ceil(size / computePartSize(size)))
}

/**
 * `partSize` reported for a resumable session. Single-file sessions upload as
 * one body, so their "part" is the whole file (at least one byte).
 */
function partSizeFor(row: UploadRow): number {
  return row.kind === 'single' ? Math.max(row.size, 1) : computePartSize(row.size)
}

/**
 * Rejects part counts above the R2/S3 multipart limit with
 * `400 TOO_MANY_PARTS`. Exposed separately so the limit rule can be tested
 * directly: the shared part-size formula always produces at most 9,000 parts,
 * so the guard is defensive against a future change to that formula.
 */
export function assertPartCount(partCount: number): void {
  if (partCount > MAX_PARTS) {
    throw new ApiError('TOO_MANY_PARTS', 400, '分片数量超过上限')
  }
}

/** True when the session is at least 24 hours old. */
function isExpired(row: UploadRow, now: number = Date.now()): boolean {
  return now - row.createdAt >= UPLOAD_SESSION_TTL_MS
}

/** Splits an array into chunks of at most `size` items. */
function chunked<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size))
  }
  return chunks
}

/** Removes the `W/` prefix and surrounding quotes from an R2/S3 ETag. */
function normalizeEtag(value: string): string {
  let result = value.trim()
  if (result.startsWith('W/')) {
    result = result.slice(2).trim()
  }
  if (result.length >= 2 && result.startsWith('"') && result.endsWith('"')) {
    result = result.slice(1, -1)
  }
  return result
}

/**
 * D1 reports unique-index violations as a `UNIQUE constraint failed` error.
 * Both drizzle and the D1 driver may wrap the original error.
 */
function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
    return true
  }
  const cause = (error as { cause?: unknown } | null)?.cause
  return cause instanceof Error && /UNIQUE constraint failed/i.test(cause.message)
}

/** Loads an upload session row, or `null` when it does not exist. */
export async function loadUploadSession(env: Env, sessionId: string): Promise<UploadRow | null> {
  const row = await getDb(env).select().from(uploads).where(eq(uploads.id, sessionId)).get()
  return row ?? null
}

/**
 * Rebuilds a folder's absolute path by walking `parent_id` up to the root.
 * Returns `null` when the chain is broken (a parent disappeared).
 */
async function folderPath(env: Env, folderId: string): Promise<string | null> {
  if (folderId === 'root') {
    return '/'
  }

  const db = getDb(env)
  const names: string[] = []
  let currentId = folderId

  for (let guard = 0; guard < MAX_PARTS; guard += 1) {
    const row = await db
      .select({ name: files.name, parentId: files.parentId })
      .from(files)
      .where(eq(files.id, currentId))
      .get()
    if (row === undefined) {
      return null
    }
    names.push(row.name)
    if (row.parentId === 'root') {
      return `/${names.reverse().join('/')}`
    }
    currentId = row.parentId
  }
  return null
}

/** Best-effort removal of an unfinished session's storage. */
async function cleanupStorage(env: Env, row: UploadRow): Promise<void> {
  try {
    if (row.kind === 'single' || row.s3UploadId === null) {
      await env.CFILES_BUCKET.delete(row.r2Key)
      return
    }
    if (getUploadMode(env) === 'presigned') {
      await abortMultipart(env, row.r2Key, row.s3UploadId)
    } else {
      await env.CFILES_BUCKET.resumeMultipartUpload(row.r2Key, row.s3UploadId).abort()
    }
  } catch {
    // Cleanup is best effort; the session row is still marked aborted.
  }
}

/** Marks a session aborted, clears its part rows and frees its storage. */
async function cancelSession(env: Env, row: UploadRow): Promise<void> {
  await cleanupStorage(env, row)
  const db = getDb(env)
  await db.delete(uploadParts).where(eq(uploadParts.sessionId, row.id)).run()
  await db
    .update(uploads)
    .set({ status: 'aborted', updatedAt: Date.now() })
    .where(eq(uploads.id, row.id))
    .run()
}

/* -------------------------------------------------------------------------- */
/* Creation                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Allocates an upload session for `input.name` under `input.parentPath`.
 *
 * The name is deduped against the parent's current children immediately, so
 * the final file keeps that name unless it collides again while uploading.
 * The transport (presigned vs Worker-proxied) follows the environment's S3
 * credentials, and multipart uploads reserve their R2/S3 upload id now.
 */
export async function createUploadSession(
  env: Env,
  input: {
    parentPath: string
    name: string
    size: number
    contentType?: string
    fingerprint?: string
  },
): Promise<CreateUploadResult> {
  const parent = await resolvePath(env, input.parentPath)
  if (parent === null) {
    throw new ApiError('NOT_FOUND', 404, '父文件夹不存在')
  }
  if (parent.kind !== 'folder') {
    throw new ApiError('NOT_A_FOLDER', 400, '父路径不是文件夹')
  }
  validateEntryName(input.name, parent.id === 'root')

  const size = input.size
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
    throw new ApiError('INVALID_BODY', 400, '文件大小不正确')
  }

  const settings = await getSiteSettings(env)
  if (size > settings.maxFileSizeGiB * 1024 ** 3) {
    throw new ApiError('FILE_TOO_LARGE', 400, `文件不能超过 ${settings.maxFileSizeGiB} GiB`)
  }

  const partSize = computePartSize(size)
  const partCount = Math.max(1, Math.ceil(size / partSize))
  assertPartCount(partCount)

  const db = getDb(env)
  const siblings = await db
    .select({ nameKey: files.nameKey })
    .from(files)
    .where(eq(files.parentId, parent.id))
    .all()
  const name = dedupeName(input.name, new Set(siblings.map((sibling) => sibling.nameKey)))
  if (encoder.encode(name).length > MAX_NAME_BYTES) {
    throw new ApiError('INVALID_NAME', 400, '文件名不能超过 255 字节')
  }

  const contentType =
    typeof input.contentType === 'string' &&
    input.contentType !== '' &&
    input.contentType.length <= MAX_CONTENT_TYPE_LENGTH
      ? input.contentType
      : DEFAULT_CONTENT_TYPE
  const fingerprint =
    typeof input.fingerprint === 'string' && input.fingerprint.length <= MAX_FINGERPRINT_LENGTH
      ? input.fingerprint
      : null

  const sessionId = crypto.randomUUID()
  const r2Key = `objects/${sessionId}`
  const transport = getUploadMode(env)
  const thresholdBytes = settings.uploadThresholdMiB * 1024 ** 2
  // A Worker-proxied single PUT cannot exceed Cloudflare's 100 MB request body
  // limit, so cap the single-file ceiling in that transport even when the
  // administrator configured a larger threshold.
  const singleLimit =
    transport === 'presigned'
      ? thresholdBytes
      : Math.min(thresholdBytes, WORKER_SINGLE_MAX_BYTES)
  const kind: 'single' | 'multipart' = size <= singleLimit ? 'single' : 'multipart'
  const now = Date.now()

  let url: string | null = null
  let s3UploadId: string | null = null

  if (transport === 'presigned') {
    if (kind === 'single') {
      url = await presignPut(env, r2Key, PRESIGN_EXPIRES_SECONDS)
    } else {
      s3UploadId = await createMultipart(env, r2Key)
    }
  } else if (kind === 'multipart') {
    const multipart = await env.CFILES_BUCKET.createMultipartUpload(r2Key, {
      httpMetadata: { contentType },
    })
    s3UploadId = multipart.uploadId
  }

  await db
    .insert(uploads)
    .values({
      id: sessionId,
      parentId: parent.id,
      name,
      size,
      contentType,
      r2Key,
      kind,
      s3UploadId,
      fingerprint,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    })
    .run()

  if (kind === 'single') {
    return { sessionId, mode: 'single', transport, url }
  }
  return { sessionId, mode: 'multipart', transport, partSize, partCount }
}

/* -------------------------------------------------------------------------- */
/* Part URLs                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Issues a presigned `PUT` URL for one multipart part. Worker transport has no
 * S3 endpoint to sign against, so it is rejected with `PRESIGN_UNAVAILABLE`.
 */
export async function getPartUrl(
  env: Env,
  sessionId: string,
  partNumber: number,
): Promise<string> {
  const row = await loadUploadSession(env, sessionId)
  if (row === null) {
    throw uploadNotFound()
  }
  if (row.status !== 'pending') {
    throw uploadState()
  }
  if (isExpired(row)) {
    throw uploadExpired()
  }
  if (row.kind !== 'multipart') {
    throw invalidPart('该上传不是分片上传')
  }
  if (getUploadMode(env) !== 'presigned') {
    throw new ApiError('PRESIGN_UNAVAILABLE', 400, '当前环境不支持预签名上传')
  }

  const partCount = partCountFor(row.size)
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > partCount) {
    throw invalidPart()
  }
  if (row.s3UploadId === null) {
    throw storageError()
  }
  return presignPartUrl(env, row.r2Key, row.s3UploadId, partNumber, PRESIGN_EXPIRES_SECONDS)
}

/* -------------------------------------------------------------------------- */
/* Completion                                                                 */
/* -------------------------------------------------------------------------- */

/** Thrown when the stored object's size does not match the declared size. */
function sizeMismatch(): ApiError {
  return new ApiError('SIZE_MISMATCH', 400, '上传大小与声明不一致')
}

/**
 * Verifies a finished object and creates the `files` row.
 *
 * The destination name is deduped again because another upload may have taken
 * it while this session was pending. A unique-index violation means a
 * concurrent insert won the race, so the name is recomputed and retried.
 */
async function insertCompletedFile(
  env: Env,
  row: UploadRow,
  size: number,
  etag: string,
  contentType: string | null,
  parentPath: string,
): Promise<EntryRecord> {
  const db = getDb(env)
  const id = crypto.randomUUID()
  const now = Date.now()
  let name = row.name

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = await db
      .select({ nameKey: files.nameKey })
      .from(files)
      .where(eq(files.parentId, row.parentId))
      .all()
    name = dedupeName(row.name, new Set(existing.map((sibling) => sibling.nameKey)))
    if (encoder.encode(name).length > MAX_NAME_BYTES) {
      throw new ApiError('INVALID_NAME', 400, '文件名不能超过 255 字节')
    }

    try {
      await db
        .insert(files)
        .values({
          id,
          parentId: row.parentId,
          name,
          nameKey: makeNameKey(name),
          kind: 'file',
          size,
          contentType,
          r2Key: row.r2Key,
          etag,
          isPublic: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      break
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error
      }
      if (attempt === 2) {
        throw new ApiError('NAME_CONFLICT', 409, '同名文件或文件夹已存在')
      }
    }
  }

  // Claim the pending → completed transition atomically. Two concurrent
  // completes can both reach this point with the file row inserted, but only
  // one conditional UPDATE changes a row; the loser removes the file row it
  // inserted and reports a state conflict, so exactly one `files` row survives.
  const claim = await env.CFILES_DB.prepare(
    "UPDATE uploads SET status = 'completed', updated_at = ? WHERE id = ? AND status = 'pending'",
  )
    .bind(Date.now(), row.id)
    .run()
  if ((claim.meta?.changes ?? 0) === 0) {
    await db.delete(files).where(eq(files.id, id)).run()
    throw uploadState()
  }

  await db.delete(uploadParts).where(eq(uploadParts.sessionId, row.id)).run()

  return {
    id,
    parentId: row.parentId,
    name,
    kind: 'file',
    size,
    contentType,
    r2Key: row.r2Key,
    etag,
    isPublic: false,
    createdAt: now,
    updatedAt: now,
    path: joinPath(parentPath, name),
  }
}

/** Maps stored part rows (or S3 list results) to upload ids and rejects gaps. */
function collectParts(
  size: number,
  sources: { partNumber: number; etag: string }[],
): { partNumber: number; etag: string }[] {
  const available = new Map<number, string>()
  for (const source of sources) {
    available.set(source.partNumber, source.etag)
  }

  const partCount = partCountFor(size)
  const parts: { partNumber: number; etag: string }[] = []
  for (let partNumber = 1; partNumber <= partCount; partNumber += 1) {
    const etag = available.get(partNumber)
    if (etag === undefined) {
      throw new ApiError('PART_MISSING', 400, `缺少第 ${partNumber} 个分片`)
    }
    parts.push({ partNumber, etag })
  }
  return parts
}

/**
 * Finalizes a session: verifies the object exists at the declared size, then
 * creates the file row, marks the session completed and clears its parts.
 *
 * `parts` is accepted for API compatibility; the authoritative part list comes
 * from the database (Worker transport) or `ListParts` (presigned transport), so
 * a client cannot claim parts that were never uploaded.
 */
export async function completeUpload(
  env: Env,
  sessionId: string,
  parts?: { partNumber: number; etag: string }[],
): Promise<EntryRecord> {
  void parts

  const row = await loadUploadSession(env, sessionId)
  if (row === null) {
    throw uploadNotFound()
  }
  if (row.status !== 'pending') {
    throw uploadState()
  }
  if (isExpired(row)) {
    throw uploadExpired()
  }

  const db = getDb(env)
  const parent: FileRow | undefined = await db
    .select()
    .from(files)
    .where(eq(files.id, row.parentId))
    .get()
  if (parent === undefined || parent.kind !== 'folder') {
    await cancelSession(env, row)
    throw new ApiError('NOT_FOUND', 404, '父文件夹不存在')
  }
  const parentPath = await folderPath(env, row.parentId)
  if (parentPath === null) {
    await cancelSession(env, row)
    throw new ApiError('NOT_FOUND', 404, '父文件夹不存在')
  }

  const transport = getUploadMode(env)
  let etag: string
  let size: number

  if (row.kind === 'single') {
    const object = await env.CFILES_BUCKET.head(row.r2Key)
    if (object === null) {
      throw sizeMismatch()
    }
    if (object.size !== row.size) {
      await env.CFILES_BUCKET.delete(row.r2Key)
      throw sizeMismatch()
    }
    etag = normalizeEtag(object.etag)
    size = object.size
  } else if (transport === 'worker') {
    if (row.s3UploadId === null) {
      throw storageError()
    }
    const stored = await db
      .select({ partNumber: uploadParts.partNumber, etag: uploadParts.etag })
      .from(uploadParts)
      .where(eq(uploadParts.sessionId, row.id))
      .all()
    const completed = collectParts(
      row.size,
      stored
        .filter((part): part is { partNumber: number; etag: string } => part.etag !== null)
        .map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
    )

    await env.CFILES_BUCKET.resumeMultipartUpload(row.r2Key, row.s3UploadId).complete(completed)
    const object = await env.CFILES_BUCKET.head(row.r2Key)
    if (object === null) {
      throw sizeMismatch()
    }
    if (object.size !== row.size) {
      await env.CFILES_BUCKET.delete(row.r2Key)
      throw sizeMismatch()
    }
    etag = normalizeEtag(object.etag)
    size = object.size
  } else {
    if (row.s3UploadId === null) {
      throw storageError()
    }
    const listed = await listParts(env, row.r2Key, row.s3UploadId)
    const completed = collectParts(
      row.size,
      listed.map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
    )

    await completeMultipart(env, row.r2Key, row.s3UploadId, completed)
    const object = await env.CFILES_BUCKET.head(row.r2Key)
    if (object === null) {
      throw sizeMismatch()
    }
    if (object.size !== row.size) {
      await env.CFILES_BUCKET.delete(row.r2Key)
      throw sizeMismatch()
    }
    etag = normalizeEtag(object.etag)
    size = object.size
  }

  return insertCompletedFile(env, row, size, etag, row.contentType, parentPath)
}

/* -------------------------------------------------------------------------- */
/* Abort                                                                      */
/* -------------------------------------------------------------------------- */

/** Aborts a pending session and frees its R2/S3 storage immediately. */
export async function abortUpload(env: Env, sessionId: string): Promise<void> {
  const row = await loadUploadSession(env, sessionId)
  if (row === null) {
    throw uploadNotFound()
  }
  if (row.status !== 'pending') {
    throw uploadState()
  }
  await cancelSession(env, row)
}

/* -------------------------------------------------------------------------- */
/* Resume listing                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Lists resumable sessions under `parentPath`: pending, younger than 24 hours,
 * newest first, with the part numbers already uploaded.
 */
export async function listActiveUploads(
  env: Env,
  parentPath: string,
  options: ActiveUploadOptions = {},
): Promise<ActiveUpload[]> {
  const parent = await resolvePath(env, parentPath)
  if (parent === null) {
    throw new ApiError('NOT_FOUND', 404, '父文件夹不存在')
  }
  if (parent.kind !== 'folder') {
    throw new ApiError('NOT_A_FOLDER', 400, '父路径不是文件夹')
  }

  const db = getDb(env)
  const cutoff = Date.now() - UPLOAD_SESSION_TTL_MS
  const rows = await db
    .select()
    .from(uploads)
    .where(
      and(
        eq(uploads.parentId, parent.id),
        eq(uploads.status, 'pending'),
        gt(uploads.createdAt, cutoff),
      ),
    )
    .orderBy(desc(uploads.createdAt))
    .all()

  const partsBySession = new Map<string, number[]>()
  for (const chunk of chunked(
    rows.map((row) => row.id),
    D1_CHUNK,
  )) {
    if (chunk.length === 0) {
      continue
    }
    const stored = await db
      .select({ sessionId: uploadParts.sessionId, partNumber: uploadParts.partNumber })
      .from(uploadParts)
      .where(inArray(uploadParts.sessionId, chunk))
      .all()
    for (const part of stored) {
      const numbers = partsBySession.get(part.sessionId) ?? []
      numbers.push(part.partNumber)
      partsBySession.set(part.sessionId, numbers)
    }
  }

  const transport = options.transport ?? getUploadMode(env)
  const lister: PartsLister = options.listParts ?? listParts

  // Presigned multipart uploads write parts straight to S3/R2, so D1 has no
  // part rows for them. The listed rows are already restricted to the 24h
  // resumable window, which bounds how many `ListParts` calls this makes.
  if (transport === 'presigned') {
    await Promise.all(
      rows.map(async (row) => {
        if (row.kind !== 'multipart' || row.s3UploadId === null) {
          return
        }
        try {
          const listed = await lister(env, row.r2Key, row.s3UploadId)
          partsBySession.set(
            row.id,
            listed.map((part) => part.partNumber),
          )
        } catch {
          // A listing failure must not break the whole resume response.
        }
      }),
    )
  }

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    size: row.size,
    kind: row.kind,
    partSize: partSizeFor(row),
    partCount: partCountFor(row.size),
    fingerprint: row.fingerprint,
    transport,
    uploadedParts: (partsBySession.get(row.id) ?? []).sort((left, right) => left - right),
  }))
}
