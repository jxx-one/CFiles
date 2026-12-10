import type { Context } from 'hono'
import { requireAdmin, verifyFileToken } from '../auth'
import type { Env } from '../env'
import { clientIp, recordDownload } from '../insights'
import { getSiteSettings } from '../settings'
import { resolvePath, type EntryRecord } from './crud'
import { canRead } from './listing'
import { encodePathForUrl } from './paths'

/**
 * Direct-link serving for natural paths (`/<目录>/<文件>`).
 *
 * Files are streamed from R2 (never buffered), ranges are delegated to R2's
 * range read, and active content (HTML/SVG/XML/JS) is always forced to
 * download so an uploaded page can never run on the site's origin.
 */

/** Request context shape used by the direct-link handler. */
type AppContext = Context<{ Bindings: Env }>

/** Extensions whose content is executed or interpreted by browsers. */
const ACTIVE_EXTENSIONS: ReadonlySet<string> = new Set([
  'html',
  'htm',
  'xhtml',
  'xht',
  'svg',
  'xml',
  'xsl',
  'xslt',
  'js',
  'mjs',
  'cjs',
])

/** MIME bases that are active regardless of the file extension. */
const ACTIVE_MIME_BASES: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/xml',
  'text/xml',
  'application/javascript',
  'text/javascript',
  'application/ecmascript',
  'text/ecmascript',
])

/** Content-Type used when the DB has no stored MIME type. */
const DEFAULT_CONTENT_TYPE = 'application/octet-stream'

/* -------------------------------------------------------------------------- */
/* Public helpers                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Parses a single HTTP byte range.
 *
 * Returns `null` when no range was requested, `'invalid'` when the header must
 * be answered with 416 (bad unit, multiple ranges, malformed numbers, a zero
 * suffix, any range on an empty file or a start at/past the size), and the
 * inclusive `{ start, end }` pair otherwise. Ends are clamped to the last byte.
 */
export function parseRange(
  header: string | null,
  size: number,
): { start: number; end: number } | 'invalid' | null {
  if (header === null) {
    return null
  }
  const trimmed = header.trim()
  if (trimmed === '') {
    return null
  }
  if (!/^bytes=/i.test(trimmed)) {
    return 'invalid'
  }

  const spec = trimmed.slice('bytes='.length).trim()
  // Multiple ranges are not supported and an empty spec names no range.
  if (spec === '' || spec.includes(',')) {
    return 'invalid'
  }

  const match = /^(\d*)-(\d*)$/.exec(spec)
  if (match === null) {
    return 'invalid'
  }
  const startText = match[1] ?? ''
  const endText = match[2] ?? ''
  if (startText === '' && endText === '') {
    return 'invalid'
  }

  // No range can be satisfied on an empty representation.
  if (size === 0) {
    return 'invalid'
  }

  if (startText === '') {
    // `-suffix`: the last N bytes; a suffix of 0 is unsatisfiable.
    const suffixLength = Number(endText)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return 'invalid'
    }
    return { start: Math.max(0, size - suffixLength), end: size - 1 }
  }

  const start = Number(startText)
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) {
    return 'invalid'
  }

  if (endText === '') {
    return { start, end: size - 1 }
  }

  const end = Number(endText)
  if (!Number.isSafeInteger(end) || end < start) {
    return 'invalid'
  }
  return { start, end: Math.min(end, size - 1) }
}

/** Returns the lowercase extension after the final dot, or `''`. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot === -1 || dot === name.length - 1) {
    return ''
  }
  return name.slice(dot + 1).toLowerCase()
}

/**
 * Whether a file must be downloaded instead of rendered inline. True for
 * script-capable extensions or MIME types; the MIME check also catches a
 * passive extension (such as `.txt`) whose stored type is `text/html`.
 */
export function isActiveContent(name: string, contentType: string | null): boolean {
  if (ACTIVE_EXTENSIONS.has(extensionOf(name))) {
    return true
  }
  if (contentType !== null) {
    const base = (contentType.split(';', 1)[0] ?? '').trim().toLowerCase()
    if (ACTIVE_MIME_BASES.has(base)) {
      return true
    }
  }
  return false
}

/** Percent-encodes the RFC 5987 characters that `encodeURIComponent` leaves as-is. */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (character) => {
    return `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  })
}

/**
 * Builds a `Content-Disposition` value with both an ASCII fallback
 * (`filename="..."`) and an RFC 5987 UTF-8 name (`filename*=UTF-8''...`), so
 * Chinese names survive in every browser.
 */
export function makeContentDisposition(name: string, download: boolean): string {
  const type = download ? 'attachment' : 'inline'
  // Non-ASCII and non-printable characters, plus quotes and backslashes, are
  // unsafe inside the quoted ASCII fallback.
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(name)}`
}

/* -------------------------------------------------------------------------- */
/* Response helpers                                                           */
/* -------------------------------------------------------------------------- */

/** The one 404 shape used for missing, private and unauthorized paths. */
function notFoundResponse(): Response {
  return new Response('Not Found', { status: 404 })
}

/** Quotes a stored (unquoted) DB etag; leaves an already-quoted value alone. */
function quoteEtag(etag: string): string {
  return etag.startsWith('"') || etag.startsWith('W/"') ? etag : `"${etag}"`
}

/** Removes the `W/` prefix and surrounding quotes from an entity-tag token. */
function stripEtag(value: string): string {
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
 * Compares an `If-None-Match` header with the selected representation's etag.
 * The header may list several values, each optionally weak (`W/`) and/or
 * quoted, and `*` matches any existing representation.
 */
function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (header === null || header.trim() === '') {
    return false
  }
  const target = stripEtag(etag)
  return header.split(',').some((part) => {
    const candidate = part.trim()
    if (candidate === '') {
      return false
    }
    if (candidate === '*') {
      return true
    }
    return stripEtag(candidate) === target
  })
}

interface FileHeadersInput {
  contentType: string
  etag: string
  lastModified: number
  contentDisposition: string
  /** Omitted for 304/416 responses, whose bodies are empty. */
  contentLength?: number
  contentRange?: string
  /** 第三方在线预览开启时，允许跨源直接读取文件内容。 */
  allowCors?: boolean
}

/** Builds the shared metadata headers for every file response. */
function fileHeaders(input: FileHeadersInput): Headers {
  const headers = new Headers()
  headers.set('Content-Type', input.contentType)
  if (input.contentLength !== undefined) {
    headers.set('Content-Length', String(input.contentLength))
  }
  if (input.contentRange !== undefined) {
    headers.set('Content-Range', input.contentRange)
  }
  headers.set('Accept-Ranges', 'bytes')
  headers.set('ETag', input.etag)
  headers.set('Last-Modified', new Date(input.lastModified).toUTCString())
  headers.set('Content-Disposition', input.contentDisposition)
  headers.set('Cache-Control', 'private, no-cache')
  headers.set('X-Content-Type-Options', 'nosniff')
  if (input.allowCors === true) {
    headers.set('Access-Control-Allow-Origin', '*')
  }
  return headers
}

/* -------------------------------------------------------------------------- */
/* Permission                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Read permission: an admin session/Basic credentials, a public subtree, or a
 * valid token for this exact file. Tokens never authorize folders.
 */
async function isReadable(c: AppContext, env: Env, entry: EntryRecord): Promise<boolean> {
  try {
    await requireAdmin(c.req.raw, env)
    return true
  } catch {
    // Not an admin; fall through to guest checks.
  }

  if (await canRead(env, entry, false)) {
    return true
  }

  if (entry.kind !== 'file') {
    return false
  }
  const token = c.req.query('token')
  if (token === undefined || token === '') {
    return false
  }
  return verifyFileToken(env, entry.path, token)
}

/* -------------------------------------------------------------------------- */
/* Serving                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 下载渠道：WebDAV（Basic 认证）、token 直链，或普通网页下载。
 * 用于总览页的下载统计，不影响任何授权判断。
 */
function downloadSource(c: AppContext): 'web' | 'webdav' | 'token' {
  // Hono 的 `header()` 在没有该头时返回 `undefined`（不是 `null`），按 null 判断
  // 会把所有下载都算成 WebDAV。
  const authorization = c.req.header('authorization')
  if (authorization !== undefined && authorization.trim() !== '') {
    return 'webdav'
  }
  const token = c.req.query('token')
  if (token !== undefined && token !== '') {
    return 'token'
  }
  return 'web'
}

/**
 * 是否把这次请求计入下载统计。
 *
 * WebDAV 客户端永远不会带 `?download=1`，但它们拉取文件就是货真价实的
 * 下载，所以 Basic 认证的请求一律计入；网页端仍然只在显式下载
 * （`?download=1`）或主动内容被强制下载时才计入，避免图片/PDF 预览把
 * 流量算进去。token 直链常用作图片预览，同样只在强制下载时计入。
 */
function countsAsDownload(c: AppContext, forceDownload: boolean): boolean {
  return forceDownload || downloadSource(c) === 'webdav'
}

/** Serves one file with Range, conditional and HEAD support. */
async function serveFile(
  c: AppContext,
  env: Env,
  entry: EntryRecord,
  allowCors: boolean,
): Promise<Response> {
  if (entry.r2Key === null) {
    return notFoundResponse()
  }

  const isHead = c.req.method.toUpperCase() === 'HEAD'
  const contentType = entry.contentType ?? DEFAULT_CONTENT_TYPE
  const size = entry.size
  const forceDownload =
    c.req.query('download') === '1' || isActiveContent(entry.name, contentType)
  const contentDisposition = makeContentDisposition(entry.name, forceDownload)
  const ifNoneMatch = c.req.header('if-none-match') ?? null

  // HEAD never reads a range, but still reports the full length.
  if (isHead) {
    const object = await env.CFILES_BUCKET.head(entry.r2Key)
    if (object === null) {
      return notFoundResponse()
    }
    const etag = entry.etag !== null ? quoteEtag(entry.etag) : object.httpEtag
    const headers = fileHeaders({
      contentType,
      etag,
      lastModified: entry.updatedAt,
      contentDisposition,
      contentLength: size,
      allowCors,
    })
    const status = matchesIfNoneMatch(ifNoneMatch, etag) ? 304 : 200
    return new Response(null, { status, headers })
  }

  const range = parseRange(c.req.header('range') ?? null, size)

  if (range === 'invalid') {
    // Confirm the stored object still exists so a dangling row stays a 404.
    const object = await env.CFILES_BUCKET.head(entry.r2Key)
    if (object === null) {
      return notFoundResponse()
    }
    const etag = entry.etag !== null ? quoteEtag(entry.etag) : object.httpEtag
    return new Response(null, {
      status: 416,
      headers: fileHeaders({
        contentType,
        etag,
        lastModified: entry.updatedAt,
        contentDisposition,
        contentRange: `bytes */${size}`,
        allowCors,
      }),
    })
  }

  const object =
    range === null
      ? await env.CFILES_BUCKET.get(entry.r2Key)
      : await env.CFILES_BUCKET.get(entry.r2Key, {
          range: { offset: range.start, length: range.end - range.start + 1 },
        })
  if (object === null) {
    return notFoundResponse()
  }

  const etag = entry.etag !== null ? quoteEtag(entry.etag) : object.httpEtag
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return new Response(null, {
      status: 304,
      headers: fileHeaders({
        contentType,
        etag,
        lastModified: entry.updatedAt,
        contentDisposition,
        allowCors,
      }),
    })
  }

  // 只有真正的下载才计入统计：网页端预览（inline）、token 直链的图片预览、
  // HEAD 探测都不算。计入的是本次响应真实写出的字节数，Range 请求只算这
  // 一段，否则一个 41MB 文件被拆成 76 段就会记成 3.1GB。写入失败不影响
  // 本次响应。
  if (countsAsDownload(c, forceDownload)) {
    const transferred = range === null ? size : range.end - range.start + 1
    await recordDownload(env, {
      path: entry.path,
      name: entry.name,
      size: transferred,
      ip: clientIp(c),
      source: downloadSource(c),
    })
  }

  if (range === null) {
    return new Response(object.body, {
      status: 200,
      headers: fileHeaders({
        contentType,
        etag,
        lastModified: entry.updatedAt,
        contentDisposition,
        contentLength: size,
        allowCors,
      }),
    })
  }

  return new Response(object.body, {
    status: 206,
    headers: fileHeaders({
      contentType,
      etag,
      lastModified: entry.updatedAt,
      contentDisposition,
      contentLength: range.end - range.start + 1,
      contentRange: `bytes ${range.start}-${range.end}/${size}`,
      allowCors,
    }),
  })
}

/**
 * Serves a decoded natural path.
 *
 * The caller has already validated and decoded the URL segments. Missing,
 * private and unauthorized paths all return the same plain 404 so guest
 * requests never leak existence.
 */
export async function handleRawRequest(
  c: AppContext,
  env: Env,
  path: string,
): Promise<Response> {
  const entry = await resolvePath(env, path)
  if (entry === null) {
    return notFoundResponse()
  }

  if (!(await isReadable(c, env, entry))) {
    return notFoundResponse()
  }

  if (entry.kind === 'folder') {
    const accept = (c.req.header('accept') ?? '').toLowerCase()
    if (accept.includes('text/html')) {
      return new Response(null, {
        status: 302,
        headers: { Location: `/#/files${encodePathForUrl(path)}` },
      })
    }
    return notFoundResponse()
  }

  const settings = await getSiteSettings(env)
  return serveFile(c, env, entry, settings.externalViewer)
}
