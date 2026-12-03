import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import type { Component } from 'vue'
import ConfirmDialog from '../../src/client/components/ConfirmDialog.vue'
import FileActions from '../../src/client/components/FileActions.vue'
import MoveDialog from '../../src/client/components/MoveDialog.vue'
import NewFolderDialog from '../../src/client/components/NewFolderDialog.vue'
import RenameDialog from '../../src/client/components/RenameDialog.vue'
import ShareDialog from '../../src/client/components/ShareDialog.vue'
import FilesView from '../../src/client/views/FilesView.vue'
import { createAppRouter } from '../../src/client/router'
import { useAuthStore } from '../../src/client/stores/auth'
import { useSettingsStore } from '../../src/client/stores/settings'
import { encodeEntryPath } from '../../src/client/lib/path'
import { formatDate } from '../../src/client/lib/format'
import type { FileEntry, ListResponse } from '../../src/shared/types'

function createTestVuetify() {
  return createVuetify({ components, directives })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? {} : { 'Content-Type': 'application/json' },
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
    readme: null,
    ...overrides,
  }
}

type FetchMock = ReturnType<typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>>
type FetchCall = FetchMock['mock']['calls'][number]

function mountStandalone(
  component: Component,
  props: Record<string, unknown>,
): VueWrapper {
  return mount(component, {
    props,
    global: { plugins: [createTestVuetify()] },
    attachTo: document.body,
  })
}

async function settle(): Promise<void> {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await flushPromises()
}

function bodyElement(selector: string): HTMLElement {
  const element = document.body.querySelector(selector)
  if (!(element instanceof HTMLElement)) {
    throw new Error(`未找到元素：${selector}`)
  }
  return element
}

function setValue(selector: string, value: string): void {
  const element = bodyElement(selector)
  if (
    !(element instanceof HTMLInputElement) &&
    !(element instanceof HTMLTextAreaElement)
  ) {
    throw new Error(`不是输入框：${selector}`)
  }
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function click(selector: string): void {
  bodyElement(selector).click()
}

function clickMenuItem(label: string): void {
  const item = Array.from(document.body.querySelectorAll('.v-list-item')).find(
    (element) => element.textContent?.includes(label),
  )
  if (!(item instanceof HTMLElement)) {
    throw new Error(`未找到菜单项：${label}`)
  }
  item.click()
}

function requestBody(init: RequestInit | undefined): unknown {
  return typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
}

function findCall(
  fetchMock: FetchMock,
  pathname: string,
  method: string,
): FetchCall | undefined {
  return fetchMock.mock.calls.find(([input, init]) => {
    const url = new URL(String(input), 'http://localhost')
    return url.pathname === pathname && (init?.method ?? 'GET') === method
  })
}

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn(async () => undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return writeText
}

interface MountFilesOptions {
  isAdmin?: boolean
  items?: FileEntry[]
  fetchMock?: FetchMock
}

async function mountFilesView(options: MountFilesOptions = {}) {
  const pinia = createPinia()
  const auth = useAuthStore(pinia)
  auth.isAdmin = options.isAdmin ?? true

  const settings = useSettingsStore(pinia)
  settings.settings.pageSize = 100

  const fetchMock: FetchMock =
    options.fetchMock ??
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      if (url.pathname === '/api/list' && method === 'GET') {
        return jsonResponse(
          listResponse({ items: options.items ?? [], total: options.items?.length ?? 0 }),
        )
      }
      if (method === 'DELETE') {
        return jsonResponse(null, 204)
      }
      return jsonResponse({ entry: fileEntry() })
    })
  vi.stubGlobal('fetch', fetchMock)

  const router = createAppRouter(pinia, createMemoryHistory())
  await router.push('/files')
  await router.isReady()

  const wrapper = mount(FilesView, {
    global: { plugins: [createTestVuetify(), pinia, router] },
    attachTo: document.body,
  })
  await settle()

  return { wrapper, router, fetchMock, pinia }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage())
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

describe('ConfirmDialog', () => {
  it('emits confirm and closes without calling any API itself', async () => {
    const fetchMock: FetchMock = vi.fn(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountStandalone(ConfirmDialog, {
      modelValue: true,
      title: '删除确认',
      message: '确定要删除吗？',
      confirmText: '删除',
    })
    await settle()

    expect(document.body.textContent).toContain('确定要删除吗？')
    click('[data-testid="confirm-submit"]')
    await settle()

    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('NewFolderDialog', () => {
  it('creates a folder with POST /api/folder', async () => {
    const entry = folderEntry({ name: '新目录', path: '/文档/新目录' })
    const fetchMock: FetchMock = vi.fn(async () => jsonResponse({ entry }, 201))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountStandalone(NewFolderDialog, {
      modelValue: true,
      parentPath: '/文档',
    })
    await settle()

    expect(document.body.textContent).toContain('新建文件夹')
    setValue('[data-testid="entry-name"] input', '新目录')
    click('[data-testid="new-submit"]')
    await settle()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [input, init] = fetchMock.mock.calls[0]!
    expect(String(input)).toBe('/api/folder')
    expect(init?.method).toBe('POST')
    expect(requestBody(init)).toEqual({ parentPath: '/文档', name: '新目录' })
    expect(wrapper.emitted('done')?.[0]).toEqual([entry])
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })

  it('creates a text file with POST /api/text-file and the typed content', async () => {
    const entry = fileEntry({ name: '笔记.md', path: '/笔记.md' })
    const fetchMock: FetchMock = vi.fn(async () => jsonResponse({ entry }, 201))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountStandalone(NewFolderDialog, {
      modelValue: true,
      parentPath: '/',
      mode: 'text',
    })
    await settle()

    expect(document.body.textContent).toContain('新建文本文件')
    setValue('[data-testid="entry-name"] input', '笔记.md')
    setValue('[data-testid="text-content"] textarea', '# 标题\n正文')
    click('[data-testid="new-submit"]')
    await settle()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [input, init] = fetchMock.mock.calls[0]!
    expect(String(input)).toBe('/api/text-file')
    expect(init?.method).toBe('POST')
    expect(requestBody(init)).toEqual({
      parentPath: '/',
      name: '笔记.md',
      content: '# 标题\n正文',
    })
    expect(wrapper.emitted('done')?.[0]).toEqual([entry])
  })

  it('rejects an empty name without calling the API', async () => {
    const fetchMock: FetchMock = vi.fn(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)

    mountStandalone(NewFolderDialog, { modelValue: true, parentPath: '/' })
    await settle()

    click('[data-testid="new-submit"]')
    await settle()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请输入名称')
  })
})

describe('RenameDialog', () => {
  it('pre-fills the name and PATCHes /api/file', async () => {
    const entry = fileEntry({ name: '旧名.txt', path: '/旧名.txt' })
    const renamed = fileEntry({ name: '新名.txt', path: '/新名.txt' })
    const fetchMock: FetchMock = vi.fn(async () => jsonResponse({ entry: renamed }))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountStandalone(RenameDialog, {
      modelValue: true,
      entry,
    })
    await settle()

    expect(
      (bodyElement('[data-testid="rename-name"] input') as HTMLInputElement).value,
    ).toBe('旧名.txt')

    setValue('[data-testid="rename-name"] input', '新名.txt')
    click('[data-testid="rename-submit"]')
    await settle()

    const call = findCall(fetchMock, '/api/file', 'PATCH')
    expect(call).toBeTruthy()
    expect(requestBody(call?.[1])).toEqual({ path: '/旧名.txt', name: '新名.txt' })
    expect(wrapper.emitted('done')?.[0]).toEqual([renamed])
  })

  it('shows 同名文件已存在 on a 409 response', async () => {
    const fetchMock: FetchMock = vi.fn(async () =>
      jsonResponse(
        { error: { code: 'NAME_CONFLICT', message: '同名文件或文件夹已存在' } },
        409,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountStandalone(RenameDialog, {
      modelValue: true,
      entry: fileEntry({ name: '旧名.txt', path: '/旧名.txt' }),
    })
    await settle()

    setValue('[data-testid="rename-name"] input', '重名.txt')
    click('[data-testid="rename-submit"]')
    await settle()

    expect(wrapper.emitted('error')?.[0]).toEqual(['同名文件已存在'])
  })
})

describe('MoveDialog', () => {
  function moveFetchMock() {
    return vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = new URL(String(input), 'http://localhost')
        if (url.pathname === '/api/list') {
          const path = url.searchParams.get('path')
          if (path === '/') {
            return jsonResponse(
              listResponse({
                path: '/',
                items: [
                  folderEntry({ name: 'a', path: '/a' }),
                  folderEntry({ name: 'b', path: '/b' }),
                ],
                total: 2,
              }),
            )
          }
          if (path === '/a') {
            return jsonResponse(
              listResponse({
                path: '/a',
                items: [folderEntry({ name: 'child', path: '/a/child' })],
                total: 1,
              }),
            )
          }
          return jsonResponse(listResponse({ path: path ?? '/', items: [] }))
        }
        if (url.pathname === '/api/file' && init?.method === 'PATCH') {
          return jsonResponse({ entry: folderEntry({ name: 'a', path: '/b/a' }) })
        }
        return jsonResponse({})
      },
    ) as FetchMock
  }

  it('loads the tree with pageSize 500 and disables the entry and its subtree', async () => {
    const fetchMock = moveFetchMock()
    vi.stubGlobal('fetch', fetchMock)

    mountStandalone(MoveDialog, {
      modelValue: true,
      entry: folderEntry({ name: 'a', path: '/a' }),
    })
    await settle()

    const listUrl = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://localhost')
    expect(listUrl.pathname).toBe('/api/list')
    expect(listUrl.searchParams.get('path')).toBe('/')
    expect(listUrl.searchParams.get('pageSize')).toBe('500')

    const selfButton = bodyElement(
      '[data-testid="move-select"][data-path="/a"]',
    ) as HTMLButtonElement
    const siblingButton = bodyElement(
      '[data-testid="move-select"][data-path="/b"]',
    ) as HTMLButtonElement
    expect(selfButton.disabled).toBe(true)
    expect(siblingButton.disabled).toBe(false)

    click('[data-testid="move-expand"][data-path="/a"]')
    await settle()

    const childButton = bodyElement(
      '[data-testid="move-select"][data-path="/a/child"]',
    ) as HTMLButtonElement
    expect(childButton.disabled).toBe(true)
  })

  it('moves an entry with PATCH /api/file after choosing a target folder', async () => {
    const fetchMock = moveFetchMock()
    vi.stubGlobal('fetch', fetchMock)

    mountStandalone(MoveDialog, {
      modelValue: true,
      entry: folderEntry({ name: 'a', path: '/a' }),
    })
    await settle()

    click('[data-testid="move-select"][data-path="/b"]')
    await settle()
    click('[data-testid="move-submit"]')
    await settle()

    const call = findCall(fetchMock, '/api/file', 'PATCH')
    expect(call).toBeTruthy()
    expect(requestBody(call?.[1])).toEqual({ path: '/a', parentPath: '/b' })
  })
})

describe('FileActions', () => {
  async function openMenu(entry: FileEntry, isAdmin = true) {
    const wrapper = mountStandalone(FileActions, { entry, isAdmin })
    await settle()
    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()
    return wrapper
  }

  it('offers the public toggle only for folders and emits toggle-public', async () => {
    const wrapper = await openMenu(folderEntry({ name: '资料', path: '/资料' }))

    expect(document.body.textContent).toContain('设为公开')
    expect(document.body.textContent).not.toContain('编辑文本')

    clickMenuItem('设为公开')
    await settle()

    expect(wrapper.emitted('toggle-public')).toHaveLength(1)
  })

  it('shows a disabled inherited label when an ancestor is public', async () => {
    await openMenu(
      folderEntry({
        name: '子目录',
        path: '/公开/子目录',
        isPublic: false,
        inheritedPublic: true,
      }),
    )

    const item = Array.from(document.body.querySelectorAll('.v-list-item')).find(
      (element) => element.textContent?.includes('继承公开（由上级目录决定）'),
    )
    expect(item).toBeTruthy()
    expect(item?.className).toContain('v-list-item--disabled')
  })

  it('keeps the inherited label disabled even when the entry itself is public', async () => {
    await openMenu(
      folderEntry({
        name: '子目录',
        path: '/公开/子目录',
        isPublic: true,
        inheritedPublic: true,
      }),
    )

    const item = Array.from(document.body.querySelectorAll('.v-list-item')).find(
      (element) => element.textContent?.includes('继承公开（由上级目录决定）'),
    )
    expect(item).toBeTruthy()
    expect(item?.className).toContain('v-list-item--disabled')
    expect(document.body.textContent).not.toContain('取消公开')
  })

  it('offers 编辑文本 for files but not the public toggle', async () => {
    const wrapper = await openMenu(fileEntry({ name: '说明.txt', path: '/说明.txt' }))

    expect(document.body.textContent).toContain('编辑文本')
    expect(document.body.textContent).not.toContain('设为公开')

    clickMenuItem('编辑文本')
    await settle()

    expect(wrapper.emitted('edit-text')).toHaveLength(1)
  })

  it('keeps guest actions to preview, download and copy link', async () => {
    await openMenu(fileEntry({ name: '公开.txt', path: '/公开.txt' }), false)

    const text = document.body.textContent ?? ''
    expect(text).toContain('预览')
    expect(text).toContain('下载')
    expect(text).toContain('复制链接')
    expect(text).not.toContain('重命名')
    expect(text).not.toContain('移动')
    expect(text).not.toContain('删除')
  })
})

describe('ShareDialog', () => {
  it('generates and copies a token URL for a private file', async () => {
    const expiresAt = Date.UTC(2024, 0, 5, 6, 7)
    const tokenUrl = 'https://files.example.com/readme.txt?token=abc'
    const fetchMock: FetchMock = vi.fn(async () =>
      jsonResponse({ url: tokenUrl, token: 'abc', expiresAt }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const writeText = stubClipboard()

    mountStandalone(ShareDialog, {
      modelValue: true,
      entry: fileEntry({ name: 'readme.txt', path: '/readme.txt' }),
    })
    await settle()

    click('[data-testid="generate-token"]')
    await settle()

    const call = findCall(fetchMock, '/api/token', 'POST')
    expect(call).toBeTruthy()
    expect(requestBody(call?.[1])).toEqual({ path: '/readme.txt' })
    expect(writeText).toHaveBeenCalledWith(tokenUrl)
    expect(document.body.textContent).toContain(tokenUrl)
    expect(document.body.textContent).toContain(formatDate(expiresAt))
  })

  it('copies the natural URL for a public entry without requesting a token', async () => {
    const fetchMock: FetchMock = vi.fn(async () => jsonResponse({}))
    vi.stubGlobal('fetch', fetchMock)
    const writeText = stubClipboard()

    const entry = fileEntry({
      name: '公开.txt',
      path: '/公开.txt',
      isPublic: true,
    })
    mountStandalone(ShareDialog, { modelValue: true, entry })
    await settle()

    click('[data-testid="copy-natural"]')
    await settle()

    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}${encodeEntryPath(entry.path)}`,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('offers no token button for folders', async () => {
    stubClipboard()
    mountStandalone(ShareDialog, {
      modelValue: true,
      entry: folderEntry({ name: '资料', path: '/资料', isPublic: true }),
    })
    await settle()

    expect(document.body.querySelector('[data-testid="generate-token"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="copy-natural"]')).not.toBeNull()
  })

  it('surfaces a clipboard failure through the error event', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('denied')
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const wrapper = mountStandalone(ShareDialog, {
      modelValue: true,
      entry: fileEntry({ name: '公开.txt', path: '/公开.txt', isPublic: true }),
    })
    await settle()

    click('[data-testid="copy-natural"]')
    await settle()

    expect(writeText).toHaveBeenCalled()
    expect(wrapper.emitted('error')?.[0]).toEqual(['复制失败，请手动复制链接'])
  })

  it('labels a private folder link as admin-only and warns when copied', async () => {
    const writeText = stubClipboard()
    const entry = folderEntry({ name: '资料', path: '/资料' })

    mountStandalone(ShareDialog, { modelValue: true, entry })
    await settle()

    expect(document.body.textContent).toContain('管理员链接（游客不可访问）')
    expect(document.body.querySelector('[data-testid="generate-token"]')).toBeNull()

    click('[data-testid="copy-natural"]')
    await settle()

    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}${encodeEntryPath(entry.path)}`,
    )
    expect(document.body.textContent).toContain('管理员链接已复制')
  })
})

describe('FilesView delete flow', () => {
  it('requires confirmation before calling DELETE', async () => {
    const fetchMock: FetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost')
        const method = init?.method ?? 'GET'
        if (url.pathname === '/api/list' && method === 'GET') {
          return jsonResponse(
            listResponse({
              items: [fileEntry({ name: '草稿.txt', path: '/草稿.txt' })],
              total: 1,
            }),
          )
        }
        if (method === 'DELETE') {
          return jsonResponse(null, 204)
        }
        return jsonResponse({ entry: fileEntry() })
      },
    )
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountFilesView({ fetchMock })
    await settle()

    const trigger = wrapper.find('.file-actions-trigger')
    expect(trigger.exists()).toBe(true)
    await trigger.trigger('click')
    await settle()

    clickMenuItem('删除')
    await settle()

    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
    expect(document.body.querySelector('[data-testid="confirm-dialog"]')).not.toBeNull()

    click('[data-testid="confirm-submit"]')
    await settle()

    const call = findCall(fetchMock, '/api/file', 'DELETE')
    expect(call).toBeTruthy()
    const url = new URL(String(call?.[0]), 'http://localhost')
    expect(url.searchParams.get('path')).toBe('/草稿.txt')
  })
})

describe('FilesView dialog wiring', () => {
  it('shows a dialog API error in the shared snackbar', async () => {
    const fetchMock: FetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost')
        const method = init?.method ?? 'GET'
        if (url.pathname === '/api/list' && method === 'GET') {
          return jsonResponse(listResponse())
        }
        if (url.pathname === '/api/folder' && method === 'POST') {
          return jsonResponse(
            { error: { code: 'STORAGE_ERROR', message: '创建失败：磁盘已满' } },
            500,
          )
        }
        return jsonResponse({ entry: fileEntry() })
      },
    )
    vi.stubGlobal('fetch', fetchMock)

    const { wrapper } = await mountFilesView({ fetchMock })
    await settle()

    const newFolderButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('新建文件夹'))
    expect(newFolderButton).toBeTruthy()
    await newFolderButton?.trigger('click')
    await settle()

    setValue('[data-testid="entry-name"] input', '新目录')
    click('[data-testid="new-submit"]')
    await settle()

    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/folder')).toBe(
      true,
    )
    expect(document.body.textContent).toContain('创建失败：磁盘已满')
  })

  it('copies a token URL when copying a private file link', async () => {
    const tokenUrl = 'https://files.example.com/readme.txt?token=abc'
    const fetchMock: FetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost')
        const method = init?.method ?? 'GET'
        if (url.pathname === '/api/list' && method === 'GET') {
          return jsonResponse(
            listResponse({
              items: [fileEntry({ name: 'readme.txt', path: '/readme.txt' })],
              total: 1,
            }),
          )
        }
        if (url.pathname === '/api/token' && method === 'POST') {
          return jsonResponse({
            url: tokenUrl,
            token: 'abc',
            expiresAt: Date.now() + 3600_000,
          })
        }
        return jsonResponse({ entry: fileEntry() })
      },
    )
    vi.stubGlobal('fetch', fetchMock)
    const writeText = stubClipboard()

    const { wrapper } = await mountFilesView({ fetchMock })
    await settle()

    await wrapper.find('.file-actions-trigger').trigger('click')
    await settle()
    clickMenuItem('复制链接')
    await settle()

    const call = findCall(fetchMock, '/api/token', 'POST')
    expect(call).toBeTruthy()
    expect(requestBody(call?.[1])).toEqual({ path: '/readme.txt' })
    expect(writeText).toHaveBeenCalledWith(tokenUrl)
  })
})
