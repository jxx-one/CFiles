import { and, eq, inArray, ne } from 'drizzle-orm'
import { getDb } from '../db/client'
import { files, type FileRow } from '../db/schema'
import type { Env } from '../env'
import { ApiError } from '../http/errors'
import { joinPath, makeNameKey, normalizePath, pathIsUnder, validateEntryName } from './paths'

/** Entry metadata returned by every CRUD operation. Paths are computed, never stored. */
export interface EntryRecord {
  id: string
  parentId: string
  name: string
  kind: 'file' | 'folder'
  size: number
  contentType: string | null
  r2Key: string | null
  etag: string | null
  isPublic: boolean
  createdAt: number
  updatedAt: number
  path: string
}

/** Content-Type stored for text files created and edited through this module. */
const TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8'

/** Maximum text payload: 2 MiB, measured in UTF-8 bytes. */
const TEXT_MAX_BYTES = 2 * 1024 * 1024

/** R2 accepts at most 1000 keys per `delete` call. */
const R2_DELETE_CHUNK = 1000

/** D1 bound-parameter limit; use a conservative chunk size for every `IN (...)`. */
const D1_CHUNK = 50

const encoder = new TextEncoder()

/** Converts a stored row plus its resolved path into the public record shape. */
function toRecord(row: FileRow, path: string): EntryRecord {
  return {
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    kind: row.kind,
    size: row.size,
    contentType: row.contentType,
    r2Key: row.r2Key,
    etag: row.etag,
    isPublic: row.isPublic === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    path,
  }
}

/** Splits an array into chunks of at most `size` items. */
function chunked<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size))
  }
  return chunks
}

/** Hex-encodes bytes as lowercase. */
function toHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** First 16 bytes of the SHA-256 digest, as 32 lowercase hex characters. */
async function contentEtag(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return toHex(digest.slice(0, 16))
}

/**
 * D1 reports unique-index violations as a `UNIQUE constraint failed` error.
 * Both drizzle and the D1 driver may wrap the original error, so inspect both.
 */
function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
    return true
  }
  const cause = (error as { cause?: unknown } | null)?.cause
  return cause instanceof Error && /UNIQUE constraint failed/i.test(cause.message)
}

function nameConflict(): ApiError {
  return new ApiError('NAME_CONFLICT', 409, '同名文件或文件夹已存在')
}

/**
 * Resolves a normalized path by walking `(parent_id, name_key)` from the root.
 * Returns `null` when any segment is missing. The returned `path` uses the
 * stored name casing, not the casing of the input.
 */
export async function resolvePath(env: Env, path: string): Promise<EntryRecord | null> {
  const normalized = normalizePath(path)
  const segments = normalized === '/' ? [] : normalized.slice(1).split('/')

  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new ApiError('INVALID_PATH', 400, '路径不合法')
    }
  }

  const db = getDb(env)
  if (segments.length === 0) {
    const root = await db.select().from(files).where(eq(files.id, 'root')).get()
    return root === undefined ? null : toRecord(root, '/')
  }

  let parentId = 'root'
  const resolvedNames: string[] = []
  let current: FileRow | undefined

  for (const segment of segments) {
    current = await db
      .select()
      .from(files)
      .where(and(eq(files.parentId, parentId), eq(files.nameKey, makeNameKey(segment))))
      .get()
    if (current === undefined) {
      return null
    }
    resolvedNames.push(current.name)
    parentId = current.id
  }

  if (current === undefined) {
    return null
  }
  return toRecord(current, `/${resolvedNames.join('/')}`)
}

/** Resolves a parent path and enforces that it exists and is a folder. */
async function resolveParent(env: Env, parentPath: string): Promise<EntryRecord> {
  const parent = await resolvePath(env, parentPath)
  if (parent === null) {
    throw new ApiError('NOT_FOUND', 404, '父文件夹不存在')
  }
  if (parent.kind !== 'folder') {
    throw new ApiError('NOT_A_FOLDER', 400, '父路径不是文件夹')
  }
  return parent
}

/** Ensures no sibling with the same case-insensitive name key exists. */
async function assertNameFree(
  env: Env,
  parentId: string,
  nameKey: string,
  excludeId?: string,
): Promise<void> {
  const db = getDb(env)
  const where =
    excludeId === undefined
      ? and(eq(files.parentId, parentId), eq(files.nameKey, nameKey))
      : and(eq(files.parentId, parentId), eq(files.nameKey, nameKey), ne(files.id, excludeId))
  const existing = await db.select({ id: files.id }).from(files).where(where).get()
  if (existing !== undefined) {
    throw nameConflict()
  }
}

/** Computes the parent path of a normalized absolute path. */
function parentPathOf(path: string): string {
  const normalized = normalizePath(path)
  const separator = normalized.lastIndexOf('/')
  return separator <= 0 ? '/' : normalized.slice(0, separator)
}

/** Creates a folder under an existing parent folder. */
export async function createFolder(
  env: Env,
  parentPath: string,
  name: string,
): Promise<EntryRecord> {
  const parent = await resolveParent(env, parentPath)
  validateEntryName(name, parent.id === 'root')
  const nameKey = makeNameKey(name)
  await assertNameFree(env, parent.id, nameKey)

  const now = Date.now()
  const id = crypto.randomUUID()
  const db = getDb(env)

  try {
    await db
      .insert(files)
      .values({
        id,
        parentId: parent.id,
        name,
        nameKey,
        kind: 'folder',
        size: 0,
        contentType: null,
        r2Key: null,
        etag: null,
        isPublic: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw nameConflict()
    }
    throw error
  }

  return {
    id,
    parentId: parent.id,
    name,
    kind: 'folder',
    size: 0,
    contentType: null,
    r2Key: null,
    etag: null,
    isPublic: false,
    createdAt: now,
    updatedAt: now,
    path: joinPath(parent.path, name),
  }
}

/** Creates a UTF-8 text file and stores its bytes in R2 under `objects/<uuid>`. */
export async function createTextFile(
  env: Env,
  parentPath: string,
  name: string,
  content: string,
): Promise<EntryRecord> {
  const parent = await resolveParent(env, parentPath)
  validateEntryName(name, parent.id === 'root')
  const nameKey = makeNameKey(name)

  const bytes = encoder.encode(content)
  if (bytes.byteLength > TEXT_MAX_BYTES) {
    throw new ApiError('CONTENT_TOO_LARGE', 413, '文本内容不能超过 2 MiB')
  }

  await assertNameFree(env, parent.id, nameKey)

  const id = crypto.randomUUID()
  const r2Key = `objects/${id}`
  const etag = await contentEtag(bytes)
  const now = Date.now()
  const db = getDb(env)

  await env.CFILES_BUCKET.put(r2Key, content, {
    httpMetadata: { contentType: TEXT_CONTENT_TYPE },
  })

  try {
    await db
      .insert(files)
      .values({
        id,
        parentId: parent.id,
        name,
        nameKey,
        kind: 'file',
        size: bytes.byteLength,
        contentType: TEXT_CONTENT_TYPE,
        r2Key,
        etag,
        isPublic: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  } catch (error) {
    try {
      await env.CFILES_BUCKET.delete(r2Key)
    } catch {
      // Best-effort cleanup; the original error is more important.
    }
    if (isUniqueViolation(error)) {
      throw nameConflict()
    }
    throw error
  }

  return {
    id,
    parentId: parent.id,
    name,
    kind: 'file',
    size: bytes.byteLength,
    contentType: TEXT_CONTENT_TYPE,
    r2Key,
    etag,
    isPublic: false,
    createdAt: now,
    updatedAt: now,
    path: joinPath(parent.path, name),
  }
}

/** Renames an entry inside its current parent. */
export async function renameEntry(env: Env, path: string, newName: string): Promise<EntryRecord> {
  if (normalizePath(path) === '/') {
    throw new ApiError('ROOT_PROTECTED', 400, '根目录不能被重命名')
  }

  const entry = await resolvePath(env, path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }

  validateEntryName(newName, entry.parentId === 'root')
  const nameKey = makeNameKey(newName)
  if (nameKey === makeNameKey(entry.name)) {
    return entry
  }

  await assertNameFree(env, entry.parentId, nameKey, entry.id)

  const now = Date.now()
  const db = getDb(env)
  try {
    await db.update(files).set({ name: newName, nameKey, updatedAt: now }).where(eq(files.id, entry.id)).run()
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw nameConflict()
    }
    throw error
  }

  return {
    ...entry,
    name: newName,
    updatedAt: now,
    path: joinPath(parentPathOf(entry.path), newName),
  }
}

/** Moves an entry under a different parent folder. */
export async function moveEntry(
  env: Env,
  path: string,
  newParentPath: string,
): Promise<EntryRecord> {
  if (normalizePath(path) === '/') {
    throw new ApiError('ROOT_PROTECTED', 400, '根目录不能被移动')
  }

  const entry = await resolvePath(env, path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }

  const newParent = await resolvePath(env, newParentPath)
  if (newParent === null) {
    throw new ApiError('NOT_FOUND', 404, '目标文件夹不存在')
  }
  if (newParent.kind !== 'folder') {
    throw new ApiError('NOT_A_FOLDER', 400, '目标路径不是文件夹')
  }
  // A nested entry may still carry a name that is reserved at the root, so the
  // destination parent decides whether that name is legal after the move.
  validateEntryName(entry.name, newParent.id === 'root')
  if (pathIsUnder(newParent.path, entry.path)) {
    throw new ApiError('INVALID_MOVE', 400, '不能把文件夹移动到自身或其子目录')
  }
  if (newParent.id === entry.parentId) {
    return entry
  }

  const nameKey = makeNameKey(entry.name)
  await assertNameFree(env, newParent.id, nameKey, entry.id)

  const now = Date.now()
  const db = getDb(env)
  try {
    await db.update(files).set({ parentId: newParent.id, updatedAt: now }).where(eq(files.id, entry.id)).run()
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw nameConflict()
    }
    throw error
  }

  return {
    ...entry,
    parentId: newParent.id,
    updatedAt: now,
    path: joinPath(newParent.path, entry.name),
  }
}

/** Recursively deletes an entry, its subtree rows and every R2 object it owns. */
export async function deleteEntry(env: Env, path: string): Promise<void> {
  if (normalizePath(path) === '/') {
    throw new ApiError('ROOT_PROTECTED', 400, '根目录不能被删除')
  }

  const entry = await resolvePath(env, path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }

  const db = getDb(env)
  const ids: string[] = [entry.id]
  const r2Keys: string[] = entry.r2Key === null ? [] : [entry.r2Key]

  let frontier: string[] = [entry.id]
  while (frontier.length > 0) {
    const nextFrontier: string[] = []
    for (const chunk of chunked(frontier, D1_CHUNK)) {
      const rows = await db
        .select({ id: files.id, r2Key: files.r2Key })
        .from(files)
        .where(inArray(files.parentId, chunk))
        .all()
      for (const row of rows) {
        ids.push(row.id)
        if (row.r2Key !== null) {
          r2Keys.push(row.r2Key)
        }
        nextFrontier.push(row.id)
      }
    }
    frontier = nextFrontier
  }

  for (const chunk of chunked(r2Keys, R2_DELETE_CHUNK)) {
    await env.CFILES_BUCKET.delete(chunk)
  }
  for (const chunk of chunked(ids, D1_CHUNK)) {
    await db.delete(files).where(inArray(files.id, chunk)).run()
  }
}

/** One item that failed during a batch operation. */
export interface BatchFailure {
  path: string
  message: string
}

/** Outcome of `deleteEntries`: what went away and what did not. */
export interface BatchDeleteOutcome {
  deleted: string[]
  failed: BatchFailure[]
}

/** Outcome of `moveEntries`: where each entry ended up, plus failures. */
export interface BatchMoveOutcome {
  moved: Array<{ from: string; to: string }>
  failed: BatchFailure[]
}

/**
 * Normalizes, de-duplicates and trims a batch selection to its outermost
 * entries. A child of another selected path is dropped: deleting or moving the
 * ancestor already carries it along, and handling it twice would produce a
 * bogus `NOT_FOUND` (delete) or an unexpected second move.
 */
function outermostPaths(paths: string[]): string[] {
  const unique: string[] = []
  for (const raw of paths) {
    const normalized = normalizePath(raw)
    if (!unique.includes(normalized)) {
      unique.push(normalized)
    }
  }
  return unique.filter(
    (candidate) =>
      !unique.some((other) => other !== candidate && pathIsUnder(candidate, other)),
  )
}

/**
 * Deletes several entries in one request.
 *
 * Each path is handled independently, so one bad entry (missing, already gone,
 * …) never rolls back the rest of the batch: the caller gets back both lists.
 */
export async function deleteEntries(
  env: Env,
  paths: string[],
): Promise<BatchDeleteOutcome> {
  // 根目录永远不能删：整批直接拒绝，而不是只跳过这一项。
  if (paths.some((path) => normalizePath(path) === '/')) {
    throw new ApiError('ROOT_PROTECTED', 400, '根目录不能被删除')
  }

  const outcome: BatchDeleteOutcome = { deleted: [], failed: [] }
  for (const path of outermostPaths(paths)) {
    try {
      await deleteEntry(env, path)
      outcome.deleted.push(path)
    } catch (error) {
      outcome.failed.push({
        path,
        message: error instanceof ApiError ? error.message : '删除失败',
      })
    }
  }

  return outcome
}

/**
 * Moves several entries into one target folder.
 *
 * The target is validated once up front (a missing or non-folder target is a
 * request-level error), then every path is moved on its own so a single name
 * conflict does not roll back the others.
 */
export async function moveEntries(
  env: Env,
  paths: string[],
  parentPath: string,
): Promise<BatchMoveOutcome> {
  if (paths.some((path) => normalizePath(path) === '/')) {
    throw new ApiError('ROOT_PROTECTED', 400, '根目录不能被移动')
  }

  const target = await resolvePath(env, parentPath)
  if (target === null) {
    throw new ApiError('NOT_FOUND', 404, '目标文件夹不存在')
  }
  if (target.kind !== 'folder') {
    throw new ApiError('NOT_A_FOLDER', 400, '目标路径不是文件夹')
  }

  const outcome: BatchMoveOutcome = { moved: [], failed: [] }
  for (const path of outermostPaths(paths)) {
    try {
      const entry = await moveEntry(env, path, target.path)
      outcome.moved.push({ from: path, to: entry.path })
    } catch (error) {
      outcome.failed.push({
        path,
        message: error instanceof ApiError ? error.message : '移动失败',
      })
    }
  }

  return outcome
}

/** Toggles the public flag on a non-root folder. Files are rejected. */
export async function setFolderPublic(
  env: Env,
  path: string,
  isPublic: boolean,
): Promise<EntryRecord> {
  if (normalizePath(path) === '/') {
    throw new ApiError('ROOT_PROTECTED', 400, '根目录不能设置公开')
  }

  const entry = await resolvePath(env, path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }
  if (entry.kind !== 'folder') {
    throw new ApiError('NOT_A_FOLDER', 400, '只有文件夹可以设置公开')
  }

  const now = Date.now()
  await getDb(env)
    .update(files)
    .set({ isPublic: isPublic ? 1 : 0, updatedAt: now })
    .where(eq(files.id, entry.id))
    .run()

  return { ...entry, isPublic, updatedAt: now }
}

/** Reads a stored text file, rejecting folders, oversized files and non-UTF-8 content. */
export async function readTextContent(
  env: Env,
  path: string,
): Promise<{ content: string; updatedAt: number; etag: string }> {
  const entry = await resolvePath(env, path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }
  if (entry.kind !== 'file') {
    throw new ApiError('NOT_A_FOLDER', 400, '该路径不是文件')
  }
  if (entry.size > TEXT_MAX_BYTES) {
    throw new ApiError('CONTENT_TOO_LARGE', 413, '文本内容不能超过 2 MiB')
  }
  if (entry.r2Key === null) {
    throw new ApiError('NOT_FOUND', 404, '文件内容不存在')
  }

  const object = await env.CFILES_BUCKET.get(entry.r2Key)
  if (object === null) {
    throw new ApiError('NOT_FOUND', 404, '文件内容不存在')
  }

  const bytes = new Uint8Array(await object.arrayBuffer())
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new ApiError('NOT_TEXT', 400, '文件内容不是有效的 UTF-8 文本')
  }

  const etag = entry.etag ?? (await contentEtag(bytes))
  return { content, updatedAt: entry.updatedAt, etag }
}

/** Overwrites a text file with optimistic concurrency on `updatedAt`. */
export async function writeTextContent(
  env: Env,
  path: string,
  content: string,
  baseUpdatedAt: number,
): Promise<EntryRecord> {
  const entry = await resolvePath(env, path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }
  if (entry.kind !== 'file') {
    throw new ApiError('NOT_A_FOLDER', 400, '该路径不是文件')
  }

  const bytes = encoder.encode(content)
  if (bytes.byteLength > TEXT_MAX_BYTES) {
    throw new ApiError('CONTENT_TOO_LARGE', 413, '文本内容不能超过 2 MiB')
  }
  if (entry.updatedAt !== baseUpdatedAt) {
    throw new ApiError('EDIT_CONFLICT', 409, '文件已被修改，请刷新后重试')
  }

  const r2Key = entry.r2Key ?? `objects/${crypto.randomUUID()}`
  const etag = await contentEtag(bytes)
  await env.CFILES_BUCKET.put(r2Key, content, {
    httpMetadata: { contentType: TEXT_CONTENT_TYPE },
  })

  const now = Date.now()
  await getDb(env)
    .update(files)
    .set({ r2Key, size: bytes.byteLength, etag, updatedAt: now })
    .where(eq(files.id, entry.id))
    .run()

  return {
    ...entry,
    r2Key,
    size: bytes.byteLength,
    etag,
    updatedAt: now,
  }
}
