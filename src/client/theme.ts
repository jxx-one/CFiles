import type { ThemeDefinition, ThemeInstance } from 'vuetify'
import type { SiteSettings, ThemeMode } from '../shared/types'

/**
 * 把站点设置里的颜色转换成 Vuetify 主题定义。
 *
 * 这里只提供 primary / secondary，其余颜色（surface、error 等）留给 Vuetify
 * 的内置默认值；createVuetify 会把这份定义深度合并到默认主题上。
 */
export function buildTheme(settings: SiteSettings): {
  light: ThemeDefinition
  dark: ThemeDefinition
} {
  return {
    light: {
      dark: false,
      colors: {
        primary: settings.theme.light.primary,
        secondary: settings.theme.light.secondary,
      },
    },
    dark: {
      dark: true,
      colors: {
        primary: settings.theme.dark.primary,
        secondary: settings.theme.dark.secondary,
      },
    },
  }
}

/** 把 `system` 解析成当前系统实际使用的浅色/深色主题。 */
export function resolveDefaultTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') {
    return mode
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

/** localStorage 键：用户手动选择的明暗主题。 */
export const THEME_STORAGE_KEY = 'cfiles-theme'

export type ThemePreference = 'light' | 'dark'

/** 读取用户手选的明暗主题；没有手选或存储不可用时返回 `null`。 */
export function readThemePreference(): ThemePreference | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY)
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    // 隐私模式等无法读取时按“未手选”处理。
    return null
  }
}

/** 持久化用户手选的明暗主题；写入失败不阻塞切换本身。 */
export function writeThemePreference(preference: ThemePreference): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference)
  } catch {
    // 无法写入时仅在本次会话内生效。
  }
}

/**
 * 手动切换并持久化主题。手选后 `applyTheme` 不会再被站点默认主题覆盖。
 */
export function toggleTheme(theme: ThemeInstance): ThemePreference {
  const next: ThemePreference =
    theme.global.name.value === 'dark' ? 'light' : 'dark'
  writeThemePreference(next)
  theme.change(next)
  return next
}

/** 把一个 URL 包成安全的 CSS `url("…")`；空值返回 `none`。 */
export function cssUrl(value: string): string {
  if (value === '') {
    return 'none'
  }
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `url("${escaped}")`
}

function glassAlpha(value: number): string {
  const clamped = Math.min(100, Math.max(0, value))
  return String(clamped / 100)
}

/**
 * 把背景图和毛玻璃强度写到 CSS 变量上，供布局和后续页面（文件列表、预览）
 * 直接复用；同时更新浏览器标签页标题。
 */
export function applyCssVars(
  settings: SiteSettings,
  root: HTMLElement = document.documentElement,
): void {
  root.style.setProperty('--cfiles-bg-light', cssUrl(settings.background.light))
  root.style.setProperty('--cfiles-bg-dark', cssUrl(settings.background.dark))
  root.style.setProperty('--cfiles-glass-appbar', glassAlpha(settings.glassmorphism.appbar))
  root.style.setProperty(
    '--cfiles-glass-filelist',
    glassAlpha(settings.glassmorphism.filelist),
  )
  root.style.setProperty('--cfiles-glass-preview', glassAlpha(settings.glassmorphism.preview))
  document.title = settings.title || 'CFiles'
}

/**
 * 把颜色写回 Vuetify 已注册的 light / dark 主题，并切换当前主题。
 *
 * 用户手选的主题优先于站点默认主题；没有手选时才按 `defaultTheme`
 * （`system` 会跟随系统明暗）。
 *
 * `theme.change()` 就是 `theme.global.name.value = …` 的官方写法，效果相同，
 * 但不会触发 Vuetify 的弃用警告。
 */
export function applyTheme(theme: ThemeInstance, settings: SiteSettings): void {
  const light = theme.themes.value.light
  const dark = theme.themes.value.dark

  if (light) {
    light.colors.primary = settings.theme.light.primary
    light.colors.secondary = settings.theme.light.secondary
  }
  if (dark) {
    dark.colors.primary = settings.theme.dark.primary
    dark.colors.secondary = settings.theme.dark.secondary
  }

  theme.change(readThemePreference() ?? resolveDefaultTheme(settings.defaultTheme))
}
