import { SELF, env } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSiteSettings } from '../../src/shared/site-config'
import {
  clearSettingsCache,
  getSiteSettings,
  getUploadMode,
  resetSiteSettings,
  saveSiteSettings,
} from '../../src/worker/settings'

const ADMIN_PASSWORD = env.CFILES_ADMIN_PASSWORD
const ORIGIN = 'https://example.com'

/** Basic Auth header for the administrator (the username is ignored). */
function adminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Basic ${btoa(`admin:${ADMIN_PASSWORD}`)}`,
    ...extra,
  }
}

/**
 * Sends a `PUT /api/settings` request. `origin: null` omits the Origin header;
 * `auth: false` sends no credentials.
 */
async function putSettings(
  body: unknown,
  options: { origin?: string | null; auth?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (options.auth !== false) {
    Object.assign(headers, adminHeaders())
  }
  if (options.origin !== null) {
    headers.Origin = options.origin ?? ORIGIN
  }

  return SELF.fetch(`${ORIGIN}/api/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  })
}

/** Reads the raw `site` settings row, or `null` when it does not exist. */
async function readSiteRow(): Promise<{ value: string; updated_at: number } | null> {
  return env.CFILES_DB.prepare("SELECT value, updated_at FROM settings WHERE key = 'site'").first<{
    value: string
    updated_at: number
  }>()
}

/** Writes the `site` row directly, bypassing the settings module and its cache. */
async function writeRawSiteRow(value: unknown): Promise<void> {
  await env.CFILES_DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('site', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(JSON.stringify(value), Date.now())
    .run()
}

beforeEach(() => {
  // `resetDb()` (tests/setup.ts) runs before this hook and recreates the table;
  // clearing the module cache keeps each test isolated from the previous one.
  clearSettingsCache()
})

describe('defaultSiteSettings', () => {
  it('matches the values fixed by the design document', () => {
    expect(defaultSiteSettings).toEqual({
      title: 'CFiles',
      logo: { light: '', dark: '' },
      footer: '',
      background: { light: '', dark: '' },
      theme: {
        light: { primary: '#4f46e5', secondary: '#7c3aed' },
        dark: { primary: '#818cf8', secondary: '#a78bfa' },
      },
      defaultTheme: 'system',
      glassmorphism: { appbar: 0, filelist: 0, preview: 0 },
      pageSize: 100,
      preferPreview: false,
      externalViewer: false,
      tokenTtlHours: 24,
      uploadThresholdMiB: 100,
      maxFileSizeGiB: 10,
      zipMemoryLimitMiB: 200,
      analyticsRetentionDays: 7,
      readme: { enabled: true },
    })
  })
})

describe('getSiteSettings', () => {
  it('returns the defaults when no settings row exists', async () => {
    await expect(getSiteSettings(env)).resolves.toEqual(defaultSiteSettings)
  })

  it('merges saved overrides over the defaults', async () => {
    await saveSiteSettings(env, {
      title: '我的网盘',
      theme: { light: { primary: '#112233' } },
    })

    const settings = await getSiteSettings(env)

    expect(settings.title).toBe('我的网盘')
    expect(settings.theme.light.primary).toBe('#112233')
    expect(settings.theme.light.secondary).toBe(defaultSiteSettings.theme.light.secondary)
    expect(settings.theme.dark).toEqual(defaultSiteSettings.theme.dark)
    expect(settings.pageSize).toBe(defaultSiteSettings.pageSize)
  })

  it('reads settings written directly to D1 when the cache is cold', async () => {
    await writeRawSiteRow({ title: '直接写入' })

    await expect(getSiteSettings(env)).resolves.toMatchObject({ title: '直接写入' })
  })

  it('falls back to the defaults when the stored JSON is corrupt', async () => {
    await env.CFILES_DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('site', 'not-json', ?)",
    )
      .bind(Date.now())
      .run()

    await expect(getSiteSettings(env)).resolves.toEqual(defaultSiteSettings)
  })
})

describe('saveSiteSettings', () => {
  it('stores only the validated patch, not the merged defaults', async () => {
    await saveSiteSettings(env, {
      title: '标题',
      theme: { light: { primary: '#abcdef' } },
    })

    const row = await readSiteRow()
    expect(row).not.toBeNull()
    expect(JSON.parse(row?.value ?? '')).toEqual({
      title: '标题',
      theme: { light: { primary: '#abcdef' } },
    })
    expect(row?.updated_at).toBeGreaterThan(0)
  })

  it('deep-merges nested objects with the existing overrides', async () => {
    await saveSiteSettings(env, { theme: { light: { primary: '#111111' } } })
    await saveSiteSettings(env, { theme: { dark: { secondary: '#222222' } } })

    const stored = JSON.parse((await readSiteRow())?.value ?? '')
    expect(stored).toEqual({
      theme: {
        light: { primary: '#111111' },
        dark: { secondary: '#222222' },
      },
    })

    const settings = await getSiteSettings(env)
    expect(settings.theme.light).toEqual({ primary: '#111111', secondary: '#7c3aed' })
    expect(settings.theme.dark).toEqual({ primary: '#818cf8', secondary: '#222222' })
  })

  it('ignores unknown top-level and nested fields', async () => {
    await saveSiteSettings(env, {
      title: '已知字段',
      unknownField: 'ignored',
      theme: { light: { primary: '#333333', unknownColor: '#ffffff' }, unknownMode: {} },
      glassmorphism: { appbar: 30, unknownLayer: 10 },
    })

    const stored = JSON.parse((await readSiteRow())?.value ?? '')
    expect(stored).toEqual({
      title: '已知字段',
      theme: { light: { primary: '#333333' } },
      glassmorphism: { appbar: 30 },
    })
    const settings = await getSiteSettings(env)
    expect(settings).not.toHaveProperty('unknownField')
  })

  it('accepts empty strings for optional URL fields (clearing a logo)', async () => {
    await saveSiteSettings(env, { logo: { light: '' } })

    await expect(getSiteSettings(env)).resolves.toMatchObject({ logo: { light: '', dark: '' } })
  })
})

describe('settings validation', () => {
  async function expectInvalid(patch: unknown): Promise<void> {
    await expect(saveSiteSettings(env, patch)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'INVALID_SETTINGS',
      status: 400,
    })
  }

  it('rejects a non-integer or out-of-range page size', async () => {
    await expectInvalid({ pageSize: 0 })
    await expectInvalid({ pageSize: 9 })
    await expectInvalid({ pageSize: 501 })
    await expectInvalid({ pageSize: 10.5 })
    await expectInvalid({ pageSize: '100' })
  })

  it('rejects out-of-range numeric settings', async () => {
    for (const patch of [
      { tokenTtlHours: 0 },
      { tokenTtlHours: 721 },
      { uploadThresholdMiB: 4 },
      { uploadThresholdMiB: 501 },
      { maxFileSizeGiB: 0 },
      { maxFileSizeGiB: 11 },
      { zipMemoryLimitMiB: 49 },
      { zipMemoryLimitMiB: 1001 },
      { analyticsRetentionDays: 0 },
      { analyticsRetentionDays: 366 },
      { analyticsRetentionDays: 7.5 },
      { glassmorphism: { appbar: -1 } },
      { glassmorphism: { filelist: 101 } },
      { glassmorphism: { preview: 0.5 } },
    ]) {
      await expectInvalid(patch)
    }
  })

  it('accepts the inclusive numeric boundaries', async () => {
    const settings = await saveSiteSettings(env, {
      pageSize: 10,
      tokenTtlHours: 1,
      uploadThresholdMiB: 5,
      maxFileSizeGiB: 1,
      zipMemoryLimitMiB: 50,
      analyticsRetentionDays: 1,
      glassmorphism: { appbar: 0, filelist: 100, preview: 50 },
    })

    expect(settings).toMatchObject({
      pageSize: 10,
      tokenTtlHours: 1,
      uploadThresholdMiB: 5,
      maxFileSizeGiB: 1,
      zipMemoryLimitMiB: 50,
      analyticsRetentionDays: 1,
      glassmorphism: { appbar: 0, filelist: 100, preview: 50 },
    })
  })

  it('keeps the analytics retention at 365 days at most', async () => {
    const settings = await saveSiteSettings(env, { analyticsRetentionDays: 365 })
    expect(settings.analyticsRetentionDays).toBe(365)
  })

  it('rejects invalid theme colors', async () => {
    await expectInvalid({ theme: { light: { primary: 'red' } } })
    await expectInvalid({ theme: { dark: { secondary: '#12345' } } })
    await expectInvalid({ theme: { light: { primary: '#1234567' } } })
  })

  it('validates the directory README switch', async () => {
    await expectInvalid({ readme: { enabled: 'yes' } })
    await expectInvalid({ readme: 'off' })

    const settings = await saveSiteSettings(env, { readme: { enabled: false } })
    expect(settings.readme).toEqual({ enabled: false })
  })

  it('accepts six-digit hex colors in either case', async () => {
    const settings = await saveSiteSettings(env, {
      theme: { light: { primary: '#ABCDEF' }, dark: { secondary: '#0123ab' } },
    })

    expect(settings.theme.light.primary).toBe('#ABCDEF')
    expect(settings.theme.dark.secondary).toBe('#0123ab')
  })

  it('rejects unsafe URL schemes and protocol-relative paths', async () => {
    await expectInvalid({ logo: { light: 'javascript:alert(1)' } })
    await expectInvalid({ background: { dark: 'data:text/html,<script>alert(1)</script>' } })
    await expectInvalid({ logo: { light: '//evil.example/logo.png' } })
    await expectInvalid({ logo: { light: '/\\evil.example/logo.png' } })
    await expectInvalid({ background: { light: 'ftp://example.com/a.png' } })
    await expectInvalid({ logo: { dark: 'not a url' } })
  })

  it('accepts http(s) URLs and site-absolute paths', async () => {
    const settings = await saveSiteSettings(env, {
      logo: { light: '/assets/logo.png', dark: 'https://cdn.example.com/logo.png' },
      background: { light: 'http://example.com/bg.png', dark: '/bg/dark.png' },
    })

    expect(settings.logo).toEqual({
      light: '/assets/logo.png',
      dark: 'https://cdn.example.com/logo.png',
    })
    expect(settings.background).toEqual({
      light: 'http://example.com/bg.png',
      dark: '/bg/dark.png',
    })
  })

  it('rejects wrong types for scalar fields', async () => {
    await expectInvalid({ title: 123 })
    await expectInvalid({ footer: null })
    await expectInvalid({ defaultTheme: 'blue' })
    await expectInvalid({ preferPreview: 'yes' })
    await expectInvalid({ externalViewer: 1 })
    await expectInvalid({ logo: 'not-an-object' })
    await expectInvalid({ glassmorphism: { appbar: '30' } })
  })

  it('rejects an over-long title or footer', async () => {
    await expectInvalid({ title: 'a'.repeat(101) })
    await expectInvalid({ footer: 'a'.repeat(2001) })
    await expectInvalid({ logo: { light: `/${'a'.repeat(2048)}` } })
  })

  it('rejects a patch that is not an object', async () => {
    await expectInvalid(null)
    await expectInvalid('nope')
    await expectInvalid([1, 2, 3])
  })
})

describe('settings cache', () => {
  it('serves cached values for 30 seconds and refreshes afterwards', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(1_000_000)
      clearSettingsCache()

      await expect(getSiteSettings(env)).resolves.toMatchObject({ title: 'CFiles' })

      await writeRawSiteRow({ title: '新的标题' })

      // Still cached: the direct write must not be visible yet.
      await expect(getSiteSettings(env)).resolves.toMatchObject({ title: 'CFiles' })

      vi.setSystemTime(1_000_000 + 30_001)
      await expect(getSiteSettings(env)).resolves.toMatchObject({ title: '新的标题' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('clearSettingsCache forces the next read to hit the database', async () => {
    await getSiteSettings(env)
    await writeRawSiteRow({ title: '清缓存之后' })

    expect((await getSiteSettings(env)).title).toBe('CFiles')
    clearSettingsCache()
    expect((await getSiteSettings(env)).title).toBe('清缓存之后')
  })

  it('saveSiteSettings refreshes the cache immediately', async () => {
    await getSiteSettings(env)
    await saveSiteSettings(env, { title: '保存后立即生效' })

    expect((await getSiteSettings(env)).title).toBe('保存后立即生效')
  })
})

describe('resetSiteSettings', () => {
  it('deletes the stored row and returns the defaults', async () => {
    await saveSiteSettings(env, { title: '将被重置' })

    const settings = await resetSiteSettings(env)

    expect(settings).toEqual(defaultSiteSettings)
    await expect(readSiteRow()).resolves.toBeNull()
    await expect(getSiteSettings(env)).resolves.toEqual(defaultSiteSettings)
  })
})

describe('getUploadMode', () => {
  it('returns "worker" when the R2 S3 credentials are absent', () => {
    expect(getUploadMode(env)).toBe('worker')
  })

  it('returns "worker" when any of the three credentials is empty or missing', () => {
    expect(getUploadMode({ ...env, R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'secret' })).toBe(
      'worker',
    )
    expect(
      getUploadMode({
        ...env,
        R2_ACCESS_KEY_ID: 'key',
        R2_SECRET_ACCESS_KEY: '',
        R2_ACCOUNT_ID: 'account',
      }),
    ).toBe('worker')
  })

  it('returns "presigned" only when all three credentials are non-empty', () => {
    expect(
      getUploadMode({
        ...env,
        R2_ACCESS_KEY_ID: 'key',
        R2_SECRET_ACCESS_KEY: 'secret',
        R2_ACCOUNT_ID: 'account',
      }),
    ).toBe('presigned')
  })
})

describe('GET /api/config', () => {
  it('returns the exact public shape', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/config`)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      settings: defaultSiteSettings,
      uploadMode: 'worker',
      partSizeMiB: 8,
      build: { commit: '', time: '' },
    })
  })

  it('falls back to empty build metadata when the bindings are absent', async () => {
    const body = (await (await SELF.fetch(`${ORIGIN}/api/config`)).json()) as {
      build: { commit: string; time: string }
    }

    expect(body.build.commit).toBe('')
    expect(body.build.time).toBe('')
  })

  it('uses uploadMode "worker" when the test env has no S3 keys', async () => {
    const body = (await (await SELF.fetch(`${ORIGIN}/api/config`)).json()) as {
      uploadMode: string
    }

    expect(body.uploadMode).toBe('worker')
  })

  it('never exposes secret material', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/config`)
    const text = await response.text()

    expect(text).not.toContain('SECRET')
    expect(text).not.toContain('PASSWORD')
    expect(text).not.toContain(ADMIN_PASSWORD)
    const body = JSON.parse(text) as Record<string, unknown>
    expect(body).not.toHaveProperty('R2_ACCESS_KEY_ID')
    expect(body).not.toHaveProperty('R2_SECRET_ACCESS_KEY')
    expect(body).not.toHaveProperty('R2_ACCOUNT_ID')
  })

  it('reflects saved settings', async () => {
    await saveSiteSettings(env, { title: '运行时标题', pageSize: 42 })

    const body = (await (await SELF.fetch(`${ORIGIN}/api/config`)).json()) as {
      settings: { title: string; pageSize: number }
    }

    expect(body.settings.title).toBe('运行时标题')
    expect(body.settings.pageSize).toBe(42)
  })
})

describe('/api/settings routes', () => {
  it('returns 401 for a guest reading settings', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/settings`)

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'UNAUTHORIZED', message: '未登录或认证失败' },
    })
  })

  it('returns 401 for a guest updating settings', async () => {
    const response = await putSettings({ title: 'x' }, { auth: false })

    expect(response.status).toBe(401)
  })

  it('returns 401 for a guest resetting settings', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/settings/reset`, { method: 'POST' })

    expect(response.status).toBe(401)
  })

  it('returns the full settings plus defaults to an admin', async () => {
    await saveSiteSettings(env, { title: '管理员看到的标题' })

    const response = await SELF.fetch(`${ORIGIN}/api/settings`, { headers: adminHeaders() })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      settings: { ...defaultSiteSettings, title: '管理员看到的标题' },
      defaults: defaultSiteSettings,
    })
  })

  it('saves settings for an admin', async () => {
    const response = await putSettings({ title: '保存的标题', pageSize: 50 })

    expect(response.status).toBe(200)
    const body = (await response.json()) as { settings: { title: string; pageSize: number } }
    expect(body.settings.title).toBe('保存的标题')
    expect(body.settings.pageSize).toBe(50)
    await expect(readSiteRow()).resolves.not.toBeNull()
  })

  it('rejects a cross-origin update with 403', async () => {
    const response = await putSettings(
      { title: '跨站' },
      { origin: 'https://evil.example' },
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'FORBIDDEN', message: '跨站请求被拒绝' },
    })
    await expect(readSiteRow()).resolves.toBeNull()
  })

  it('rejects a cross-origin reset with 403', async () => {
    await saveSiteSettings(env, { title: '重置前' })

    const response = await SELF.fetch(`${ORIGIN}/api/settings/reset`, {
      method: 'POST',
      headers: adminHeaders({ Origin: 'https://evil.example' }),
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'FORBIDDEN', message: '跨站请求被拒绝' },
    })
    await expect(readSiteRow()).resolves.not.toBeNull()
  })

  it('rejects invalid settings with a 400 INVALID_SETTINGS envelope', async () => {
    const response = await putSettings({ theme: { light: { primary: 'red' } } })

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe('INVALID_SETTINGS')
    expect(body.error.message.length).toBeGreaterThan(0)
  })

  it('rejects malformed JSON with 400 INVALID_SETTINGS', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/settings`, {
      method: 'PUT',
      headers: adminHeaders({ 'Content-Type': 'application/json', Origin: ORIGIN }),
      body: '{not json',
    })

    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe('INVALID_SETTINGS')
  })

  it('resets settings to the defaults for an admin', async () => {
    await saveSiteSettings(env, { title: '将被重置', pageSize: 50 })

    const response = await SELF.fetch(`${ORIGIN}/api/settings/reset`, {
      method: 'POST',
      headers: adminHeaders(),
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ settings: defaultSiteSettings })
    await expect(readSiteRow()).resolves.toBeNull()
  })
})
