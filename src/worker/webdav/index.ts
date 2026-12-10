import type { Context } from 'hono'
import { eq, inArray } from 'drizzle-orm'
import { readBasicAuth, verifyCredentials } from '../auth'
import { getDb } from '../db/client'
import { files, type FileRow } from '../db/schema'
import type { Env } from '../env'
import { createFolder, deleteEntry, resolvePath, type EntryRecord } from '../files/crud'
import {
  decodePathSegments,
  joinPath,
  makeNameKey,
  normalizePath,
  pathIsUnder,
  validateEntryName,
} from '../files/paths'
import { ApiError } from '../http/errors'
import {
  activeLocksForPaths,
  checkDescendantLocks,
  checkLock,
  createLock,
  findLock,
  lockPathKey,
  refreshLock,
  relocateLocks,
  removeLock,
  removeLocksUnder,
  type DavLockRecord,
} from './locks'
import {
  collectEntries,
  davHref,
  extractNamespaceDeclarations,
  extractPropNames,
  renderLockResponse,
  renderPropfindMultistatus,
  renderProppatchMultistatus,
  type PropfindDepth,
} from './props'

/**
 * WebDAV endpoint (`/`, every natural path).
 *
 * Only HTTP Basic credentials are accepted. Session cookies deliberately do
 * not authorize WebDAV writes, so a cross-site request cannot ride an admin's
 * browser session (CSRF protection).
 */

type AppContext = Context<{ Bindings: Env }>

/** Methods advertised in `Allow`; GET/HEAD are served by the raw handler. */
export const DAV_ALLOW =
  'OPTIONS, PROPFIND, PROPPATCH, MKCOL, GET, HEAD, PUT, DELETE, MOVE, COPY, LOCK, UNLOCK'

/** Cloudflare's free-plan request body limit for uploads. */
const PUT_MAX_BYTES = 100 * 1024 * 1024

/** LOCK bodies are small lockinfo documents; larger payloads are rejected. */
const LOCK_BODY_MAX_BYTES = 64 * 1024

/** Lock timeout bounds, in seconds. */
const LOCK_DEFAULT_TIMEOUT_SECONDS = 3600
const LOCK_MAX_TIMEOUT_SECONDS = 604800

/** One COPY may create at most this many rows (Workers free plan). */
const MAX_COPY_ENTRIES = 5000

/** D1 bound-parameter limit; use a conservative chunk size for every `IN (...)`. */
const D1_CHUNK = 50

const textEncoder = new TextEncoder()

const XML_CONTENT_TYPE = 'application/xml; charset=utf-8'

/** Content-Type stored when a PUT does not provide one. */
const DEFAULT_CONTENT_TYPE = 'application/octet-stream'

/**
 * Reads a request body whose length is not declared (`Transfer-Encoding:
 * chunked`) into a fixed-length buffer.
 *
 * R2's `put()` rejects a `ReadableStream` without a known length with
 * "Provided readable stream must have a known length", so a chunked upload can
 * never be streamed straight through. Many WebDAV clients (backup tools in
 * particular) stream their payload this way, which made every backup fail with
 * a 500 even though the connection test passed.
 *
 * The buffer is capped at `PUT_MAX_BYTES`: an undeclared length cannot be
 * checked up front, so the cap is enforced while reading and the upload aborts
 * as soon as it is exceeded.
 */
async function bufferUnknownLengthBody(
  body: ReadableStream<Uint8Array>,
): Promise<Uint8Array | null> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value === undefined) {
        continue
      }
      total += value.byteLength
      if (total > PUT_MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

interface DecodedPath {
  /** Normalized absolute path without a trailing slash (root is `/`). */
  path: string
  segments: string[]
}

function plain(status: number, message = ''): Response {
  return new Response(message === '' ? null : message, { status })
}

function unauthorized(): Response {
  return new Response(null, {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Yunwowo", charset="UTF-8"' },
  })
}

function methodNotAllowed(message = ''): Response {
  return new Response(message === '' ? null : message, {
    status: 405,
    headers: { Allow: DAV_ALLOW },
  })
}

/** True only when the Basic username and password both match the admin credential. */
async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  const basic = readBasicAuth(request)
  if (basic === null) {
    return false
  }
  return verifyCredentials(basic.username, basic.password, env)
}

/**
 * Normalizes decoded URL segments into the absolute lookup path.
 */
function toDecodedPath(segments: string[]): DecodedPath {
  return {
    path: segments.length === 0 ? '/' : `/${segments.join('/')}`,
    segments,
  }
}

/** Splits a non-root target into its parent path and final name. */
function splitTarget(segments: string[]): { parentPath: string; name: string } | null {
  if (segments.length === 0) {
    return null
  }
  const name = segments[segments.length - 1] ?? ''
  const parentPath = segments.length === 1 ? '/' : `/${segments.slice(0, -1).join('/')}`
  return { parentPath, name }
}

/** Parses Content-Length as a non-negative number; absent means 0. */
function contentLength(c: AppContext): number {
  const raw = c.req.header('content-length')
  if (raw === undefined) {
    return 0
  }
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** Parses the Depth header; unknown values are rejected rather than guessed. */
function parseDepth(header: string | undefined): PropfindDepth | null {
  if (header === undefined || header.trim() === '') {
    return 'infinity'
  }
  const value = header.trim().toLowerCase()
  if (value === '0') {
    return 0
  }
  if (value === '1') {
    return 1
  }
  if (value === 'infinity') {
    return 'infinity'
  }
  return null
}

/** Parses COPY's Depth: `0`, `infinity`, or the `infinity` default. */
function parseCopyDepth(header: string | undefined): 0 | 'infinity' | null {
  if (header === undefined || header.trim() === '') {
    return 'infinity'
  }
  const value = header.trim().toLowerCase()
  if (value === '0') {
    return 0
  }
  if (value === 'infinity') {
    return 'infinity'
  }
  return null
}

/** Parses LOCK's Depth: `0`, `infinity`, or the `infinity` default. */
function parseLockDepth(header: string | undefined): '0' | 'infinity' | null {
  if (header === undefined || header.trim() === '') {
    return 'infinity'
  }
  const value = header.trim().toLowerCase()
  if (value === '0') {
    return '0'
  }
  if (value === 'infinity') {
    return 'infinity'
  }
  return null
}

/** Clamps a timeout to 1..604800 seconds. */
function clampTimeout(seconds: number): number {
  if (!Number.isFinite(seconds)) {
    return LOCK_DEFAULT_TIMEOUT_SECONDS
  }
  return Math.min(LOCK_MAX_TIMEOUT_SECONDS, Math.max(1, Math.trunc(seconds)))
}

/**
 * Parses the Timeout header. The first recognised value wins: `Second-N` is
 * clamped, `Infinite` becomes the maximum, and anything else defaults to one
 * hour.
 */
function parseLockTimeout(header: string | undefined): number {
  if (header === undefined) {
    return LOCK_DEFAULT_TIMEOUT_SECONDS
  }
  for (const raw of header.split(',')) {
    const value = raw.trim()
    const second = /^Second-(\d+)$/i.exec(value)
    if (second !== null) {
      return clampTimeout(Number(second[1]))
    }
    if (/^Infinite$/i.test(value)) {
      return LOCK_MAX_TIMEOUT_SECONDS
    }
  }
  return LOCK_DEFAULT_TIMEOUT_SECONDS
}

/** Extracts and trims the text of a `<D:owner>` element (max 255 chars). */
function extractLockOwner(xml: string): string | null {
  const match =
    /<(?:[A-Za-z_][\w.-]*:)?owner(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?owner\s*>/i.exec(xml)
  if (match === null) {
    return null
  }
  const text = (match[1] ?? '').replace(/<[^>]*>/g, '').trim()
  return text === '' ? null : text.slice(0, 255)
}

/** Rebuilds a stored row as an entry record rooted at `path`. */
function toEntryRecord(row: FileRow, path: string): EntryRecord {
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

/**
 * Resolves the `Destination` header against the request URL. A foreign origin
 * is refused with 502 and a malformed path with 400, as recommended for DAV
 * COPY/MOVE behind a single gateway.
 */
function parseDestination(c: AppContext): DecodedPath | Response {
  const header = c.req.header('destination')
  if (header === undefined || header.trim() === '') {
    return plain(400, 'Destination header is required')
  }

  let url: URL
  try {
    url = new URL(header.trim(), c.req.url)
  } catch {
    return plain(400, 'Invalid Destination header')
  }
  if (url.origin !== new URL(c.req.url).origin) {
    return plain(502, 'Cross-origin Destination is not allowed')
  }

  const segments = decodePathSegments(url.pathname)
  if (segments === null) {
    return plain(400, 'Invalid Destination path')
  }
  return toDecodedPath(segments)
}

/** Resolves and validates a Destination's parent and final name. */
async function resolveDestinationParent(
  env: Env,
  destination: DecodedPath,
): Promise<{ parent: EntryRecord; name: string; existing: EntryRecord | null } | Response> {
  const parts = splitTarget(destination.segments)
  if (parts === null) {
    return plain(403, 'Cannot overwrite the root')
  }

  const parent = await resolvePath(env, parts.parentPath)
  if (parent === null || parent.kind !== 'folder') {
    return plain(409, 'Destination parent is missing')
  }

  try {
    validateEntryName(parts.name, parent.id === 'root')
  } catch {
    return plain(400, 'Invalid destination name')
  }

  return { parent, name: parts.name, existing: await resolvePath(env, destination.path) }
}

/** True when the Overwrite header does not explicitly ask to refuse. */
function allowsOverwrite(c: AppContext): boolean {
  return (c.req.header('overwrite') ?? 'T').trim().toUpperCase() !== 'F'
}

/** Quotes an unquoted R2 etag for response headers. */
function quotedEtag(etag: string): string {
  return etag.startsWith('"') || etag.startsWith('W/"') ? etag : `"${etag}"`
}

/** D1 reports unique-index violations as a `UNIQUE constraint failed` error. */
function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
    return true
  }
  const cause = (error as { cause?: unknown } | null)?.cause
  return cause instanceof Error && /UNIQUE constraint failed/i.test(cause.message)
}

/* -------------------------------------------------------------------------- */
/* Method handlers                                                            */
/* -------------------------------------------------------------------------- */

function handleOptions(): Response {
  return new Response(null, {
    status: 200,
    headers: {
      DAV: '1, 2',
      'MS-Author-Via': 'DAV',
      Allow: DAV_ALLOW,
      'Content-Length': '0',
    },
  })
}

async function handlePropfind(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  const depth = parseDepth(c.req.header('depth'))
  if (depth === null) {
    return plain(400, 'Invalid Depth')
  }

  const entry = await resolvePath(env, target.path)
  if (entry === null) {
    return plain(404, 'Not Found')
  }

  const entries = await collectEntries(env, entry, depth)
  const locks = await activeLocksForPaths(
    env,
    entries.map((item) => item.path),
  )
  return new Response(renderPropfindMultistatus(entries, locks), {
    status: 207,
    headers: { 'Content-Type': XML_CONTENT_TYPE },
  })
}

async function handleProppatch(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  await checkLock(env, target.path, c.req.header('If') ?? null)

  let body = ''
  try {
    body = await c.req.text()
  } catch {
    body = ''
  }

  // Best-effort lookup only: the answer is always a multi-status and nothing
  // is persisted, but an existing target gives us its collection href casing.
  const entry = await resolvePath(env, target.path)
  const href = davHref(entry?.path ?? target.path, entry?.kind ?? 'file')

  return new Response(
    renderProppatchMultistatus(
      href,
      extractPropNames(body),
      extractNamespaceDeclarations(body),
    ),
    {
      status: 207,
      headers: { 'Content-Type': XML_CONTENT_TYPE },
    },
  )
}

async function handleMkcol(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  if (contentLength(c) > 0) {
    return plain(415, 'MKCOL request body is not supported')
  }

  const parts = splitTarget(target.segments)
  if (parts === null) {
    return methodNotAllowed('Cannot create the root')
  }

  if ((await resolvePath(env, target.path)) !== null) {
    return methodNotAllowed('Target already exists')
  }

  // An infinite-depth lock on an ancestor covers the not-yet-created folder.
  await checkLock(env, target.path, c.req.header('If') ?? null)

  const parent = await resolvePath(env, parts.parentPath)
  if (parent === null || parent.kind !== 'folder') {
    return plain(409, 'Parent folder is missing')
  }

  try {
    validateEntryName(parts.name, parent.id === 'root')
  } catch {
    return plain(400, 'Invalid folder name')
  }

  try {
    await createFolder(env, parent.path, parts.name)
    return plain(201)
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'NAME_CONFLICT') {
        return methodNotAllowed('Target already exists')
      }
      if (error.code === 'NOT_FOUND' || error.code === 'NOT_A_FOLDER') {
        return plain(409, 'Parent folder is missing')
      }
      if (error.code === 'INVALID_NAME') {
        return plain(400, 'Invalid folder name')
      }
    }
    throw error
  }
}

async function handlePut(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  if (target.path === '/') {
    return methodNotAllowed('Cannot overwrite the root')
  }
  if (contentLength(c) > PUT_MAX_BYTES) {
    return plain(413, 'File exceeds the 100 MiB upload limit')
  }

  const parts = splitTarget(target.segments)
  if (parts === null) {
    return methodNotAllowed('Cannot overwrite the root')
  }

  const existing = await resolvePath(env, target.path)
  if (existing !== null && existing.kind === 'folder') {
    return methodNotAllowed('Cannot overwrite a folder with a file')
  }

  await checkLock(env, target.path, c.req.header('If') ?? null)

  const parent = await resolvePath(env, parts.parentPath)
  if (parent === null || parent.kind !== 'folder') {
    return plain(409, 'Parent folder is missing')
  }

  try {
    validateEntryName(parts.name, parent.id === 'root')
  } catch {
    return plain(400, 'Invalid file name')
  }

  // The request body is handed to R2 untouched; it is never buffered in the
  // Worker. A null body is a valid empty file. When the client omits
  // Content-Length (chunked streaming, common for backup tools) R2 refuses the
  // stream because its length is unknown, so such a body is buffered first.
  const declaredLength = c.req.header('content-length')
  const rawBody = c.req.raw.body
  let stream: ReadableStream<Uint8Array> | Uint8Array
  if (rawBody === null) {
    stream = new Uint8Array(0)
  } else if (declaredLength === undefined || declaredLength.trim() === '') {
    const buffered = await bufferUnknownLengthBody(rawBody)
    if (buffered === null) {
      return plain(413, 'File exceeds the 100 MiB upload limit')
    }
    stream = buffered
  } else {
    stream = rawBody
  }
  const headerType = (c.req.header('content-type') ?? '').trim()
  const requestContentType = headerType === '' ? null : headerType
  const db = getDb(env)

  if (existing !== null && existing.kind === 'file') {
    const r2Key = existing.r2Key ?? `objects/${crypto.randomUUID()}`
    const contentType = requestContentType ?? existing.contentType
    const object = await env.CFILES_BUCKET.put(
      r2Key,
      stream,
      contentType === null ? undefined : { httpMetadata: { contentType } },
    )
    const now = Date.now()

    const update: {
      size: number
      etag: string
      contentType: string | null
      updatedAt: number
      r2Key?: string
    } = { size: object.size, etag: object.etag, contentType, updatedAt: now }
    if (existing.r2Key === null) {
      update.r2Key = r2Key
    }
    await db.update(files).set(update).where(eq(files.id, existing.id)).run()

    return new Response(null, {
      status: 204,
      headers: { ETag: quotedEtag(object.etag) },
    })
  }

  const id = crypto.randomUUID()
  const r2Key = `objects/${id}`
  const contentType = requestContentType ?? DEFAULT_CONTENT_TYPE
  const object = await env.CFILES_BUCKET.put(r2Key, stream, {
    httpMetadata: { contentType },
  })
  const now = Date.now()

  try {
    await db
      .insert(files)
      .values({
        id,
        parentId: parent.id,
        name: parts.name,
        nameKey: makeNameKey(parts.name),
        kind: 'file',
        size: object.size,
        contentType,
        r2Key,
        etag: object.etag,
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
      return plain(409, 'A file or folder with that name already exists')
    }
    throw error
  }

  return new Response(null, {
    status: 201,
    headers: { ETag: quotedEtag(object.etag) },
  })
}

async function handleDelete(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  if (target.path === '/') {
    return plain(403, 'Cannot delete the root')
  }

  await checkLock(env, target.path, c.req.header('If') ?? null)
  await checkDescendantLocks(env, target.path, c.req.header('If') ?? null)

  try {
    await deleteEntry(env, target.path)
    await removeLocksUnder(env, target.path)
    return plain(204)
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'NOT_FOUND') {
        return plain(404, 'Not Found')
      }
      if (error.code === 'ROOT_PROTECTED') {
        return plain(403, 'Cannot delete the root')
      }
    }
    throw error
  }
}

/** Counts the entries a COPY would create (source plus recursive descendants). */
async function countCopyEntries(
  env: Env,
  source: EntryRecord,
  recursive: boolean,
): Promise<number> {
  if (!recursive || source.kind !== 'folder') {
    return 1
  }

  const db = getDb(env)
  let total = 1
  let frontier: string[] = [source.id]

  while (frontier.length > 0) {
    const nextFrontier: string[] = []
    for (let start = 0; start < frontier.length; start += D1_CHUNK) {
      const ids = frontier.slice(start, start + D1_CHUNK)
      const rows = await db
        .select({ id: files.id, kind: files.kind })
        .from(files)
        .where(inArray(files.parentId, ids))
        .all()
      for (const row of rows) {
        total += 1
        if (total > MAX_COPY_ENTRIES) {
          return total
        }
        if (row.kind === 'folder') {
          nextFrontier.push(row.id)
        }
      }
    }
    frontier = nextFrontier
  }

  return total
}

/**
 * Inserts one copy of a row. Files are streamed through the R2 binding with a
 * fresh key and read their own object metadata; folders are metadata only.
 */
async function insertCopy(
  env: Env,
  source: EntryRecord,
  parentId: string,
  name: string,
): Promise<string> {
  const db = getDb(env)
  const id = crypto.randomUUID()
  const now = Date.now()
  let r2Key: string | null = null
  let size = 0
  let etag: string | null = null

  if (source.kind === 'file' && source.r2Key !== null) {
    const object = await env.CFILES_BUCKET.get(source.r2Key)
    if (object === null) {
      // A row without its object is a server-side inconsistency, not a 404.
      throw new Error('Source file content is missing')
    }
    r2Key = `objects/${id}`
    const options =
      source.contentType === null ? undefined : { httpMetadata: { contentType: source.contentType } }
    const stored = await env.CFILES_BUCKET.put(r2Key, object.body, options)
    size = stored.size
    etag = stored.etag
  }

  await db
    .insert(files)
    .values({
      id,
      parentId,
      name,
      nameKey: makeNameKey(name),
      kind: source.kind,
      size,
      contentType: source.contentType,
      r2Key,
      etag,
      isPublic: source.isPublic ? 1 : 0,
      createdAt: now,
      updatedAt: now,
    })
    .run()

  return id
}

/** Copies a file or folder subtree breadth-first, capping the total rows. */
async function copyTree(
  env: Env,
  source: EntryRecord,
  parentId: string,
  name: string,
  recursive: boolean,
): Promise<string> {
  const db = getDb(env)
  const queue: Array<{ source: EntryRecord; parentId: string; name: string }> = [
    { source, parentId, name },
  ]
  let copied = 0
  let rootId = ''

  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index]
    if (item === undefined) {
      break
    }

    const newParentId = await insertCopy(env, item.source, item.parentId, item.name)
    if (index === 0) {
      rootId = newParentId
    }
    copied += 1
    if (copied > MAX_COPY_ENTRIES) {
      throw new ApiError('INSUFFICIENT_STORAGE', 507, '一次复制最多 5000 个条目')
    }

    if (item.source.kind !== 'folder' || !recursive) {
      continue
    }
    const rows = await db
      .select()
      .from(files)
      .where(eq(files.parentId, item.source.id))
      .all()
    for (const row of rows) {
      queue.push({
        source: toEntryRecord(row, joinPath(item.source.path, row.name)),
        parentId: newParentId,
        name: row.name,
      })
    }
  }

  return rootId
}

async function handleMove(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  if (target.path === '/') {
    return plain(403, 'Cannot move the root')
  }

  const destination = parseDestination(c)
  if (destination instanceof Response) {
    return destination
  }
  if (destination.path === '/') {
    return plain(403, 'Cannot overwrite the root')
  }

  const source = await resolvePath(env, target.path)
  if (source === null) {
    return plain(404, 'Not Found')
  }

  const resolved = await resolveDestinationParent(env, destination)
  if (resolved instanceof Response) {
    return resolved
  }
  const { parent, name, existing } = resolved

  // The tree resolves names case-insensitively, so `/docs` may be the same
  // entry as `/Docs`. Compare a canonical destination path everywhere.
  if (normalizePath(destination.path) === normalizePath(source.path)) {
    return plain(403, 'Source and destination are the same')
  }
  const destPath = existing === null ? joinPath(parent.path, name) : existing.path
  const destName = existing === null ? name : existing.name

  // Moving into the source's own subtree would orphan the moved row.
  if (pathIsUnder(destPath, source.path)) {
    return plain(409, 'Cannot move a folder into itself')
  }
  // Never delete an ancestor of the source: that would erase the source too.
  if (pathIsUnder(source.path, destPath)) {
    return plain(409, 'Cannot move a folder over its parent')
  }

  if (!allowsOverwrite(c) && existing !== null) {
    return plain(412, 'Destination already exists')
  }

  const ifHeader = c.req.header('If') ?? null
  await checkLock(env, source.path, ifHeader)
  await checkLock(env, destPath, ifHeader)
  if (existing !== null) {
    // Overwriting deletes the destination subtree, so its child locks matter.
    await checkDescendantLocks(env, destPath, ifHeader)
  }

  const overwrote = existing !== null
  if (existing !== null) {
    await deleteEntry(env, existing.path)
    await removeLocksUnder(env, destPath)
  }

  // Only the source row moves; subtree rows and R2 keys stay untouched.
  try {
    await getDb(env)
      .update(files)
      .set({
        parentId: parent.id,
        name: destName,
        nameKey: makeNameKey(destName),
        updatedAt: Date.now(),
      })
      .where(eq(files.id, source.id))
      .run()
  } catch (error) {
    if (isUniqueViolation(error)) {
      return plain(409, 'A file or folder with that name already exists')
    }
    throw error
  }

  // Locks follow the moved entry; suffixes below it keep their casing.
  await relocateLocks(env, source.path, destPath)

  return plain(overwrote ? 204 : 201)
}

async function handleCopy(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  if (target.path === '/') {
    return plain(403, 'Cannot copy the root')
  }

  const destination = parseDestination(c)
  if (destination instanceof Response) {
    return destination
  }
  if (destination.path === '/') {
    return plain(403, 'Cannot overwrite the root')
  }

  const source = await resolvePath(env, target.path)
  if (source === null) {
    return plain(404, 'Not Found')
  }

  const depth = parseCopyDepth(c.req.header('depth'))
  if (depth === null) {
    return plain(400, 'Invalid Depth')
  }
  // A file always copies its content; only folders honour Depth.
  const recursive = source.kind === 'folder' && depth === 'infinity'

  const resolved = await resolveDestinationParent(env, destination)
  if (resolved instanceof Response) {
    return resolved
  }
  const { parent, name, existing } = resolved

  // Use the canonical (stored-casing) destination for every comparison.
  if (normalizePath(destination.path) === normalizePath(source.path)) {
    return plain(403, 'Source and destination are the same')
  }
  const destPath = existing === null ? joinPath(parent.path, name) : existing.path
  const destName = existing === null ? name : existing.name

  if (pathIsUnder(destPath, source.path)) {
    return plain(409, 'Cannot copy a folder into itself')
  }
  // Overwriting an ancestor would delete the source before it is copied.
  if (pathIsUnder(source.path, destPath)) {
    return plain(409, 'Cannot copy a folder over its parent')
  }

  if (!allowsOverwrite(c) && existing !== null) {
    return plain(412, 'Destination already exists')
  }

  const ifHeader = c.req.header('If') ?? null
  await checkLock(env, destPath, ifHeader)
  if (existing !== null) {
    // Overwriting deletes the destination subtree, so its child locks matter.
    await checkDescendantLocks(env, destPath, ifHeader)
  }

  // Count first so an oversized copy fails before anything is deleted or written.
  if ((await countCopyEntries(env, source, recursive)) > MAX_COPY_ENTRIES) {
    throw new ApiError('INSUFFICIENT_STORAGE', 507, '一次复制最多 5000 个条目')
  }

  if (existing === null) {
    try {
      await copyTree(env, source, parent.id, destName, recursive)
    } catch (error) {
      if (isUniqueViolation(error)) {
        try {
          await deleteEntry(env, joinPath(parent.path, destName))
        } catch {
          // Best-effort cleanup of a partially copied tree.
        }
        return plain(409, 'A file or folder with that name already exists')
      }
      throw error
    }
    return plain(201)
  }

  // Overwrite: copy into a temporary sibling, then swap it in. A failure while
  // copying leaves the existing destination row and bytes untouched.
  const stagedName = `.__cfiles_tmp_${crypto.randomUUID()}`
  validateEntryName(stagedName, parent.id === 'root')
  const stagedPath = joinPath(parent.path, stagedName)

  let stagedRootId: string
  try {
    stagedRootId = await copyTree(env, source, parent.id, stagedName, recursive)
  } catch (error) {
    try {
      await deleteEntry(env, stagedPath)
    } catch {
      // Nothing was staged, or it is already gone.
    }
    if (isUniqueViolation(error)) {
      return plain(409, 'A file or folder with that name already exists')
    }
    throw error
  }

  try {
    await deleteEntry(env, existing.path)
    await removeLocksUnder(env, destPath)
    await getDb(env)
      .update(files)
      .set({ name: destName, nameKey: makeNameKey(destName), updatedAt: Date.now() })
      .where(eq(files.id, stagedRootId))
      .run()
  } catch (error) {
    try {
      await deleteEntry(env, stagedPath)
    } catch {
      // The staged row may already carry the final name.
    }
    if (isUniqueViolation(error)) {
      return plain(409, 'A file or folder with that name already exists')
    }
    throw error
  }

  return plain(204)
}

/** Builds a LOCK/refresh response with the token, timeout and activelock body. */
function lockResponse(lock: DavLockRecord, timeoutSeconds: number): Response {
  return new Response(renderLockResponse(lock), {
    status: 200,
    headers: {
      'Content-Type': XML_CONTENT_TYPE,
      'Lock-Token': `<${lock.token}>`,
      Timeout: `Second-${timeoutSeconds}`,
    },
  })
}

async function handleLock(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  if (contentLength(c) > LOCK_BODY_MAX_BYTES) {
    return plain(413, 'LOCK request body exceeds 64 KiB')
  }
  let body = ''
  try {
    body = await c.req.text()
  } catch {
    body = ''
  }
  if (textEncoder.encode(body).byteLength > LOCK_BODY_MAX_BYTES) {
    return plain(413, 'LOCK request body exceeds 64 KiB')
  }

  const entry = await resolvePath(env, target.path)
  if (entry === null) {
    return plain(404, 'Not Found')
  }

  const depth = parseLockDepth(c.req.header('depth'))
  if (depth === null) {
    return plain(400, 'Invalid Depth')
  }
  const timeoutSeconds = parseLockTimeout(c.req.header('timeout'))

  if (body.trim() === '') {
    // An empty body refreshes the lock named by the If header, at this exact path.
    const tokens = c.req.header('If')?.match(/opaquelocktoken:[0-9a-fA-F-]+/g) ?? []
    for (const token of tokens) {
      const lock = await findLock(env, token)
      if (lock !== null && lockPathKey(lock.path) === lockPathKey(entry.path)) {
        const refreshed = await refreshLock(env, token, timeoutSeconds)
        if (refreshed !== null) {
          return lockResponse(refreshed, timeoutSeconds)
        }
      }
    }
    return plain(412, 'Lock token does not match this resource')
  }

  const lock = await createLock(env, {
    path: entry.path,
    depth,
    timeoutSeconds,
    owner: extractLockOwner(body),
  })
  return lockResponse(lock, timeoutSeconds)
}

async function handleUnlock(c: AppContext, env: Env, target: DecodedPath): Promise<Response> {
  const raw = c.req.header('lock-token')
  if (raw === undefined || raw.trim() === '') {
    return plain(400, 'Lock-Token header is required')
  }

  let token = raw.trim()
  if (token.startsWith('<') && token.endsWith('>')) {
    token = token.slice(1, -1).trim()
  }
  if (token === '') {
    return plain(400, 'Lock-Token header is required')
  }

  const lock = await findLock(env, token)
  if (lock === null || lockPathKey(lock.path) !== lockPathKey(target.path)) {
    return plain(409, 'Lock token does not match this resource')
  }
  if (!(await removeLock(env, token))) {
    return plain(409, 'Lock token does not match this resource')
  }

  return plain(204)
}

/**
 * Handles one authenticated WebDAV request. The caller has already filtered
 * `/api` and `/assets` paths.
 */
export async function handleWebDav(c: AppContext, env: Env): Promise<Response> {
  if (!(await isAuthorized(c.req.raw, env))) {
    return unauthorized()
  }

  const segments = decodePathSegments(new URL(c.req.url).pathname)
  if (segments === null) {
    return plain(400, 'Invalid path')
  }
  const decoded = toDecodedPath(segments)

  switch (c.req.method.toUpperCase()) {
    case 'OPTIONS':
      return handleOptions()
    case 'PROPFIND':
      return handlePropfind(c, env, decoded)
    case 'PROPPATCH':
      return handleProppatch(c, env, decoded)
    case 'MKCOL':
      return handleMkcol(c, env, decoded)
    case 'PUT':
      return handlePut(c, env, decoded)
    case 'DELETE':
      return handleDelete(c, env, decoded)
    case 'MOVE':
      return handleMove(c, env, decoded)
    case 'COPY':
      return handleCopy(c, env, decoded)
    case 'LOCK':
      return handleLock(c, env, decoded)
    case 'UNLOCK':
      return handleUnlock(c, env, decoded)
    default:
      return new Response(null, {
        status: 501,
        headers: { Allow: DAV_ALLOW },
      })
  }
}

