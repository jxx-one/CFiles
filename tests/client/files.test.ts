import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import type { VueWrapper } from '@vue/test-utils'
import type { Component } from 'vue'
import { createAppRouter } from '../../src/client/router'
import { useFiles } from '../../src/client/composables/useFiles'
import { useAuthStore } from '../../src/client/stores/auth'
import { useSettingsStore } from '../../src/client/stores/settings'
import { useUploadStore } from '../../src/client/stores/uploads'
import FilesView from '../../src/client/views/FilesView.vue'
import FileList from '../../src/client/components/FileList.vue'
import PreviewDialog from '../../src/client/components/PreviewDialog.vue'
import TextEditorDialog from '../../src/client/components/TextEditorDialog.vue'
import { encodeEntryPath, entryPath, joinFsPath } from '../../src/client/lib/path'
import { entryIcon, formatBytes, formatDate } from '../../src/client/lib/format'
import type { FileEntry, ListResponse } from '../../src/shared/types'

/** FilesView 的“打包下载”依赖 zip 库；测试里替换成可断言的 mock。 */
const zipMocks = vi.hoisted(() => ({
  prepareZipTarget: vi.fn(),
  collectFolderEntries: vi.fn(),
  downloadFolderZip: vi.fn(),
  prepareSelectionZipTarget: vi.fn(),
  collectSelectionEntries: vi.fn(),
  downloadSelectionZip: vi.fn(),
}))

vi.mock('../../src/client/lib/zip', () => ({
  prepareZipTarget: zipMocks.prepareZipTarget,
  collectFolderEntries: zipMocks.collectFolderEntries,
  downloadFolderZip: zipMocks.downloadFolderZip,
  prepareSelectionZipTarget: zipMocks.prepareSelectionZipTarget,
  collectSelectionEntries: zipMocks.collectSelectionEntries,
  downloadSelectionZip: zipMocks.downloadSelectionZip,
}))

/** files.test.ts 里挂载过的组件；afterEach 统一卸载，避免页面级监听器串测试。 */
const mountedWrappers: VueWrapper[] = []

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

function folderEntry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: 'folder',
    path: '/folder',
    kind: 'folder',
    size: 0,
    contentType: null,
    updatedAt: Date.UTC(2024, 0, 2, 3, 4),
    isPublic: false,
    inheritedPublic: false,
    canPreview: false,
    ...overrides,
  }
}

function fileEntry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: 'readme.txt',
    path: '/readme.txt',
    kind: 'file',
    size: 1024,
    contentType: 'text/plain',
    updatedAt: Date.UTC(2024, 0, 2, 3, 4),
    isPublic: false,
    inheritedPublic: false,
    canPreview: true,
    ...overrides,
  }
}

function listResponse(overrides: Partial<ListResponse> = {}): ListResponse {
  return {
    path: '/',
    breadcrumb: [],
    publicRoot: null,
    items: [],
    total: 0,
    page: 1,
    pageSize: 100,
    ...overrides,
  }
}

type ListResponder = (url: URL) => ListResponse

interface MountFilesOptions {
  path?: string
  isAdmin?: boolean
  pageSize?: number
  response?: ListResponse | ListResponder
  listError?: { status: number; code?: string; message?: string }
  /** 先于默认应答处理的自定义响应（例如 /api/content、/api/token）。 */
  responder?: (url: URL, init?: RequestInit) => Response | undefined
  stubs?: Record<string, Component | boolean>
}

async function mountFiles(options: MountFilesOptions = {}) {
  const pinia = createPinia()
  const auth = useAuthStore(pinia)
  auth.isAdmin = options.isAdmin ?? false

  const settings = useSettingsStore(pinia)
  settings.settings.pageSize = options.pageSize ?? 100

  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const custom = options.responder?.(url, init)
      if (custom !== undefined) {
        return custom
      }
      if (url.pathname === '/api/list') {
      if (options.listError) {
        return jsonResponse(
          {
            error: {
              code: options.listError.code ?? 'HTTP_ERROR',
              message: options.listError.message ?? '请求失败',
            },
          },
          options.listError.status,
        )
      }
      const body =
        typeof options.response === 'function'
          ? options.response(url)
          : (options.response ?? listResponse())
      return jsonResponse(body)
    }
    return jsonResponse({
      authenticated: Boolean(options.isAdmin),
      isAdmin: Boolean(options.isAdmin),
    })
  })
  vi.stubGlobal('fetch', fetchMock)

  const router = createAppRouter(pinia, createMemoryHistory())
  await router.push(options.path ?? '/files')
  await router.isReady()

  const wrapper = mount(FilesView, {
    global: {
      plugins: [pinia, router],
      stubs: options.stubs,
    },
  })
  mountedWrappers.push(wrapper as VueWrapper)
  await flushPromises()

  return { wrapper, router, pinia, fetchMock, settings }
}

interface MountFileListOptions {
  items: FileEntry[]
  isAdmin?: boolean
  externalViewer?: boolean
  sort?: 'name' | 'size' | 'updatedAt'
  order?: 'asc' | 'desc'
}

/** 单独挂载 FileList，直接断言组件契约（排序表头、整行点击、快捷操作）。 */
async function mountFileList(options: MountFileListOptions) {
  const wrapper = mount(FileList, {
    props: {
      items: options.items,
      isAdmin: options.isAdmin ?? false,
      externalViewer: options.externalViewer ?? false,
      sort: options.sort ?? 'name',
      order: options.order ?? 'asc',
    },
    global: { plugins: [] },
    attachTo: document.body,
  })
  mountedWrappers.push(wrapper as VueWrapper)
  await flushPromises()

  return wrapper
}

function listUrls(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls
    .map(([input]) => String(input))
    .filter((url) => url.startsWith('/api/list'))
}

/** Waits for the router's async navigation and any resulting reload. */
async function settle(): Promise<void> {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await flushPromises()
}

beforeEach(() => {
  // 用内存实现替换 localStorage，避免依赖 Node 的实验性实现并隔离测试状态。
  vi.stubGlobal('localStorage', createMemoryStorage())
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

afterEach(async () => {
  const wrappers = mountedWrappers.splice(0)

  // 展开状态下的 el-dropdown 还在排队做定位更新，此时直接卸载会让 floating-ui
  // 的异步 promise 在组件消失后落地，产生 “Maximum recursive updates exceeded”
  // 这类未处理拒绝（真实浏览器里关闭再卸载不会触发）。先关弹层再卸载。
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  )
  await flushPromises()

  for (const wrapper of wrappers) {
    wrapper.unmount()
  }
  await flushPromises()

  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('path helpers', () => {
  it('percent-encodes every segment of entryPath', () => {
    const path = '/文档/我的 文件#1%.pdf'

    expect(encodeEntryPath(path)).toBe(
      '/%E6%96%87%E6%A1%A3/%E6%88%91%E7%9A%84%20%E6%96%87%E4%BB%B6%231%25.pdf',
    )
    expect(entryPath(fileEntry({ path }))).toBe(encodeEntryPath(path))
  })

  it('adds a leading slash and keeps the root path unchanged', () => {
    expect(encodeEntryPath('a b.txt')).toBe('/a%20b.txt')
    expect(encodeEntryPath('/')).toBe('/')
  })

  it('joins a directory and name without encoding', () => {
    expect(joinFsPath('/', '文档')).toBe('/文档')
    expect(joinFsPath('/文档', '我的 文件#1.pdf')).toBe('/文档/我的 文件#1.pdf')
  })
})

describe('format helpers', () => {
  it('formats byte sizes with binary units and one decimal', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1024)).toBe('1 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(1024 ** 3)).toBe('1 GB')
  })

  it('formats dates in local time as YYYY-MM-DD HH:mm', () => {
    expect(formatDate(new Date(2024, 0, 2, 3, 4, 5).getTime())).toBe(
      '2024-01-02 03:04',
    )
  })

  it('picks an mdi icon from the folder kind, extension and MIME type', () => {
    expect(entryIcon(folderEntry())).toBe('mdi-folder')
    expect(
      entryIcon(fileEntry({ name: 'photo.png', contentType: 'image/png' })),
    ).toBe('mdi-file-image')
    expect(
      entryIcon(fileEntry({ name: 'clip.mp4', contentType: 'video/mp4' })),
    ).toBe('mdi-file-video')
    expect(
      entryIcon(fileEntry({ name: 'report.pdf', contentType: 'application/pdf' })),
    ).toBe('mdi-file-pdf-box')
    expect(
      entryIcon(fileEntry({ name: 'archive.zip', contentType: 'application/zip' })),
    ).toBe('mdi-zip-box')
    expect(
      entryIcon(fileEntry({ name: 'unknown.bin', contentType: null })),
    ).toBe('mdi-file-outline')
  })
})

describe('useFiles', () => {
  it('maps a 404 to a friendly message and can retry', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        return jsonResponse(
          { error: { code: 'NOT_FOUND', message: '文件或文件夹不存在' } },
          404,
        )
      }
      return jsonResponse(listResponse({ items: [fileEntry()], total: 1 }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const files = useFiles('/missing')
    await flushPromises()

    expect(files.error.value).toBe('文件或文件夹不存在，或没有访问权限')
    expect(files.items.value).toEqual([])

    await files.refresh()
    await flushPromises()

    expect(files.error.value).toBe('')
    expect(files.items.value).toHaveLength(1)
  })
})

describe('FileList table', () => {
  it('renders 名称 → 修改日期 → 大小 → 操作 headers', async () => {
    const wrapper = await mountFileList({ items: [fileEntry()] })

    const headers = wrapper.findAll('.file-list-header [data-column]')
    expect(headers.map((header) => header.attributes('data-column'))).toEqual([
      'name',
      'updatedAt',
      'size',
      'actions',
    ])
    expect(headers.map((header) => header.text().trim())).toEqual([
      '名称',
      '修改日期',
      '大小',
      '操作',
    ])
  })

  it('emits sort-change for the clicked column and exposes aria-sort', async () => {
    const wrapper = await mountFileList({
      items: [fileEntry()],
      sort: 'name',
      order: 'asc',
    })

    expect(
      wrapper.get('[data-column="name"]').attributes('aria-sort'),
    ).toBe('ascending')
    expect(wrapper.get('[data-column="size"]').attributes('aria-sort')).toBe(
      'none',
    )

    await wrapper.get('[data-column="size"] button').trigger('click')

    expect(wrapper.emitted('sort-change')).toEqual([['size']])
  })

  it('marks a descending active column', async () => {
    const wrapper = await mountFileList({
      items: [fileEntry()],
      sort: 'updatedAt',
      order: 'desc',
    })

    expect(
      wrapper.get('[data-column="updatedAt"]').attributes('aria-sort'),
    ).toBe('descending')
    expect(wrapper.get('[data-column="name"]').attributes('aria-sort')).toBe(
      'none',
    )
  })

  it('opens a folder when a non-action cell is clicked', async () => {
    const folder = folderEntry({ name: '资料', path: '/资料' })
    const wrapper = await mountFileList({ items: [folder] })

    await wrapper.get('[data-testid="file-row"] .file-date').trigger('click')

    expect(wrapper.emitted('open')).toEqual([[folder]])
  })

  it('opens a file from a non-action cell and keeps quick download from opening', async () => {
    const entry = fileEntry({ name: 'readme.txt', path: '/readme.txt' })
    const wrapper = await mountFileList({ items: [entry] })

    await wrapper.get('[data-testid="file-row"] .file-size').trigger('click')
    expect(wrapper.emitted('open')).toEqual([[entry]])

    await wrapper.get('[data-testid="quick-download"]').trigger('click')

    expect(wrapper.emitted('download')).toEqual([[entry]])
    expect(wrapper.emitted('open')).toEqual([[entry]])
  })

  it('shows the quick preview action only for previewable files', async () => {
    const previewable = fileEntry({ name: 'notes.txt', path: '/notes.txt' })
    const binary = fileEntry({
      name: 'archive.bin',
      path: '/archive.bin',
      contentType: null,
      canPreview: false,
    })
    const wrapper = await mountFileList({ items: [previewable, binary] })

    const rows = wrapper.findAll('[data-testid="file-row"]')
    expect(rows[0]?.find('[data-testid="quick-preview"]').exists()).toBe(true)
    expect(rows[1]?.find('[data-testid="quick-preview"]').exists()).toBe(false)
    expect(rows[1]?.find('[data-testid="quick-download"]').exists()).toBe(true)
  })

  it('keeps guest quick actions to the ones the menu allows', async () => {
    const wrapper = await mountFileList({
      items: [folderEntry({ name: '资料', path: '/资料' })],
      isAdmin: false,
    })

    const zip = wrapper.get('[data-testid="quick-zip"]')
    expect(zip.attributes('aria-label')).toContain('打包下载')
    expect(wrapper.find('[data-testid="quick-preview"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="quick-download"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="quick-delete"]').exists()).toBe(false)
  })
})

describe('FilesView', () => {
  it('renders folder and file rows from GET /api/list', async () => {
    const { wrapper } = await mountFiles({
      response: listResponse({
        items: [
          folderEntry({ name: '文档', path: '/文档' }),
          fileEntry({ name: '说明.txt', path: '/说明.txt' }),
        ],
        total: 2,
      }),
    })

    expect(wrapper.text()).toContain('文档')
    expect(wrapper.text()).toContain('说明.txt')
    expect(wrapper.findAll('[data-testid="file-row"]')).toHaveLength(2)
  })

  it('keeps the folders-first order returned by the API', async () => {
    const { wrapper } = await mountFiles({
      response: listResponse({
        items: [
          folderEntry({ name: 'z-folder', path: '/z-folder' }),
          fileEntry({ name: 'a-file.txt', path: '/a-file.txt' }),
        ],
        total: 2,
      }),
    })

    const rows = wrapper.findAll('[data-testid="file-row"]')
    expect(rows[0]?.attributes('data-name')).toBe('z-folder')
    expect(rows[1]?.attributes('data-name')).toBe('a-file.txt')
  })

  it('requests the configured page size and page 2 when paging', async () => {
    const { wrapper, fetchMock } = await mountFiles({
      pageSize: 2,
      response: (url) => {
        const page = Number(url.searchParams.get('page') ?? '1')
        return listResponse({
          items: [folderEntry({ name: `folder-${page}`, path: `/folder-${page}` })],
          total: 5,
          page,
          pageSize: 2,
        })
      },
    })

    const first = new URL(listUrls(fetchMock)[0] ?? '', 'http://localhost')
    expect(first.searchParams.get('page')).toBe('1')
    expect(first.searchParams.get('pageSize')).toBe('2')

    const pageTwo = wrapper
      .findAll('.el-pager li')
      .find((item) => item.text() === '2')
    expect(pageTwo).toBeTruthy()

    await pageTwo?.trigger('click')
    await settle()

    const last = new URL(
      listUrls(fetchMock).at(-1) ?? '',
      'http://localhost',
    )
    expect(last.searchParams.get('page')).toBe('2')
    expect(last.searchParams.get('pageSize')).toBe('2')
  })

  it('sorts through the table headers and resets to the first page', async () => {
    const { wrapper, fetchMock } = await mountFiles({
      pageSize: 2,
      response: (url) => {
        const page = Number(url.searchParams.get('page') ?? '1')
        return listResponse({
          items: [
            folderEntry({ name: `folder-${page}`, path: `/folder-${page}` }),
          ],
          total: 5,
          page,
          pageSize: 2,
        })
      },
    })

    const pageTwo = wrapper
      .findAll('.el-pager li')
      .find((item) => item.text() === '2')
    expect(pageTwo).toBeTruthy()
    await pageTwo?.trigger('click')
    await settle()

    await wrapper.get('[data-column="size"] button').trigger('click')
    await settle()

    const afterSize = new URL(
      listUrls(fetchMock).at(-1) ?? '',
      'http://localhost',
    )
    expect(afterSize.searchParams.get('sort')).toBe('size')
    expect(afterSize.searchParams.get('order')).toBe('asc')
    expect(afterSize.searchParams.get('page')).toBe('1')

    // 再点同一列翻转排序。
    await wrapper.get('[data-column="size"] button').trigger('click')
    await settle()

    const afterFlip = new URL(
      listUrls(fetchMock).at(-1) ?? '',
      'http://localhost',
    )
    expect(afterFlip.searchParams.get('sort')).toBe('size')
    expect(afterFlip.searchParams.get('order')).toBe('desc')
    expect(afterFlip.searchParams.get('page')).toBe('1')
  })

  it('hides every admin control from guests', async () => {
    const { wrapper } = await mountFiles({
      isAdmin: false,
      response: listResponse({
        items: [fileEntry({ name: '公开.txt', path: '/公开.txt' })],
        total: 1,
      }),
    })

    const text = wrapper.text()
    expect(text).not.toContain('上传')
    expect(text).not.toContain('新建文件夹')
    expect(text).not.toContain('新建文本文件')
    expect(text).not.toContain('删除')

    // 游客也通过同一个操作菜单；菜单里只有预览、下载和复制链接。
    const trigger = wrapper.find('.file-actions-trigger')
    expect(trigger.exists()).toBe(true)
    await trigger.trigger('click')
    await settle()

    const menuText = document.body.textContent ?? ''
    expect(menuText).toContain('预览')
    expect(menuText).toContain('下载')
    expect(menuText).toContain('复制链接')
    expect(menuText).not.toContain('重命名')
    expect(menuText).not.toContain('移动')
    expect(menuText).not.toContain('设为公开')
    expect(menuText).not.toContain('删除')
  })

  it('shows the admin toolbar and per-row action menu including delete', async () => {
    const { wrapper } = await mountFiles({
      isAdmin: true,
      response: listResponse({
        items: [fileEntry({ name: '草稿.txt', path: '/草稿.txt' })],
        total: 1,
      }),
    })

    const text = wrapper.text()
    expect(text).toContain('上传')
    expect(text).toContain('新建文件夹')
    expect(text).toContain('新建文本')

    const trigger = wrapper.find('.file-actions-trigger')
    expect(trigger.exists()).toBe(true)
    await trigger.trigger('click')
    await settle()

    // 菜单内容通过 teleport 渲染到 body，展开后才能断言具体操作。
    expect(document.body.textContent).toContain('重命名')
    expect(document.body.textContent).toContain('删除')
  })

  it('shows a failed list request in the snackbar', async () => {
    await mountFiles({
      listError: { status: 500, message: '服务器暂时不可用' },
    })
    await settle()

    expect(document.body.textContent).toContain('服务器暂时不可用')
  })

  it('renders encoded breadcrumb links and navigates on click', async () => {
    const nested = '/文档/子目录'
    const { wrapper, router } = await mountFiles({
      path: `/files${encodeEntryPath(nested)}`,
      response: listResponse({
        path: nested,
        breadcrumb: [
          { name: '文档', path: '/文档' },
          { name: '子目录', path: '/文档/子目录' },
        ],
        total: 0,
      }),
    })

    expect(router.currentRoute.value.params.path).toBe('文档/子目录')

    const docLink = wrapper
      .findAll('a')
      .find((link) => link.text() === '文档')
    expect(docLink).toBeTruthy()
    expect(docLink?.attributes('href')).toBe('/files/%E6%96%87%E6%A1%A3')

    await docLink?.trigger('click')
    await settle()

    expect(router.currentRoute.value.fullPath).toBe(
      '/files/%E6%96%87%E6%A1%A3',
    )
    expect(router.currentRoute.value.params.path).toBe('文档')
  })
})

/* -------------------------------------------------------------------------- */
/* 预览与文本编辑接线                                                          */
/* -------------------------------------------------------------------------- */

function textResponse(body: string): Response {
  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

function clickMenuItem(label: string): void {
  // 下拉菜单默认 teleport 到 body；测试里 stub 掉 teleport 后它留在组件内部，
  // 所以两处都要找，否则会因为选择器找不到而误报。
  const roots: ParentNode[] = [document.body]
  for (const wrapper of mountedWrappers) {
    roots.push(wrapper.element as ParentNode)
  }

  for (const root of roots) {
    const item = Array.from(
      root.querySelectorAll('.el-dropdown-menu__item'),
    ).find((element) => element.textContent?.includes(label))
    if (item instanceof HTMLElement) {
      item.click()
      return
    }
  }

  throw new Error(`未找到菜单项：${label}`)
}

function tokenCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([input, init]) => {
    const url = new URL(String(input), 'http://localhost')
    return url.pathname === '/api/token' && init?.method === 'POST'
  })
}

describe('FilesView previews and editor', () => {
  it('opens PreviewDialog for a previewable row instead of window.open', async () => {
    const entry = fileEntry({ name: 'readme.txt', path: '/readme.txt' })
    const { wrapper, settings } = await mountFiles({
      response: listResponse({ items: [entry], total: 1 }),
      stubs: { teleport: true, transition: false },
      responder: (url) =>
        url.pathname === '/readme.txt' ? textResponse('hello') : undefined,
    })
    settings.settings.preferPreview = true

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    await wrapper.find('[data-testid="file-row"] .file-name').trigger('click')
    await settle()

    expect(openSpy).not.toHaveBeenCalled()
    expect(wrapper.findComponent(PreviewDialog).exists()).toBe(true)
    expect(wrapper.find('.el-dialog').text()).toContain(
      'readme.txt',
    )
    openSpy.mockRestore()
  })

  it('opens PreviewDialog from the admin 预览 menu item even without preferPreview', async () => {
    const entry = fileEntry({ name: '说明.txt', path: '/说明.txt' })
    const { wrapper, settings } = await mountFiles({
      isAdmin: true,
      response: listResponse({ items: [entry], total: 1 }),
      stubs: { teleport: true, transition: false },
      responder: (url) =>
        url.pathname === '/%E8%AF%B4%E6%98%8E.txt'
          ? textResponse('hello')
          : undefined,
    })
    // 显式点“预览”不受该开关影响。
    settings.settings.preferPreview = false

    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()
    clickMenuItem('预览')
    await settle()

    expect(wrapper.findComponent(PreviewDialog).exists()).toBe(true)
  })

  it('opens an external viewer for Office files when externalViewer is on', async () => {
    const entry = fileEntry({
      name: '合同.docx',
      path: '/合同.docx',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      canPreview: false,
    })
    const { wrapper, settings } = await mountFiles({
      isAdmin: true,
      response: listResponse({ items: [entry], total: 1 }),
      stubs: { teleport: true, transition: false },
      responder: (url) =>
        url.pathname === '/api/token'
          ? jsonResponse({ url: 'https://cdn.example.com/合同.docx?token=x' })
          : undefined,
    })
    settings.settings.preferPreview = true
    settings.settings.externalViewer = true

    await wrapper.find('[data-testid="file-row"] .file-name').trigger('click')
    await settle()

    expect(wrapper.findComponent(PreviewDialog).exists()).toBe(true)
    expect(wrapper.find('.el-dialog').text()).toContain(
      '合同.docx',
    )
  })

  it('opens active-content files as escaped source even when canPreview is false', async () => {
    const entry = fileEntry({
      name: 'index.html',
      path: '/index.html',
      contentType: 'text/html',
      canPreview: false,
    })
    const { wrapper, settings } = await mountFiles({
      response: listResponse({ items: [entry], total: 1 }),
      stubs: { teleport: true, transition: false },
      responder: (url) =>
        url.pathname === '/index.html'
          ? textResponse('<h1>Hi</h1>')
          : undefined,
    })
    settings.settings.preferPreview = true

    await wrapper.find('[data-testid="file-row"] .file-name').trigger('click')
    await settle()

    const dialog = wrapper.find('.el-dialog')
    expect(dialog.text()).toContain('<h1>Hi</h1>')
    // 源码被转义：对话框里不存在真正的标题元素。
    expect(dialog.find('h1').exists()).toBe(false)
  })

  it('passes all directory items including subtitle files to PreviewDialog', async () => {
    const note = fileEntry({ name: 'note.txt', path: '/note.txt' })
    const movie = fileEntry({
      name: 'movie.mp4',
      path: '/movie.mp4',
      contentType: 'video/mp4',
    })
    const subtitle = fileEntry({
      name: 'movie.srt',
      path: '/movie.srt',
      contentType: null,
      canPreview: false,
    })
    const { wrapper, settings } = await mountFiles({
      response: listResponse({
        items: [note, movie, subtitle],
        total: 3,
      }),
      stubs: { teleport: true, transition: false },
      responder: (url) =>
        url.pathname === '/note.txt' ? textResponse('hello') : undefined,
    })
    settings.settings.preferPreview = true

    await wrapper.find('[data-testid="file-row"] .file-name').trigger('click')
    await settle()

    const dialog = wrapper.findComponent(PreviewDialog)
    expect(dialog.exists()).toBe(true)
    const items = dialog.props('items') as FileEntry[]
    expect(items).toHaveLength(3)
    expect(items.some((item) => item.name === 'movie.srt')).toBe(true)
  })

  it('shows an error instead of the natural URL when token generation fails', async () => {
    const entry = fileEntry({
      name: 'secret.docx',
      path: '/secret.docx',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      canPreview: false,
      isPublic: false,
      inheritedPublic: false,
    })
    const { wrapper, settings } = await mountFiles({
      response: listResponse({ items: [entry], total: 1 }),
      stubs: { teleport: true, transition: false },
      responder: (url) =>
        url.pathname === '/api/token'
          ? jsonResponse(
              { error: { code: 'TOKEN_FAILED', message: '生成临时链接失败' } },
              500,
            )
          : undefined,
    })
    settings.settings.preferPreview = true
    settings.settings.externalViewer = true

    await wrapper.find('[data-testid="file-row"] .file-name').trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="external-error"]').exists()).toBe(true)
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(
      wrapper.find('[aria-label="在新标签打开第三方预览"]').exists(),
    ).toBe(false)
  })

  it('opens the text editor and refreshes the list after saving', async () => {
    const entry = fileEntry({ name: 'notes.txt', path: '/notes.txt' })
    const { wrapper, fetchMock } = await mountFiles({
      isAdmin: true,
      response: listResponse({ items: [entry], total: 1 }),
      stubs: { teleport: true, transition: false },
      responder: (url, init) => {
        if (url.pathname !== '/api/content') {
          return undefined
        }
        if ((init?.method ?? 'GET') === 'GET') {
          return jsonResponse({ content: 'hello', updatedAt: 123, etag: 'e1' })
        }
        return jsonResponse({ entry: fileEntry({ updatedAt: 456 }) })
      },
    })

    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()
    clickMenuItem('编辑文本')
    await settle()

    expect(wrapper.findComponent(TextEditorDialog).exists()).toBe(true)
    const editor = wrapper.get('[data-testid="editor"]')
    expect((editor.element as HTMLTextAreaElement).value).toBe('hello')

    await editor.setValue('hello world')
    const before = listUrls(fetchMock).length
    await wrapper.get('[data-testid="save"]').trigger('click')
    await settle()

    expect(listUrls(fetchMock).length).toBeGreaterThan(before)
  })

  it('only fetches a temporary token for third-party viewers', async () => {
    const officeType =
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const privateDoc = fileEntry({
      name: 'secret.docx',
      path: '/secret.docx',
      contentType: officeType,
      canPreview: false,
      isPublic: false,
      inheritedPublic: false,
    })
    const publicDoc = fileEntry({
      name: 'open.docx',
      path: '/open.docx',
      contentType: officeType,
      canPreview: false,
      isPublic: true,
    })
    const privateText = fileEntry({ name: 'note.txt', path: '/note.txt' })

    const { wrapper, fetchMock, settings } = await mountFiles({
      response: listResponse({
        items: [privateDoc, publicDoc, privateText],
        total: 3,
      }),
      stubs: { teleport: true, transition: false },
      responder: (url) => {
        if (url.pathname === '/api/token') {
          return jsonResponse({
            url: 'https://cdn.example.com/secret.docx?token=abc',
          })
        }
        if (url.pathname === '/note.txt') {
          return textResponse('hello')
        }
        return undefined
      },
    })
    settings.settings.preferPreview = true
    settings.settings.externalViewer = true

    const rowFor = (name: string) =>
      wrapper
        .findAll('[data-testid="file-row"]')
        .find((row) => row.attributes('data-name') === name)

    const privateDocRow = rowFor('secret.docx')
    expect(privateDocRow).toBeTruthy()
    await privateDocRow!.find('.file-name').trigger('click')
    await settle()

    expect(tokenCalls(fetchMock)).toHaveLength(1)
    expect(
      JSON.parse(String(tokenCalls(fetchMock)[0]?.[1]?.body)),
    ).toEqual({ path: '/secret.docx' })

    const dialog = wrapper.findComponent(PreviewDialog)
    expect(dialog.props('externalUrl')).toBe(
      'https://cdn.example.com/secret.docx?token=abc',
    )

    // 公开文件不需要 token。
    dialog.vm.$emit('update:modelValue', false)
    await settle()
    const publicDocRow = rowFor('open.docx')
    expect(publicDocRow).toBeTruthy()
    await publicDocRow!.find('.file-name').trigger('click')
    await settle()
    expect(tokenCalls(fetchMock)).toHaveLength(1)

    // 内置文本预览也不应该请求第三方 token。
    dialog.vm.$emit('update:modelValue', false)
    await settle()
    const privateTextRow = rowFor('note.txt')
    expect(privateTextRow).toBeTruthy()
    await privateTextRow!.find('.file-name').trigger('click')
    await settle()
    expect(tokenCalls(fetchMock)).toHaveLength(1)
  })
})

/* -------------------------------------------------------------------------- */
/* README 与文件夹打包下载                                                      */
/* -------------------------------------------------------------------------- */

describe('FilesView README and folder zip', () => {
  it('renders top and bottom notes and a popup note', async () => {
    const note = (position: 'top' | 'bottom' | 'popup', content: string) => ({
      id: `note-${position}`,
      path: '/',
      name: '/',
      content,
      position,
      recursive: false,
      createdAt: 0,
      updatedAt: 0,
      sourcePath: '/',
    })

    const { wrapper } = await mountFiles({
      response: listResponse(),
      responder: (url) =>
        url.pathname === '/api/readme-note'
          ? jsonResponse({
              notes: [
                note('top', '# 顶部说明'),
                note('bottom', '# 底部说明'),
                note('popup', '# 弹窗说明'),
              ],
            })
          : undefined,
    })
    await settle()

    // 顶部与底部各渲染一个卡片面板。
    expect(wrapper.findAll('[data-testid="readme-panel"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('顶部说明')
    expect(wrapper.text()).toContain('底部说明')

    // 弹窗说明进入目录时自动打开。
    expect(wrapper.find('[data-testid="readme-popup"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('弹窗说明')
  })

  it('packs a folder from the row action menu with progress', async () => {
    zipMocks.prepareZipTarget.mockReset().mockResolvedValue(null)
    zipMocks.collectFolderEntries
      .mockReset()
      .mockResolvedValue([fileEntry({ name: 'a.txt', path: '/folder/a.txt' })])
    zipMocks.downloadFolderZip.mockReset().mockResolvedValue(undefined)

    const { wrapper } = await mountFiles({
      isAdmin: true,
      response: listResponse({
        items: [folderEntry({ name: '文件夹', path: '/folder' })],
        total: 1,
      }),
    })

    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()
    clickMenuItem('打包下载')
    await settle()

    // 保存选择器必须在枚举目录之前打开，否则大目录会丢失用户手势。
    expect(
      zipMocks.prepareZipTarget.mock.invocationCallOrder[0],
    ).toBeLessThan(zipMocks.collectFolderEntries.mock.invocationCallOrder[0] ?? 0)
    expect(zipMocks.prepareZipTarget).toHaveBeenCalledWith('/folder')
    expect(zipMocks.collectFolderEntries).toHaveBeenCalledWith(
      '/folder',
      expect.any(AbortSignal),
    )
    expect(zipMocks.downloadFolderZip).toHaveBeenCalledTimes(1)
    const [path, entries, onProgress, signal, target] = zipMocks
      .downloadFolderZip.mock.calls[0] as [
      string,
      FileEntry[],
      unknown,
      AbortSignal,
      unknown,
    ]
    expect(path).toBe('/folder')
    expect(entries).toHaveLength(1)
    expect(typeof onProgress).toBe('function')
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(target).toBeNull()
    expect(document.body.textContent).toContain('打包下载已开始')
  })

  it('cancels a running folder zip without an error toast', async () => {
    zipMocks.prepareZipTarget.mockReset().mockResolvedValue(null)
    let capturedSignal: AbortSignal | undefined
    zipMocks.collectFolderEntries.mockReset().mockImplementation(
      (_path: string, signal?: AbortSignal) => {
        capturedSignal = signal
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('下载已取消', 'AbortError')),
          )
        })
      },
    )
    zipMocks.downloadFolderZip.mockReset()

    const { wrapper } = await mountFiles({
      isAdmin: true,
      response: listResponse({
        items: [folderEntry({ name: '文件夹', path: '/folder' })],
        total: 1,
      }),
    })

    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()
    clickMenuItem('打包下载')
    await settle()

    expect(capturedSignal?.aborted).toBe(false)
    const cancel = document.body.querySelector(
      '[data-testid="zip-cancel"]',
    ) as HTMLElement | null
    expect(cancel).toBeTruthy()
    cancel?.click()
    await settle()

    expect(capturedSignal?.aborted).toBe(true)
    expect(zipMocks.downloadFolderZip).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('已取消打包下载')
    expect(document.body.textContent).not.toContain('打包下载失败')
  })

  it('stays silent when the user cancels the save picker', async () => {
    zipMocks.prepareZipTarget
      .mockReset()
      .mockRejectedValue(new DOMException('用户取消', 'AbortError'))
    zipMocks.collectFolderEntries.mockReset()
    zipMocks.downloadFolderZip.mockReset()

    const { wrapper } = await mountFiles({
      isAdmin: true,
      response: listResponse({
        items: [folderEntry({ name: '文件夹', path: '/folder' })],
        total: 1,
      }),
    })

    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()
    clickMenuItem('打包下载')
    await settle()

    expect(zipMocks.collectFolderEntries).not.toHaveBeenCalled()
    expect(zipMocks.downloadFolderZip).not.toHaveBeenCalled()
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('已取消打包下载')
    expect(text).not.toContain('打包下载失败')
  })

  it('shows 打包下载 to guests without admin-only actions', async () => {
    const { wrapper } = await mountFiles({
      isAdmin: false,
      response: listResponse({ items: [folderEntry()], total: 1 }),
    })

    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()

    const menuText = document.body.textContent ?? ''
    expect(menuText).toContain('打包下载')
    expect(menuText).not.toContain('取消公开')
    expect(menuText).not.toContain('重命名')
  })
})

/* -------------------------------------------------------------------------- */
/* 批量操作：下载、移动、删除                                                  */
/* -------------------------------------------------------------------------- */

describe('FilesView batch actions', () => {
  /** 当前页两项：一个文件 + 一个文件夹，方便验证两种类型的处理差异。 */
  function batchItems(): FileEntry[] {
    return [
      fileEntry({ name: 'a.txt', path: '/a.txt' }),
      folderEntry({ name: 'sub', path: '/sub' }),
    ]
  }

  /** 批量接口由 responder 应答，正常列表仍走默认 mock。 */
  async function mountBatch(options: MountFilesOptions = {}) {
    return mountFiles({
      isAdmin: true,
      response: listResponse({ items: batchItems(), total: 2 }),
      responder: (url, init) => {
        const method = init?.method ?? 'GET'
        if (url.pathname === '/api/files/batch-delete' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            paths: string[]
          }
          return jsonResponse({ deleted: body.paths, failed: [] })
        }
        if (url.pathname === '/api/files/batch-move' && method === 'POST') {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            paths: string[]
            parentPath: string
          }
          return jsonResponse({
            moved: body.paths.map((path) => ({ from: path, to: path })),
            failed: [],
          })
        }
        return undefined
      },
      ...options,
    })
  }

  /** 勾选若干行（按当前页顺序的下标）。 */
  async function selectRows(
    wrapper: { findAll: (selector: string) => Array<{ setValue: (value: boolean) => Promise<void> }> },
    indexes: number[],
  ): Promise<void> {
    const boxes = wrapper.findAll('[data-testid="row-select"] input')
    for (const index of indexes) {
      await boxes[index]?.setValue(true)
    }
    await settle()
  }

  function requestBody(
    fetchMock: ReturnType<typeof vi.fn>,
    path: string,
  ): unknown {
    const call = fetchMock.mock.calls.find(([input]) => String(input) === path)
    expect(call).toBeTruthy()
    return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body))
  }

  it('shows the batch bar only while rows are selected', async () => {
    const { wrapper } = await mountBatch()

    // 未选中时不占位置；行首只有管理员能看到复选框。
    expect(wrapper.find('[data-testid="batch-bar"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="row-select"]')).toHaveLength(2)

    await selectRows(wrapper, [0, 1])
    expect(wrapper.get('[data-testid="batch-bar"]').text()).toContain('已选 2 项')

    await wrapper.get('[data-testid="batch-clear"]').trigger('click')
    await settle()
    expect(wrapper.find('[data-testid="batch-bar"]').exists()).toBe(false)

    // 表头复选框可以一次勾上当前页。
    await wrapper.get('[data-testid="select-all"] input').setValue(true)
    await settle()
    expect(wrapper.get('[data-testid="batch-bar"]').text()).toContain('已选 2 项')
  })

  it('hides selection from guests', async () => {
    const { wrapper } = await mountFiles({
      isAdmin: false,
      response: listResponse({ items: batchItems(), total: 2 }),
    })

    expect(wrapper.findAll('[data-testid="row-select"]')).toHaveLength(0)
    expect(wrapper.find('[data-testid="select-all"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="batch-bar"]').exists()).toBe(false)
  })

  it('deletes every selected entry after one confirmation', async () => {
    const { wrapper, fetchMock } = await mountBatch()
    await selectRows(wrapper, [0, 1])

    await wrapper.get('[data-testid="batch-delete"]').trigger('click')
    await settle()

    // 确认框必须说明影响范围，文件夹要提示会连带删除内容。
    const dialogText = wrapper.text()
    expect(dialogText).toContain('批量删除确认')
    expect(dialogText).toContain('a.txt')
    expect(dialogText).toContain('文件夹内的所有内容都会一起删除')

    await wrapper.get('[data-testid="confirm-submit"]').trigger('click')
    await settle()

    expect(requestBody(fetchMock, '/api/files/batch-delete')).toEqual({
      paths: ['/a.txt', '/sub'],
    })
    expect(document.body.textContent).toContain('已删除 2 项')
    expect(wrapper.find('[data-testid="batch-bar"]').exists()).toBe(false)
  })

  it('moves the selection into the chosen folder', async () => {
    const { wrapper, fetchMock } = await mountBatch()
    await selectRows(wrapper, [1])

    await wrapper.get('[data-testid="batch-move"]').trigger('click')
    await settle()

    // 被移动的文件夹不能在目标树里被选。
    const self = wrapper.get(
      '[data-testid="batch-move-select"][data-path="/sub"]',
    )
    expect((self.element as HTMLButtonElement).disabled).toBe(true)

    const root = wrapper.get('[data-testid="batch-move-select"][data-path="/"]')
    await root.trigger('click')
    await settle()

    await wrapper.get('[data-testid="batch-move-submit"]').trigger('click')
    await settle()

    expect(requestBody(fetchMock, '/api/files/batch-move')).toEqual({
      paths: ['/sub'],
      parentPath: '/',
    })
    expect(document.body.textContent).toContain('已移动 1 项')
  })

  it('downloads the selection as one archive', async () => {
    zipMocks.prepareSelectionZipTarget.mockReset().mockResolvedValue(null)
    zipMocks.collectSelectionEntries
      .mockReset()
      .mockResolvedValue([fileEntry({ name: 'a.txt', path: '/a.txt' })])
    zipMocks.downloadSelectionZip.mockReset().mockResolvedValue(undefined)

    const { wrapper } = await mountBatch()
    await selectRows(wrapper, [0, 1])

    await wrapper.get('[data-testid="batch-download"]').trigger('click')
    await settle()

    expect(zipMocks.prepareSelectionZipTarget).toHaveBeenCalledTimes(1)
    const [roots] = zipMocks.prepareSelectionZipTarget.mock
      .calls[0] as unknown as [FileEntry[]]
    expect(roots.map((entry) => entry.name)).toEqual(['a.txt', 'sub'])
    expect(zipMocks.collectSelectionEntries).toHaveBeenCalledWith(
      roots,
      expect.any(AbortSignal),
    )
    expect(zipMocks.downloadSelectionZip).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('打包下载已开始')
  })
})

/* -------------------------------------------------------------------------- */
/* 上传接线                                                                    */
/* -------------------------------------------------------------------------- */

function uploadFile(name = 'picked.txt', content = 'hello'): File {
  return new File([content], name, {
    type: 'text/plain',
    lastModified: 1_700_000_000_000,
  })
}

/** 单文件上传走 XHR；这里用同步成功的假实现替代真实网络。 */
function installUploadXhr(): void {
  class FakeXhr {
    upload = {
      onprogress:
        null as
          | ((event: { lengthComputable: boolean; loaded: number }) => void)
          | null,
    }
    status = 0
    responseText = ''
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null

    open(_method: string, _url: string): void {}

    send(): void {
      this.status = 204
      this.onload?.()
    }

    abort(): void {
      this.onabort?.()
    }

    getResponseHeader(): string | null {
      return null
    }
  }

  vi.stubGlobal('XMLHttpRequest', FakeXhr)
}

/** 覆写 input.files，模拟用户在选择框中选好文件后触发的 change。 */
async function chooseFiles(
  wrapper: VueWrapper,
  files: File[],
  testId = 'file-input',
): Promise<void> {
  const selector = `[data-testid="${testId}"]`
  const input = wrapper.get(selector).element as HTMLInputElement
  Object.defineProperty(input, 'files', {
    value: files,
    configurable: true,
  })
  await wrapper.get(selector).trigger('change')
}

/** 上传接口的默认应答：单文件 + Worker 传输。 */
function uploadResponder(url: URL, init?: RequestInit): Response | undefined {
  const method = init?.method ?? 'GET'
  if (url.pathname === '/api/config') {
    return jsonResponse({ uploadMode: 'worker', partSizeMiB: 8 })
  }
  if (url.pathname === '/api/uploads' && method === 'GET') {
    return jsonResponse({ items: [] })
  }
  if (url.pathname === '/api/uploads' && method === 'POST') {
    return jsonResponse(
      { sessionId: 's1', mode: 'single', transport: 'worker', url: null },
      201,
    )
  }
  if (url.pathname === '/api/dev/uploads/s1/body') {
    return new Response(null, { status: 204 })
  }
  if (url.pathname === '/api/uploads/s1/complete') {
    return jsonResponse({ entry: fileEntry() })
  }
  return undefined
}

function uploadCreateCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([input, init]) => {
    const url = new URL(String(input), 'http://localhost')
    const method = (init as RequestInit | undefined)?.method ?? 'GET'
    return url.pathname === '/api/uploads' && method === 'POST'
  })
}

function uploadCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([input]) => {
    const url = new URL(String(input), 'http://localhost')
    return url.pathname.startsWith('/api/uploads') ||
      url.pathname.startsWith('/api/dev/uploads')
  })
}

function uploadCompleteCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([input, init]) => {
    const url = new URL(String(input), 'http://localhost')
    const method = (init as RequestInit | undefined)?.method ?? 'GET'
    return url.pathname.endsWith('/complete') && method === 'POST'
  })
}

function dispatchDrag(
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  dataTransfer: { files?: File[]; items?: unknown[]; dropEffect?: string },
): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  document.dispatchEvent(event)
}

describe('FilesView uploads', () => {
  beforeEach(() => {
    installUploadXhr()
  })

  it('uploads picked files into the current folder and refreshes the list', async () => {
    const nested = '/文档'
    const { wrapper, fetchMock } = await mountFiles({
      isAdmin: true,
      path: `/files${encodeEntryPath(nested)}`,
      response: listResponse({ path: nested, total: 0 }),
      responder: uploadResponder,
    })

    await chooseFiles(wrapper, [uploadFile('报告.txt')])
    await settle()

    await vi.waitFor(() =>
      expect(uploadCreateCalls(fetchMock)).toHaveLength(1),
    )
    const create = uploadCreateCalls(fetchMock)[0]
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({
      parentPath: nested,
      name: '报告.txt',
      size: 5,
    })

    // 上传完成后队列项变为 done，页面应再次请求当前目录。
    await vi.waitFor(() => expect(listUrls(fetchMock).length).toBe(2))
    expect(wrapper.find('[data-testid="upload-panel"]').exists()).toBe(true)
  })

  it('drops files onto the page with the overlay and current path', async () => {
    const { wrapper, fetchMock } = await mountFiles({
      isAdmin: true,
      response: listResponse({ total: 0 }),
      responder: uploadResponder,
    })

    dispatchDrag('dragenter', { files: [uploadFile('drop.txt')], items: [] })
    await settle()
    expect(wrapper.find('[data-testid="drop-overlay"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('松开以上传到当前目录')

    dispatchDrag('drop', {
      files: [uploadFile('drop.txt')],
      items: [],
      dropEffect: 'copy',
    })
    await settle()

    expect(wrapper.find('[data-testid="drop-overlay"]').exists()).toBe(false)
    await vi.waitFor(() =>
      expect(uploadCreateCalls(fetchMock)).toHaveLength(1),
    )
    const create = uploadCreateCalls(fetchMock)[0]
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({
      parentPath: '/',
      name: 'drop.txt',
    })
    // 等上传真正完成，避免测试结束后仍有异步请求打到真实网络。
    await vi.waitFor(() =>
      expect(uploadCompleteCalls(fetchMock)).toHaveLength(1),
    )
  })

  it('renders file and folder pickers, with webkitdirectory on the folder one', async () => {
    const { wrapper } = await mountFiles({
      isAdmin: true,
      response: listResponse({ total: 0 }),
      responder: uploadResponder,
    })

    const fileInput = wrapper.get('[data-testid="file-input"]')
      .element as HTMLInputElement
    const folderInput = wrapper.get('[data-testid="folder-input"]')
      .element as HTMLInputElement

    expect(fileInput.multiple).toBe(true)
    expect(folderInput.multiple).toBe(true)
    expect(folderInput.hasAttribute('webkitdirectory')).toBe(true)

    await wrapper.get('[data-testid="upload-menu-button"]').trigger('click')
    await settle()

    const menuText = document.body.textContent ?? ''
    expect(menuText).toContain('上传文件')
    expect(menuText).toContain('上传文件夹')
  })

  it('ignores upload controls and drops for guests', async () => {
    const { wrapper, fetchMock } = await mountFiles({
      isAdmin: false,
      response: listResponse({ total: 0 }),
      responder: uploadResponder,
    })

    // 空态说明里会提到“上传”，所以按控件本身判断游客没有上传入口。
    expect(wrapper.find('[data-testid="upload-menu-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-input"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="folder-input"]').exists()).toBe(false)

    dispatchDrag('dragenter', { files: [uploadFile('guest.txt')], items: [] })
    dispatchDrag('drop', { files: [uploadFile('guest.txt')], items: [] })
    await settle()

    expect(wrapper.find('[data-testid="drop-overlay"]').exists()).toBe(false)
    expect(uploadCalls(fetchMock)).toHaveLength(0)
  })

  it('loads resumable sessions and opens the panel from the 继续上传 toggle', async () => {
    const { wrapper } = await mountFiles({
      isAdmin: true,
      response: listResponse({ total: 0 }),
      responder: (url, init) => {
        if (
          url.pathname === '/api/uploads' &&
          (init?.method ?? 'GET') === 'GET'
        ) {
          return jsonResponse({
            items: [
              {
                id: 'resume-1',
                name: '半截.bin',
                size: 8 * 1024 * 1024,
                kind: 'multipart',
                partSize: 4 * 1024 * 1024,
                partCount: 2,
                fingerprint: 'fp-1',
                transport: 'worker',
                uploadedParts: [1],
              },
            ],
          })
        }
        return uploadResponder(url, init)
      },
    })
    await settle()

    expect(wrapper.find('[data-testid="upload-panel"]').exists()).toBe(false)
    const toggle = wrapper.get('[data-testid="upload-toggle"]')
    expect(toggle.text()).toContain('继续上传')

    await toggle.trigger('click')
    await settle()

    expect(wrapper.find('[data-testid="upload-panel"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('半截.bin')
    expect(wrapper.text()).toContain('继续上传')
  })

  it('uploads folder picks into their nested relative paths', async () => {
    const first = uploadFile('a.jpg', '1')
    const second = uploadFile('b.jpg', '2')
    Object.defineProperty(first, 'webkitRelativePath', {
      value: 'photos/2024/a.jpg',
      configurable: true,
    })
    Object.defineProperty(second, 'webkitRelativePath', {
      value: 'photos/2024/b.jpg',
      configurable: true,
    })

    const { wrapper, fetchMock } = await mountFiles({
      isAdmin: true,
      response: listResponse({ total: 0 }),
      responder: (url, init) => {
        if (
          url.pathname === '/api/folder' &&
          (init?.method ?? 'GET') === 'POST'
        ) {
          return jsonResponse({ entry: folderEntry() }, 201)
        }
        return uploadResponder(url, init)
      },
    })

    await chooseFiles(wrapper, [first, second], 'folder-input')
    await settle()

    await vi.waitFor(() =>
      expect(uploadCreateCalls(fetchMock)).toHaveLength(2),
    )
    for (const call of uploadCreateCalls(fetchMock)) {
      expect(JSON.parse(String(call[1]?.body))).toMatchObject({
        parentPath: '/photos/2024',
      })
    }
    await vi.waitFor(() =>
      expect(uploadCompleteCalls(fetchMock)).toHaveLength(2),
    )
  })

  it('shows a snackbar when resumable sessions fail to load', async () => {
    await mountFiles({
      isAdmin: true,
      response: listResponse({ total: 0 }),
      responder: (url, init) => {
        if (
          url.pathname === '/api/uploads' &&
          (init?.method ?? 'GET') === 'GET'
        ) {
          return jsonResponse(
            { error: { code: 'HTTP_ERROR', message: '读取失败' } },
            500,
          )
        }
        return uploadResponder(url, init)
      },
    })
    await settle()

    expect(document.body.textContent).toContain('读取续传任务失败')
  })

  it('hides the upload UI and clears the queue after logout', async () => {
    const { wrapper, pinia } = await mountFiles({
      isAdmin: true,
      response: listResponse({ total: 0 }),
      responder: (url, init) => {
        if (
          url.pathname === '/api/uploads' &&
          (init?.method ?? 'GET') === 'GET'
        ) {
          return jsonResponse({
            items: [
              {
                id: 'resume-logout',
                name: '未完成.bin',
                size: 1024,
                kind: 'multipart',
                partSize: 512,
                partCount: 2,
                fingerprint: 'fp',
                transport: 'worker',
                uploadedParts: [1],
              },
            ],
          })
        }
        return uploadResponder(url, init)
      },
    })
    await settle()
    expect(wrapper.find('[data-testid="upload-toggle"]').exists()).toBe(true)

    const auth = useAuthStore(pinia)
    auth.isAdmin = false
    await settle()

    expect(wrapper.find('[data-testid="upload-toggle"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="upload-panel"]').exists()).toBe(false)

    const uploads = useUploadStore(pinia)
    expect(uploads.items).toHaveLength(0)
    expect(uploads.resumable).toHaveLength(0)
  })
})
