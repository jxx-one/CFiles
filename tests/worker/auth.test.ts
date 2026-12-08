import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import {
  SESSION_COOKIE_NAME,
  issueFileToken,
  issueSession,
  readBasicAuth,
  readSession,
  requireAdmin,
  verifyFileToken,
  verifyPassword,
} from '../../src/worker/auth'
import { isSameOrigin, createContentSecurityPolicy, withSecurityHeaders } from '../../src/worker/http/security'

const NOW = 1_760_000_000_000
const DAY_MS = 24 * 60 * 60 * 1000
const SESSION_TTL_MS = 7 * DAY_MS

const EXPECTED_CSP =
  "default-src 'self'; img-src 'self' data: blob: https: http:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self' https://view.officeapps.live.com https://viewer.diagrams.net https://www.photopea.com; connect-src 'self'"

/** Extracts the `name=value` pair from a Set-Cookie header. */
function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0] ?? ''
}

/** Builds a request carrying the session cookie. */
function sessionRequest(token: string): Request {
  return new Request('https://example.com/api/auth/session', {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
  })
}

/** UTF-8 safe Basic header builder for tests. */
function basicHeader(credentials: string): string {
  const bytes = new TextEncoder().encode(credentials)
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return `Basic ${btoa(binary)}`
}

describe('verifyPassword', () => {
  it('accepts the configured admin password', async () => {
    await expect(verifyPassword(env.CFILES_ADMIN_PASSWORD, env.CFILES_ADMIN_PASSWORD)).resolves.toBe(
      true,
    )
  })

  it('rejects a different password', async () => {
    await expect(verifyPassword('wrong-password', env.CFILES_ADMIN_PASSWORD)).resolves.toBe(false)
  })

  it('rejects a correct prefix of the password', async () => {
    const prefix = env.CFILES_ADMIN_PASSWORD.slice(0, -1)
    await expect(verifyPassword(prefix, env.CFILES_ADMIN_PASSWORD)).resolves.toBe(false)
  })

  it('fails closed when the configured password is empty or missing', async () => {
    await expect(verifyPassword('', '')).resolves.toBe(false)
    await expect(verifyPassword('anything', '')).resolves.toBe(false)
    await expect(verifyPassword('', undefined)).resolves.toBe(false)
    await expect(verifyPassword('anything', undefined)).resolves.toBe(false)
  })
})

describe('sessions', () => {
  it('issues a hardened cookie with a seven-day lifetime', async () => {
    const setCookie = await issueSession(env, NOW)

    expect(setCookie).toMatch(
      new RegExp(`^${SESSION_COOKIE_NAME}=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800$`),
    )
    expect(await readSession(sessionRequest(cookiePair(setCookie).split('=')[1] ?? ''), env, NOW)).toBe(
      true,
    )
  })

  it('rejects a tampered payload', async () => {
    const setCookie = await issueSession(env, NOW)
    const token = cookiePair(setCookie).slice(SESSION_COOKIE_NAME.length + 1)
    const tampered = (token[0] === 'e' ? 'f' : 'e') + token.slice(1)

    await expect(readSession(sessionRequest(tampered), env, NOW)).resolves.toBe(false)
  })

  it('rejects an expired session', async () => {
    const setCookie = await issueSession(env, NOW)
    const token = cookiePair(setCookie).slice(SESSION_COOKIE_NAME.length + 1)

    await expect(readSession(sessionRequest(token), env, NOW + SESSION_TTL_MS + 1)).resolves.toBe(
      false,
    )
  })

  it('rejects a missing cookie', async () => {
    const request = new Request('https://example.com/api/auth/session')

    await expect(readSession(request, env, NOW)).resolves.toBe(false)
  })

  it('refuses to issue a session when the secret is empty or missing', async () => {
    await expect(
      issueSession({ ...env, CFILES_SESSION_SECRET: '' }, NOW),
    ).rejects.toThrow()
    await expect(
      issueSession(
        { ...env, CFILES_SESSION_SECRET: undefined } as unknown as typeof env,
        NOW,
      ),
    ).rejects.toThrow()
  })

  it('rejects an otherwise valid session when the secret is unavailable', async () => {
    const setCookie = await issueSession(env, NOW)
    const token = cookiePair(setCookie).slice(SESSION_COOKIE_NAME.length + 1)

    await expect(
      readSession(sessionRequest(token), { ...env, CFILES_SESSION_SECRET: '' }, NOW),
    ).resolves.toBe(false)
    await expect(
      readSession(
        sessionRequest(token),
        { ...env, CFILES_SESSION_SECRET: undefined } as unknown as typeof env,
        NOW,
      ),
    ).resolves.toBe(false)
  })
})

describe('file tokens', () => {
  it('accepts a token for the exact path, including non-ASCII names', async () => {
    const token = await issueFileToken(env, '/资料/报告.pdf', 24, NOW)

    await expect(verifyFileToken(env, '/资料/报告.pdf', token, NOW)).resolves.toBe(true)
  })

  it('rejects a token for a different path', async () => {
    const token = await issueFileToken(env, '/资料/报告.pdf', 24, NOW)

    await expect(verifyFileToken(env, '/资料/其他.pdf', token, NOW)).resolves.toBe(false)
  })

  it('rejects an expired token', async () => {
    const token = await issueFileToken(env, '/a.txt', 1, NOW)

    await expect(verifyFileToken(env, '/a.txt', token, NOW + 2 * 60 * 60 * 1000)).resolves.toBe(
      false,
    )
  })

  it('rejects a tampered token', async () => {
    const token = await issueFileToken(env, '/a.txt', 24, NOW)
    const tampered = (token[0] === 'e' ? 'f' : 'e') + token.slice(1)

    await expect(verifyFileToken(env, '/a.txt', tampered, NOW)).resolves.toBe(false)
  })

  it('rejects a garbage token without throwing', async () => {
    await expect(verifyFileToken(env, '/a.txt', 'not-a-token', NOW)).resolves.toBe(false)
  })

  it('refuses to issue or verify a token when the secret is unavailable', async () => {
    const token = await issueFileToken(env, '/a.txt', 24, NOW)

    await expect(
      issueFileToken({ ...env, CFILES_TOKEN_SECRET: '' }, '/a.txt', 24, NOW),
    ).rejects.toThrow()
    await expect(
      issueFileToken(
        { ...env, CFILES_TOKEN_SECRET: undefined } as unknown as typeof env,
        '/a.txt',
        24,
        NOW,
      ),
    ).rejects.toThrow()
    await expect(
      verifyFileToken({ ...env, CFILES_TOKEN_SECRET: '' }, '/a.txt', token, NOW),
    ).resolves.toBe(false)
    await expect(
      verifyFileToken(
        { ...env, CFILES_TOKEN_SECRET: undefined } as unknown as typeof env,
        '/a.txt',
        token,
        NOW,
      ),
    ).resolves.toBe(false)
  })
})

describe('readBasicAuth', () => {
  it('decodes UTF-8 credentials and keeps colons inside the password', () => {
    const request = new Request('https://example.com/', {
      headers: { Authorization: basicHeader('admin:密码:with:colons') },
    })

    expect(readBasicAuth(request)).toEqual({ username: 'admin', password: '密码:with:colons' })
  })

  it('returns null when the header is missing', () => {
    expect(readBasicAuth(new Request('https://example.com/'))).toBeNull()
  })

  it('returns null for a malformed header', () => {
    const request = new Request('https://example.com/', {
      headers: { Authorization: basicHeader('no-colon') },
    })

    expect(readBasicAuth(request)).toBeNull()
  })

  it('returns null for a non-Basic scheme', () => {
    const request = new Request('https://example.com/', {
      headers: { Authorization: 'Bearer token' },
    })

    expect(readBasicAuth(request)).toBeNull()
  })
})

describe('requireAdmin', () => {
  it('accepts a valid session cookie', async () => {
    const setCookie = await issueSession(env)
    const token = cookiePair(setCookie).slice(SESSION_COOKIE_NAME.length + 1)

    await expect(requireAdmin(sessionRequest(token), env)).resolves.toBeUndefined()
  })

  it('accepts valid Basic Auth with the admin username and password', async () => {
    const request = new Request('https://example.com/', {
      headers: {
        Authorization: basicHeader(
          `${env.CFILES_ADMIN_USERNAME}:${env.CFILES_ADMIN_PASSWORD}`,
        ),
      },
    })

    await expect(requireAdmin(request, env)).resolves.toBeUndefined()
  })

  it('rejects Basic Auth with a wrong username even when the password matches', async () => {
    const request = new Request('https://example.com/', {
      headers: { Authorization: basicHeader(`anyone:${env.CFILES_ADMIN_PASSWORD}`) },
    })

    await expect(requireAdmin(request, env)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'UNAUTHORIZED',
      status: 401,
    })
  })

  it('rejects wrong Basic Auth credentials with a 401 ApiError', async () => {
    const request = new Request('https://example.com/', {
      headers: { Authorization: basicHeader('admin:wrong') },
    })

    await expect(requireAdmin(request, env)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'UNAUTHORIZED',
      status: 401,
    })
  })

  it('rejects an unauthenticated request', async () => {
    await expect(requireAdmin(new Request('https://example.com/'), env)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
    })
  })
})

describe('isSameOrigin', () => {
  it('allows requests without an Origin header', () => {
    expect(isSameOrigin(new Request('https://example.com/api/auth/login'))).toBe(true)
  })

  it('allows a matching Origin', () => {
    const request = new Request('https://example.com/api/auth/login', {
      headers: { Origin: 'https://example.com' },
    })

    expect(isSameOrigin(request)).toBe(true)
  })

  it('rejects a different Origin', () => {
    const request = new Request('https://example.com/api/auth/login', {
      headers: { Origin: 'https://evil.example' },
    })

    expect(isSameOrigin(request)).toBe(false)
  })

  it('rejects an opaque "null" Origin', () => {
    const request = new Request('https://example.com/api/auth/login', {
      headers: { Origin: 'null' },
    })

    expect(isSameOrigin(request)).toBe(false)
  })
})

describe('createContentSecurityPolicy', () => {
  it('adds the exact R2 host to connect-src for presigned uploads', () => {
    const csp = createContentSecurityPolicy({
      ...env,
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
      R2_ACCOUNT_ID: 'account123',
    })

    expect(csp).toContain(
      "connect-src 'self' https://account123.r2.cloudflarestorage.com",
    )
  })

  it('keeps connect-src same-origin for Worker-proxied uploads', () => {
    const csp = createContentSecurityPolicy(env)

    expect(csp).toContain("connect-src 'self'")
    expect(csp).not.toContain('cloudflarestorage.com')
  })

  it('allows the third-party preview frames and external logo/background images', () => {
    const csp = createContentSecurityPolicy(env)

    expect(csp).toContain(
      "frame-src 'self' https://view.officeapps.live.com https://viewer.diagrams.net https://www.photopea.com",
    )
    expect(csp).toContain("img-src 'self' data: blob: https: http:")
  })
})

describe('withSecurityHeaders', () => {
  it('adds CSP and hardening headers while preserving the body', async () => {
    const response = withSecurityHeaders(
      new Response('<html><body>hi</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
      env,
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toBe(EXPECTED_CSP)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('same-origin')
    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(await response.text()).toBe('<html><body>hi</body></html>')
  })
})

describe('auth routes', () => {
  it('logs in and returns a hardened session cookie', async () => {
    const response = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
      body: JSON.stringify({
        username: env.CFILES_ADMIN_USERNAME,
        password: env.CFILES_ADMIN_PASSWORD,
      }),
    })

    expect(response.status).toBe(200)
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toMatch(
      new RegExp(`^${SESSION_COOKIE_NAME}=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800$`),
    )
    await expect(response.json()).resolves.toEqual({ ok: true })
  })

  it('omits Secure from the session cookie on plain HTTP (LAN / local dev)', async () => {
    // 局域网用 http://IP 访问时浏览器会直接丢弃带 Secure 的 Cookie，
    // 那样登录成功也会立刻掉线，所以这里必须不带 Secure。
    const response = await SELF.fetch('http://192.168.2.38:5173/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://192.168.2.38:5173',
      },
      body: JSON.stringify({
        username: env.CFILES_ADMIN_USERNAME,
        password: env.CFILES_ADMIN_PASSWORD,
      }),
    })

    expect(response.status).toBe(200)
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toMatch(
      new RegExp(
        `^${SESSION_COOKIE_NAME}=[^;]+; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800$`,
      ),
    )
    expect(setCookie).not.toContain('Secure')
  })

  it('rejects a wrong password with 401 after roughly 500ms', async () => {
    const started = Date.now()
    const response = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
      body: JSON.stringify({
        username: env.CFILES_ADMIN_USERNAME,
        password: 'definitely-wrong',
      }),
    })
    const elapsed = Date.now() - started

    expect(response.status).toBe(401)
    expect(elapsed).toBeGreaterThanOrEqual(450)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'UNAUTHORIZED', message: '账号或密码错误' },
    })
  })

  it('rejects a missing password with a uniform 401', async () => {
    const response = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
      body: JSON.stringify({ username: env.CFILES_ADMIN_USERNAME }),
    })

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'UNAUTHORIZED', message: '账号或密码错误' },
    })
  })

  it('rejects an empty password with the same 401 and no cookie', async () => {
    const response = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
      body: JSON.stringify({ username: env.CFILES_ADMIN_USERNAME, password: '' }),
    })

    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it('rejects a cross-origin login with 403', async () => {
    const response = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({
        username: env.CFILES_ADMIN_USERNAME,
        password: env.CFILES_ADMIN_PASSWORD,
      }),
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'FORBIDDEN', message: '跨站请求被拒绝' },
    })
  })

  it('reports the session state', async () => {
    const anonymous = await SELF.fetch('https://example.com/api/auth/session')
    await expect(anonymous.json()).resolves.toEqual({ authenticated: false, isAdmin: false })

    const login = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
      body: JSON.stringify({
        username: env.CFILES_ADMIN_USERNAME,
        password: env.CFILES_ADMIN_PASSWORD,
      }),
    })
    const cookie = cookiePair(login.headers.get('set-cookie') ?? '')

    const authenticated = await SELF.fetch('https://example.com/api/auth/session', {
      headers: { Cookie: cookie },
    })
    await expect(authenticated.json()).resolves.toEqual({ authenticated: true, isAdmin: true })
  })

  it('clears the cookie on logout', async () => {
    const response = await SELF.fetch('https://example.com/api/auth/logout', {
      method: 'POST',
      headers: { Origin: 'https://example.com' },
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toMatch(
      new RegExp(`^${SESSION_COOKIE_NAME}=; .*Max-Age=0$`),
    )
  })
})

describe('SPA responses', () => {
  it('serves static assets with the HTML security headers', async () => {
    const response = await SELF.fetch('https://example.com/')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(response.headers.get('content-security-policy')).toBe(EXPECTED_CSP)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('same-origin')
    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
  })
})
