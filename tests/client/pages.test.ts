import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Component } from 'vue'
import {
  createMemoryHistory,
  createRouter,
  type Router,
} from 'vue-router'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import { createAppRouter } from '../../src/client/router'
import { useAuthStore } from '../../src/client/stores/auth'
import { useSettingsStore } from '../../src/client/stores/settings'
import ReadmePanel from '../../src/client/components/ReadmePanel.vue'
import StatCard from '../../src/client/components/StatCard.vue'
import DashboardView from '../../src/client/views/DashboardView.vue'
import HomeView from '../../src/client/views/HomeView.vue'
import PublicDirsView from '../../src/client/views/PublicDirsView.vue'
import SearchView from '../../src/client/views/SearchView.vue'
import SystemView from '../../src/client/views/SystemView.vue'
import { defaultSiteSettings } from '../../src/shared/site-config'
import type {
  FileEntry,
  SearchItem,
  SearchResponse,
  SiteSettings,
  StatsResponse,
} from '../../src/shared/types'

function createTestVuetify() {
  return createVuetify({ components, directives })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function fileEntry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: 'file.txt',
    path: '/file.txt',
    kind: 'file',
    size: 1024,
    contentType: 'text/plain',
    updatedAt: Date.UTC(2026, 0, 2, 3, 4),
    isPublic: false,
    inheritedPublic: false,
    canPreview: true,
    ...overrides,
  }
}

function folderEntry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: 'folder',
    path: '/folder',
    kind: 'folder',
    size: 0,
    contentType: null,
    updatedAt: Date.UTC(2026, 0, 2, 3, 4),
    isPublic: true,
    inheritedPublic: false,
    canPreview: false,
    ...overrides,
  }
}

const Dummy = { template: '<div />' }

/** 测试里把 v-dialog 直接渲染到当前 wrapper，便于断言内容。 */
const VDialogStub: Component = {
  props: { modelValue: Boolean },
  template:
    '<div v-if="modelValue" data-testid="dialog-stub"><slot /></div>',
}

/** Waits for the router's async navigation and any resulting reload. */
async function settle(): Promise<void> {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await flushPromises()
}

function createTestRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Dummy },
      { path: '/login', name: 'login', component: Dummy },
      { path: '/public', name: 'public', component: Dummy },
      { path: '/search', name: 'search', component: Dummy },
      { path: '/settings', name: 'settings', component: Dummy },
      { path: '/webdav', name: 'webdav', component: Dummy },
      { path: '/files/:path(.*)', name: 'files-path', component: Dummy },
    ],
  })
}

interface MountViewOptions {
  path?: string
  isAdmin?: boolean
  setup?: (pinia: ReturnType<typeof createPinia>) => void
  stubs?: Record<string, Component | boolean>
}

async function mountView(
  component: Parameters<typeof mount>[0],
  props: Record<string, unknown> = {},
  options: MountViewOptions = {},
) {
  const pinia = createPinia()
  if (options.isAdmin !== undefined) {
    useAuthStore(pinia).isAdmin = options.isAdmin
  }
  options.setup?.(pinia)

  const router = createTestRouter()
  await router.push(options.path ?? '/')
  await router.isReady()

  const wrapper = mount(component, {
    props,
    global: {
      plugins: [createTestVuetify(), pinia, router],
      stubs: options.stubs,
    },
  })
  await flushPromises()

  return { wrapper, router, pinia }
}

function searchItem(overrides: Partial<SearchItem> = {}): SearchItem {
  return {
    ...fileEntry(),
    displayPath: '/file.txt',
    ...overrides,
  }
}

function searchResponse(
  items: SearchItem[],
  overrides: Partial<SearchResponse> = {},
): SearchResponse {
  return {
    q: '文',
    items,
    total: items.length,
    page: 1,
    pageSize: 100,
    ...overrides,
  }
}

function statsResponse(overrides: Partial<StatsResponse> = {}): StatsResponse {
  return {
    fileCount: 42,
    folderCount: 7,
    totalSize: 5 * 1024 * 1024,
    publicFolderCount: 3,
    recent: [
      fileEntry({ name: '报告.pdf', path: '/文档/报告.pdf' }),
    ],
    byType: {
      images: 1024 * 1024,
      videos: 2 * 1024 * 1024,
      audio: 0,
      documents: 1024 * 1024,
      other: 1024 * 1024,
    },
    ...overrides,
  }
}

beforeEach(() => {
  // happy-dom 没有实现 visualViewport，Vuetify 的浮层定位需要它存在。
  vi.stubGlobal('visualViewport', {
    width: 1024,
    height: 768,
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    scale: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('StatCard', () => {
  it('renders its label and value', async () => {
    const { wrapper } = await mountView(StatCard, {
      icon: 'mdi-file-multiple',
      label: '文件总数',
      value: 128,
      hint: '含所有目录',
    })

    expect(wrapper.text()).toContain('文件总数')
    expect(wrapper.text()).toContain('128')
    expect(wrapper.text()).toContain('含所有目录')
  })
})

describe('DashboardView', () => {
  it('renders four stat cards and recent rows from GET /api/stats', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === '/api/stats') {
        return jsonResponse(statsResponse())
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountView(DashboardView)

    const text = wrapper.text()
    expect(text).toContain('文件总数')
    expect(text).toContain('文件夹总数')
    expect(text).toContain('已用空间')
    expect(text).toContain('公开目录')
    expect(text).toContain('42')

    const rows = wrapper.findAll('[data-testid="recent-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.text()).toContain('报告.pdf')

    const links = wrapper.findAll('[data-testid="quick-link"]')
    expect(links).toHaveLength(4)
    const labels = links.map((link) => link.text())
    expect(labels).toEqual(
      expect.arrayContaining(['文件管理', '公开目录', '站点设置', 'WebDAV']),
    )
    const hrefs = links.map((link) => link.attributes('href'))
    expect(hrefs).toEqual(
      expect.arrayContaining(['/files', '/public', '/settings', '/webdav']),
    )
  })

  it('navigates to the parent directory when a recent row is clicked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(statsResponse())),
    )

    const { wrapper, router } = await mountView(DashboardView)

    await wrapper.get('[data-testid="recent-row"]').trigger('click')
    await settle()

    expect(router.currentRoute.value.fullPath).toBe(
      '/files/%E6%96%87%E6%A1%A3',
    )
    expect(router.currentRoute.value.params.path).toBe('文档')
  })
})

describe('PublicDirsView', () => {
  it('lists public roots and sends PATCH /api/file with the unpublish body', async () => {
    let roots = [
      folderEntry({ name: '公开资料', path: '/公开资料', isPublic: true }),
    ]
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost')
        if (url.pathname === '/api/public-roots') {
          return jsonResponse({ items: roots })
        }
        if (url.pathname === '/api/file' && init?.method === 'PATCH') {
          roots = []
          return jsonResponse({
            entry: folderEntry({
              name: '公开资料',
              path: '/公开资料',
              isPublic: false,
            }),
          })
        }
        return jsonResponse({})
      },
    )
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountView(PublicDirsView, {}, { isAdmin: true })

    expect(wrapper.text()).toContain('公开资料')
    expect(wrapper.text()).toContain('/公开资料')

    await wrapper.get('[data-testid="unpublish"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="confirm-unpublish"]').trigger('click')
    await flushPromises()

    const patchCall = fetchMock.mock.calls.find(
      ([input, init]) =>
        new URL(String(input), 'http://localhost').pathname === '/api/file' &&
        init?.method === 'PATCH',
    )
    expect(patchCall).toBeTruthy()
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
      path: '/公开资料',
      isPublic: false,
    })

    // 成功后刷新列表，这里返回空，页面应显示空状态。
    await flushPromises()
    expect(wrapper.text()).toContain('还没有公开目录')
  })
})

describe('SystemView', () => {
  it('shows upload mode and build info from GET /api/config', async () => {
    const settings: SiteSettings = JSON.parse(
      JSON.stringify(defaultSiteSettings),
    ) as SiteSettings
    settings.title = '我的网盘'
    settings.maxFileSizeGiB = 5
    settings.tokenTtlHours = 12
    settings.pageSize = 50

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          settings,
          uploadMode: 'worker',
          partSizeMiB: 25,
          build: { commit: 'abc1234', time: '2026-12-03 10:00' },
        }),
      ),
    )

    const { wrapper } = await mountView(SystemView)

    const text = wrapper.text()
    expect(text).toContain('我的网盘')
    expect(text).toContain('Worker 中转')
    expect(text).toContain('25 MiB')
    expect(text).toContain('5 GiB')
    expect(text).toContain('12 小时')
    expect(text).toContain('50 条')
    expect(text).toContain('abc1234')
    expect(text).toContain('2026-12-03 10:00')
  })
})

describe('PublicDirsView roles', () => {
  it('hides 取消公开 for guests but still lets them open a folder', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          items: [
            folderEntry({ name: '公开资料', path: '/公开资料', isPublic: true }),
          ],
        }),
      ),
    )

    const { wrapper, router } = await mountView(PublicDirsView, {}, {
      isAdmin: false,
    })

    expect(wrapper.find('[data-testid="unpublish"]').exists()).toBe(false)

    const openButton = wrapper
      .findAll('button')
      .find((button) => button.text() === '打开')
    expect(openButton).toBeTruthy()
    await openButton?.trigger('click')
    await settle()

    expect(router.currentRoute.value.fullPath).toBe(
      '/files/%E5%85%AC%E5%BC%80%E8%B5%84%E6%96%99',
    )
  })
})

describe('HomeView', () => {
  it('redirects a guest straight into the only public folder', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          items: [
            folderEntry({ name: '公开资料', path: '/公开资料', isPublic: true }),
          ],
        }),
      ),
    )

    const { wrapper, router } = await mountView(HomeView, {}, { isAdmin: false })
    await settle()

    expect(router.currentRoute.value.fullPath).toBe(
      '/files/%E5%85%AC%E5%BC%80%E8%B5%84%E6%96%99',
    )
    expect(wrapper.text()).not.toContain('公开资料')
  })

  it('shows an empty state when the guest has no public folder', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ items: [] })),
    )

    const { wrapper } = await mountView(HomeView, {}, { isAdmin: false })
    await settle()

    expect(wrapper.text()).toContain('还没有公开内容')
  })

  it('keeps the entry list when there are multiple public folders', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          items: [
            folderEntry({ name: '目录A', path: '/目录A' }),
            folderEntry({ name: '目录B', path: '/目录B' }),
          ],
        }),
      ),
    )

    const { wrapper } = await mountView(HomeView, {}, { isAdmin: false })
    await settle()

    expect(wrapper.text()).toContain('目录A')
    expect(wrapper.text()).toContain('目录B')
  })

  it('renders the dashboard for admins', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost')
        if (url.pathname === '/api/stats') {
          return jsonResponse(statsResponse())
        }
        return jsonResponse({})
      }),
    )

    const { wrapper } = await mountView(HomeView, {}, { isAdmin: true })
    await settle()

    expect(wrapper.text()).toContain('仪表盘')
    expect(wrapper.text()).toContain('文件总数')
  })
})

describe('SearchView', () => {
  it('renders name, displayPath, size and date from GET /api/search', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === '/api/search') {
        return jsonResponse(
          searchResponse([
            searchItem({
              name: '相册',
              path: '/文档/相册',
              kind: 'folder',
              displayPath: '/文档/相册',
              size: 0,
              contentType: null,
            }),
            searchItem({
              name: '说明.txt',
              path: '/文档/说明.txt',
              displayPath: '/文档/说明.txt',
              size: 1024,
            }),
          ]),
        )
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountView(SearchView, {}, { path: '/search?q=文' })
    await settle()

    expect(wrapper.findAll('[data-testid="search-row"]')).toHaveLength(2)
    const text = wrapper.text()
    expect(text).toContain('相册')
    expect(text).toContain('/文档/相册')
    expect(text).toContain('说明.txt')
    expect(text).toContain('/文档/说明.txt')
    expect(text).toContain('1 KB')

    const searchCall = fetchMock.mock.calls.find(
      ([input]) =>
        new URL(String(input), 'http://localhost').pathname === '/api/search',
    )
    const url = new URL(String(searchCall?.[0]), 'http://localhost')
    expect(url.searchParams.get('q')).toBe('文')
  })

  it('navigates to the file browser when a folder result is clicked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost')
        if (url.pathname === '/api/search') {
          return jsonResponse(
            searchResponse([
              searchItem({
                name: '相册',
                path: '/文档/相册',
                kind: 'folder',
                displayPath: '/文档/相册',
                size: 0,
                contentType: null,
              }),
            ]),
          )
        }
        return jsonResponse({})
      }),
    )

    const { wrapper, router } = await mountView(SearchView, {}, {
      path: '/search?q=相册',
    })
    await settle()

    await wrapper.get('[data-testid="search-row"] .search-name').trigger('click')
    await settle()

    expect(router.currentRoute.value.fullPath).toBe(
      '/files/%E6%96%87%E6%A1%A3/%E7%9B%B8%E5%86%8C',
    )
  })

  it('opens the preview dialog for a previewable file row', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost')
        if (url.pathname === '/api/search') {
          return jsonResponse(
            searchResponse([
              searchItem({
                name: '说明.txt',
                path: '/文档/说明.txt',
                displayPath: '/文档/说明.txt',
                canPreview: true,
              }),
            ]),
          )
        }
        if (decodeURIComponent(url.pathname) === '/文档/说明.txt') {
          return new Response('hello', {
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          })
        }
        return jsonResponse({})
      }),
    )

    const { wrapper } = await mountView(
      SearchView,
      {},
      {
        path: '/search?q=说明',
        stubs: { VDialog: VDialogStub },
        setup: (pinia) => {
          useSettingsStore(pinia).settings.preferPreview = true
        },
      },
    )
    await settle()

    await wrapper
      .get('[data-testid="search-row"] .search-name')
      .trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="dialog-stub"]').text()).toContain(
      '说明.txt',
    )
  })

  it('downloads a file from its explicit download button', async () => {
    const clicked: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        clicked.push(this.href)
      },
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost')
        if (url.pathname === '/api/search') {
          return jsonResponse(
            searchResponse([
              searchItem({
                name: '说明.txt',
                path: '/文档/说明.txt',
                displayPath: '/文档/说明.txt',
              }),
            ]),
          )
        }
        return jsonResponse({})
      }),
    )

    const { wrapper } = await mountView(SearchView, {}, {
      path: '/search?q=说明',
    })
    await settle()

    await wrapper.get('[data-testid="search-download"]').trigger('click')
    await settle()

    expect(clicked).toHaveLength(1)
    expect(clicked[0]).toContain(
      '/%E6%96%87%E6%A1%A3/%E8%AF%B4%E6%98%8E.txt?download=1',
    )
  })
})

describe('ReadmePanel', () => {
  it('renders Markdown and strips scripts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('# 目录说明\n\n<script>alert(1)</script>', {
          headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
        }),
      ),
    )

    const { wrapper } = await mountView(
      ReadmePanel,
      { readme: { name: 'README.md', path: '/README.md' } },
    )
    await settle()

    const html = wrapper.html()
    expect(wrapper.text()).toContain('目录说明')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('alert(1)')
  })
})

describe('role-aware router', () => {
  function mountRouter(isAdmin: boolean): Router {
    const pinia = createPinia()
    useAuthStore(pinia).isAdmin = isAdmin
    return createAppRouter(pinia, createMemoryHistory())
  }

  it('keeps a guest on the home page', async () => {
    const router = mountRouter(false)
    await router.push('/')
    await router.isReady()

    expect(router.currentRoute.value.path).toBe('/')
  })

  it('redirects a guest from /public to /login', async () => {
    const router = mountRouter(false)
    await router.push('/public')
    await router.isReady()

    expect(router.currentRoute.value.path).toBe('/login')
    expect(router.currentRoute.value.query.redirect).toBe('/public')
  })

  it('lets an admin reach /public', async () => {
    const router = mountRouter(true)
    await router.push('/public')
    await router.isReady()

    expect(router.currentRoute.value.path).toBe('/public')
    expect(router.currentRoute.value.meta.admin).toBe(true)
  })
})
