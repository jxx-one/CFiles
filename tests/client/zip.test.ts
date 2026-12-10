import { unzipSync } from 'fflate'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  collectFolderEntries,
  collectSelectionEntries,
  downloadFolderZip,
  downloadSelectionZip,
  prepareZipTarget,
  selectionArchiveName,
} from '../../src/client/lib/zip'
import { useSettingsStore } from '../../src/client/stores/settings'
import type { FileEntry, ListResponse } from '../../src/shared/types'

function fileEntry(overrides: Partial<FileEntry>): FileEntry {
  return {
    name: 'file.bin',
    path: '/file.bin',
    kind: 'file',
    size: 0,
    contentType: 'application/octet-stream',
    updatedAt: Date.UTC(2026, 0, 1),
    isPublic: false,
    inheritedPublic: false,
    canPreview: false,
    ...overrides,
  }
}

function folderEntry(overrides: Partial<FileEntry>): FileEntry {
  return {
    name: 'folder',
    path: '/folder',
    kind: 'folder',
    size: 0,
    contentType: null,
    updatedAt: Date.UTC(2026, 0, 1),
    isPublic: false,
    inheritedPublic: false,
    canPreview: false,
    ...overrides,
  }
}

/** Maps decoded URLs to response bodies; percent-encoding is stripped first. */
function mockFetchBodies(bodies: Record<string, Uint8Array>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const decoded = decodeURIComponent(String(input))
    const body = bodies[decoded]
    if (body === undefined) {
      return new Response('not found', { status: 404 })
    }
    // 复制到以 ArrayBuffer 为底层的普通 Uint8Array，满足 Response BodyInit 的类型要求。
    const copy = new Uint8Array(body.length)
    copy.set(body)
    return new Response(copy, { status: 200 })
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function listResponse(overrides: Partial<ListResponse> = {}): ListResponse {
  return {
    path: '/',
    breadcrumb: [],
    publicRoot: null,
    items: [],
    total: 0,
    page: 1,
    pageSize: 500,
    ...overrides,
  }
}

const encoder = new TextEncoder()

beforeEach(() => {
  setActivePinia(createPinia())
  // 测试环境没有文件选择器：走 Blob + 内存上限分支。
  vi.stubGlobal('showSaveFilePicker', undefined)
  // 避免 happy-dom 真的去跳转 blob: URL。
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('downloadFolderZip', () => {
  it('builds a zip with directory entries and UTF-8 file names using forward slashes', async () => {
    const entries = [
      folderEntry({ name: '子目录', path: '/下载/子目录' }),
      fileEntry({
        name: '说明 文档.txt',
        path: '/下载/子目录/说明 文档.txt',
        size: 6,
      }),
      fileEntry({ name: '根文件.bin', path: '/下载/根文件.bin', size: 3 }),
    ]
    vi.stubGlobal(
      'fetch',
      mockFetchBodies({
        '/下载/子目录/说明 文档.txt': encoder.encode('你好'),
        '/下载/根文件.bin': encoder.encode('abc'),
      }),
    )

    const progress: Array<[number, number]> = []
    const bytes = await downloadFolderZip('/下载', entries, (done, total) => {
      progress.push([done, total])
    })

    expect(bytes).toBeInstanceOf(Uint8Array)
    const unpacked = unzipSync(bytes as Uint8Array)
    const names = Object.keys(unpacked)

    expect(names).toContain('子目录/')
    expect(names).toContain('子目录/说明 文档.txt')
    expect(names).toContain('根文件.bin')
    expect(names.every((name) => !name.includes('\\'))).toBe(true)
    expect(names.every((name) => !name.startsWith('/'))).toBe(true)
    expect(new TextDecoder().decode(unpacked['子目录/说明 文档.txt'])).toBe('你好')
    expect(new TextDecoder().decode(unpacked['根文件.bin'])).toBe('abc')

    // 进度最终汇报已下载字节数和总字节数。
    expect(progress.at(-1)).toEqual([9, 9])
  })

  it('throws a clear Chinese error when the archive exceeds zipMemoryLimitMiB without a save picker', async () => {
    const settings = useSettingsStore().settings
    settings.zipMemoryLimitMiB = 1

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const entries = [
      fileEntry({
        name: '大文件.bin',
        path: '/大目录/大文件.bin',
        size: 2 * 1024 * 1024,
      }),
    ]

    await expect(downloadFolderZip('/大目录', entries)).rejects.toThrow(
      /内存上限/,
    )
    // 超限应该在下载前就拦下来，避免白白消耗流量。
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('prepareZipTarget', () => {
  it('returns null when the browser has no save picker', async () => {
    await expect(prepareZipTarget('/相册')).resolves.toBeNull()
  })

  it('opens the picker immediately and returns a writable target', async () => {
    const writable = {
      write: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
    }
    const createWritable = vi.fn(async () => writable)
    const showSaveFilePicker = vi.fn(
      async (_options?: { suggestedName?: string }) => ({ createWritable }),
    )
    vi.stubGlobal('showSaveFilePicker', showSaveFilePicker)

    const target = await prepareZipTarget('/相册')

    expect(showSaveFilePicker).toHaveBeenCalledTimes(1)
    expect(showSaveFilePicker.mock.calls[0]?.[0]).toMatchObject({
      suggestedName: '相册.zip',
    })
    expect(createWritable).toHaveBeenCalledTimes(1)
    expect(target?.writable).toBe(writable)
  })

  it('writes through a pre-opened target without asking for the picker again', async () => {
    const showSaveFilePicker = vi.fn()
    vi.stubGlobal('showSaveFilePicker', showSaveFilePicker)
    vi.stubGlobal(
      'fetch',
      mockFetchBodies({
        '/目录/a.txt': encoder.encode('hi'),
      }),
    )

    const writes: Uint8Array[] = []
    const writable = {
      write: vi.fn(async (data: Uint8Array) => {
        writes.push(data)
      }),
      close: vi.fn(async () => {}),
      abort: vi.fn(async () => {}),
    }
    const target = {
      fileHandle: { createWritable: async () => writable },
      writable,
    }

    const result = await downloadFolderZip(
      '/目录',
      [fileEntry({ name: 'a.txt', path: '/目录/a.txt', size: 2 })],
      undefined,
      undefined,
      target,
    )

    expect(result).toBeUndefined()
    expect(showSaveFilePicker).not.toHaveBeenCalled()
    expect(writable.close).toHaveBeenCalledTimes(1)
    expect(writes.length).toBeGreaterThan(0)
  })
})

describe('collectFolderEntries', () => {
  it('walks nested folders and follows server pagination', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname !== '/api/list') {
        return jsonResponse({})
      }
      const path = url.searchParams.get('path') ?? '/'
      const page = Number(url.searchParams.get('page') ?? '1')

      if (path === '/相册' && page === 1) {
        return jsonResponse(
          listResponse({
            path,
            items: [
              folderEntry({ name: '子目录', path: '/相册/子目录' }),
              fileEntry({ name: 'a.jpg', path: '/相册/a.jpg' }),
            ],
            total: 3,
            page: 1,
            pageSize: 2,
          }),
        )
      }
      if (path === '/相册' && page === 2) {
        return jsonResponse(
          listResponse({
            path,
            items: [fileEntry({ name: 'b.jpg', path: '/相册/b.jpg' })],
            total: 3,
            page: 2,
            pageSize: 2,
          }),
        )
      }
      if (path === '/相册/子目录' && page === 1) {
        return jsonResponse(
          listResponse({
            path,
            items: [fileEntry({ name: 'c.jpg', path: '/相册/子目录/c.jpg' })],
            total: 1,
            page: 1,
            pageSize: 2,
          }),
        )
      }
      return jsonResponse(listResponse({ path }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const entries = await collectFolderEntries('/相册')
    const paths = entries.map((entry) => entry.path).sort()

    expect(paths).toEqual([
      '/相册/a.jpg',
      '/相册/b.jpg',
      '/相册/子目录',
      '/相册/子目录/c.jpg',
    ])

    const calls = fetchMock.mock.calls.map(([input]) => {
      const url = new URL(String(input), 'http://localhost')
      return `${url.searchParams.get('path')}#${url.searchParams.get('page')}`
    })
    // 第一页满 2 条时还要继续取第 2 页，然后递归进入子目录。
    expect(calls).toEqual(['/相册#1', '/相册#2', '/相册/子目录#1'])
  })

  it('stops with a clear Chinese error once the entry cap is exceeded', async () => {
    const items = Array.from({ length: 5001 }, (_, index) =>
      fileEntry({ name: `f${index}.bin`, path: `/大目录/f${index}.bin` }),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          listResponse({
            path: '/大目录',
            items,
            total: items.length,
            pageSize: 5000,
          }),
        ),
      ),
    )

    await expect(collectFolderEntries('/大目录')).rejects.toThrow(/5000/)
  })
})

describe('collectSelectionEntries', () => {
  it('keeps selected files and walks selected folders', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://localhost')
        const path = url.searchParams.get('path')
        if (path === '/相册') {
          return jsonResponse(
            listResponse({
              path,
              items: [
                folderEntry({ name: '子目录', path: '/相册/子目录' }),
                fileEntry({ name: 'a.jpg', path: '/相册/a.jpg' }),
              ],
              total: 2,
            }),
          )
        }
        if (path === '/相册/子目录') {
          return jsonResponse(
            listResponse({
              path,
              items: [fileEntry({ name: 'b.jpg', path: '/相册/子目录/b.jpg' })],
              total: 1,
            }),
          )
        }
        return jsonResponse(listResponse({ path: path ?? '/' }))
      }),
    )

    const roots = [
      fileEntry({ name: '说明.txt', path: '/说明.txt' }),
      folderEntry({ name: '相册', path: '/相册' }),
      // 已经被 /相册 包含的子项不应该再单独收集一次。
      fileEntry({ name: 'a.jpg', path: '/相册/a.jpg' }),
    ]

    const entries = await collectSelectionEntries(roots)
    const paths = entries.map((entry) => entry.path).sort()

    expect(paths).toEqual([
      '/相册',
      '/相册/a.jpg',
      '/相册/子目录',
      '/相册/子目录/b.jpg',
      '/说明.txt',
    ])
  })
})

describe('downloadSelectionZip', () => {
  it('packs several selections into one archive, keeping their own names', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchBodies({
        '/说明.txt': encoder.encode('hello'),
        '/相册/子目录/b.jpg': encoder.encode('img'),
      }),
    )

    const roots = [
      fileEntry({ name: '说明.txt', path: '/说明.txt', size: 5 }),
      folderEntry({ name: '相册', path: '/相册' }),
    ]
    const entries = [
      ...roots,
      folderEntry({ name: '子目录', path: '/相册/子目录' }),
      fileEntry({ name: 'b.jpg', path: '/相册/子目录/b.jpg', size: 3 }),
    ]

    const progress: Array<[number, number]> = []
    const bytes = await downloadSelectionZip(roots, entries, (done, total) => {
      progress.push([done, total])
    })

    expect(bytes).toBeInstanceOf(Uint8Array)
    const unpacked = unzipSync(bytes as Uint8Array)
    const names = Object.keys(unpacked)

    // 每个选中项都以自己的名字成为压缩包的顶层条目。
    expect(names).toContain('说明.txt')
    expect(names).toContain('相册/')
    expect(names).toContain('相册/子目录/')
    expect(names).toContain('相册/子目录/b.jpg')
    expect(names.every((name) => !name.startsWith('/'))).toBe(true)
    expect(new TextDecoder().decode(unpacked['说明.txt'])).toBe('hello')
    expect(new TextDecoder().decode(unpacked['相册/子目录/b.jpg'])).toBe('img')
    expect(progress.at(-1)).toEqual([8, 8])
  })

  it('keeps an empty selected folder in the archive', async () => {
    vi.stubGlobal('fetch', vi.fn())

    const roots = [folderEntry({ name: '空文件夹', path: '/空文件夹' })]
    const bytes = await downloadSelectionZip(roots, roots)

    const unpacked = unzipSync(bytes as Uint8Array)
    expect(Object.keys(unpacked)).toEqual(['空文件夹/'])
  })

  it('suggests a name that matches the number of selections', async () => {
    expect(selectionArchiveName([fileEntry({ name: 'a.txt', path: '/a.txt' })])).toBe(
      'a.txt.zip',
    )
    expect(
      selectionArchiveName([
        fileEntry({ name: 'a.txt', path: '/a.txt' }),
        folderEntry({ name: '相册', path: '/相册' }),
        // 子项不计入顶层数量。
        fileEntry({ name: 'a.jpg', path: '/相册/a.jpg' }),
      ]),
    ).toBe('批量下载-2项.zip')
  })
})
