import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { createAppRouter } from '../../src/client/router'
import { useAuthStore } from '../../src/client/stores/auth'
import AdminLayout from '../../src/client/layouts/AdminLayout.vue'
import GuestLayout from '../../src/client/layouts/GuestLayout.vue'
import LoginView from '../../src/client/views/LoginView.vue'
import { THEME_STORAGE_KEY } from '../../src/client/theme'

function createTestVuetify() {
  return createVuetify({ components, directives })
}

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
      global: { plugins: [createTestVuetify(), pinia, router] },
    })

    await wrapper.find('input[autocomplete="username"]').setValue('admin')
    await wrapper.find('input[type="password"]').setValue('secret-password')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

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
      global: { plugins: [createTestVuetify(), pinia, router] },
    })

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('请输入账号')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('layouts', () => {
  it('AdminLayout renders all six navigation labels', async () => {
    const pinia = createPinia()
    const auth = useAuthStore(pinia)
    auth.isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/settings')
    await router.isReady()

    const wrapper = mount(
      {
        components: { AdminLayout },
        template: '<v-app><AdminLayout /></v-app>',
      },
      { global: { plugins: [createTestVuetify(), pinia, router] } },
    )
    await flushPromises()

    for (const label of [
      '概览',
      '文件',
      '公开目录',
      '站点设置',
      'WebDAV',
      '系统信息',
    ]) {
      expect(wrapper.text()).toContain(label)
    }
    expect(wrapper.find('[data-testid="theme-toggle"]').exists()).toBe(true)
  })

  it('GuestLayout theme toggle switches the theme and persists the choice', async () => {
    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()
    const vuetify = createTestVuetify()

    const wrapper = mount(
      {
        components: { GuestLayout },
        template: '<v-app><GuestLayout><div>content</div></GuestLayout></v-app>',
      },
      { global: { plugins: [vuetify, pinia, router] } },
    )
    await flushPromises()

    expect(wrapper.find('[data-testid="theme-toggle"]').exists()).toBe(true)
    await wrapper.get('[data-testid="theme-toggle"]').trigger('click')

    expect(vuetify.theme.global.name.value).toBe('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('AdminLayout searches from the app bar with a trimmed query', async () => {
    const pinia = createPinia()
    useAuthStore(pinia).isAdmin = true
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(
      {
        components: { AdminLayout },
        template: '<v-app><AdminLayout /></v-app>',
      },
      { global: { plugins: [createTestVuetify(), pinia, router] } },
    )
    await flushPromises()

    const input = wrapper.get('[data-testid="admin-search"] input')
    await input.setValue('  合同  ')
    await input.trigger('keydown.enter')
    await settle()

    expect(router.currentRoute.value.path).toBe('/search')
    expect(router.currentRoute.value.query.q).toBe('合同')
  })

  it('GuestLayout submits search from the button and ignores empty input', async () => {
    const pinia = createPinia()
    const router = createAppRouter(pinia, createMemoryHistory())
    await router.push('/')
    await router.isReady()

    const wrapper = mount(
      {
        components: { GuestLayout },
        template: '<v-app><GuestLayout><div>content</div></GuestLayout></v-app>',
      },
      { global: { plugins: [createTestVuetify(), pinia, router] } },
    )
    await flushPromises()

    const input = wrapper.get('[data-testid="guest-search"] input')
    await input.setValue('公开资料')
    await wrapper.get('[data-testid="guest-search-button"]').trigger('click')
    await settle()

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

    const wrapper = mount(
      {
        components: { GuestLayout },
        template: '<v-app><GuestLayout><div>content</div></GuestLayout></v-app>',
      },
      { global: { plugins: [createTestVuetify(), pinia, router] } },
    )
    await flushPromises()

    expect(wrapper.text()).toContain('CFiles')
    expect(wrapper.text()).toContain('管理员登录')
    expect(wrapper.text()).not.toContain('站点设置')

    const brand = wrapper
      .findAll('a')
      .find((link) => link.text().includes('CFiles'))
    expect(brand?.attributes('href')).toBe('/')
  })
})
