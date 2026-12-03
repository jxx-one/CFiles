import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api, ApiError } from '../api/client'
import { joinFsPath } from '../lib/path'
import {
  partByteLength,
  partCount as countParts,
  slicePart,
  type UploadFileInput,
} from '../lib/chunks'
import { computePartSize, type UploadTransport } from '../../shared/upload'

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export type UploadStatus =
  | 'pending'
  | 'uploading'
  | 'done'
  | 'error'
  | 'canceled'

export interface UploadItem {
  id: string
  file: File
  /** Destination file name (may be de-duplicated after a 409). */
  name: string
  /** Effective destination folder; nested for folder uploads. */
  parentPath: string
  size: number
  status: UploadStatus
  /** 0..1. */
  progress: number
  uploadedBytes: number
  /** Bytes per second over the current attempt. */
  speed: number
  error: string
  sessionId: string | null
  fingerprint: string

  /* Extra bookkeeping used by the upload engine and the panel. */
  /** Drop-root folder the file came from; `parentPath` starts here. */
  rootParentPath: string
  /** Path relative to the drop root, including the dropped folder name. */
  relativePath: string
  /** Directory part of `relativePath`, empty for plain file selections. */
  relativeDir: string
  kind: 'single' | 'multipart' | null
  transport: UploadTransport | null
  partSize: number
  partCount: number
  /** Part numbers already stored for the session. */
  uploadedParts: number[]
  /** Presigned single-file PUT URL, kept for retries. */
  url: string | null
}

/** One resumable session returned by `GET /api/uploads`. */
export interface ActiveUpload {
  id: string
  name: string
  size: number
  kind: 'single' | 'multipart'
  partSize: number
  partCount: number
  fingerprint: string | null
  transport: UploadTransport
  uploadedParts: number[]
}

type CreateUploadResponse =
  | {
      sessionId: string
      mode: 'single'
      transport: UploadTransport
      url: string | null
    }
  | {
      sessionId: string
      mode: 'multipart'
      transport: UploadTransport
      partSize: number
      partCount: number
    }

type ActiveUploadsResponse = {
  items: ActiveUpload[]
}

type UploadConfigResponse = {
  uploadMode?: UploadTransport
  partSizeMiB?: number
}

type AddFilesInput = File | UploadFileInput

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const MAX_PART_RETRIES = 3
const MAX_CREATE_RETRIES = 10
/** Parts transferred at the same time per file. */
export const MAX_CONCURRENT_PARTS = 3

/** Normalizes `/`, relative paths and trailing slashes to one absolute path. */
export function normalizeUploadPath(path: string): string {
  const withLeading = path.startsWith('/') ? path : `/${path}`
  const collapsed = withLeading.replace(/\/+/g, '/')
  if (collapsed === '/') {
    return '/'
  }
  return collapsed.replace(/\/+$/, '')
}

/** Parent folder of an absolute path; the root's parent is the root. */
export function parentOf(path: string): string {
  const normalized = normalizeUploadPath(path)
  const separator = normalized.lastIndexOf('/')
  return separator <= 0 ? '/' : normalized.slice(0, separator)
}

/** Stable identity for resuming: name, size and modification time. */
export function fingerprintFor(
  file: Pick<File, 'name' | 'size' | 'lastModified'>,
): string {
  return `${file.name}:${file.size}:${file.lastModified}`
}

/** Inserts ` (n)` before the final extension, matching the server's rule. */
export function dedupeUploadName(name: string, counter: number): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) {
    return `${name} (${counter})`
  }
  return `${name.slice(0, dot)} (${counter})${name.slice(dot)}`
}

function randomId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  return `upload-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function normalizeInput(input: AddFilesInput): UploadFileInput {
  if (input instanceof File) {
    return { file: input, relativePath: input.name }
  }
  return {
    file: input.file,
    relativePath: input.relativePath || input.file.name,
  }
}

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message || '上传失败，请重试'
  }
  if (error instanceof Error && error.message !== '') {
    return error.message
  }
  return '上传失败，请重试'
}

/** Removes weak/quoted wrappers from an ETag header. */
function normalizeEtag(value: string): string {
  let result = value.trim()
  if (result.startsWith('W/')) {
    result = result.slice(2).trim()
  }
  if (result.length >= 2 && result.startsWith('"') && result.endsWith('"')) {
    result = result.slice(1, -1)
  }
  return result
}

/** Turns a non-2xx direct-fetch response into an `ApiError` with its message. */
async function responseError(response: Response): Promise<ApiError> {
  let code = 'HTTP_ERROR'
  let message = `上传失败（HTTP ${response.status}）`
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; message?: unknown }
    }
    if (typeof body?.error?.code === 'string') {
      code = body.error.code
    }
    if (typeof body?.error?.message === 'string') {
      message = body.error.message
    }
  } catch {
    // Non-JSON error body: keep the generic message.
  }
  return new ApiError(response.status, code, message)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export interface XhrUploadOptions {
  signal?: AbortSignal
  /** Called as the browser reports bytes sent; `loaded` is cumulative. */
  onProgress?: (loaded: number) => void
}

/**
 * PUTs a file body with `XMLHttpRequest` so single-file uploads get real
 * progress events (fetch has no upload progress in browsers). Multipart parts
 * stay on fetch because they are small and do not need progress.
 */
export function putFileWithXhr(
  url: string,
  body: Blob,
  options: XhrUploadOptions = {},
): Promise<{ etag: string | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const signal = options.signal

    function handleAbort(): void {
      xhr.abort()
    }

    const cleanup = (): void => {
      signal?.removeEventListener('abort', handleAbort)
    }

    xhr.open('PUT', url)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        options.onProgress?.(event.loaded)
      }
    }

    xhr.onload = () => {
      cleanup()
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ etag: xhr.getResponseHeader('etag') })
        return
      }

      let code = 'HTTP_ERROR'
      let message = `上传失败（HTTP ${xhr.status}）`
      try {
        const parsed = JSON.parse(xhr.responseText) as {
          error?: { code?: unknown; message?: unknown }
        }
        if (typeof parsed?.error?.code === 'string') {
          code = parsed.error.code
        }
        if (typeof parsed?.error?.message === 'string') {
          message = parsed.error.message
        }
      } catch {
        // Non-JSON error body: keep the generic message.
      }
      reject(new ApiError(xhr.status, code, message))
    }

    xhr.onerror = () => {
      cleanup()
      reject(new ApiError(0, 'NETWORK_ERROR', '网络错误，上传失败'))
    }

    xhr.onabort = () => {
      cleanup()
      reject(new DOMException('Aborted', 'AbortError'))
    }

    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    signal?.addEventListener('abort', handleAbort)
    xhr.send(body)
  })
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

export const useUploadStore = defineStore('uploads', () => {
  const items = ref<UploadItem[]>([])
  const resumable = ref<ActiveUpload[]>([])
  /** Folder the resumable list was fetched for. */
  const resumablePath = ref<string | null>(null)
  /** Last folder used by `addFiles`/`resume`; lets the panel refresh itself. */
  const currentParentPath = ref('/')
  const uploadMode = ref<UploadTransport>('presigned')
  /** Backoff between part retries; tests set this to 0. */
  const retryDelayMs = ref(400)

  const uploadingCount = computed(
    () => items.value.filter((item) => item.status === 'uploading').length,
  )
  const hasItems = computed(() => items.value.length > 0)

  // Non-reactive engine state.
  const controllers = new Map<string, AbortController>()
  const partEtags = new Map<string, Map<number, string>>()
  const attemptStartedAt = new Map<string, number>()
  const ensuredFolders = new Set<string>()
  const pendingTasks = new Set<Promise<void>>()
  let configPromise: Promise<void> | null = null

  /** Reads the public upload config once; failures fall back to defaults. */
  async function loadConfig(): Promise<void> {
    if (configPromise === null) {
      configPromise = api
        .get<UploadConfigResponse>('/api/config')
        .then((config) => {
          if (config?.uploadMode === 'worker' || config?.uploadMode === 'presigned') {
            uploadMode.value = config.uploadMode
          }
        })
        .catch(() => {
          // Site config is optional; the create-session response also carries
          // the transport, which is authoritative.
        })
    }
    await configPromise
  }

  function createItem(input: AddFilesInput, parentPath: string): UploadItem {
    const { file, relativePath } = normalizeInput(input)
    const normalizedRelative = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
    const separator = normalizedRelative.lastIndexOf('/')
    const relativeDir =
      separator === -1 ? '' : normalizedRelative.slice(0, separator)
    const rootParentPath = normalizeUploadPath(parentPath)

    return {
      id: randomId(),
      file,
      name: file.name,
      parentPath: relativeDir
        ? joinFsPath(rootParentPath, relativeDir)
        : rootParentPath,
      size: file.size,
      status: 'pending',
      progress: 0,
      uploadedBytes: 0,
      speed: 0,
      error: '',
      sessionId: null,
      fingerprint: fingerprintFor(file),
      rootParentPath,
      relativePath: normalizedRelative,
      relativeDir,
      kind: null,
      transport: null,
      partSize: 0,
      partCount: 0,
      uploadedParts: [],
      url: null,
    }
  }

  /**
   * Finds an active session that belongs to this exact file, if any.
   *
   * A presigned single-file session cannot be resumed: the session list does
   * not include its PUT URL. Rather than failing every time, abort that stale
   * session and let the caller create a fresh one for the re-selected file.
   */
  async function takeResumable(item: UploadItem): Promise<ActiveUpload | null> {
    if (resumablePath.value !== item.parentPath) {
      return null
    }
    const index = resumable.value.findIndex(
      (session) =>
        session.fingerprint !== null &&
        session.fingerprint === item.fingerprint &&
        session.size === item.size,
    )
    if (index === -1) {
      return null
    }
    const [session] = resumable.value.splice(index, 1)
    if (session === undefined) {
      return null
    }

    if (session.kind === 'single' && session.transport === 'presigned') {
      try {
        await api.post(`/api/uploads/${session.id}/abort`)
      } catch {
        // The fresh upload below is what matters; abandoned sessions expire.
      }
      return null
    }
    return session
  }

  function applyCreatedSession(
    item: UploadItem,
    session: CreateUploadResponse,
  ): void {
    item.sessionId = session.sessionId
    item.kind = session.mode
    item.transport = session.transport ?? uploadMode.value
    item.url = session.mode === 'single' ? session.url : null
    item.partSize =
      session.mode === 'multipart'
        ? session.partSize
        : Math.max(item.size, 1)
    item.partCount =
      session.mode === 'multipart'
        ? session.partCount
        : Math.max(1, countParts(item.size, item.partSize))
    item.uploadedParts = []
    // A brand-new session must not inherit ETags from a previous attempt.
    partEtags.delete(item.id)
  }

  function applyResumableSession(
    item: UploadItem,
    session: ActiveUpload,
  ): void {
    item.sessionId = session.id
    item.kind = session.kind
    item.transport = session.transport ?? uploadMode.value
    item.url = null
    item.partSize = Math.max(session.partSize, 1)
    item.partCount = Math.max(session.partCount, 1)
    item.uploadedParts = [...session.uploadedParts].sort((a, b) => a - b)

    // Single sessions move the whole file as one body; uploaded part numbers
    // are not tracked for them, so always start from zero.
    if (session.kind === 'single') {
      item.uploadedParts = []
    }

    item.uploadedBytes = item.uploadedParts.reduce(
      (total, partNumber) =>
        total + partByteLength(item.size, item.partSize, partNumber),
      0,
    )
    item.progress = item.size === 0 ? 0 : item.uploadedBytes / item.size
  }

  async function ensureParentFolders(item: UploadItem): Promise<void> {
    if (item.relativeDir === '') {
      return
    }

    let current = item.rootParentPath
    for (const segment of item.relativeDir.split('/').filter(Boolean)) {
      current = joinFsPath(current, segment)
      if (ensuredFolders.has(current)) {
        continue
      }
      try {
        await api.post('/api/folder', {
          parentPath: parentOf(current),
          name: segment,
        })
      } catch (error) {
        // Another file in the same drop may have created it first.
        if (!(error instanceof ApiError && error.status === 409)) {
          throw error
        }
      }
      ensuredFolders.add(current)
    }
    item.parentPath = current
  }

  /**
   * Creates the session, retrying a name conflict with `名称 (1).ext`.
   *
   * The server normally de-duplicates names on its own; this guards the
   * narrower race where a conflict survives to session creation.
   */
  async function createSession(item: UploadItem): Promise<CreateUploadResponse> {
    const originalName = item.name
    for (let attempt = 0; attempt <= MAX_CREATE_RETRIES; attempt += 1) {
      const name = attempt === 0 ? originalName : dedupeUploadName(originalName, attempt)
      try {
        const session = await api.post<CreateUploadResponse>('/api/uploads', {
          parentPath: item.parentPath,
          name,
          size: item.size,
          contentType: item.file.type || undefined,
          fingerprint: item.fingerprint,
        })
        item.name = name
        return session
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          continue
        }
        throw error
      }
    }
    throw new ApiError(409, 'NAME_CONFLICT', '同名文件或文件夹已存在')
  }

  /** Signal of the current attempt; missing means it was cleared or replaced. */
  function requireSignal(item: UploadItem): AbortSignal {
    const controller = controllers.get(item.id)
    if (controller === undefined || controller.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    return controller.signal
  }

  async function uploadSingle(item: UploadItem): Promise<void> {
    const sessionId = item.sessionId
    if (sessionId === null) {
      throw new Error('上传会话不存在')
    }
    const signal = requireSignal(item)
    const workerUrl = `/api/dev/uploads/${sessionId}/body`
    const url = item.transport === 'worker' ? workerUrl : item.url
    if (url === null) {
      throw new Error('服务器未返回上传地址')
    }

    // A retry starts the single body from scratch, so reset its progress.
    item.uploadedBytes = 0
    item.progress = 0
    updateProgress(item)

    await putFileWithXhr(url, item.file, {
      signal,
      onProgress: (loaded) => {
        item.uploadedBytes = Math.min(loaded, item.size)
        updateProgress(item)
      },
    })

    item.uploadedBytes = item.size
    item.progress = 1
    updateProgress(item)
  }

  /**
   * Presigned single-file PUT URLs expire after 15 minutes. Retrying the same
   * URL is pointless once an attempt failed, so the next attempt must abort the
   * stale session and obtain a fresh session + signed URL.
   */
  function needsFreshPresignedSession(item: UploadItem): boolean {
    return item.kind === 'single' && item.transport === 'presigned'
  }

  /** Best-effort abort of the old session, then create a new signed session. */
  async function refreshPresignedSingleSession(item: UploadItem): Promise<void> {
    const staleSessionId = item.sessionId
    item.sessionId = null
    item.url = null
    if (staleSessionId !== null) {
      try {
        await api.post(`/api/uploads/${staleSessionId}/abort`)
      } catch {
        // Abandoned sessions expire after 24 hours; the fresh URL is what matters.
      }
    }
    applyCreatedSession(item, await createSession(item))
  }

  /** Single files retry as a whole, mirroring the per-part retry policy. */
  async function uploadSingleWithRetry(item: UploadItem): Promise<void> {
    let lastError: unknown
    for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt += 1) {
      // Re-check after each backoff: `clear()` may have removed the attempt.
      const signal = requireSignal(item)
      try {
        await uploadSingle(item)
        return
      } catch (error) {
        lastError = error
        if (signal.aborted || attempt === MAX_PART_RETRIES) {
          throw error
        }
        if (retryDelayMs.value > 0) {
          await sleep(retryDelayMs.value * attempt)
        }
        if (needsFreshPresignedSession(item)) {
          // Bail out if the item was canceled during the backoff.
          requireSignal(item)
          await refreshPresignedSingleSession(item)
        }
      }
    }
    throw lastError
  }

  async function uploadPart(item: UploadItem, partNumber: number): Promise<string> {
    const sessionId = item.sessionId
    if (sessionId === null) {
      throw new Error('上传会话不存在')
    }
    const signal = requireSignal(item)
    const blob = slicePart(item.file, item.partSize, partNumber)

    if (item.transport === 'worker') {
      const response = await fetch(
        `/api/dev/uploads/${sessionId}/parts/${partNumber}`,
        {
          method: 'PUT',
          body: blob,
          credentials: 'same-origin',
          signal,
        },
      )
      if (!response.ok) {
        throw await responseError(response)
      }
      const body = (await response.json()) as { etag?: unknown }
      if (typeof body.etag !== 'string' || body.etag === '') {
        throw new Error('服务器未返回分片 ETag')
      }
      return normalizeEtag(body.etag)
    }

    const { url } = await api.get<{ url: string }>(
      `/api/uploads/${sessionId}/part-url?partNumber=${partNumber}`,
    )
    const response = await fetch(url, {
      method: 'PUT',
      body: blob,
      signal,
    })
    if (!response.ok) {
      throw await responseError(response)
    }
    const etag = response.headers.get('etag')
    if (etag === null || etag === '') {
      throw new Error('服务器未返回分片 ETag')
    }
    return normalizeEtag(etag)
  }

  async function uploadPartWithRetry(
    item: UploadItem,
    partNumber: number,
  ): Promise<string> {
    let lastError: unknown
    for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt += 1) {
      // Re-check after each backoff: `clear()` may have removed the attempt.
      const signal = requireSignal(item)
      try {
        return await uploadPart(item, partNumber)
      } catch (error) {
        lastError = error
        if (signal.aborted || attempt === MAX_PART_RETRIES) {
          throw error
        }
        if (retryDelayMs.value > 0) {
          await sleep(retryDelayMs.value * attempt)
        }
      }
    }
    throw lastError
  }

  /** Runs `task` over `partNumbers` with at most `limit` in flight. */
  async function runLimited<T>(
    partNumbers: number[],
    limit: number,
    task: (partNumber: number) => Promise<T>,
  ): Promise<void> {
    let next = 0
    const workers = Array.from(
      { length: Math.min(limit, partNumbers.length) },
      async () => {
        for (;;) {
          const index = next
          next += 1
          const partNumber = partNumbers[index]
          if (partNumber === undefined) {
            return
          }
          await task(partNumber)
        }
      },
    )
    await Promise.all(workers)
  }

  function updateProgress(item: UploadItem): void {
    item.uploadedBytes = Math.min(item.size, item.uploadedBytes)
    item.progress = item.size === 0 ? 0 : item.uploadedBytes / item.size
    const startedAt = attemptStartedAt.get(item.id)
    if (startedAt !== undefined) {
      const elapsedSeconds = Math.max((Date.now() - startedAt) / 1000, 0.001)
      item.speed = item.uploadedBytes / elapsedSeconds
    }
  }

  async function uploadMultipart(item: UploadItem): Promise<void> {
    // Keep ETags collected by an earlier attempt: server completion ignores
    // them, but they make the request body complete after a retry.
    const etags = partEtags.get(item.id) ?? new Map<number, string>()
    partEtags.set(item.id, etags)

    const alreadyDone = new Set(item.uploadedParts)
    const missing: number[] = []
    for (let partNumber = 1; partNumber <= item.partCount; partNumber += 1) {
      if (!alreadyDone.has(partNumber)) {
        missing.push(partNumber)
      }
    }

    await runLimited(missing, MAX_CONCURRENT_PARTS, async (partNumber) => {
      const etag = await uploadPartWithRetry(item, partNumber)
      etags.set(partNumber, etag)
      if (!item.uploadedParts.includes(partNumber)) {
        item.uploadedParts.push(partNumber)
        item.uploadedParts.sort((left, right) => left - right)
        item.uploadedBytes += partByteLength(
          item.size,
          item.partSize,
          partNumber,
        )
        updateProgress(item)
      }
    })
  }

  async function complete(item: UploadItem): Promise<void> {
    const sessionId = item.sessionId
    if (sessionId === null) {
      throw new Error('上传会话不存在')
    }
    if (item.kind === 'multipart') {
      const etags = partEtags.get(item.id) ?? new Map<number, string>()
      const parts = [...etags.entries()]
        .sort(([left], [right]) => left - right)
        .map(([partNumber, etag]) => ({ partNumber, etag }))
      await api.post(`/api/uploads/${sessionId}/complete`, { parts })
    } else {
      // Single sessions send no body: the Worker verifies the stored object.
      await api.post(`/api/uploads/${sessionId}/complete`)
    }
  }

  /** True while no newer attempt (a retry) has replaced this controller. */
  function isCurrentRun(item: UploadItem, controller: AbortController): boolean {
    return controllers.get(item.id) === controller
  }

  /** Best-effort abort of a session whose upload was canceled too early. */
  async function abortSessionQuietly(item: UploadItem): Promise<void> {
    const sessionId = item.sessionId
    item.sessionId = null
    if (sessionId === null) {
      return
    }
    try {
      await api.post(`/api/uploads/${sessionId}/abort`)
    } catch {
      // The server expires abandoned sessions after 24 hours anyway.
    }
  }

  /** Drives one queue item from its current state to done/error/canceled. */
  async function runItem(item: UploadItem): Promise<void> {
    if (item.status === 'canceled' || item.status === 'done') {
      return
    }
    item.status = 'uploading'
    item.error = ''
    item.speed = 0
    attemptStartedAt.set(item.id, Date.now())

    const controller = new AbortController()
    controllers.set(item.id, controller)

    try {
      await loadConfig()
      await ensureParentFolders(item)

      if (item.sessionId === null) {
        const reusable = await takeResumable(item)
        if (reusable !== null) {
          applyResumableSession(item, reusable)
        } else {
          applyCreatedSession(item, await createSession(item))
        }
      }

      // A cancel can arrive while the session is being created. Nothing has
      // moved yet, so release that fresh server session and stop.
      if (!isCurrentRun(item, controller)) {
        return
      }
      if (controller.signal.aborted) {
        await abortSessionQuietly(item)
        return
      }

      if (item.kind === 'single') {
        await uploadSingleWithRetry(item)
      } else {
        await uploadMultipart(item)
      }

      // Cancellation aborts the controller; a newer retry replaces it. Check
      // both instead of the status property, which TypeScript rightly narrows
      // to `uploading` and cannot see being changed by another task.
      if (!isCurrentRun(item, controller) || controller.signal.aborted) {
        return
      }

      await complete(item)
      if (!isCurrentRun(item, controller) || controller.signal.aborted) {
        return
      }
      item.status = 'done'
      item.progress = 1
      item.uploadedBytes = item.size
      updateProgress(item)
      partEtags.delete(item.id)
      resumable.value = resumable.value.filter(
        (session) => session.id !== item.sessionId,
      )
    } catch (error) {
      // A retry may have started a new attempt; never clobber its state.
      if (!isCurrentRun(item, controller)) {
        return
      }
      if (controller.signal.aborted) {
        item.status = 'canceled'
        item.speed = 0
        return
      }
      item.status = 'error'
      item.error = messageFor(error)
      item.speed = 0
    } finally {
      if (isCurrentRun(item, controller)) {
        controllers.delete(item.id)
      }
    }
  }

  function start(item: UploadItem): void {
    let task: Promise<void>
    task = runItem(item).finally(() => {
      pendingTasks.delete(task)
    })
    pendingTasks.add(task)
  }

  /**
   * Adds files (or folder-walk results) to the queue and starts them.
   *
   * Starting is deferred to a microtask so callers can observe the initial
   * `pending` state and batch several additions into one UI update.
   */
  function addFiles(
    files: AddFilesInput[] | FileList,
    parentPath: string,
  ): UploadItem[] {
    const inputs = Array.from(files as ArrayLike<AddFilesInput>)
    const normalizedParent = normalizeUploadPath(parentPath)
    currentParentPath.value = normalizedParent

    const created = inputs.map((input) => createItem(input, normalizedParent))
    items.value.push(...created)
    // Read the items back through the reactive array so every later mutation
    // (status, progress) notifies the panel and watchers. The raw objects
    // pushed above would bypass reactivity.
    const stored = items.value.slice(-created.length)

    void Promise.resolve().then(() => {
      for (const item of stored) {
        start(item)
      }
    })

    return stored
  }

  /** Loads resumable sessions for one folder into the “继续上传” section. */
  async function resume(parentPath: string): Promise<ActiveUpload[]> {
    const normalized = normalizeUploadPath(parentPath)
    currentParentPath.value = normalized
    const response = await api.get<ActiveUploadsResponse>(
      `/api/uploads?parentPath=${encodeURIComponent(normalized)}`,
    )
    resumable.value = response.items ?? []
    resumablePath.value = normalized
    return resumable.value
  }

  /** Cancels a queued/in-flight upload and frees its server session. */
  async function cancel(id: string): Promise<void> {
    const item = items.value.find((entry) => entry.id === id)
    if (item === undefined || item.status === 'done') {
      return
    }
    item.status = 'canceled'
    item.speed = 0
    item.error = ''
    controllers.get(id)?.abort()

    const sessionId = item.sessionId
    item.sessionId = null
    partEtags.delete(id)
    if (sessionId !== null) {
      try {
        await api.post(`/api/uploads/${sessionId}/abort`)
      } catch {
        // Aborting is best effort; the item is already canceled locally.
      }
    }
  }

  /** Retries an errored (or canceled) item, reusing its session when possible. */
  function retry(id: string): void {
    const item = items.value.find((entry) => entry.id === id)
    if (item === undefined || (item.status !== 'error' && item.status !== 'canceled')) {
      return
    }

    // A failed presigned single upload carries an expired URL; force a fresh
    // session just like the in-flight retry path does.
    if (needsFreshPresignedSession(item)) {
      const staleSessionId = item.sessionId
      item.sessionId = null
      item.url = null
      if (staleSessionId !== null) {
        void api.post(`/api/uploads/${staleSessionId}/abort`).catch(() => {
          // Aborting is best effort; the abandoned session expires on its own.
        })
      }
    }

    item.status = 'pending'
    item.error = ''
    item.speed = 0
    start(item)
  }

  /** Aborts one resumable server session and removes it from the list. */
  async function abortResumable(id: string): Promise<void> {
    await api.post(`/api/uploads/${id}/abort`)
    resumable.value = resumable.value.filter((session) => session.id !== id)
  }

  /**
   * Drops every queued item and resumable row and releases their File
   * references. Used on logout; in-flight requests are aborted best-effort.
   */
  function clear(): void {
    for (const controller of controllers.values()) {
      controller.abort()
    }
    controllers.clear()
    partEtags.clear()
    attemptStartedAt.clear()
    // Mark items first so a deferred start scheduled before the clear exits.
    for (const item of items.value) {
      item.status = 'canceled'
    }
    items.value.splice(0, items.value.length)
    resumable.value = []
    resumablePath.value = null
  }

  /** Resolves once every upload task started so far has settled. */
  async function waitForIdle(): Promise<void> {
    // Let the deferred start microtask enqueue its tasks first.
    await Promise.resolve()
    while (pendingTasks.size > 0) {
      await Promise.allSettled([...pendingTasks])
    }
  }

  return {
    items,
    resumable,
    resumablePath,
    currentParentPath,
    uploadMode,
    retryDelayMs,
    uploadingCount,
    hasItems,
    loadConfig,
    addFiles,
    resume,
    cancel,
    retry,
    abortResumable,
    clear,
    waitForIdle,
  }
})

/** Part size the UI can show before a session exists. */
export function previewPartSize(size: number): number {
  return computePartSize(size)
}
