import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import SettingsForm from '../../src/client/components/SettingsForm.vue'
import { useSettingsStore } from '../../src/client/stores/settings'
import {
  THEME_STORAGE_KEY,
  applyCssVars,
  applyTheme,
  buildTheme,
  readThemePreference,
  resolveDefaultTheme,
  toggleTheme,
} from '../../src/client/theme'
import { defaultSiteSettings } from '../../src/shared/site-config'
import type { SiteSettings } from '../../src/shared/types'

function cloneSettings(settings: SiteSettings = defaultSiteSettings): SiteSettings {
  return JSON.parse(JSON.stringify(settings)) as SiteSettings
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key)
    },
    setItem: (key: string, value: string) => {
      data.set(key, String(value))
    },
  }
}

function createTestVuetify() {
  return createVuetify({ components, directives })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const originalMatchMedia = window.matchMedia

function stubMatchMedia(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function restoreMatchMedia(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  })
}

beforeEach(() => {
  restoreMatchMedia()
})

afterEach(() => {
  restoreMatchMedia()
  vi.unstubAllGlobals()
})

describe('theme helpers', () => {
  it('buildTheme maps the configured colors into Vuetify light and dark themes', () => {
    const settings = cloneSettings()
    settings.theme.light = { primary: '#112233', secondary: '#445566' }
    settings.theme.dark = { primary: '#778899', secondary: '#aabbcc' }

    const theme = buildTheme(settings)

    expect(theme.light.dark).toBe(false)
    expect(theme.light.colors).toMatchObject({
      primary: '#112233',
      secondary: '#445566',
    })
    expect(theme.dark.dark).toBe(true)
    expect(theme.dark.colors).toMatchObject({
      primary: '#778899',
      secondary: '#aabbcc',
    })
  })

  it('resolveDefaultTheme follows explicit modes and the system preference', () => {
    expect(resolveDefaultTheme('light')).toBe('light')
    expect(resolveDefaultTheme('dark')).toBe('dark')

    stubMatchMedia(true)
    expect(resolveDefaultTheme('system')).toBe('dark')

    stubMatchMedia(false)
    expect(resolveDefaultTheme('system')).toBe('light')
  })

  it('resolveDefaultTheme falls back to light when matchMedia is unavailable', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    })

    expect(resolveDefaultTheme('system')).toBe('light')
  })

  it('applyCssVars writes backgrounds, glass levels and the document title', () => {
    const settings = cloneSettings()
    settings.title = '我的网盘'
    settings.background = {
      light: 'https://cdn.example.com/light.jpg',
      dark: '/assets/dark.jpg',
    }
    settings.glassmorphism = { appbar: 50, filelist: 25, preview: 100 }

    const root = document.createElement('div')
    applyCssVars(settings, root)

    expect(root.style.getPropertyValue('--cfiles-bg-light')).toBe(
      'url("https://cdn.example.com/light.jpg")',
    )
    expect(root.style.getPropertyValue('--cfiles-bg-dark')).toBe('url("/assets/dark.jpg")')
    expect(root.style.getPropertyValue('--cfiles-glass-appbar')).toBe('0.5')
    expect(root.style.getPropertyValue('--cfiles-glass-filelist')).toBe('0.25')
    expect(root.style.getPropertyValue('--cfiles-glass-preview')).toBe('1')
    expect(document.title).toBe('我的网盘')
  })

  it('applyCssVars clears empty backgrounds and falls back to the CFiles title', () => {
    const settings = cloneSettings()
    settings.title = ''
    settings.background = { light: '', dark: '' }

    const root = document.createElement('div')
    applyCssVars(settings, root)

    expect(root.style.getPropertyValue('--cfiles-bg-light')).toBe('none')
    expect(root.style.getPropertyValue('--cfiles-bg-dark')).toBe('none')
    expect(document.title).toBe('CFiles')
  })

  it('applyTheme updates Vuetify theme colors and the active theme name', () => {
    const settings = cloneSettings()
    settings.theme.light = { primary: '#101010', secondary: '#202020' }
    settings.theme.dark = { primary: '#303030', secondary: '#404040' }
    settings.defaultTheme = 'dark'

    const vuetify = createTestVuetify()
    applyTheme(vuetify.theme, settings)

    expect(vuetify.theme.themes.value.light?.colors.primary).toBe('#101010')
    expect(vuetify.theme.themes.value.light?.colors.secondary).toBe('#202020')
    expect(vuetify.theme.themes.value.dark?.colors.primary).toBe('#303030')
    expect(vuetify.theme.themes.value.dark?.colors.secondary).toBe('#404040')
    expect(vuetify.theme.global.name.value).toBe('dark')
  })

  it('toggleTheme switches the active theme and persists the preference', () => {
    vi.stubGlobal('localStorage', createMemoryStorage())
    const vuetify = createTestVuetify()
    expect(vuetify.theme.global.name.value).toBe('light')

    expect(toggleTheme(vuetify.theme)).toBe('dark')
    expect(vuetify.theme.global.name.value).toBe('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(readThemePreference()).toBe('dark')

    expect(toggleTheme(vuetify.theme)).toBe('light')
    expect(vuetify.theme.global.name.value).toBe('light')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
  })

  it('applyTheme respects an explicit preference over the site default', () => {
    vi.stubGlobal('localStorage', createMemoryStorage())
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')

    const settings = cloneSettings()
    settings.defaultTheme = 'light'
    const vuetify = createTestVuetify()

    applyTheme(vuetify.theme, settings)

    expect(vuetify.theme.global.name.value).toBe('dark')
  })

  it('ignores an invalid stored preference', () => {
    vi.stubGlobal('localStorage', createMemoryStorage())
    localStorage.setItem(THEME_STORAGE_KEY, 'sepia')

    expect(readThemePreference()).toBeNull()

    const settings = cloneSettings()
    settings.defaultTheme = 'dark'
    const vuetify = createTestVuetify()
    applyTheme(vuetify.theme, settings)

    expect(vuetify.theme.global.name.value).toBe('dark')
  })
})

describe('settings store', () => {
  it('load reads GET /api/settings and updates settings and defaults', async () => {
    const remote = cloneSettings()
    remote.title = '远端站点'
    const defaults = cloneSettings()
    defaults.title = '默认标题'
    const fetchMock = vi.fn(async (_input: unknown) => jsonResponse({ settings: remote, defaults }))
    vi.stubGlobal('fetch', fetchMock)

    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useSettingsStore()

    await store.load()

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/settings')
    expect(store.settings.title).toBe('远端站点')
    expect(store.defaults.title).toBe('默认标题')
    expect(store.loaded).toBe(true)
  })

  it('save PUTs the settings body and applies the server response', async () => {
    const responseSettings = cloneSettings()
    responseSettings.title = '服务端结果'
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) =>
      jsonResponse({ settings: responseSettings }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useSettingsStore()

    const next = cloneSettings()
    next.title = '新标题'

    await store.save(next)

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/settings')
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toEqual(next)

    expect(store.settings.title).toBe('服务端结果')
    // apply() 拷贝到 store 自己的对象，不能反过来修改接口返回的对象。
    expect(store.settings).not.toBe(responseSettings)
    expect(next.title).toBe('新标题')
  })

  it('reset POSTs /api/settings/reset and applies the returned defaults', async () => {
    const resetSettings = cloneSettings()
    resetSettings.title = 'CFiles'
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) =>
      jsonResponse({ settings: resetSettings }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useSettingsStore()
    store.apply({ ...cloneSettings(), title: '已被修改' })

    await store.reset()

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/settings/reset')
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined
    expect(init?.method).toBe('POST')
    expect(store.settings.title).toBe('CFiles')
  })

  it('setPreview changes effective and clearPreview restores the saved settings', () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useSettingsStore()

    const saved = cloneSettings()
    saved.title = '已保存标题'
    store.apply(saved)

    const draft = cloneSettings()
    draft.title = '预览标题'
    draft.background.light = 'https://example.com/preview.jpg'
    store.setPreview(draft)

    expect(store.effective.title).toBe('预览标题')
    expect(store.effective.background.light).toBe(
      'https://example.com/preview.jpg',
    )
    expect(store.settings.title).toBe('已保存标题')

    // 预览是拷贝，外部再改草稿不能影响已经生效的预览。
    draft.title = '之后又改了'
    expect(store.effective.title).toBe('预览标题')

    store.clearPreview()

    expect(store.effective.title).toBe('已保存标题')
    expect(store.effective.background.light).toBe('')
  })
})

function mountForm(settings: SiteSettings = cloneSettings()) {
  return mount(SettingsForm, {
    props: { modelValue: settings },
    global: { plugins: [createTestVuetify(), createPinia()] },
  })
}

describe('SettingsForm', () => {
  it('rejects an invalid color and disables saving', async () => {
    const wrapper = mountForm()

    await wrapper.get('[data-testid="primary"] input').setValue('red')
    await flushPromises()

    expect(wrapper.text()).toContain('#RRGGBB')
    expect(wrapper.get('[data-testid="save"]').attributes('disabled')).toBeDefined()
  })

  it('rejects a javascript: logo URL and disables saving', async () => {
    const wrapper = mountForm()

    await wrapper.get('[data-testid="logo-light"] input').setValue('javascript:alert(1)')
    await flushPromises()

    expect(wrapper.text()).toContain('http:// 或 https://')
    expect(wrapper.get('[data-testid="save"]').attributes('disabled')).toBeDefined()
  })

  it('rejects a pageSize below the server minimum', async () => {
    const wrapper = mountForm()

    await wrapper.get('[data-testid="pageSize"] input').setValue('0')
    await flushPromises()

    expect(wrapper.text()).toContain('10–500')
    expect(wrapper.get('[data-testid="save"]').attributes('disabled')).toBeDefined()
  })

  it('emits save with the edited draft', async () => {
    const wrapper = mountForm()

    await wrapper.get('[data-testid="title"] input').setValue('新的站点标题')
    await flushPromises()
    await wrapper.get('[data-testid="save"]').trigger('click')

    const events = wrapper.emitted('save')
    expect(events).toBeTruthy()
    const payload = events?.[0]?.[0] as SiteSettings
    expect(payload.title).toBe('新的站点标题')
  })

  it('emits preview when a field changes', async () => {
    const wrapper = mountForm()

    await wrapper.get('[data-testid="title"] input').setValue('实时预览')
    await flushPromises()

    const events = wrapper.emitted('preview')
    expect(events).toBeTruthy()
    const payload = events?.at(-1)?.[0] as SiteSettings
    expect(payload.title).toBe('实时预览')
  })

  it('does not emit preview while the draft is invalid', async () => {
    const wrapper = mountForm()
    expect(wrapper.emitted('preview')).toBeUndefined()

    await wrapper.get('[data-testid="primary"] input').setValue('red')
    await flushPromises()
    expect(wrapper.emitted('preview')).toBeUndefined()

    await wrapper.get('[data-testid="primary"] input').setValue('#123456')
    await flushPromises()

    const events = wrapper.emitted('preview')
    expect(events).toBeTruthy()
    const payload = events?.at(-1)?.[0] as SiteSettings
    expect(payload.theme.light.primary).toBe('#123456')
  })

  it('emits reset when the reset button is clicked', async () => {
    const wrapper = mountForm()

    await wrapper.get('[data-testid="reset"]').trigger('click')

    expect(wrapper.emitted('reset')).toHaveLength(1)
  })
})
