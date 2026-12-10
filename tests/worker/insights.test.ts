import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { issueSession } from '../../src/worker/auth'
import { createTextFile } from '../../src/worker/files/crud'
import {
  clampTimezoneOffset,
  describeDevice,
  pruneAnalytics,
  recordLogin,
  resetPruneThrottle,
  resolveWindow,
  startOfDay,
} from '../../src/worker/insights'
import { clearSettingsCache, saveSiteSettings } from '../../src/worker/settings'

const ORIGIN = 'https://example.com'
const DAY_MS = 86_400_000

/** Returns a valid admin session cookie pair (`cfiles_session=<token>`). */
async function adminCookie(): Promise<string> {
  return (await issueSession(env)).split(';')[0] ?? ''
}

interface FetchOptions {
  admin?: boolean
  method?: string
  headers?: Record<string, string>
  body?: unknown
}

/** Fetches a route with an optional admin session cookie and JSON body. */
async function fetchRoute(path: string, options: FetchOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers }
  if (options.admin === true) {
    headers.Cookie = await adminCookie()
  }
  const method = options.method ?? 'GET'
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    headers.Origin = ORIGIN
  } else if (method !== 'GET') {
    headers.Origin = ORIGIN
  }
  return SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}

/** Inserts one download row straight into D1. */
async function insertDownload(input: {
  path: string
  name: string
  size: number
  at: number
}): Promise<void> {
  await env.CFILES_DB.prepare(
    `INSERT INTO download_records (id, at, path, name, size, ip, source)
     VALUES (?, ?, ?, ?, ?, '', 'web')`,
  )
    .bind(crypto.randomUUID(), input.at, input.path, input.name, input.size)
    .run()
}

/** Inserts one login row straight into D1. */
async function insertLogin(input: {
  at: number
  success: boolean
  ip?: string
  device?: string
  username?: string
}): Promise<void> {
  await env.CFILES_DB.prepare(
    `INSERT INTO login_records (id, at, ip, device, user_agent, username, success)
     VALUES (?, ?, ?, ?, NULL, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      input.at,
      input.ip ?? '203.0.113.9',
      input.device ?? 'Chrome · Windows',
      input.username ?? 'admin',
      input.success ? 1 : 0,
    )
    .run()
}

/** Reads the raw count of one table. */
async function countRows(table: 'shares' | 'login_records' | 'download_records'): Promise<number> {
  const row = await env.CFILES_DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`).first<{
    value: number
  }>()
  return row?.value ?? 0
}

describe('describeDevice', () => {
  it('turns a browser user agent into "browser · system"', () => {
    expect(
      describeDevice(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      ),
    ).toBe('Chrome · Windows')
  })

  it('recognizes Edge before Chrome and iOS devices', () => {
    expect(
      describeDevice(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Edg/120.0.0.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Edge · iOS')
  })

  it('falls back to "未知设备" for a missing user agent', () => {
    expect(describeDevice(null)).toBe('未知设备')
    expect(describeDevice('')).toBe('未知设备')
  })
})

describe('resolveWindow', () => {
  // 2024-01-10T03:30:00Z = 北京时间 11:30，用来验证时区边界。
  const now = Date.UTC(2024, 0, 10, 3, 30)

  it('anchors "today" at local midnight', () => {
    const window = resolveWindow('today', now, 480)
    expect(window.from).toBe(startOfDay(now, 480))
    expect(new Date(window.from).toISOString()).toBe('2024-01-09T16:00:00.000Z')
    expect(window.to - window.from).toBe(DAY_MS - 1)
  })

  it('covers seven natural days including today', () => {
    const window = resolveWindow('7d', now, 480)
    expect(window.to - window.from).toBe(7 * DAY_MS - 1)
  })

  it('starts at zero for "all"', () => {
    expect(resolveWindow('all', now, 480).from).toBe(0)
  })

  it('swaps reversed custom bounds and keeps explicit values', () => {
    const swapped = resolveWindow('custom', now, 0, { from: 2000, to: 1000 })
    expect(swapped).toEqual({ from: 1000, to: 2000 })
  })

  it('clamps absurd timezone offsets', () => {
    expect(clampTimezoneOffset(99999)).toBe(840)
    expect(clampTimezoneOffset(-99999)).toBe(-840)
    expect(clampTimezoneOffset(Number.NaN)).toBe(0)
  })
})

describe('pruneAnalytics', () => {
  it('deletes login and download rows older than the retention window', async () => {
    const now = Date.now()
    await insertLogin({ at: now - 10 * DAY_MS, success: true })
    await insertLogin({ at: now - 1 * DAY_MS, success: true })
    await insertDownload({ path: '/旧文件.txt', name: '旧文件.txt', size: 10, at: now - 10 * DAY_MS })
    await insertDownload({ path: '/新文件.txt', name: '新文件.txt', size: 10, at: now - 1 * DAY_MS })

    await pruneAnalytics(env, 7, now)

    expect(await countRows('login_records')).toBe(1)
    expect(await countRows('download_records')).toBe(1)
  })

  it('never touches share records', async () => {
    await createTextFile(env, '/', '要分享.txt', 'x')
    await fetchRoute('/api/shares', {
      admin: true,
      method: 'POST',
      body: { path: '/要分享.txt', kind: 'token' },
    })

    await pruneAnalytics(env, 1, Date.now() + 400 * DAY_MS)

    expect(await countRows('shares')).toBe(1)
  })

  it('uses the configured retention when a write triggers the hourly prune', async () => {
    await saveSiteSettings(env, { analyticsRetentionDays: 1 })
    clearSettingsCache()
    resetPruneThrottle()

    const now = Date.now()
    await insertLogin({ at: now - 3 * DAY_MS, success: true })

    await recordLogin(env, { ip: '', userAgent: null, username: 'admin', success: true })

    // 3 天前的记录被清掉，只剩刚刚写入的这一条。
    expect(await countRows('login_records')).toBe(1)
  })
})

describe('GET /api/insights/summary', () => {
  it('requires an admin session', async () => {
    const response = await fetchRoute('/api/insights/summary')
    expect(response.status).toBe(401)
  })

  it('starts from zeros and reports the database type', async () => {
    const response = await fetchRoute('/api/insights/summary?tzOffset=480', { admin: true })
    expect(response.status).toBe(200)

    expect(await response.json()).toMatchObject({
      shareTotal: 0,
      shareActive: 0,
      databaseType: 'Cloudflare D1',
      databaseEngine: 'SQLite',
      todayLoginSuccess: 0,
      todayLoginFailure: 0,
      lastLoginAt: null,
    })
  })

  it('counts today logins only for the requested timezone', async () => {
    const now = Date.now()
    await insertLogin({ at: now, success: true })
    await insertLogin({ at: now, success: false })
    await insertLogin({ at: now - 2 * DAY_MS, success: true })

    const body = (await (
      await fetchRoute(`/api/insights/summary?tzOffset=${-new Date().getTimezoneOffset()}`, {
        admin: true,
      })
    ).json()) as { todayLoginSuccess: number; todayLoginFailure: number }

    expect(body.todayLoginSuccess).toBe(1)
    expect(body.todayLoginFailure).toBe(1)
  })
})

describe('GET /api/insights/logins', () => {
  it('returns the newest records first with a readable device', async () => {
    const now = Date.now()
    await insertLogin({ at: now - 60_000, success: false, ip: '198.51.100.7' })
    await insertLogin({ at: now, success: true })

    const body = (await (
      await fetchRoute('/api/insights/logins?limit=10', { admin: true })
    ).json()) as { items: { at: number; ip: string; device: string; success: boolean }[] }

    expect(body.items).toHaveLength(2)
    expect(body.items[0]).toMatchObject({ ip: '203.0.113.9', success: true })
    expect(body.items[1]).toMatchObject({ ip: '198.51.100.7', device: 'Chrome · Windows' })
  })

  it('records real login attempts through POST /api/auth/login', async () => {
    const failed = await fetchRoute('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong-password' },
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0.0.0' },
    })
    expect(failed.status).toBe(401)

    const ok = await fetchRoute('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: env.CFILES_ADMIN_PASSWORD },
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0.0.0' },
    })
    expect(ok.status).toBe(200)

    const body = (await (
      await fetchRoute('/api/insights/logins', { admin: true })
    ).json()) as { items: { success: boolean; device: string }[] }

    expect(body.items.map((item) => item.success)).toEqual([true, false])
    expect(body.items[0]?.device).toBe('Chrome · macOS')
  })
})

describe('shares', () => {
  it('records a token share and counts only active ones', async () => {
    await createTextFile(env, '/', '私有.txt', 'x')

    const created = await fetchRoute('/api/shares', {
      admin: true,
      method: 'POST',
      body: { path: '/私有.txt', kind: 'token' },
    })
    expect(created.status).toBe(201)

    const payload = (await created.json()) as {
      url: string
      expiresAt: number
      share: { id: string; kind: string; active: boolean }
    }
    expect(payload.url).toContain('/%E7%A7%81%E6%9C%89.txt?token=')
    expect(payload.share).toMatchObject({ kind: 'token', active: true })
    expect(payload.expiresAt).toBeGreaterThan(Date.now())

    expect(await countRows('shares')).toBe(1)

    const summary = (await (
      await fetchRoute('/api/insights/summary', { admin: true })
    ).json()) as { shareTotal: number; shareActive: number }
    expect(summary).toMatchObject({ shareTotal: 1, shareActive: 1 })

    const revoked = await fetchRoute(`/api/shares/${payload.share.id}/revoke`, {
      admin: true,
      method: 'POST',
    })
    expect(revoked.status).toBe(200)

    const after = (await (
      await fetchRoute('/api/insights/summary', { admin: true })
    ).json()) as { shareTotal: number; shareActive: number }
    expect(after).toMatchObject({ shareTotal: 1, shareActive: 0 })
  })

  it('rejects a public share for a path a guest cannot read', async () => {
    await createTextFile(env, '/', '私有.txt', 'x')

    const response = await fetchRoute('/api/shares', {
      admin: true,
      method: 'POST',
      body: { path: '/私有.txt', kind: 'public' },
    })

    expect(response.status).toBe(400)
    expect(await countRows('shares')).toBe(0)
  })

  it('also records shares created through POST /api/token', async () => {
    await createTextFile(env, '/', '旧接口.txt', 'x')

    const response = await fetchRoute('/api/token', {
      admin: true,
      method: 'POST',
      body: { path: '/旧接口.txt' },
    })
    expect(response.status).toBe(200)
    expect(await countRows('shares')).toBe(1)
  })
})

describe('GET /api/insights/downloads', () => {
  it('requires an admin session', async () => {
    expect((await fetchRoute('/api/insights/downloads')).status).toBe(401)
  })

  it('aggregates totals and a Top 10 ranking', async () => {
    const now = Date.now()
    await insertDownload({ path: '/热门.zip', name: '热门.zip', size: 2048, at: now })
    await insertDownload({ path: '/热门.zip', name: '热门.zip', size: 2048, at: now - 1000 })
    await insertDownload({ path: '/普通.txt', name: '普通.txt', size: 512, at: now - 2000 })

    const response = await fetchRoute('/api/insights/downloads?range=7d&tzOffset=480', {
      admin: true,
    })
    expect(response.status).toBe(200)

    const body = (await response.json()) as {
      range: string
      totalCount: number
      totalSize: number
      uniqueFiles: number
      bySource: { web: number; webdav: number; token: number }
      top: { path: string; count: number; size: number }[]
    }

    expect(body.range).toBe('7d')
    expect(body.totalCount).toBe(3)
    expect(body.totalSize).toBe(4608)
    expect(body.uniqueFiles).toBe(2)
    expect(body.bySource).toEqual({ web: 3, webdav: 0, token: 0 })
    expect(body.top[0]).toMatchObject({ path: '/热门.zip', count: 2, size: 4096 })
    expect(body.top[1]).toMatchObject({ path: '/普通.txt', count: 1 })
  })

  it('honours an explicit custom range', async () => {
    const now = Date.now()
    await insertDownload({ path: '/昨天.txt', name: '昨天.txt', size: 100, at: now - DAY_MS })
    await insertDownload({ path: '/今天.txt', name: '今天.txt', size: 100, at: now })

    const from = now - DAY_MS - 1000
    const to = now - DAY_MS + 1000
    const body = (await (
      await fetchRoute(`/api/insights/downloads?range=custom&from=${from}&to=${to}`, {
        admin: true,
      })
    ).json()) as { totalCount: number; top: { path: string }[] }

    expect(body.totalCount).toBe(1)
    expect(body.top[0]?.path).toBe('/昨天.txt')
  })

  it('rejects an unknown range', async () => {
    const response = await fetchRoute('/api/insights/downloads?range=lastYear', { admin: true })
    expect(response.status).toBe(400)
  })
})
