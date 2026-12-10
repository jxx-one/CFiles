import { eq } from 'drizzle-orm'
import { defaultSiteSettings } from '../shared/site-config'
import type { SiteSettings, ThemeMode } from '../shared/types'
import { getDb } from './db/client'
import { settings } from './db/schema'
import type { Env } from './env'
import { ApiError } from './http/errors'

/** Primary key of the single settings row that stores administrator overrides. */
const SETTINGS_KEY = 'site'

/** How long a merged settings object is served from the module-level cache. */
const SETTINGS_CACHE_TTL_MS = 30_000

/** Upload part size advertised to the client through `GET /api/config`. */
export const UPLOAD_PART_SIZE_MIB = 8

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/
const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark']

type PlainObject = Record<string, unknown>
type SettingsOverride = Record<string, unknown>

/* -------------------------------------------------------------------------- */
/* Generic object helpers                                                     */
/* -------------------------------------------------------------------------- */

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOwn(source: PlainObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key)
}

/** Recursively copies plain objects and arrays so callers never share state. */
function deepClone<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T
  }
  if (isPlainObject(value)) {
    const result: PlainObject = {}
    for (const [key, nested] of Object.entries(value)) {
      result[key] = deepClone(nested)
    }
    return result as T
  }
  return value
}

/**
 * Recursively merges `override` over `base`. Plain objects merge key by key;
 * anything else (strings, numbers, booleans, arrays) replaces the base value.
 * This is what makes a patch such as `{ theme: { light: { primary } } }` keep
 * the default `theme.light.secondary` and the whole `theme.dark` object.
 */
function mergeValue(base: unknown, override: unknown): unknown {
  if (override === undefined) {
    return deepClone(base)
  }
  if (isPlainObject(base) && isPlainObject(override)) {
    const result = deepClone(base) as PlainObject
    for (const [key, value] of Object.entries(override)) {
      result[key] = hasOwn(result, key) ? mergeValue(result[key], value) : deepClone(value)
    }
    return result
  }
  return deepClone(override)
}

/** Merges stored overrides over the compiled-in defaults. */
function mergeSiteSettings(overrides: unknown): SiteSettings {
  return mergeValue(defaultSiteSettings, overrides) as SiteSettings
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

function invalid(message: string): never {
  throw new ApiError('INVALID_SETTINGS', 400, message)
}

function validateString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') {
    invalid(`${field} 必须是字符串`)
  }
  if (value.length > maxLength) {
    invalid(`${field} 长度不能超过 ${maxLength} 个字符`)
  }
  return value
}

/**
 * Accepts an empty value (to clear an optional image), an `http(s)://` URL, or
 * a site-absolute path. Protocol-relative paths (`//host`) and every other
 * scheme (`javascript:`, `data:`, ...) are rejected.
 */
function validateUrl(value: unknown, field: string): string {
  const text = validateString(value, field, 2048)
  if (text === '') {
    return text
  }

  if (text.startsWith('/')) {
    // `//host` is protocol-relative; browsers also treat `/\host` as one.
    if (text.startsWith('//') || text.startsWith('/\\')) {
      invalid(`${field} 不能是以 // 开头的协议相对地址`)
    }
    return text
  }

  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    invalid(`${field} 不是合法的网址`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    invalid(`${field} 只允许 http:// 或 https:// 链接`)
  }
  return text
}

function validateColor(value: unknown, field: string): string {
  if (typeof value !== 'string' || !COLOR_PATTERN.test(value)) {
    invalid(`${field} 必须是 #RRGGBB 格式的颜色`)
  }
  return value
}

function validateInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    invalid(`${field} 必须是整数`)
  }
  if (value < min || value > max) {
    invalid(`${field} 必须在 ${min} 到 ${max} 之间`)
  }
  return value
}

function validateBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    invalid(`${field} 必须是布尔值`)
  }
  return value
}

function validateThemeMode(value: unknown): ThemeMode {
  if (typeof value !== 'string' || !THEME_MODES.includes(value as ThemeMode)) {
    invalid('defaultTheme 必须是 system、light 或 dark')
  }
  return value as ThemeMode
}

function asObject(value: unknown, field: string): PlainObject {
  if (!isPlainObject(value)) {
    invalid(`${field} 必须是对象`)
  }
  return value
}

/** Validates `logo` / `background`: an object with optional light/dark URLs. */
function validateImageUrls(value: unknown, field: string): PlainObject | undefined {
  const source = asObject(value, field)
  const result: PlainObject = {}
  for (const side of ['light', 'dark'] as const) {
    if (hasOwn(source, side)) {
      result[side] = validateUrl(source[side], `${field}.${side}`)
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** Validates `theme`: optional light/dark color pairs. */
function validateTheme(value: unknown): PlainObject | undefined {
  const source = asObject(value, 'theme')
  const result: PlainObject = {}
  for (const mode of ['light', 'dark'] as const) {
    if (!hasOwn(source, mode)) {
      continue
    }
    const colors = asObject(source[mode], `theme.${mode}`)
    const validated: PlainObject = {}
    for (const key of ['primary', 'secondary'] as const) {
      if (hasOwn(colors, key)) {
        validated[key] = validateColor(colors[key], `theme.${mode}.${key}`)
      }
    }
    if (Object.keys(validated).length > 0) {
      result[mode] = validated
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** Validates `glassmorphism`: optional 0–100 integer layers. */
function validateGlassmorphism(value: unknown): PlainObject | undefined {
  const source = asObject(value, 'glassmorphism')
  const result: PlainObject = {}
  for (const key of ['appbar', 'filelist', 'preview'] as const) {
    if (hasOwn(source, key)) {
      result[key] = validateInteger(source[key], `glassmorphism.${key}`, 0, 100)
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/** 校验 `readme`：目前只有一个“是否渲染”的开关。 */
function validateReadme(value: unknown): PlainObject | undefined {
  const source = asObject(value, 'readme')
  const result: PlainObject = {}
  if (hasOwn(source, 'enabled')) {
    result.enabled = validateBoolean(source.enabled, 'readme.enabled')
  }
  return Object.keys(result).length > 0 ? result : undefined
}

/**
 * One validator per known top-level field. Unknown fields are ignored: a patch
 * may contain anything, but only the fields listed here are ever stored.
 */
const FIELD_VALIDATORS: Record<string, (value: unknown) => unknown> = {
  title: (value) => validateString(value, 'title', 100),
  logo: (value) => validateImageUrls(value, 'logo'),
  footer: (value) => validateString(value, 'footer', 2000),
  background: (value) => validateImageUrls(value, 'background'),
  theme: validateTheme,
  defaultTheme: validateThemeMode,
  glassmorphism: validateGlassmorphism,
  pageSize: (value) => validateInteger(value, 'pageSize', 10, 500),
  preferPreview: (value) => validateBoolean(value, 'preferPreview'),
  externalViewer: (value) => validateBoolean(value, 'externalViewer'),
  tokenTtlHours: (value) => validateInteger(value, 'tokenTtlHours', 1, 720),
  uploadThresholdMiB: (value) => validateInteger(value, 'uploadThresholdMiB', 5, 500),
  maxFileSizeGiB: (value) => validateInteger(value, 'maxFileSizeGiB', 1, 10),
  zipMemoryLimitMiB: (value) => validateInteger(value, 'zipMemoryLimitMiB', 50, 1000),
  // 保留天数：1–365，默认 7；0 或负数会被拒绝，避免“立刻清空审计”。
  analyticsRetentionDays: (value) => validateInteger(value, 'analyticsRetentionDays', 1, 365),
  readme: validateReadme,
}

/**
 * Returns a clean overrides object containing only known fields with valid
 * values. Throws `ApiError('INVALID_SETTINGS', 400)` for any known field whose
 * value is invalid. Unknown fields are silently dropped.
 */
function validateSiteSettingsPatch(patch: unknown): SettingsOverride {
  if (!isPlainObject(patch)) {
    invalid('设置内容必须是对象')
  }

  const result: SettingsOverride = {}
  for (const [key, validate] of Object.entries(FIELD_VALIDATORS)) {
    if (!hasOwn(patch, key)) {
      continue
    }
    const validated = validate(patch[key])
    if (validated !== undefined) {
      result[key] = validated
    }
  }
  return result
}

/* -------------------------------------------------------------------------- */
/* Persistence and cache                                                      */
/* -------------------------------------------------------------------------- */

interface SettingsCacheEntry {
  settings: SiteSettings
  expiresAt: number
}

let cache: SettingsCacheEntry | null = null

/** Clears the module-level cache. Primarily used by tests and after writes. */
export function clearSettingsCache(): void {
  cache = null
}

/** Reads and parses the stored overrides, or `null` when none are usable. */
async function readOverrides(env: Env): Promise<SettingsOverride | null> {
  const rows = await getDb(env)
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, SETTINGS_KEY))
    .limit(1)

  const value = rows[0]?.value
  if (value === undefined) {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  return isPlainObject(parsed) ? parsed : null
}

/**
 * Returns the merged settings, using the 30-second module cache when warm.
 * Cache misses read the single `settings` row and merge it over the defaults.
 */
export async function getSiteSettings(env: Env): Promise<SiteSettings> {
  const now = Date.now()
  if (cache !== null && cache.expiresAt > now) {
    return cache.settings
  }

  const overrides = await readOverrides(env)
  const merged = mergeSiteSettings(overrides ?? {})
  cache = { settings: merged, expiresAt: now + SETTINGS_CACHE_TTL_MS }
  return merged
}

/**
 * Validates `patch`, deep-merges it into the stored overrides, upserts the
 * `site` row, refreshes the cache and returns the resulting merged settings.
 */
export async function saveSiteSettings(env: Env, patch: unknown): Promise<SiteSettings> {
  const validated = validateSiteSettingsPatch(patch)
  const existing = (await readOverrides(env)) ?? {}
  const overrides = mergeValue(existing, validated) as SettingsOverride

  const value = JSON.stringify(overrides)
  const updatedAt = Date.now()

  await getDb(env)
    .insert(settings)
    .values({ key: SETTINGS_KEY, value, updatedAt })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt },
    })

  const merged = mergeSiteSettings(overrides)
  cache = { settings: merged, expiresAt: updatedAt + SETTINGS_CACHE_TTL_MS }
  return merged
}

/** Deletes the stored overrides, clears the cache and returns the defaults. */
export async function resetSiteSettings(env: Env): Promise<SiteSettings> {
  await getDb(env).delete(settings).where(eq(settings.key, SETTINGS_KEY))

  const defaults = mergeSiteSettings({})
  cache = { settings: defaults, expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS }
  return defaults
}

/* -------------------------------------------------------------------------- */
/* Upload mode                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Presigned uploads need the full R2 S3 credential triple; without it the
 * client must use the Worker-proxied upload path instead.
 */
export function getUploadMode(env: Env): 'presigned' | 'worker' {
  const { R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ACCOUNT_ID } = env
  if (
    typeof R2_ACCESS_KEY_ID === 'string' &&
    R2_ACCESS_KEY_ID !== '' &&
    typeof R2_SECRET_ACCESS_KEY === 'string' &&
    R2_SECRET_ACCESS_KEY !== '' &&
    typeof R2_ACCOUNT_ID === 'string' &&
    R2_ACCOUNT_ID !== ''
  ) {
    return 'presigned'
  }
  return 'worker'
}
