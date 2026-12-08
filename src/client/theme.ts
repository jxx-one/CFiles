import { computed, ref } from 'vue'
import type { SiteSettings, ThemeMode as SiteThemeMode } from '../shared/types'

/**
 * 三主题系统：light / dark / auto（跟随系统）。
 *
 * - `mode` 是用户选择，持久化在 localStorage（键 `ui-theme`）。
 * - `theme` 是实际生效的明暗，写到 `<html data-theme>`。
 * - 首屏由 `index.html` 里的同步脚本决定，这里只负责后续切换与监听。
 *
 * 站点设置里的 `defaultTheme`（system/light/dark）作为没有用户选择时的兜底。
 */

export type ThemeMode = 'light' | 'dark' | 'auto'

/** localStorage 键：用户手动选择的三态主题。 */
export const THEME_STORAGE_KEY = 'ui-theme'

/** URL 调试参数里的主题覆盖，只用于截图/联调，不写入存储。 */
export function readThemeOverride(): ThemeMode | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    const value = new URLSearchParams(window.location.search).get('theme')
    return value === 'light' || value === 'dark' || value === 'auto'
      ? value
      : null
  } catch {
    return null
  }
}

/** 读取已持久化的用户选择；没有或存储不可用时返回 `null`。 */
export function readThemeMode(): ThemeMode | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY)
    return value === 'light' || value === 'dark' || value === 'auto'
      ? value
      : null
  } catch {
    return null
  }
}

/** 持久化用户选择；写入失败不阻塞切换本身。 */
export function writeThemeMode(mode: ThemeMode): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode)
  } catch {
    // 隐私模式等无法写入时仅在本次会话内生效。
  }
}

/** 把站点设置的默认主题（system 语义）转换成三态之一。 */
export function fromSiteTheme(mode: SiteThemeMode): ThemeMode {
  return mode === 'system' ? 'auto' : mode
}

/** 当前系统是否偏好深色。 */
export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** 把用户选择解析成实际明暗。 */
export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'auto') {
    return systemPrefersDark() ? 'dark' : 'light'
  }
  return mode
}

/**
 * 把明暗写到 `<html>` 上。`color-scheme` 由 CSS 变量作用域负责，
 * 这里只切换 data-theme，EP 的深色变量依赖 `.dark` 类名，因此两者同步写。
 */
export function applyThemeToDocument(theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') {
    return
  }
  const root = document.documentElement
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark')
}

const mode = ref<ThemeMode>('light')
const resolved = ref<'light' | 'dark'>('light')
const initialized = ref(false)

let mediaQuery: MediaQueryList | null = null
let stopListening: (() => void) | null = null

function sync(): void {
  // 调试参数优先级最高，但不写存储。
  const override = readThemeOverride()
  const next = override ?? mode.value
  resolved.value = resolveTheme(next)
  applyThemeToDocument(resolved.value)
  document.documentElement.dataset.themeMode = next
}

function listenSystem(): void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return
  }
  stopListening?.()
  mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
  const handler = (): void => {
    if (mode.value !== 'auto') {
      return
    }
    resolved.value = systemPrefersDark() ? 'dark' : 'light'
    applyThemeToDocument(resolved.value)
  }
  mediaQuery.addEventListener('change', handler)
  stopListening = () => mediaQuery?.removeEventListener('change', handler)
}

/**
 * 初始化主题：以存储值为准，没有存储时用站点默认主题兜底。
 * 只应在启动时调用一次；`<head>` 脚本已经做过第一帧，这里只做状态同步。
 */
export function initTheme(fallback: ThemeMode = 'light'): ThemeMode {
  const stored = readThemeMode()
  mode.value = stored ?? fallback
  if (!initialized.value) {
    listenSystem()
    initialized.value = true
  }
  sync()
  return mode.value
}

/** 设置主题并持久化（调试参数覆盖不会写入存储）。 */
export function setThemeMode(next: ThemeMode): void {
  mode.value = next
  if (readThemeOverride() === null) {
    writeThemeMode(next)
  }
  sync()
}

/** 三态循环：light → dark → auto → light。 */
export function cycleThemeMode(): ThemeMode {
  const order: ThemeMode[] = ['light', 'dark', 'auto']
  const next = order[(order.indexOf(mode.value) + 1) % order.length] ?? 'light'
  setThemeMode(next)
  return next
}

/** 主题按钮需要的状态与动作。 */
export function useTheme() {
  const isDark = computed(() => resolved.value === 'dark')

  return {
    mode: computed(() => mode.value),
    resolved: computed(() => resolved.value),
    isDark,
    initTheme,
    setMode: setThemeMode,
    cycle: cycleThemeMode,
  }
}

/* -------------------------------------------------------------------------- */
/* 站点设置的 CSS 变量与标题                                                   */
/* -------------------------------------------------------------------------- */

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
 * 把站点设置（品牌色、背景图、毛玻璃、标题）写到 CSS 变量上。
 *
 * 品牌色只在浅色用 `theme.light`、深色用 `theme.dark`；因为两套值可能不同，
 * 分别写到对应主题作用域需要 `<style>` 注入，这里保持单一来源：
 * 由当前生效主题决定写入哪一组，主题切换时重新调用。
 */
export function applyCssVars(
  settings: SiteSettings,
  root: HTMLElement = document.documentElement,
): void {
  const current = resolveTheme(readThemeOverride() ?? mode.value)
  const brand = current === 'dark' ? settings.theme.dark : settings.theme.light
  const background =
    current === 'dark' ? settings.background.dark : settings.background.light

  root.style.setProperty('--primary', brand.primary)
  root.style.setProperty('--secondary', brand.secondary)
  root.style.setProperty('--primary-weak', `color-mix(in srgb, ${brand.primary} 12%, var(--bg-card))`)
  root.style.setProperty(
    '--grad-primary',
    `linear-gradient(135deg, ${brand.primary}, ${brand.secondary})`,
  )
  root.style.setProperty('--cfiles-bg', cssUrl(background))
  root.style.setProperty('--cfiles-glass-appbar', glassAlpha(settings.glassmorphism.appbar))
  root.style.setProperty(
    '--cfiles-glass-filelist',
    glassAlpha(settings.glassmorphism.filelist),
  )
  root.style.setProperty('--cfiles-glass-preview', glassAlpha(settings.glassmorphism.preview))
  document.title = settings.title || 'CFiles'
}

/** 便捷：读取当前生效的 CSS 变量值（图表重绘用）。 */
export function cssVar(name: string): string {
  if (typeof document === 'undefined') {
    return ''
  }
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}
