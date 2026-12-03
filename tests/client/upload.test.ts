import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'
import { computePartSize } from '../../src/shared/upload'
import {
  partByteLength,
  partCount,
  slicePart,
  walkDirectory,
  type FsEntryLike,
} from '../../src/client/lib/chunks'
import {
  dedupeUploadName,
  fingerprintFor,
  putFileWithXhr,
  useUploadStore,
} from '../../src/client/stores/uploads'
import {
  filesFromDataTransfer,
  filesFromFileList,
} from '../../src/client/composables/useUpload'

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function makeFile(
  name: string,
  size: number,
  lastModified = 1_700_000_000_000,
): File {
  return new File([new Uint8Array(size)], name, {
    type: 'application/octet-stream',
    lastModified,
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function errorResponse(
  status: number,
  code: string,
  message: string,
): Response {
  return jsonResponse({ error: { code, message } }, status)
}

function methodOf(init?: RequestInit): string {
  return (init?.method ?? 'GET').toUpperCase()
}

type FetchCall = {
  url: URL
  method: string
  body: unknown
}

/** Records every fetch call and lets each test route requests by path. */
function trackCalls(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
): { fetchMock: ReturnType<typeof vi.fn>; calls: FetchCall[] } {
  const calls: FetchCall[] = []
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), 'http://localhost')
      const rawBody = init.body
      calls.push({
        url,
        method: methodOf(init),
        body: typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody,
      })
      return handler(url, init)
    },
  )
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, calls }
}

function createStore() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useUploadStore()
  // Keep retry tests fast; production defaults to a backoff delay.
  store.retryDelayMs = 0
  return store
}

/* ------------------------------- Fake XHR --------------------------------- */

type FakeXhrResult =
  | 'network-error'
  | 'abort'
  | { status: number; body?: string; headers?: Record<string, string> }

interface FakeXhrUpload {
  onprogress:
    | ((event: { lengthComputable: boolean; loaded: number }) => void)
    | null
}

/** Installs a controllable XMLHttpRequest; single-file PUTs use it. */
function installFakeXhr(
  respond: (
    request: { url: string; body: unknown; attempt: number },
    upload: FakeXhrUpload,
  ) => FakeXhrResult = () => ({ status: 204 }),
): { requests: { url: string; body: unknown }[] } {
  const requests: { url: string; body: unknown }[] = []

  class FakeXhr {
    upload: FakeXhrUpload = { onprogress: null }
    status = 0
    responseText = ''
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null
    private url = ''
    private responseHeaders: Record<string, string> = {}

    open(_method: string, url: string): void {
      this.url = url
    }

    send(body: unknown): void {
      const request = { url: this.url, body }
      requests.push(request)
      const result = respond(
        { url: this.url, body, attempt: requests.length },
        this.upload,
      )
      if (result === 'network-error') {
        this.onerror?.()
        return
      }
      if (result === 'abort') {
        this.onabort?.()
        return
      }
      this.status = result.status
      this.responseText = result.body ?? ''
      this.responseHeaders = Object.fromEntries(
        Object.entries(result.headers ?? {}).map(([key, value]) => [
          key.toLowerCase(),
          value,
        ]),
      )
      this.onload?.()
    }

    abort(): void {
      this.onabort?.()
    }

    getResponseHeader(name: string): string | null {
      return this.responseHeaders[name.toLowerCase()] ?? null
    }
  }

  vi.stubGlobal('XMLHttpRequest', FakeXhr)
  return { requests }
}

function configHandler(url: URL): Response | null {
  if (url.pathname === '/api/config') {
    return jsonResponse({ uploadMode: 'worker', partSizeMiB: 8 })
  }
  return null
}

function callsFor(calls: FetchCall[], method: string, pathname: string): FetchCall[] {
  return calls.filter(
    (call) => call.method === method && call.url.pathname === pathname,
  )
}

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

describe('computePartSize', () => {
  it('keeps 1GB, 10GB and 100GB uploads at >= 8MiB parts and <= 10,000 parts', () => {
    for (const size of [1, 10, 100].map((gib) => gib * 1024 ** 3)) {
      const partSize = computePartSize(size)
      expect(partSize).toBeGreaterThanOrEqual(8 * 1024 * 1024)
      expect(Math.ceil(size / partSize)).toBeLessThanOrEqual(10_000)
    }
  })
})

describe('chunk helpers', () => {
  it('counts parts and slices any part including the short tail', async () => {
    expect(partCount(10, 4)).toBe(3)
    expect(partCount(0, 4)).toBe(1)
    expect(partByteLength(10, 4, 1)).toBe(4)
    expect(partByteLength(10, 4, 3)).toBe(2)

    const blob = new Blob(['abcdefghij'])
    expect(await slicePart(blob, 4, 2).text()).toBe('efgh')
    expect(await slicePart(blob, 4, 3).text()).toBe('ij')
  })
})

describe('walkDirectory', () => {
  function fileEntry(name: string, content: string): FsEntryLike {
    return {
      isFile: true,
      isDirectory: false,
      name,
      file: (success) => success(new File([content], name, { lastModified: 1 })),
    }
  }

  function dirEntry(name: string, batches: FsEntryLike[][]): FsEntryLike {
    let index = 0
    return {
      isFile: false,
      isDirectory: true,
      name,
      createReader: () => ({
        readEntries: (success) => {
          success(batches[index] ?? [])
          index += 1
        },
      }),
    }
  }

  it('walks nested folders through partial readEntries batches', async () => {
    const root = dirEntry('dir', [
      [fileEntry('a.txt', 'a')],
      [dirEntry('sub', [[fileEntry('b.txt', 'b')], []])],
      [],
    ])

    const files: { relativePath: string; content: string }[] = []
    for await (const entry of walkDirectory(root)) {
      files.push({
        relativePath: entry.relativePath,
        content: await entry.file.text(),
      })
    }

    expect(files).toEqual([
      { relativePath: 'dir/a.txt', content: 'a' },
      { relativePath: 'dir/sub/b.txt', content: 'b' },
    ])
  })

  it('yields a plain file entry with just its name', async () => {
    const results: string[] = []
    for await (const entry of walkDirectory(fileEntry('single.txt', 'x'))) {
      results.push(entry.relativePath)
    }
    expect(results).toEqual(['single.txt'])
  })
})

describe('dedupeUploadName', () => {
  it('inserts the counter before the final extension', () => {
    expect(dedupeUploadName('报告.pdf', 1)).toBe('报告 (1).pdf')
    expect(dedupeUploadName('README', 2)).toBe('README (2)')
    expect(dedupeUploadName('.env', 1)).toBe('.env (1)')
  })
})

describe('useUpload file collection', () => {
  it('snapshots every dropped item before walking folders', async () => {
    const innerFile = new File(['a'], 'a.txt', { lastModified: 1 })
    const droppedFile = new File(['b'], 'b.txt', { lastModified: 2 })
    let invalidated = false

    const fileEntry: FsEntryLike = {
      isFile: true,
      isDirectory: false,
      name: 'a.txt',
      file: (success) => {
        // Simulates the browser invalidating `dataTransfer.items` after the
        // first async step: a sequential implementation loses item #2.
        invalidated = true
        success(innerFile)
      },
    }
    let read = false
    const folderEntry: FsEntryLike = {
      isFile: false,
      isDirectory: true,
      name: 'dir',
      createReader: () => ({
        readEntries: (success) => {
          if (read) {
            success([])
            return
          }
          read = true
          success([fileEntry])
        },
      }),
    }

    const dataTransfer = {
      items: [
        {
          webkitGetAsEntry: () => folderEntry,
          getAsFile: () => null,
        },
        {
          webkitGetAsEntry: () => null,
          getAsFile: () => (invalidated ? null : droppedFile),
        },
      ],
      files: [],
    } as unknown as DataTransfer

    const results = await filesFromDataTransfer(dataTransfer)

    expect(results.map((entry) => entry.relativePath).sort()).toEqual([
      'b.txt',
      'dir/a.txt',
    ])
  })

  it('keeps webkitRelativePath so folder picks stay nested', async () => {
    const first = new File(['1'], 'a.jpg')
    const second = new File(['2'], 'b.jpg')
    Object.defineProperty(first, 'webkitRelativePath', {
      value: 'photos/2024/a.jpg',
      configurable: true,
    })
    Object.defineProperty(second, 'webkitRelativePath', {
      value: 'photos/2024/b.jpg',
      configurable: true,
    })

    const inputs = filesFromFileList([first, second])
    expect(inputs.map((input) => input.relativePath)).toEqual([
      'photos/2024/a.jpg',
      'photos/2024/b.jpg',
    ])

    installFakeXhr()
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config
      if (url.pathname === '/api/folder' && methodOf(init) === 'POST') {
        return jsonResponse({ entry: { kind: 'folder' } }, 201)
      }
      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          {
            sessionId: 'folder-session',
            mode: 'single',
            transport: 'worker',
            url: null,
          },
          201,
        )
      }
      if (url.pathname === '/api/uploads/folder-session/complete') {
        return jsonResponse({ entry: {} })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [itemA, itemB] = store.addFiles(inputs, '/')
    expect(itemA?.parentPath).toBe('/photos/2024')
    expect(itemB?.parentPath).toBe('/photos/2024')
    expect(itemA?.relativePath).toBe('photos/2024/a.jpg')

    await store.waitForIdle()
    expect(itemA?.status).toBe('done')
    expect(itemB?.status).toBe('done')
    expect(callsFor(calls, 'POST', '/api/uploads')).toHaveLength(2)
  })

  it('keeps identical files from different dropped folders', async () => {
    const first = new File(['x'], 'same.jpg', { lastModified: 42 })
    const second = new File(['x'], 'same.jpg', { lastModified: 42 })
    Object.defineProperty(first, 'webkitRelativePath', {
      value: 'photos/same.jpg',
      configurable: true,
    })
    Object.defineProperty(second, 'webkitRelativePath', {
      value: 'backup/same.jpg',
      configurable: true,
    })

    installFakeXhr()
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config
      if (url.pathname === '/api/folder' && methodOf(init) === 'POST') {
        return jsonResponse({ entry: { kind: 'folder' } }, 201)
      }
      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          {
            sessionId: 'same-session',
            mode: 'single',
            transport: 'worker',
            url: null,
          },
          201,
        )
      }
      if (url.pathname === '/api/uploads/same-session/complete') {
        return jsonResponse({ entry: {} })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const items = store.addFiles(filesFromFileList([first, second]), '/')
    expect(items.map((item) => item.parentPath).sort()).toEqual([
      '/backup',
      '/photos',
    ])

    await store.waitForIdle()
    expect(items.every((item) => item.status === 'done')).toBe(true)

    const created = callsFor(calls, 'POST', '/api/uploads')
    expect(created).toHaveLength(2)
    expect(
      created
        .map((call) => (call.body as { parentPath: string }).parentPath)
        .sort(),
    ).toEqual(['/backup', '/photos'])
  })

  it('does not double-enqueue a folder file also listed in dataTransfer.files', async () => {
    const inner = new File(['x'], 'same.jpg', { lastModified: 7 })
    let read = false
    const folderEntry: FsEntryLike = {
      isFile: false,
      isDirectory: true,
      name: 'photos',
      createReader: () => ({
        readEntries: (success) => {
          if (read) {
            success([])
            return
          }
          read = true
          success([
            {
              isFile: true,
              isDirectory: false,
              name: 'same.jpg',
              file: (done) => done(inner),
            },
          ])
        },
      }),
    }

    // Chromium behavior: the nested file is also exposed as a bare file.
    const dataTransfer = {
      items: [
        {
          webkitGetAsEntry: () => folderEntry,
          getAsFile: () => null,
        },
      ],
      files: [inner],
    } as unknown as DataTransfer

    const inputs = await filesFromDataTransfer(dataTransfer)
    expect(inputs).toHaveLength(1)
    expect(inputs[0]?.relativePath).toBe('photos/same.jpg')

    installFakeXhr()
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config
      if (url.pathname === '/api/folder' && methodOf(init) === 'POST') {
        return jsonResponse({ entry: { kind: 'folder' } }, 201)
      }
      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          {
            sessionId: 'dup-session',
            mode: 'single',
            transport: 'worker',
            url: null,
          },
          201,
        )
      }
      if (url.pathname === '/api/uploads/dup-session/complete') {
        return jsonResponse({ entry: {} })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles(inputs, '/')
    expect(store.items).toHaveLength(1)
    expect(item?.parentPath).toBe('/photos')

    await store.waitForIdle()
    expect(item?.status).toBe('done')

    const created = callsFor(calls, 'POST', '/api/uploads')
    expect(created).toHaveLength(1)
    expect((created[0]?.body as { parentPath: string }).parentPath).toBe(
      '/photos',
    )
  })
})

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

describe('useUploadStore', () => {
  beforeEach(() => {
    vi.stubGlobal('crypto', {
      ...globalThis.crypto,
      randomUUID: vi.fn(() => 'generated-id'),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('moves a single-file upload from pending to uploading to done', async () => {
    const xhr = installFakeXhr()
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config

      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          { sessionId: 's1', mode: 'single', transport: 'worker', url: null },
          201,
        )
      }
      if (url.pathname === '/api/uploads/s1/complete') {
        return jsonResponse({ entry: { id: 'file-1' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const file = makeFile('hello.txt', 5)
    const [item] = store.addFiles([file], '/docs')

    expect(item?.status).toBe('pending')
    const statuses: string[] = [item!.status]
    const stop = watch(
      () => item!.status,
      (status) => statuses.push(status),
      { flush: 'sync' },
    )

    await store.waitForIdle()
    stop()

    expect(statuses).toEqual(['pending', 'uploading', 'done'])
    expect(item?.progress).toBe(1)
    expect(item?.uploadedBytes).toBe(5)
    expect(item?.speed).toBeGreaterThan(0)
    expect(item?.sessionId).toBe('s1')

    const create = callsFor(calls, 'POST', '/api/uploads')
    expect(create).toHaveLength(1)
    expect(create[0]?.body).toMatchObject({
      parentPath: '/docs',
      name: 'hello.txt',
      size: 5,
      fingerprint: fingerprintFor(file),
    })
    expect(callsFor(calls, 'PUT', '/api/dev/uploads/s1/body')).toHaveLength(0)
    expect(xhr.requests).toHaveLength(1)
    expect(xhr.requests[0]?.url).toBe('/api/dev/uploads/s1/body')
    expect(callsFor(calls, 'POST', '/api/uploads/s1/complete')).toHaveLength(1)
  })

  it('sends only the missing parts when a fingerprint session already exists', async () => {
    const file = makeFile('big.bin', 8, 1234)
    const fingerprint = fingerprintFor(file)
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config

      if (url.pathname === '/api/uploads' && methodOf(init) === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 's4',
              name: 'big.bin',
              size: 8,
              kind: 'multipart',
              partSize: 4,
              partCount: 2,
              fingerprint,
              transport: 'worker',
              uploadedParts: [1],
            },
          ],
        })
      }
      if (url.pathname === '/api/dev/uploads/s4/parts/2') {
        return jsonResponse({ partNumber: 2, etag: 'etag-2' })
      }
      if (url.pathname === '/api/uploads/s4/complete') {
        return jsonResponse({ entry: { id: 'file-4' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    await store.resume('/')
    expect(store.resumable).toHaveLength(1)

    const [item] = store.addFiles([file], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('done')
    expect(callsFor(calls, 'POST', '/api/uploads')).toHaveLength(0)
    expect(callsFor(calls, 'PUT', '/api/dev/uploads/s4/parts/1')).toHaveLength(0)
    expect(callsFor(calls, 'PUT', '/api/dev/uploads/s4/parts/2')).toHaveLength(1)
    expect(store.resumable).toHaveLength(0)

    const complete = callsFor(calls, 'POST', '/api/uploads/s4/complete')
    expect(complete[0]?.body).toEqual({
      parts: [{ partNumber: 2, etag: 'etag-2' }],
    })
  })

  it('retries a failing part three times and ends in error', async () => {
    const attempts = new Map<number, number>()
    trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config

      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          {
            sessionId: 's2',
            mode: 'multipart',
            transport: 'worker',
            partSize: 4,
            partCount: 2,
          },
          201,
        )
      }
      const partMatch = /^\/api\/dev\/uploads\/s2\/parts\/(\d+)$/.exec(
        url.pathname,
      )
      if (partMatch) {
        const partNumber = Number(partMatch[1])
        attempts.set(partNumber, (attempts.get(partNumber) ?? 0) + 1)
        return errorResponse(500, 'STORAGE_ERROR', '对象存储操作失败')
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles([makeFile('fail.bin', 8)], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('error')
    expect(item?.error).toContain('对象存储操作失败')
    expect(attempts.get(1)).toBe(3)
    expect(item?.progress).toBeLessThan(1)
  })

  it('retries session creation with a deduplicated name after a 409', async () => {
    let creates = 0
    const xhr = installFakeXhr()
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config

      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        creates += 1
        if (creates === 1) {
          return errorResponse(409, 'NAME_CONFLICT', '同名文件或文件夹已存在')
        }
        return jsonResponse(
          { sessionId: 's3', mode: 'single', transport: 'worker', url: null },
          201,
        )
      }
      if (url.pathname === '/api/uploads/s3/complete') {
        return jsonResponse({ entry: { id: 'file-3' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles([makeFile('a.txt', 3)], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('done')
    expect(item?.name).toBe('a (1).txt')
    expect(xhr.requests).toHaveLength(1)
    expect(xhr.requests[0]?.url).toBe('/api/dev/uploads/s3/body')

    const createCalls = callsFor(calls, 'POST', '/api/uploads')
    expect(createCalls).toHaveLength(2)
    expect(createCalls[0]?.body).toMatchObject({ name: 'a.txt' })
    expect(createCalls[1]?.body).toMatchObject({ name: 'a (1).txt' })
  })

  it('uploads multipart parts through presigned URLs and keeps their ETags', async () => {
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config

      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          {
            sessionId: 's5',
            mode: 'multipart',
            transport: 'presigned',
            partSize: 4,
            partCount: 2,
          },
          201,
        )
      }
      if (url.pathname === '/api/uploads/s5/part-url') {
        const partNumber = url.searchParams.get('partNumber')
        return jsonResponse({ url: `https://r2.example/part-${partNumber}` })
      }
      if (url.hostname === 'r2.example') {
        const partNumber = url.pathname.replace('/part-', '')
        return new Response(null, {
          status: 200,
          headers: { ETag: `"etag-${partNumber}"` },
        })
      }
      if (url.pathname === '/api/uploads/s5/complete') {
        return jsonResponse({ entry: { id: 'file-5' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles([makeFile('parts.bin', 8)], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('done')
    const direct = calls.filter((call) => call.url.hostname === 'r2.example')
    expect(direct.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([
      'PUT /part-1',
      'PUT /part-2',
    ])

    const complete = callsFor(calls, 'POST', '/api/uploads/s5/complete')
    expect(complete[0]?.body).toEqual({
      parts: [
        { partNumber: 1, etag: 'etag-1' },
        { partNumber: 2, etag: 'etag-2' },
      ],
    })
  })

  it('cancels an in-flight upload and aborts its session', async () => {
    const { calls } = trackCalls(async (url, init) => {
      const config = configHandler(url)
      if (config) return config

      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          {
            sessionId: 's6',
            mode: 'multipart',
            transport: 'worker',
            partSize: 4,
            partCount: 2,
          },
          201,
        )
      }
      if (/^\/api\/dev\/uploads\/s6\/parts\/(\d+)$/.test(url.pathname)) {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }
      if (url.pathname === '/api/uploads/s6/abort') {
        return new Response(null, { status: 204 })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles([makeFile('cancel.bin', 8)], '/')
    // Wait until the session exists, otherwise cancel has nothing to abort.
    await vi.waitFor(() => expect(item?.sessionId).toBe('s6'))

    await store.cancel(item!.id)
    await store.waitForIdle()

    expect(item?.status).toBe('canceled')
    expect(callsFor(calls, 'POST', '/api/uploads/s6/abort')).toHaveLength(1)
  })

  it('retries a single-file PUT after a transient network failure', async () => {
    const xhr = installFakeXhr((request) =>
      request.attempt === 1 ? 'network-error' : { status: 204 },
    )
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config
      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          { sessionId: 's8', mode: 'single', transport: 'worker', url: null },
          201,
        )
      }
      if (url.pathname === '/api/uploads/s8/complete') {
        return jsonResponse({ entry: { id: 'file-8' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles([makeFile('retry.txt', 4)], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('done')
    expect(xhr.requests).toHaveLength(2)
    expect(callsFor(calls, 'POST', '/api/uploads/s8/complete')).toHaveLength(1)
  })

  it('recreates a presigned single session before retrying a failed PUT', async () => {
    const xhr = installFakeXhr((request) =>
      request.attempt === 1 ? { status: 500 } : { status: 204 },
    )
    let creates = 0
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config
      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        creates += 1
        const sessionId = creates === 1 ? 'presigned-1' : 'presigned-2'
        return jsonResponse(
          {
            sessionId,
            mode: 'single',
            transport: 'presigned',
            url: `https://r2.example/${sessionId}`,
          },
          201,
        )
      }
      if (url.pathname === '/api/uploads/presigned-1/abort') {
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/api/uploads/presigned-2/complete') {
        return jsonResponse({ entry: { id: 'file-p2' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles([makeFile('presigned.bin', 4)], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('done')
    expect(item?.sessionId).toBe('presigned-2')
    expect(callsFor(calls, 'POST', '/api/uploads')).toHaveLength(2)
    expect(callsFor(calls, 'POST', '/api/uploads/presigned-1/abort')).toHaveLength(1)
    expect(xhr.requests.map((request) => request.url)).toEqual([
      'https://r2.example/presigned-1',
      'https://r2.example/presigned-2',
    ])
    expect(callsFor(calls, 'POST', '/api/uploads/presigned-2/complete')).toHaveLength(1)
  })

  it('clears the stale presigned session before retrying an errored item', async () => {
    const xhr = installFakeXhr((request) =>
      request.attempt <= 3 ? { status: 500 } : { status: 204 },
    )
    let creates = 0
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config
      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        creates += 1
        const sessionId = `retry-${creates}`
        return jsonResponse(
          {
            sessionId,
            mode: 'single',
            transport: 'presigned',
            url: `https://r2.example/${sessionId}`,
          },
          201,
        )
      }
      if (/^\/api\/uploads\/retry-\d+\/abort$/.test(url.pathname)) {
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/api/uploads/retry-4/complete') {
        return jsonResponse({ entry: { id: 'file-retry-4' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    const [item] = store.addFiles([makeFile('retry-action.bin', 4)], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('error')
    expect(item?.sessionId).toBe('retry-3')

    store.retry(item!.id)
    await store.waitForIdle()

    expect(item?.status).toBe('done')
    expect(item?.sessionId).toBe('retry-4')
    expect(callsFor(calls, 'POST', '/api/uploads')).toHaveLength(4)
    expect(xhr.requests.map((request) => request.url)).toEqual([
      'https://r2.example/retry-1',
      'https://r2.example/retry-2',
      'https://r2.example/retry-3',
      'https://r2.example/retry-4',
    ])
  })

  it('reports single-file upload progress through XHR', async () => {
    const xhr = installFakeXhr((_request, upload) => {
      upload.onprogress?.({ lengthComputable: true, loaded: 3 })
      return { status: 200, headers: { ETag: '"e1"' } }
    })
    const loaded: number[] = []

    const result = await putFileWithXhr('/upload', new Blob(['abc']), {
      onProgress: (bytes) => loaded.push(bytes),
    })

    expect(loaded).toEqual([3])
    expect(result.etag).toBe('"e1"')
    expect(xhr.requests).toHaveLength(1)
  })

  it('aborts a stale presigned single session and starts a fresh one', async () => {
    const file = makeFile('single.bin', 8, 99)
    const fingerprint = fingerprintFor(file)
    installFakeXhr()
    const { calls } = trackCalls((url, init) => {
      const config = configHandler(url)
      if (config) return config
      if (url.pathname === '/api/uploads' && methodOf(init) === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'old',
              name: 'single.bin',
              size: 8,
              kind: 'single',
              partSize: 8,
              partCount: 1,
              fingerprint,
              transport: 'presigned',
              uploadedParts: [],
            },
          ],
        })
      }
      if (url.pathname === '/api/uploads/old/abort') {
        return new Response(null, { status: 204 })
      }
      if (url.pathname === '/api/uploads' && methodOf(init) === 'POST') {
        return jsonResponse(
          { sessionId: 'new', mode: 'single', transport: 'worker', url: null },
          201,
        )
      }
      if (url.pathname === '/api/uploads/new/complete') {
        return jsonResponse({ entry: { id: 'file-new' } })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    await store.resume('/')
    const [item] = store.addFiles([file], '/')
    await store.waitForIdle()

    expect(item?.status).toBe('done')
    expect(item?.sessionId).toBe('new')
    expect(callsFor(calls, 'POST', '/api/uploads/old/abort')).toHaveLength(1)
    expect(callsFor(calls, 'POST', '/api/uploads')).toHaveLength(1)
    expect(callsFor(calls, 'POST', '/api/uploads/old/complete')).toHaveLength(0)
  })

  it('clears the queue and resumable sessions', async () => {
    const { calls } = trackCalls((url, init) => {
      if (url.pathname === '/api/uploads' && methodOf(init) === 'GET') {
        return jsonResponse({
          items: [
            {
              id: 'resume-clear',
              name: 'old.bin',
              size: 4,
              kind: 'multipart',
              partSize: 4,
              partCount: 1,
              fingerprint: 'fp',
              transport: 'worker',
              uploadedParts: [],
            },
          ],
        })
      }
      return errorResponse(404, 'NOT_FOUND', 'missing')
    })

    const store = createStore()
    await store.resume('/')
    const [item] = store.addFiles([makeFile('drop.txt', 2)], '/')
    expect(store.items).toHaveLength(1)
    expect(store.resumable).toHaveLength(1)

    store.clear()
    expect(store.items).toHaveLength(0)
    expect(store.resumable).toHaveLength(0)

    // The deferred start must see the canceled item and exit without uploads.
    await store.waitForIdle()
    expect(
      calls.filter(
        (call) => call.method === 'POST' && call.url.pathname === '/api/uploads',
      ),
    ).toHaveLength(0)
    expect(item?.status).toBe('canceled')
  })
})
