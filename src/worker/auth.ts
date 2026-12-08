import type { Env } from './env'
import { ApiError } from './http/errors'

/** Name of the administrator session cookie. */
export const SESSION_COOKIE_NAME = 'cfiles_session'

/** Session lifetime: seven days, also reflected by the cookie `Max-Age`. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * Runtime guard for secret bindings. `Env` types these as `string`, but a
 * binding that is not configured at deploy time is `undefined` at runtime.
 */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

/** Encodes raw bytes as unpadded base64url. */
function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * Decodes base64 or base64url (with or without padding). Returns `null` for
 * malformed input instead of throwing.
 */
function base64ToBytes(value: string): Uint8Array | null {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

/** Constant-time byte comparison; used for digests and HMAC signatures. */
function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false
  }
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return difference === 0
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value))
  return new Uint8Array(digest)
}

/**
 * Compares a submitted password with the configured one by hashing both and
 * comparing the digests in constant time, so timing does not reveal prefixes.
 *
 * Fails closed: a missing or empty configured password can never match, so an
 * unconfigured deployment cannot be entered with `Basic admin:`.
 */
export async function verifyPassword(
  input: string,
  expected: string | undefined,
): Promise<boolean> {
  if (typeof input !== 'string' || !isNonEmptyString(expected)) {
    return false
  }
  const [inputDigest, expectedDigest] = await Promise.all([sha256(input), sha256(expected)])
  return timingSafeEqual(inputDigest, expectedDigest)
}

/**
 * Compares a submitted username with the configured one by hashing both and
 * comparing the digests in constant time, mirroring {@link verifyPassword}.
 * Fails closed: a missing or empty configured username can never match.
 */
export async function verifyUsername(
  input: string,
  expected: string | undefined,
): Promise<boolean> {
  if (typeof input !== 'string' || !isNonEmptyString(expected)) {
    return false
  }
  const [inputDigest, expectedDigest] = await Promise.all([sha256(input), sha256(expected)])
  return timingSafeEqual(inputDigest, expectedDigest)
}

/**
 * Validates both the administrator username and password. Both must match;
 * either missing/empty configured credential fails closed.
 */
export async function verifyCredentials(
  username: string,
  password: string,
  env: Env,
): Promise<boolean> {
  const [usernameOk, passwordOk] = await Promise.all([
    verifyUsername(username, env.CFILES_ADMIN_USERNAME),
    verifyPassword(password, env.CFILES_ADMIN_PASSWORD),
  ])
  return usernameOk && passwordOk
}

async function hmacSha256(secret: string | undefined, data: string): Promise<Uint8Array> {
  if (!isNonEmptyString(secret)) {
    // Signing with an empty key would let anyone forge sessions/tokens.
    throw new Error('签名密钥未配置')
  }
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data))
  return new Uint8Array(signature)
}

/** Signs a JSON payload into `base64url(payload).base64url(hmac)` form. */
async function signPayload(
  secret: string | undefined,
  payload: Record<string, unknown>,
): Promise<string> {
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)))
  const signature = await hmacSha256(secret, encoded)
  return `${encoded}.${bytesToBase64Url(signature)}`
}

/**
 * Verifies a signed payload. The signature is checked before the payload is
 * parsed, and every failure mode (missing parts, bad base64, bad HMAC, bad
 * JSON) collapses to `null` so callers only see "invalid".
 */
async function verifyPayload(
  secret: string | undefined,
  token: string,
): Promise<Record<string, unknown> | null> {
  // A read path must never throw; an unconfigured secret simply cannot verify.
  if (!isNonEmptyString(secret)) {
    return null
  }

  const separator = token.indexOf('.')
  if (separator <= 0 || separator === token.length - 1) {
    return null
  }

  const encoded = token.slice(0, separator)
  const signature = base64ToBytes(token.slice(separator + 1))
  if (signature === null) {
    return null
  }

  const expected = await hmacSha256(secret, encoded)
  if (!timingSafeEqual(signature, expected)) {
    return null
  }

  const payloadBytes = base64ToBytes(encoded)
  if (payloadBytes === null) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(decoder.decode(payloadBytes))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

/** Reads one cookie value from a raw `Cookie` header. */
function readCookie(header: string | null, name: string): string | null {
  if (header === null) {
    return null
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) {
      continue
    }
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim()
    }
  }
  return null
}

/**
 * 组装会话 Cookie 的各个属性。
 *
 * `Secure` 只在 HTTPS 下加：生产环境跑在 Cloudflare 后面永远是 https，加上更安全；
 * 但在局域网用 `http://192.168.x.x` 访问本地开发服务时，浏览器会认定它是非安全
 * 上下文并**直接丢弃**带 Secure 的 Cookie，表现为登录成功后又被弹回登录页。
 */
function sessionCookieAttributes(secure: boolean, maxAgeSeconds: number): string {
  const parts = ['HttpOnly']
  if (secure) {
    parts.push('Secure')
  }
  parts.push('SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSeconds}`)
  return parts.join('; ')
}

/**
 * Issues a seven-day administrator session and returns the complete
 * `Set-Cookie` value (`cfiles_session=<token>; HttpOnly; Secure; ...`).
 */
export async function issueSession(
  env: Env,
  now: number = Date.now(),
  secure = true,
): Promise<string> {
  const token = await signPayload(env.CFILES_SESSION_SECRET, {
    exp: now + SESSION_TTL_MS,
    v: 1,
  })
  const attributes = sessionCookieAttributes(secure, SESSION_TTL_MS / 1000)
  return `${SESSION_COOKIE_NAME}=${token}; ${attributes}`
}

/** 生成清除会话的 `Set-Cookie`（用于退出登录）。 */
export function clearSessionCookie(secure = true): string {
  const attributes = sessionCookieAttributes(secure, 0)
  return `${SESSION_COOKIE_NAME}=; ${attributes}`
}

/** Returns whether the request carries a valid, unexpired session cookie. */
export async function readSession(
  request: Request,
  env: Env,
  now: number = Date.now(),
): Promise<boolean> {
  const token = readCookie(request.headers.get('Cookie'), SESSION_COOKIE_NAME)
  if (token === null) {
    return false
  }

  const payload = await verifyPayload(env.CFILES_SESSION_SECRET, token)
  if (payload === null || payload.v !== 1) {
    return false
  }

  return typeof payload.exp === 'number' && payload.exp > now
}

/** Issues a signed direct-link token scoped to exactly one natural path. */
export async function issueFileToken(
  env: Env,
  path: string,
  ttlHours: number,
  now: number = Date.now(),
): Promise<string> {
  return signPayload(env.CFILES_TOKEN_SECRET, {
    p: path,
    s: 'file',
    exp: now + ttlHours * 60 * 60 * 1000,
  })
}

/** Verifies signature, exact path, scope and expiry of a direct-link token. */
export async function verifyFileToken(
  env: Env,
  path: string,
  token: string,
  now: number = Date.now(),
): Promise<boolean> {
  const payload = await verifyPayload(env.CFILES_TOKEN_SECRET, token)
  if (payload === null) {
    return false
  }

  return payload.s === 'file' && payload.p === path && typeof payload.exp === 'number' && payload.exp > now
}

/**
 * Parses an `Authorization: Basic ...` header into UTF-8 username/password.
 * The password may contain colons; only the first colon separates the parts.
 */
export function readBasicAuth(request: Request): { username: string; password: string } | null {
  const header = request.headers.get('Authorization')
  if (header === null) {
    return null
  }

  const match = /^Basic\s+(\S+)$/i.exec(header.trim())
  if (match === null) {
    return null
  }

  const bytes = base64ToBytes(match[1] ?? '')
  if (bytes === null) {
    return null
  }

  let decoded: string
  try {
    decoded = decoder.decode(bytes)
  } catch {
    return null
  }

  const separator = decoded.indexOf(':')
  if (separator === -1) {
    return null
  }

  return {
    username: decoded.slice(0, separator),
    password: decoded.slice(separator + 1),
  }
}

/**
 * Guards admin-only routes: accepts a valid session cookie or Basic Auth with
 * the administrator username and password.
 */
export async function requireAdmin(request: Request, env: Env): Promise<void> {
  if (await readSession(request, env)) {
    return
  }

  const basic = readBasicAuth(request)
  if (basic !== null && (await verifyCredentials(basic.username, basic.password, env))) {
    return
  }

  throw new ApiError('UNAUTHORIZED', 401, '未登录或认证失败')
}
