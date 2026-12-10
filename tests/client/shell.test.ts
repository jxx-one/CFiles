import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppRouter } from '../../src/client/router'
import { useAuthStore } from '../../src/client/stores/auth'
import { useSettingsStore } from '../../src/client/stores/settings'
import AppShell from '../../src/client/layouts/AppShell.vue'
import GuestLayout from '../../src/client/layouts/GuestLayout.vue'
import LoginView from '../../src/client/views/LoginView.vue'
import { THEME_STORAGE_KEY, setThemeMode } from '../../src/client/theme'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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

/** Waits for the router's async navigation. */
async function settle(): Promise<void> {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await flushPromises()
}

/**
 * 视图是路由懒加载的，动态 import 会比一个宏任务更慢。
 * 这里轮询到目标路径出现为止，避免靠固定次数 flush 造成的偶发失败。
 */
async function waitForPath(
  router: { currentRoute: { value: { path: string } } },
  expected: string,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await settle()
    if (router.currentRoute.value.path === expected) {
      return
    }
  }
}

beforeEach(() => {
  // 用内存实现替换 localStorage，避免依赖 Node 的实验性实现并隔离测试状态。
  vi.stubGlobal('localStorage', createMemoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('router guards', () => {
  it('redirects a guest from /settings to /login with a redirect query', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ authenticated: false, isAdmin: false })),
    )
    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())

    await router.push('/settings')
    await router.isReady()

    expect(router.currentRoute.value.path).toBe('/login')
    expect(router.currentRoute.value.query.redirect).toBe('/settings')
  })

  it('lets an admin reach /settings', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ authenticated: true, isAdmin: true })),
    )
    const pinia = createPinia()
    const auth = useAuthStore(pinia)
    auth.isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())

    await router.push('/settings')
    await router.isReady()

    expect(router.currentRoute.value.path).toBe('/settings')
    expect(router.currentRoute.value.meta.admin).toBe(true)
  })
})

describe('LoginView', () => {
  it('posts the account and password, updates the store and redirects home', async () => {
    const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
      if (String(input) === '/api/auth/login') {
        return jsonResponse({ ok: true })
      }
      return jsonResponse({ authenticated: false, isAdmin: false })
    })
    vi.stubGlobal('fetch', fetchMock)

    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/login')
    await router.isReady()

    const wrapper = mount(LoginView, {
      global: { plugins: [pinia, router] },
    })

    await wrapper.find('input[autocomplete="username"]').setValue('admin')
    await wrapper.find('input[autocomplete="current-password"]').setValue('secret-password')
    await wrapper.find('form').trigger('submit')
    await waitForPath(router, '/')

    const loginCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === '/api/auth/login',
    )
    expect(loginCall).toBeTruthy()
    const init = loginCall?.[1] as RequestInit | undefined
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({
      username: 'admin',
      password: 'secret-password',
    })

    expect(useAuthStore(pinia).isAdmin).toBe(true)
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('shows a validation message and sends no request for an empty account', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/login')
    await router.isReady()

    const wrapper = mount(LoginView, {
      global: { plugins: [pinia, router] },
    })

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('请输入账号')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('layouts', () => {
  it('AppShell renders the navigation groups, theme toggle and user menu', async () => {
    const pinia = createPinia()
    const auth = useAuthStore(pinia)
    auth.isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/settings')
    await router.isReady()

    const wrapper = mount(AppShell, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    for (const label of [
      '总览',
      '文件',
      '搜索',
      '公开目录',
      '站点设置',
      'WebDAV',
      '系统信息',
    ]) {
      expect(wrapper.text()).toContain(label)
    }
    expect(wrapper.find('[data-testid="theme-toggle"]').exists()).toBe(true)
  })

  it('AppShell theme toggle cycles light → dark → auto and persists', async () => {
    setThemeMode('light')
    localStorage.removeItem(THEME_STORAGE_KEY)

    const pinia = createPinia()
    useAuthStore(pinia).isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(AppShell, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    const toggle = wrapper.get('[data-testid="theme-toggle"]')
    await toggle.trigger('click')

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')

    await toggle.trigger('click')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('auto')

    await toggle.trigger('click')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
  })

  it('AppShell opens and closes the mobile navigation drawer', async () => {
    const pinia = createPinia()
    useAuthStore(pinia).isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(AppShell, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    // 窄屏没有常驻侧栏，必须有一个能打开导航的按钮（get 找不到会直接抛错）。
    const toggle = wrapper.get('[data-testid="nav-toggle"]')
    expect(wrapper.find('.sidebar').classes()).not.toContain('is-mobile-open')

    await toggle.trigger('click')
    expect(wrapper.find('.sidebar').classes()).toContain('is-mobile-open')
    expect(wrapper.find('[data-testid="nav-backdrop"]').exists()).toBe(true)

    // 点遮罩收起抽屉。
    await wrapper.get('[data-testid="nav-backdrop"]').trigger('click')
    expect(wrapper.find('.sidebar').classes()).not.toContain('is-mobile-open')
  })

  it('AppShell closes the mobile drawer after navigating', async () => {
    const pinia = createPinia()
    useAuthStore(pinia).isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(AppShell, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    await wrapper.get('[data-testid="nav-toggle"]').trigger('click')
    expect(wrapper.find('.sidebar').classes()).toContain('is-mobile-open')

    await router.push('/files')
    await waitForPath(router, '/files')

    expect(wrapper.find('.sidebar').classes()).not.toContain('is-mobile-open')
  })

  it('GuestLayout theme toggle switches the theme and persists the choice', async () => {
    setThemeMode('light')
    localStorage.removeItem(THEME_STORAGE_KEY)

    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(GuestLayout, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="theme-toggle"]').exists()).toBe(true)
    await wrapper.get('[data-testid="theme-toggle"]').trigger('click')

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('AppShell searches from the app bar with a trimmed query', async () => {
    const pinia = createPinia()
    useAuthStore(pinia).isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(AppShell, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    const input = wrapper.get('[data-testid="admin-search"] input')
    await input.setValue('  合同  ')
    await input.trigger('keydown.enter')
    await waitForPath(router, '/search')

    expect(router.currentRoute.value.path).toBe('/search')
    expect(router.currentRoute.value.query.q).toBe('合同')
  })

  it('GuestLayout submits search from the button and ignores empty input', async () => {
    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(GuestLayout, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    const input = wrapper.get('[data-testid="guest-search"]')
    await input.setValue('公开资料')
    await wrapper.get('[data-testid="guest-search-button"]').trigger('click')
    await waitForPath(router, '/search')

    expect(router.currentRoute.value.path).toBe('/search')
    expect(router.currentRoute.value.query.q).toBe('公开资料')

    await router.push('/')
    await settle()
    await input.setValue('   ')
    await input.trigger('keydown.enter')
    await settle()

    expect(router.currentRoute.value.path).toBe('/')
  })

  it('GuestLayout renders the brand link to the guest home and no admin navigation', async () => {
    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(GuestLayout, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('云窝窝')
    expect(wrapper.text()).toContain('管理员登录')
    expect(wrapper.text()).not.toContain('站点设置')

    const brand = wrapper
      .findAll('a')
      .find((link) => link.text().includes('云窝窝'))
    expect(brand?.attributes('href')).toBe('/')
  })

  it('GuestLayout renders the footer as HTML instead of escaping the tags', async () => {
    const pinia = createPinia()
    const settings = useSettingsStore(pinia)
    settings.apply({
      ...settings.settings,
      footer: '<p align="center">✨ 云窝窝 · Made with ❤️ &amp; ☕ ✨</p>',
    })

    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(GuestLayout, {
      slots: { default: '<div>content</div>' },
      global: { plugins: [pinia, router] },
    })
    await flushPromises()

    const footer = wrapper.find('[data-testid="site-footer"]')
    expect(footer.exists()).toBe(true)
    // 标签被渲染成元素，而不是以文本形式显示出来。
    expect(footer.html()).toContain('<p align="center">')
    expect(footer.text()).toContain('✨ 云窝窝 · Made with ❤️ & ☕ ✨')
    expect(footer.text()).not.toContain('<p')
  })
})
