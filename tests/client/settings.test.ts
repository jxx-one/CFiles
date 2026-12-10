import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import SettingsForm from '../../src/client/components/SettingsForm.vue'
import { useSettingsStore } from '../../src/client/stores/settings'
import {
  THEME_STORAGE_KEY,
  applyCssVars,
  cycleThemeMode,
  initTheme,
  readThemeMode,
  resolveTheme,
  setThemeMode,
  systemPrefersDark,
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

function resetDocumentTheme(): void {
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.classList.remove('dark')
}

beforeEach(() => {
  restoreMatchMedia()
  vi.stubGlobal('localStorage', createMemoryStorage())
})

afterEach(() => {
  restoreMatchMedia()
  vi.unstubAllGlobals()
})

describe('theme helpers', () => {
  it('resolveTheme follows explicit modes and the system preference', () => {
    stubMatchMedia(true)
    expect(resolveTheme('light')).toBe('light')
    expect(resolveTheme('dark')).toBe('dark')
    expect(resolveTheme('auto')).toBe('dark')

    stubMatchMedia(false)
    expect(resolveTheme('auto')).toBe('light')
  })

  it('resolveTheme falls back to light when matchMedia is unavailable', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    })

    expect(systemPrefersDark()).toBe(false)
    expect(resolveTheme('auto')).toBe('light')
  })

  it('applyCssVars writes brand colors, background and glass levels', () => {
    const settings = cloneSettings()
    settings.title = '我的网盘'
    settings.theme.light = { primary: '#101010', secondary: '#202020' }
    settings.background = {
      light: 'https://cdn.example.com/light.jpg',
      dark: '/assets/dark.jpg',
    }
    settings.glassmorphism = { appbar: 50, filelist: 25, preview: 100 }

    const root = document.createElement('div')
    applyCssVars(settings, root)

    expect(root.style.getPropertyValue('--primary')).toBe('#101010')
    expect(root.style.getPropertyValue('--secondary')).toBe('#202020')
    expect(root.style.getPropertyValue('--cfiles-bg')).toBe(
      'url("https://cdn.example.com/light.jpg")',
    )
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

    expect(root.style.getPropertyValue('--cfiles-bg')).toBe('none')
    expect(document.title).toBe('CFiles')
  })

  it('setThemeMode writes data-theme, the dark class and the stored choice', () => {
    resetDocumentTheme()
    stubMatchMedia(false)

    setThemeMode('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(readThemeMode()).toBe('dark')

    setThemeMode('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(readThemeMode()).toBe('light')
  })

  it('auto mode follows the system preference', () => {
    resetDocumentTheme()
    stubMatchMedia(true)

    setThemeMode('auto')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(readThemeMode()).toBe('auto')

    stubMatchMedia(false)
    setThemeMode('auto')
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('cycles light → dark → auto', () => {
    stubMatchMedia(false)
    setThemeMode('light')
    expect(cycleThemeMode()).toBe('dark')
    expect(cycleThemeMode()).toBe('auto')
    expect(cycleThemeMode()).toBe('light')
  })

  it('ignores an invalid stored preference and uses the fallback', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sepia')

    expect(readThemeMode()).toBeNull()
    expect(initTheme('dark')).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})

describe('settings store', () => {
  it('load reads GET /api/settings and updates settings and defaults', async () => {
    const remote = cloneSettings()
    remote.title = '远端站点'
    const defaults = cloneSettings()
    defaults.title = '默认标题'
    const fetchMock = vi.fn(async (_input: unknown) =>
      jsonResponse({ settings: remote, defaults }),
    )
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

async function mountForm(settings: SiteSettings = cloneSettings()) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/readmes', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()

  return mount(SettingsForm, {
    props: { modelValue: settings },
    global: { plugins: [createPinia(), router] },
  })
}

describe('SettingsForm', () => {
  it('rejects an invalid color and disables saving', async () => {
    const wrapper = await mountForm()

    await wrapper.get('[data-testid="primary"]').setValue('red')
    await flushPromises()

    expect(wrapper.text()).toContain('#RRGGBB')
    expect(wrapper.get('[data-testid="save"]').attributes('disabled')).toBeDefined()
  })

  it('rejects a javascript: logo URL and disables saving', async () => {
    const wrapper = await mountForm()

    await wrapper
      .get('[data-testid="logo-light"]')
      .setValue('javascript:alert(1)')
    await flushPromises()

    expect(wrapper.text()).toContain('http:// 或 https://')
    expect(wrapper.get('[data-testid="save"]').attributes('disabled')).toBeDefined()
  })

  it('clamps a pageSize below the server minimum instead of saving it', async () => {
    const wrapper = await mountForm()

    const input = wrapper.get('[data-testid="pageSize"] input')
    await input.setValue('0')
    await flushPromises()

    // el-input-number 会把越界输入夹到 min，非法值根本进不到草稿里。
    expect((input.element as HTMLInputElement).value).toBe('10')
    expect(wrapper.get('[data-testid="save"]').attributes('disabled')).toBeUndefined()
  })

  it('emits save with the edited draft', async () => {
    const wrapper = await mountForm()

    await wrapper.get('[data-testid="title"]').setValue('新的站点标题')
    await flushPromises()
    await wrapper.get('[data-testid="save"]').trigger('click')

    const events = wrapper.emitted('save')
    expect(events).toBeTruthy()
    const payload = events?.[0]?.[0] as SiteSettings
    expect(payload.title).toBe('新的站点标题')
  })

  it('emits preview when a field changes', async () => {
    const wrapper = await mountForm()

    await wrapper.get('[data-testid="title"]').setValue('实时预览')
    await flushPromises()

    const events = wrapper.emitted('preview')
    expect(events).toBeTruthy()
    const payload = events?.at(-1)?.[0] as SiteSettings
    expect(payload.title).toBe('实时预览')
  })

  it('does not emit preview while the draft is invalid', async () => {
    const wrapper = await mountForm()
    expect(wrapper.emitted('preview')).toBeUndefined()

    await wrapper.get('[data-testid="primary"]').setValue('red')
    await flushPromises()
    expect(wrapper.emitted('preview')).toBeUndefined()

    await wrapper.get('[data-testid="primary"]').setValue('#123456')
    await flushPromises()

    const events = wrapper.emitted('preview')
    expect(events).toBeTruthy()
    const payload = events?.at(-1)?.[0] as SiteSettings
    expect(payload.theme.light.primary).toBe('#123456')
  })

  it('emits reset when the reset button is clicked', async () => {
    const wrapper = await mountForm()

    await wrapper.get('[data-testid="reset"]').trigger('click')

    expect(wrapper.emitted('reset')).toHaveLength(1)
  })

  it('saves the directory README switch with the rest of the settings', async () => {
    const wrapper = await mountForm()

    await wrapper.get('[data-testid="readmeEnabled"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="save"]').trigger('click')
    const payload = wrapper.emitted('save')?.[0]?.[0] as SiteSettings
    expect(payload.readme.enabled).toBe(false)
  })
})
