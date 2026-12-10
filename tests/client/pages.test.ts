import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Component } from 'vue'
import {
  createMemoryHistory,
  createRouter,
  type Router,
} from 'vue-router'
import { createAppRouter } from '../../src/client/router'
import { useAuthStore } from '../../src/client/stores/auth'
import { useSettingsStore } from '../../src/client/stores/settings'
import ReadmePanel from '../../src/client/components/ReadmePanel.vue'
import StatCard from '../../src/client/components/StatCard.vue'
import DashboardView from '../../src/client/views/DashboardView.vue'
import HomeView from '../../src/client/views/HomeView.vue'
import PublicDirsView from '../../src/client/views/PublicDirsView.vue'
import ReadmesView from '../../src/client/views/ReadmesView.vue'
import SearchView from '../../src/client/views/SearchView.vue'
import SharesView from '../../src/client/views/SharesView.vue'
import SystemView from '../../src/client/views/SystemView.vue'
import { defaultSiteSettings } from '../../src/shared/site-config'
import type {
  FileEntry,
  SearchItem,
  SearchResponse,
  SiteSettings,
  StatsResponse,
} from '../../src/shared/types'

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
      { path: '/readmes', name: 'readmes', component: Dummy },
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
      plugins: [pinia, router],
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
  // happy-dom 没有实现 visualViewport，浮层定位需要它存在。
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
        stubs: { teleport: true, transition: false },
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

    expect(wrapper.find('.el-dialog').text()).toContain(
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
  function note(overrides: Record<string, unknown> = {}) {
    return {
      id: 'note-1',
      path: '/Docs',
      name: 'Docs',
      content: '# 目录说明\n\n正文内容',
      position: 'top',
      recursive: false,
      createdAt: Date.UTC(2026, 0, 2, 3, 4),
      updatedAt: Date.UTC(2026, 0, 2, 3, 4),
      sourcePath: '/Docs',
      ...overrides,
    }
  }

  it('renders the note Markdown and strips scripts', async () => {
    const { wrapper } = await mountView(ReadmePanel, {
      note: note({ content: '# 目录说明\n\n<script>alert(1)</script>' }),
    })
    await settle()

    const html = wrapper.html()
    expect(wrapper.text()).toContain('目录说明')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('alert(1)')
  })

  it('shows the position label', async () => {
    const { wrapper } = await mountView(ReadmePanel, {
      note: note({ position: 'popup' }),
    })
    await settle()

    expect(wrapper.text()).toContain('弹窗')
  })

  it('labels an inherited note with its source directory', async () => {
    const { wrapper } = await mountView(ReadmePanel, {
      note: note({
        path: '/Docs/Sub',
        sourcePath: '/Docs',
        recursive: true,
      }),
    })
    await settle()

    expect(wrapper.text()).toContain('继承自 /Docs')
    expect(wrapper.text()).toContain('含子目录')
  })

  it('collapses and expands the content', async () => {
    const { wrapper } = await mountView(ReadmePanel, { note: note() })
    await settle()

    expect(wrapper.find('[data-testid="readme-content"]').exists()).toBe(true)

    await wrapper.get('[data-testid="readme-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="readme-content"]').exists()).toBe(false)
  })
})

describe('ReadmesView', () => {
  function summary(overrides: Record<string, unknown> = {}) {
    return {
      id: 'note-1',
      path: '/Docs',
      name: 'Docs',
      position: 'top',
      recursive: true,
      updatedAt: Date.UTC(2026, 0, 2, 3, 4),
      excerpt: '目录说明',
      ...overrides,
    }
  }

  it('lists notes and creates a new one through the dialog', async () => {
    let items = [summary()]
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      if (url.pathname === '/api/readme-notes' && method === 'GET') {
        return jsonResponse({ items })
      }
      if (url.pathname === '/api/readme-notes' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as {
          path: string
          content: string
          position: string
          recursive: boolean
        }
        items = [
          summary({
            id: 'note-2',
            path: body.path,
            position: body.position,
            excerpt: body.content,
          }),
        ]
        return jsonResponse({ note: { id: 'note-2', ...body } }, 201)
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountView(ReadmesView)
    await settle()

    expect(wrapper.findAll('[data-testid="readme-row"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('/Docs')
    expect(wrapper.text()).toContain('是')

    await wrapper.get('[data-testid="readme-create"]').trigger('click')
    await settle()

    // 默认顶部，切到弹窗位置后再保存。
    await wrapper.get('[data-testid="readme-position-popup"]').trigger('click')
    await wrapper.get('[data-testid="readme-content"]').setValue('# 新说明')
    await settle()
    await wrapper.get('[data-testid="readme-save"]').trigger('click')
    await settle()

    const post = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === '/api/readme-notes' && init?.method === 'POST',
    )
    expect(post).toBeTruthy()
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      path: '/',
      content: '# 新说明',
      position: 'popup',
      recursive: false,
    })
    expect(await wrapper.find('[data-testid="readmes-toast"]').text()).toContain('已添加')
  })

  it('deletes a note after confirmation', async () => {
    let items = [summary()]
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      if (url.pathname === '/api/readme-notes' && method === 'GET') {
        return jsonResponse({ items })
      }
      if (url.pathname === '/api/readme-notes/note-1' && method === 'DELETE') {
        items = []
        return new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountView(ReadmesView)
    await settle()

    await wrapper.get('[data-testid="readme-delete"]').trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="confirm-dialog"]').exists()).toBe(true)
    await wrapper.get('[data-testid="confirm-submit"]').trigger('click')
    await settle()

    const call = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).includes('/api/readme-notes/note-1') &&
        init?.method === 'DELETE',
    )
    expect(call).toBeTruthy()
    expect(wrapper.findAll('[data-testid="readme-row"]')).toHaveLength(0)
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

describe('SharesView', () => {
  const now = Date.UTC(2026, 0, 2, 3, 4)

  function share(overrides: Record<string, unknown> = {}) {
    return {
      id: 'share-1',
      path: '/公开资料/手册.pdf',
      name: '手册.pdf',
      kind: 'public',
      expiresAt: null,
      revoked: false,
      active: true,
      createdAt: now,
      lastAccessAt: null,
      accessCount: 0,
      url: 'https://files.example.com/%E5%85%AC%E5%BC%80%E8%B5%84%E6%96%99/%E6%89%8B%E5%86%8C.pdf',
      ...overrides,
    }
  }

  it('lists shares with their status and revokes one after confirmation', async () => {
    let items = [
      share(),
      share({
        id: 'share-2',
        path: '/资料/合同.docx',
        name: '合同.docx',
        kind: 'token',
        expiresAt: now - 1000,
        active: false,
        url: null,
      }),
      share({
        id: 'share-3',
        path: '/资料/旧说明.txt',
        name: '旧说明.txt',
        kind: 'token',
        expiresAt: now + 3_600_000,
        revoked: true,
        active: false,
        url: null,
      }),
    ]

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      if (url.pathname === '/api/shares' && method === 'GET') {
        return jsonResponse({ items })
      }
      if (url.pathname === '/api/shares/share-1/revoke' && method === 'POST') {
        items = items.map((item) =>
          item.id === 'share-1' ? { ...item, revoked: true, active: false } : item,
        )
        return jsonResponse({ ok: true })
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountView(SharesView)
    await settle()

    const rows = wrapper.findAll('[data-testid="share-row"]')
    expect(rows).toHaveLength(3)
    expect(wrapper.text()).toContain('临时链接')
    expect(wrapper.text()).toContain('已过期')
    expect(wrapper.text()).toContain('已撤销')
    // 总数 3、有效 1、失效 2
    expect(wrapper.text()).toContain('分享总数')

    await rows[0]!.find('[data-testid="share-revoke"]').trigger('click')
    await settle()

    // 页面没有 attachTo body，所以 el-dialog 渲染在 wrapper 内部而不是 document.body。
    expect(wrapper.find('[data-testid="confirm-dialog"]').exists()).toBe(true)
    await wrapper.find('[data-testid="confirm-submit"]').trigger('click')
    await settle()

    const revokeCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes('/api/shares/share-1/revoke'),
    )
    expect(revokeCall).toBeTruthy()
    expect(await wrapper.find('[data-testid="share-toast"]').text()).toContain('已撤销')
  })

  it('disables copy for token shares and enables it for public links', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          items: [
            share(),
            share({ id: 'share-2', name: '私有.txt', kind: 'token', url: null }),
          ],
        }),
      ),
    )

    const { wrapper } = await mountView(SharesView)
    await settle()

    const copyButtons = wrapper.findAll('[data-testid="share-copy"]')
    expect(copyButtons).toHaveLength(2)
    expect(copyButtons[0]!.attributes('disabled')).toBeUndefined()
    expect(copyButtons[1]!.attributes('disabled')).toBeDefined()
  })
})
