import { Hono } from 'hono'
import type { Context } from 'hono'
import { defaultSiteSettings } from '../shared/site-config'
import type { Env } from './env'
import {
  clearSessionCookie,
  issueFileToken,
  issueSession,
  readSession,
  requireAdmin,
  verifyCredentials,
} from './auth'
import {
  createFolder,
  createTextFile,
  deleteEntries,
  deleteEntry,
  moveEntries,
  moveEntry,
  readTextContent,
  renameEntry,
  resolvePath,
  setFolderPublic,
  writeTextContent,
} from './files/crud'
import {
  canRead,
  getEntry,
  getStats,
  listDirectory,
  listPublicRoots,
  searchEntries,
} from './files/listing'
import { decodePathSegments, encodePathForUrl } from './files/paths'
import { handleRawRequest } from './files/raw'
import { ApiError, handleError } from './http/errors'
import { isSameOrigin, withSecurityHeaders } from './http/security'
import {
  clientIp,
  getDownloadStats,
  getInsightSummary,
  listLoginRecords,
  listShares,
  mapShareRow,
  recordLogin,
  recordShare,
  revokeShare,
} from './insights'
import {
  createReadmeNote,
  deleteReadmeNote,
  getReadmeNote,
  listReadmeNotes,
  resolveReadmeNotes,
  updateReadmeNote,
} from './readmes'
import type { DownloadRange, ShareItem } from '../shared/types'
import {
  UPLOAD_PART_SIZE_MIB,
  getSiteSettings,
  getUploadMode,
  resetSiteSettings,
  saveSiteSettings,
} from './settings'
import {
  abortUpload,
  completeUpload,
  createUploadSession,
  getPartUrl,
  listActiveUploads,
} from './uploads/sessions'
import { workerUploadBody, workerUploadPart } from './uploads/worker-mode'
import { handleWebDav } from './webdav'

const app = new Hono<{ Bindings: Env }>()

/** Delay applied to failed logins to slow down password guessing. */
const LOGIN_FAILURE_DELAY_MS = 500

type AppContext = Context<{ Bindings: Env }>

/**
 * Guards a mutating route: the caller must be an admin and, when the browser
 * sends an `Origin` header, it must match the request origin.
 */
async function requireAdminMutation(c: AppContext): Promise<void> {
  await requireAdmin(c.req.raw, c.env)
  if (!isSameOrigin(c.req.raw)) {
    throw new ApiError('FORBIDDEN', 403, '跨站请求被拒绝')
  }
}

/**
 * True for a browser CORS preflight: an `OPTIONS` request carrying both
 * `Origin` and `Access-Control-Request-Method`. Plain WebDAV `OPTIONS`
 * requests do not carry those headers and must keep their auth + DAV semantics.
 */
function isCorsPreflight(request: Request): boolean {
  return (
    request.method.toUpperCase() === 'OPTIONS' &&
    request.headers.get('Origin') !== null &&
    request.headers.get('Access-Control-Request-Method') !== null
  )
}

/** Answers a browser preflight before WebDAV Basic authentication runs. */
function corsPreflightResponse(request: Request): Response {
  const requestedHeaders = request.headers.get('Access-Control-Request-Headers')
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': requestedHeaders ?? 'Range, If-None-Match',
      'Access-Control-Max-Age': '86400',
    },
  })
}

/** Parses a JSON body, returning `null` when it is missing or malformed. */
async function readJsonBody(c: AppContext): Promise<unknown> {
  try {
    return await c.req.json()
  } catch {
    return null
  }
}

/**
 * Parses an optional JSON body. An empty body yields `undefined`, while a
 * non-empty body that is not valid JSON is an `INVALID_BODY` error. Used by
 * endpoints whose payload is optional (such as multipart completion).
 */
async function readOptionalJsonBody(c: AppContext): Promise<unknown | undefined> {
  let text: string
  try {
    text = await c.req.text()
  } catch {
    throw invalidBody()
  }
  if (text.trim() === '') {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    throw invalidBody()
  }
}

/** True for a plain JSON object (not `null` and not an array). */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 请求是否走 HTTPS。
 *
 * 用来决定会话 Cookie 要不要带 `Secure`：生产环境挂在 Cloudflare 后面总是
 * https；本地或局域网用 http://IP 访问时，浏览器会把带 Secure 的 Cookie 丢掉，
 * 表现为登录成功却立刻掉线。
 */
function isHttpsRequest(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

function invalidBody(): ApiError {
  return new ApiError('INVALID_BODY', 400, '请求体格式不正确')
}

/**
 * Parses an optional integer query parameter. Values that are not numbers stay
 * `NaN` so the listing validators reject them as `INVALID_QUERY`.
 */
function parseQueryInteger(value: string | undefined): number | undefined {
  return value === undefined ? undefined : Number(value)
}

/**
 * 解析可选的数字查询参数（总览页的时间范围用）。
 * 空串按“未提供”处理；不是有限数字时抛 `INVALID_QUERY`，让前端能显示
 * 一条明确错误，而不是悄悄变成 0 号时间戳。
 */
function parseQueryNumber(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    throw new ApiError('INVALID_QUERY', 400, `${name} 必须是数字`)
  }
  return parsed
}

/** 解析条数限制，默认 10、上限 100。 */
function parseQueryLimit(value: string | undefined, fallback = 10): number {
  const parsed = parseQueryNumber(value, 'limit')
  if (parsed === undefined) {
    return fallback
  }
  return Math.min(100, Math.max(1, Math.trunc(parsed)))
}

/** 解析时区偏移（分钟，东为正），缺省按 UTC。 */
function parseTimezoneOffset(value: string | undefined): number {
  return parseQueryNumber(value, 'tzOffset') ?? 0
}

/** 解析下载统计的时间范围，缺省 `7d`。 */
function parseDownloadRange(value: string | undefined): DownloadRange {
  if (value === 'today' || value === '7d' || value === '30d' || value === 'all' || value === 'custom') {
    return value
  }
  if (value === undefined || value === '') {
    return '7d'
  }
  throw new ApiError('INVALID_QUERY', 400, 'range 只能是 today、7d、30d、all 或 custom')
}

/** 拼出分享链接用的站点来源，去掉结尾斜杠。 */
function publicOrigin(c: AppContext): string {
  return (c.env.CFILES_PUBLIC_ORIGIN ?? new URL(c.req.url).origin).replace(/\/$/, '')
}

/**
 * 生成分享链接并落库。临时 token 只对单个文件有效；公开链接要求目标本身
 * 或者它的某个上级目录已经公开，否则访客拿到了也读不到。
 */
async function createShare(
  c: AppContext,
  path: string,
  kind: 'token' | 'public',
): Promise<{
  share: ShareItem
  url: string
  token: string | null
  expiresAt: number | null
}> {
  const entry = await resolvePath(c.env, path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }

  const origin = publicOrigin(c)
  let url: string
  let token: string | null = null
  let expiresAt: number | null = null

  if (kind === 'token') {
    if (entry.kind !== 'file') {
      throw new ApiError('NOT_A_FILE', 400, '只能为文件生成临时分享链接')
    }
    const settings = await getSiteSettings(c.env)
    token = await issueFileToken(c.env, entry.path, settings.tokenTtlHours)
    expiresAt = Date.now() + settings.tokenTtlHours * 3600_000
    url = `${origin}${encodePathForUrl(entry.path)}?token=${encodeURIComponent(token)}`
  } else {
    if (!(await canRead(c.env, entry, false))) {
      throw new ApiError('NOT_PUBLIC', 400, '该路径未公开，无法生成公开链接')
    }
    url = `${origin}${encodePathForUrl(entry.path)}`
  }

  const row = await recordShare(c.env, {
    path: entry.path,
    name: entry.name,
    kind,
    expiresAt,
  })

  return { share: { ...mapShareRow(row), url }, url, token, expiresAt }
}

/**
 * Routes report failures through `ApiError`; this keeps the shared JSON error
 * envelope for everything under `/api`.
 */
app.onError((error, c) => handleError(c, error))

app.get('/api/health', (c) => c.json({ ok: true }))

app.post('/api/auth/login', async (c) => {
  if (!isSameOrigin(c.req.raw)) {
    throw new ApiError('FORBIDDEN', 403, '跨站请求被拒绝')
  }

  let body: unknown = null
  try {
    body = await c.req.json()
  } catch {
    body = null
  }

  const username =
    typeof body === 'object' && body !== null && 'username' in body
      ? (body as { username?: unknown }).username
      : undefined
  const password =
    typeof body === 'object' && body !== null && 'password' in body
      ? (body as { password?: unknown }).password
      : undefined

  // Every login failure (missing field, wrong account or password) returns the
  // same 401 after the same delay, so responses do not reveal which check failed.
  // Failing closed here means an unconfigured (empty/missing) admin credential
  // can never be entered.
  const valid =
    typeof username === 'string' &&
    username !== '' &&
    typeof password === 'string' &&
    password !== '' &&
    (await verifyCredentials(username, password, c.env))

  // 登录审计只记录 IP、设备与用户名，不记录密码；写入失败不影响登录本身。
  const audit = {
    ip: clientIp(c),
    userAgent: c.req.header('user-agent') ?? null,
    username: typeof username === 'string' ? username : '',
  }

  if (!valid) {
    await recordLogin(c.env, { ...audit, success: false })
    await new Promise((resolve) => setTimeout(resolve, LOGIN_FAILURE_DELAY_MS))
    throw new ApiError('UNAUTHORIZED', 401, '账号或密码错误')
  }

  // A missing session secret must not produce an unsigned cookie; fail with the
  // same generic 500 the global error handler uses and send no Set-Cookie.
  let setCookie: string
  try {
    // 生产环境（https）依然带 Secure；局域网用 http://IP 调试时浏览器会丢弃
    // 带 Secure 的 Cookie，所以按请求协议决定。
    setCookie = await issueSession(c.env, Date.now(), isHttpsRequest(c.req.url))
  } catch {
    throw new ApiError('INTERNAL_ERROR', 500, '服务器内部错误')
  }
  await recordLogin(c.env, { ...audit, success: true })
  c.header('Set-Cookie', setCookie)
  return c.json({ ok: true })
})

app.post('/api/auth/logout', (c) => {
  if (!isSameOrigin(c.req.raw)) {
    throw new ApiError('FORBIDDEN', 403, '跨站请求被拒绝')
  }

  c.header('Set-Cookie', clearSessionCookie(isHttpsRequest(c.req.url)))
  return c.json({ ok: true })
})

app.get('/api/auth/session', async (c) => {
  const authenticated = await readSession(c.req.raw, c.env)
  return c.json({ authenticated, isAdmin: authenticated })
})

/**
 * Public runtime configuration: the merged site settings, how uploads should
 * be performed, the advertised part size and build metadata. Secret values and
 * R2 keys are never included.
 */
app.get('/api/config', async (c) => {
  const settings = await getSiteSettings(c.env)
  return c.json({
    settings,
    uploadMode: getUploadMode(c.env),
    partSizeMiB: UPLOAD_PART_SIZE_MIB,
    build: {
      commit: c.env.CFILES_BUILD_COMMIT ?? '',
      time: c.env.CFILES_BUILD_TIME ?? '',
    },
  })
})

/** Admin: read the merged settings together with the compiled-in defaults. */
app.get('/api/settings', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  const settings = await getSiteSettings(c.env)
  return c.json({ settings, defaults: defaultSiteSettings })
})

/** Admin: validate and persist a settings patch, then return the merged result. */
app.put('/api/settings', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  if (!isSameOrigin(c.req.raw)) {
    throw new ApiError('FORBIDDEN', 403, '跨站请求被拒绝')
  }

  let patch: unknown
  try {
    patch = await c.req.json()
  } catch {
    throw new ApiError('INVALID_SETTINGS', 400, '设置内容不是合法的 JSON')
  }

  const settings = await saveSiteSettings(c.env, patch)
  return c.json({ settings })
})

/** Admin: delete the overrides and fall back to the compiled-in defaults. */
app.post('/api/settings/reset', async (c) => {
  await requireAdminMutation(c)
  const settings = await resetSiteSettings(c.env)
  return c.json({ settings })
})

/** Admin: create a folder. */
app.post('/api/folder', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (!isJsonObject(body) || typeof body.parentPath !== 'string' || typeof body.name !== 'string') {
    throw invalidBody()
  }
  const entry = await createFolder(c.env, body.parentPath, body.name)
  return c.json({ entry }, 201)
})

/** Admin: create a UTF-8 text file. */
app.post('/api/text-file', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (
    !isJsonObject(body) ||
    typeof body.parentPath !== 'string' ||
    typeof body.name !== 'string' ||
    typeof body.content !== 'string'
  ) {
    throw invalidBody()
  }
  const entry = await createTextFile(c.env, body.parentPath, body.name, body.content)
  return c.json({ entry }, 201)
})

/**
 * Admin: apply rename, then move, then folder-public changes. When several
 * fields are present the resulting path is threaded through each step.
 */
app.patch('/api/file', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (!isJsonObject(body) || typeof body.path !== 'string') {
    throw invalidBody()
  }

  const hasName = body.name !== undefined
  const hasParentPath = body.parentPath !== undefined
  const hasIsPublic = body.isPublic !== undefined
  if (hasName && typeof body.name !== 'string') {
    throw invalidBody()
  }
  if (hasParentPath && typeof body.parentPath !== 'string') {
    throw invalidBody()
  }
  if (hasIsPublic && typeof body.isPublic !== 'boolean') {
    throw invalidBody()
  }

  let entry = await resolvePath(c.env, body.path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }
  let currentPath = entry.path

  if (hasName) {
    entry = await renameEntry(c.env, currentPath, body.name as string)
    currentPath = entry.path
  }
  if (hasParentPath) {
    entry = await moveEntry(c.env, currentPath, body.parentPath as string)
    currentPath = entry.path
  }
  if (hasIsPublic) {
    entry = await setFolderPublic(c.env, currentPath, body.isPublic as boolean)
  }

  return c.json({ entry })
})

/** Admin: recursively delete an entry and its R2 objects. */
app.delete('/api/file', async (c) => {
  await requireAdminMutation(c)
  const path = c.req.query('path')
  if (path === undefined) {
    throw invalidBody()
  }
  await deleteEntry(c.env, path)
  return c.body(null, 204)
})

/** 一次批量操作最多处理的条目数；页面每页上限 500，够用也能限制单请求耗时。 */
const MAX_BATCH_SIZE = 500

/** 校验批量操作的路径数组：非空、不超限、每项都是非空字符串。 */
function parseBatchPaths(body: unknown): string[] | null {
  if (!isJsonObject(body) || !Array.isArray(body.paths)) {
    return null
  }
  const paths = body.paths
  if (paths.length === 0 || paths.length > MAX_BATCH_SIZE) {
    return null
  }
  if (paths.some((path) => typeof path !== 'string' || path === '')) {
    return null
  }
  return paths as string[]
}

/**
 * Admin: 批量删除。请求体是 `{ paths: string[] }`，逐条独立执行，
 * 返回成功列表与逐条失败原因（部分成功不会整体回滚）。
 */
app.post('/api/files/batch-delete', async (c) => {
  await requireAdminMutation(c)
  const paths = parseBatchPaths(await readJsonBody(c))
  if (paths === null) {
    throw invalidBody()
  }
  return c.json(await deleteEntries(c.env, paths))
})

/**
 * Admin: 批量移动。请求体是 `{ paths: string[], parentPath: string }`，
 * 逐条独立执行，返回移动结果与逐条失败原因。
 */
app.post('/api/files/batch-move', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  const paths = parseBatchPaths(body)
  if (paths === null || !isJsonObject(body) || typeof body.parentPath !== 'string') {
    throw invalidBody()
  }
  return c.json(await moveEntries(c.env, paths, body.parentPath))
})

/** Admin: read a text file. */
app.get('/api/content', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  const path = c.req.query('path')
  if (path === undefined) {
    throw invalidBody()
  }
  const content = await readTextContent(c.env, path)
  return c.json(content)
})

/** Admin: overwrite a text file, guarded by the client's `baseUpdatedAt`. */
app.put('/api/content', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (
    !isJsonObject(body) ||
    typeof body.path !== 'string' ||
    typeof body.content !== 'string' ||
    typeof body.baseUpdatedAt !== 'number' ||
    !Number.isFinite(body.baseUpdatedAt)
  ) {
    throw invalidBody()
  }
  const entry = await writeTextContent(c.env, body.path, body.content, body.baseUpdatedAt)
  return c.json({ entry })
})

/** Public or admin: list a directory with breadcrumbs, README and paging. */
app.get('/api/list', async (c) => {
  const path = c.req.query('path')
  if (path === undefined) {
    throw new ApiError('INVALID_QUERY', 400, '缺少 path 参数')
  }
  const isAdmin = await readSession(c.req.raw, c.env)
  const result = await listDirectory(c.env, path, {
    page: parseQueryInteger(c.req.query('page')),
    pageSize: parseQueryInteger(c.req.query('pageSize')),
    sort: c.req.query('sort'),
    order: c.req.query('order'),
    isAdmin,
  })
  return c.json(result)
})

/** Public: the entry points shown on a guest's home page. */
app.get('/api/public-roots', async (c) => {
  return c.json({ items: await listPublicRoots(c.env) })
})

/** Public or admin: search names, filtered to readable entries for guests. */
app.get('/api/search', async (c) => {
  const q = c.req.query('q')
  if (q === undefined) {
    throw new ApiError('INVALID_QUERY', 400, '缺少 q 参数')
  }
  const isAdmin = await readSession(c.req.raw, c.env)
  const result = await searchEntries(c.env, q, {
    page: parseQueryInteger(c.req.query('page')),
    pageSize: parseQueryInteger(c.req.query('pageSize')),
    isAdmin,
  })
  return c.json(result)
})

/** Admin: dashboard counters, MIME buckets and the ten newest files. */
app.get('/api/stats', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  return c.json(await getStats(c.env))
})

/** Public or admin: metadata for one entry; unreadable guest paths are 404. */
app.get('/api/file', async (c) => {
  const path = c.req.query('path')
  if (path === undefined) {
    throw new ApiError('INVALID_QUERY', 400, '缺少 path 参数')
  }
  const isAdmin = await readSession(c.req.raw, c.env)
  const entry = await getEntry(c.env, path, isAdmin)
  return c.json({ entry })
})

/* -------------------------------------------------------------------------- */
/* 目录说明（README）                                                          */
/* -------------------------------------------------------------------------- */

/** Admin: 所有目录说明（列表用，正文只给摘要）。 */
app.get('/api/readme-notes', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  return c.json({ items: await listReadmeNotes(c.env) })
})

/** Admin: 单条目录说明的完整内容（编辑回显）。 */
app.get('/api/readme-notes/:id', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  return c.json({ note: await getReadmeNote(c.env, c.req.param('id')) })
})

/** Admin: 新建一条目录说明。同一目录的同一位置只能有一条。 */
app.post('/api/readme-notes', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (!isJsonObject(body)) {
    throw invalidBody()
  }
  const note = await createReadmeNote(c.env, {
    path: body.path,
    content: body.content,
    position: body.position,
    recursive: body.recursive,
  })
  return c.json({ note }, 201)
})

/** Admin: 修改内容、目标目录、位置或“子目录也显示”。 */
app.put('/api/readme-notes/:id', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (!isJsonObject(body)) {
    throw invalidBody()
  }
  const note = await updateReadmeNote(c.env, c.req.param('id'), {
    path: body.path,
    content: body.content,
    position: body.position,
    recursive: body.recursive,
  })
  return c.json({ note })
})

/** Admin: 删除一条目录说明。 */
app.delete('/api/readme-notes/:id', async (c) => {
  await requireAdminMutation(c)
  await deleteReadmeNote(c.env, c.req.param('id'))
  return c.body(null, 204)
})

/**
 * Public or admin: 某个目录实际生效的说明，每个位置（顶部/底部/弹窗）最多一条。
 *
 * 目录自己某位置没有说明时，会返回该位置最近的、开启了“子目录也显示”的祖先
 * 说明；全局开关关闭或目录不可读时返回空数组。
 */
app.get('/api/readme-note', async (c) => {
  const path = c.req.query('path')
  if (path === undefined) {
    throw new ApiError('INVALID_QUERY', 400, '缺少 path 参数')
  }
  const isAdmin = await readSession(c.req.raw, c.env)
  return c.json({ notes: await resolveReadmeNotes(c.env, path, isAdmin) })
})

/**
 * Admin: issue a time-limited direct-link token for exactly one file. The
 * returned URL embeds the token as a query parameter; tokens never authorize
 * folders, listings, search or edits.
 */
app.post('/api/token', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (!isJsonObject(body) || typeof body.path !== 'string') {
    throw invalidBody()
  }

  const entry = await resolvePath(c.env, body.path)
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
  }
  if (entry.kind !== 'file') {
    throw new ApiError('NOT_A_FILE', 400, '只能为文件生成下载链接')
  }

  const settings = await getSiteSettings(c.env)
  const token = await issueFileToken(c.env, entry.path, settings.tokenTtlHours)
  const origin = (c.env.CFILES_PUBLIC_ORIGIN ?? new URL(c.req.url).origin).replace(/\/$/, '')
  const url = `${origin}${encodePathForUrl(entry.path)}?token=${encodeURIComponent(token)}`
  const expiresAt = Date.now() + settings.tokenTtlHours * 3600_000

  // 生成链接即算一次分享，总览页的分享计数才不会永远停在 0。
  await recordShare(c.env, {
    path: entry.path,
    name: entry.name,
    kind: 'token',
    expiresAt,
  })

  return c.json({ url, token, expiresAt })
})

/* -------------------------------------------------------------------------- */
/* 运营数据：分享 / 登录 / 下载（总览页）                                      */
/* -------------------------------------------------------------------------- */

/** Admin: 总览页顶部五张卡片的聚合值。 */
app.get('/api/insights/summary', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  return c.json(
    await getInsightSummary(c.env, {
      timezoneOffsetMinutes: parseTimezoneOffset(c.req.query('tzOffset')),
    }),
  )
})

/** Admin: 最近登录记录，默认 10 条。 */
app.get('/api/insights/logins', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  const limit = parseQueryLimit(c.req.query('limit'), 10)
  return c.json({ items: await listLoginRecords(c.env, limit) })
})

/** Admin: 下载统计与 Top 10 排行。 */
app.get('/api/insights/downloads', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  const range = parseDownloadRange(c.req.query('range'))
  return c.json(
    await getDownloadStats(c.env, {
      range,
      timezoneOffsetMinutes: parseTimezoneOffset(c.req.query('tzOffset')),
      from: parseQueryNumber(c.req.query('from'), 'from'),
      to: parseQueryNumber(c.req.query('to'), 'to'),
      limit: parseQueryLimit(c.req.query('limit'), 10),
    }),
  )
})

/** Admin: 最近分享记录。 */
app.get('/api/shares', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  const limit = parseQueryLimit(c.req.query('limit'), 20)
  const origin = publicOrigin(c)
  const items = await listShares(c.env, limit)
  return c.json({
    items: items.map((item) => ({
      ...item,
      url:
        item.kind === 'public'
          ? `${origin}${encodePathForUrl(item.path)}`
          : null,
    })),
  })
})

/** Admin: 生成分享链接并记入分享表，返回链接与记录。 */
app.post('/api/shares', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (!isJsonObject(body) || typeof body.path !== 'string') {
    throw invalidBody()
  }
  if (body.kind !== 'token' && body.kind !== 'public') {
    throw invalidBody()
  }

  const result = await createShare(c, body.path, body.kind)
  return c.json(result, 201)
})

/** Admin: 撤销一条分享。 */
app.post('/api/shares/:id/revoke', async (c) => {
  await requireAdminMutation(c)
  const revoked = await revokeShare(c.env, c.req.param('id'))
  if (!revoked) {
    throw new ApiError('NOT_FOUND', 404, '分享记录不存在')
  }
  return c.json({ ok: true })
})

/* -------------------------------------------------------------------------- */
/* Upload sessions                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Admin: start an upload session. The response tells the client whether the
 * file is a single PUT or a multipart upload and whether bytes go directly to
 * R2 (presigned) or through the Worker.
 */
app.post('/api/uploads', async (c) => {
  await requireAdminMutation(c)
  const body = await readJsonBody(c)
  if (
    !isJsonObject(body) ||
    typeof body.parentPath !== 'string' ||
    typeof body.name !== 'string' ||
    typeof body.size !== 'number'
  ) {
    throw invalidBody()
  }

  const contentType = body.contentType
  if (contentType !== undefined && typeof contentType !== 'string') {
    throw invalidBody()
  }
  const fingerprint = body.fingerprint
  if (fingerprint !== undefined && typeof fingerprint !== 'string') {
    throw invalidBody()
  }

  const result = await createUploadSession(c.env, {
    parentPath: body.parentPath,
    name: body.name,
    size: body.size,
    contentType,
    fingerprint,
  })
  return c.json(result, 201)
})

/** Admin: list resumable upload sessions under a folder. */
app.get('/api/uploads', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  const parentPath = c.req.query('parentPath')
  if (parentPath === undefined) {
    throw invalidBody()
  }
  return c.json({ items: await listActiveUploads(c.env, parentPath) })
})

/** Admin: sign a PUT URL for one multipart part (presigned transport only). */
app.get('/api/uploads/:id/part-url', async (c) => {
  await requireAdmin(c.req.raw, c.env)
  const raw = c.req.query('partNumber')
  const partNumber = raw === undefined || raw.trim() === '' ? Number.NaN : Number(raw)
  if (!Number.isInteger(partNumber)) {
    throw new ApiError('INVALID_PART', 400, '分片编号不正确')
  }
  const url = await getPartUrl(c.env, c.req.param('id'), partNumber)
  return c.json({ url })
})

/** Admin: finalize an upload and create the file entry. */
app.post('/api/uploads/:id/complete', async (c) => {
  await requireAdminMutation(c)
  const body = await readOptionalJsonBody(c)

  let parts: { partNumber: number; etag: string }[] | undefined
  if (body !== undefined) {
    if (!isJsonObject(body)) {
      throw invalidBody()
    }
    if (body.parts !== undefined) {
      if (!Array.isArray(body.parts)) {
        throw invalidBody()
      }
      parts = body.parts.map((part) => {
        if (
          !isJsonObject(part) ||
          typeof part.partNumber !== 'number' ||
          !Number.isInteger(part.partNumber) ||
          typeof part.etag !== 'string'
        ) {
          throw invalidBody()
        }
        return { partNumber: part.partNumber, etag: part.etag }
      })
    }
  }

  const entry = await completeUpload(c.env, c.req.param('id'), parts)
  return c.json({ entry })
})

/** Admin: cancel a pending upload and free its storage. */
app.post('/api/uploads/:id/abort', async (c) => {
  await requireAdminMutation(c)
  await abortUpload(c.env, c.req.param('id'))
  return c.body(null, 204)
})

/** Admin (Worker transport): stream a single-file upload body into R2. */
app.put('/api/dev/uploads/:id/body', async (c) => {
  await requireAdminMutation(c)
  await workerUploadBody(c.env, c.req.param('id'), c.req.raw.body)
  return c.body(null, 204)
})

/** Admin (Worker transport): stream one multipart part into R2. */
app.put('/api/dev/uploads/:id/parts/:n', async (c) => {
  await requireAdminMutation(c)
  const raw = c.req.param('n')
  const partNumber = raw.trim() === '' ? Number.NaN : Number(raw)
  if (!Number.isInteger(partNumber)) {
    throw new ApiError('INVALID_PART', 400, '分片编号不正确')
  }
  const etag = await workerUploadPart(c.env, c.req.param('id'), partNumber, c.req.raw.body)
  return c.json({ partNumber, etag })
})

/**
 * WebDAV methods. Registered before the raw GET/HEAD catch-all so mounting the
 * drive never shadows the JSON API or the static assets. Everything else is
 * delegated to `handleWebDav`, which enforces Basic Auth for every method.
 */
app.on(
  ['OPTIONS', 'PROPFIND', 'PROPPATCH', 'MKCOL', 'PUT', 'DELETE', 'MOVE', 'COPY', 'LOCK', 'UNLOCK'],
  '/*',
  async (c) => {
    const pathname = new URL(c.req.url).pathname

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return c.json({ error: 'Not Found' }, 404)
    }
    if (pathname === '/assets' || pathname.startsWith('/assets/')) {
      return new Response(null, { status: 404 })
    }

    if (isCorsPreflight(c.req.raw)) {
      return corsPreflightResponse(c.req.raw)
    }

    return handleWebDav(c, c.env)
  },
)

/**
 * Natural-path direct links (`/目录/文件`) and folder redirects. Registered
 * after every `/api/*` GET route so it can never shadow the JSON API. Reserved
 * asset paths and API paths fall through to `notFound` (ASSETS + JSON 404).
 */
app.on(['GET', 'HEAD'], '/*', async (c) => {
  const pathname = new URL(c.req.url).pathname

  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/favicon.ico' ||
    pathname === '/assets' ||
    pathname.startsWith('/assets/')
  ) {
    return c.notFound()
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return c.notFound()
  }

  // Decoding is shared with WebDAV: separators, empty segments (other than a
  // single trailing slash) and `.`/`..` never survive into a lookup.
  const segments = decodePathSegments(pathname)
  if (segments === null || segments.length === 0) {
    return c.notFound()
  }

  return handleRawRequest(c, c.env, `/${segments.join('/')}`)
})

// Every unmatched request falls through to here. API paths get a JSON 404 so
// clients never receive the SPA HTML, while everything else is served by the
// Static Assets binding with the HTML hardening headers. Because this is a
// notFound handler (not a catch-all route), routes registered by later modules
// always take precedence.
app.notFound(async (c) => {
  const path = c.req.path
  if (path === '/api' || path.startsWith('/api/')) {
    return c.json({ error: 'Not Found' }, 404)
  }
  const response = await c.env.ASSETS.fetch(c.req.raw)
  return withSecurityHeaders(response, c.env)
})

export default app
