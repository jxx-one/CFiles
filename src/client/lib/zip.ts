import { Zip, ZipPassThrough } from 'fflate'
import type { FileEntry, ListResponse } from '../../shared/types'
import { api } from '../api/client'
import { encodeEntryPath } from './path'
import { formatBytes } from './format'
import { useSettingsStore } from '../stores/settings'

/**
 * Browser-side folder download.
 *
 * Files are fetched one by one from their natural paths and streamed into a
 * `fflate` zip. When the File System Access API is available the archive is
 * written straight to the user's chosen file; otherwise the bytes are buffered
 * in memory and capped by the `zipMemoryLimitMiB` site setting.
 */

type SaveFilePickerOptions = {
  suggestedName?: string
  types?: Array<{ description: string; accept: Record<string, string[]> }>
}

type WritableLike = {
  write: (data: Uint8Array) => Promise<void>
  close: () => Promise<void>
  abort: (reason?: unknown) => Promise<void>
}

type FileHandleLike = {
  createWritable: () => Promise<WritableLike>
}

type WindowWithSavePicker = Window & {
  showSaveFilePicker?: (
    options?: SaveFilePickerOptions,
  ) => Promise<FileHandleLike>
}

/** A save destination opened before any slow work starts. */
export interface ZipTarget {
  fileHandle: FileHandleLike
  writable: WritableLike
}

/** Normalizes the selected folder path to an absolute path without a trailing slash. */
function normalizeRoot(path: string): string {
  const withSlashes = path.replace(/\\/g, '/').replace(/\/+$/, '')
  if (withSlashes === '') {
    return '/'
  }
  return withSlashes.startsWith('/') ? withSlashes : `/${withSlashes}`
}

/** Recursion guard for `collectFolderEntries`. */
export const ZIP_MAX_DEPTH = 32
/** Entry-count guard for `collectFolderEntries`. */
export const ZIP_MAX_ENTRIES = 5000
const ZIP_LIST_PAGE_SIZE = 500

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('下载已取消', 'AbortError')
  }
}

/**
 * Walks a folder tree through `GET /api/list`, following server pagination,
 * and returns a flat list of every entry below `path`.
 *
 * The selected folder itself is not included; callers pass the result to
 * `downloadFolderZip(path, entries)`, which rebuilds relative paths (and adds
 * implicit parent directories) when writing the archive.
 */
export async function collectFolderEntries(
  path: string,
  signal?: AbortSignal,
): Promise<FileEntry[]> {
  const root = normalizeRoot(path)
  const collected: FileEntry[] = []
  const visited = new Set<string>()

  async function walk(directory: string, depth: number): Promise<void> {
    throwIfAborted(signal)
    if (depth > ZIP_MAX_DEPTH) {
      throw new Error(
        `文件夹层级超过 ${ZIP_MAX_DEPTH} 层，无法打包下载，请分批下载。`,
      )
    }
    if (visited.has(directory)) {
      return
    }
    visited.add(directory)

    const folders: string[] = []
    let page = 1
    let fetched = 0

    for (;;) {
      throwIfAborted(signal)
      const params = new URLSearchParams({
        path: directory,
        page: String(page),
        pageSize: String(ZIP_LIST_PAGE_SIZE),
      })
      const response = await api.get<ListResponse>(
        `/api/list?${params.toString()}`,
      )

      for (const entry of response.items) {
        collected.push(entry)
        if (collected.length > ZIP_MAX_ENTRIES) {
          throw new Error(
            `文件夹条目超过 ${ZIP_MAX_ENTRIES} 个，请分批下载。`,
          )
        }
        if (entry.kind === 'folder') {
          folders.push(entry.path)
        }
      }

      fetched += response.items.length
      if (response.items.length === 0 || fetched >= response.total) {
        break
      }
      page = response.page > 0 ? response.page + 1 : page + 1
    }

    for (const folder of folders) {
      await walk(folder, depth + 1)
    }
  }

  await walk(root, 0)
  return collected
}

/** Path of an entry relative to the selected folder, using forward slashes. */
function relativeName(entry: FileEntry, root: string): string {
  const path = entry.path.replace(/\\/g, '/')
  if (root === '/') {
    return path.replace(/^\/+/, '')
  }
  const prefix = `${root}/`
  if (path === root) {
    return ''
  }
  return path.startsWith(prefix)
    ? path.slice(prefix.length)
    : path.replace(/^\/+/, '')
}

/** Adds every intermediate directory of `name` (which may be a file path). */
function addParentDirectories(name: string, dirs: Set<string>): void {
  const segments = name.split('/').filter((segment) => segment !== '')
  for (let index = 1; index < segments.length; index += 1) {
    dirs.add(`${segments.slice(0, index).join('/')}/`)
  }
}

/** The zip file name suggested to the user and used for the Blob download. */
function archiveName(root: string): string {
  if (root === '/') {
    return '全部文件.zip'
  }
  const base = root.split('/').filter((segment) => segment !== '').at(-1)
  return `${base ?? '云窝窝'}.zip`
}

function memoryLimitError(bytes: number, limitMiB: number): Error {
  return new Error(
    `文件夹太大（约 ${formatBytes(bytes)}），超过浏览器内存上限 ${limitMiB} MiB。` +
      '请使用支持“另存为”的浏览器，或分批下载。',
  )
}

/** Starts a normal anchor download for the finished zip bytes. */
function triggerBlobDownload(blob: Blob, name: string): void {
  if (typeof URL.createObjectURL !== 'function') {
    return
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    if (typeof URL.revokeObjectURL === 'function') {
      // 延迟释放，确保浏览器已经开始读取 Blob。
      setTimeout(() => URL.revokeObjectURL(url), 0)
    }
  }
}

/**
 * Opens the native save picker right away and returns the writable target, or
 * `null` when the browser has no File System Access API.
 *
 * Call this synchronously from the click handler, before listing or fetching
 * the folder: large trees can take a while and browsers only allow the picker
 * during transient user activation.
 */
export async function prepareZipTarget(
  path: string,
): Promise<ZipTarget | null> {
  const pickerWindow = window as WindowWithSavePicker
  if (typeof pickerWindow.showSaveFilePicker !== 'function') {
    return null
  }

  const fileHandle = await pickerWindow.showSaveFilePicker({
    suggestedName: archiveName(normalizeRoot(path)),
    types: [
      {
        description: 'ZIP 压缩包',
        accept: { 'application/zip': ['.zip'] },
      },
    ],
  })

  return {
    fileHandle,
    writable: await fileHandle.createWritable(),
  }
}

/**
 * One planned archive entry: the source entry plus its name inside the zip
 * (folder names are stored without the trailing slash).
 */
interface ZipPlanItem {
  entry: FileEntry
  name: string
}

/** True when `child` is `parent` itself or a descendant of it. */
function pathIsAtOrUnder(child: string, parent: string): boolean {
  const normalizedChild = normalizeRoot(child)
  const normalizedParent = normalizeRoot(parent)
  if (normalizedChild === normalizedParent) {
    return true
  }
  if (normalizedParent === '/') {
    return true
  }
  return normalizedChild.startsWith(`${normalizedParent}/`)
}

/** Last segment of a path, i.e. the entry's own name. */
function baseName(path: string): string {
  const segments = normalizeRoot(path).split('/').filter((segment) => segment !== '')
  return segments.at(-1) ?? '云窝窝'
}

/**
 * Drops selections that are already covered by another selection: a folder and
 * one of its children must not both become archive roots.
 */
function outermostRoots(entries: FileEntry[]): FileEntry[] {
  const seen = new Set<string>()
  const unique: FileEntry[] = []
  for (const entry of entries) {
    const path = normalizeRoot(entry.path)
    if (!seen.has(path)) {
      seen.add(path)
      unique.push({ ...entry, path })
    }
  }
  return unique.filter(
    (candidate) =>
      !unique.some(
        (other) => other.path !== candidate.path && pathIsAtOrUnder(candidate.path, other.path),
      ),
  )
}

/**
 * Collects everything the caller selected: files are taken as-is, folders are
 * walked recursively. The folder itself is included so that an empty folder
 * still produces a directory entry in the archive.
 */
export async function collectSelectionEntries(
  entries: FileEntry[],
  signal?: AbortSignal,
): Promise<FileEntry[]> {
  const roots = outermostRoots(entries)
  const collected: FileEntry[] = []
  for (const root of roots) {
    collected.push(root)
    if (root.kind !== 'folder') {
      continue
    }
    const children = await collectFolderEntries(root.path, signal)
    collected.push(...children)
    if (collected.length > ZIP_MAX_ENTRIES) {
      throw new Error(`选中内容超过 ${ZIP_MAX_ENTRIES} 个条目，请分批下载。`)
    }
  }
  return collected
}

/** Archive-internal name of `entry` for a multi-root selection. */
function selectionName(entry: FileEntry, roots: FileEntry[]): string | null {
  const path = normalizeRoot(entry.path)
  const root = roots.find(
    (candidate) => candidate.path !== '/' && pathIsAtOrUnder(path, candidate.path),
  )
  if (root === undefined) {
    // 选中的根是 `/`（理论上前端不会这么发），退化成相对根目录的路径。
    return path.replace(/^\/+/, '')
  }
  return `${root.name}${path.slice(root.path.length)}`
}

/** Suggested file name of a multi-selection archive. */
export function selectionArchiveName(entries: FileEntry[]): string {
  const roots = outermostRoots(entries)
  if (roots.length === 1) {
    return `${roots[0]?.name ?? '云窝窝'}.zip`
  }
  return `批量下载-${roots.length}项.zip`
}

/**
 * Opens the save picker for a multi-selection download.
 *
 * Like `prepareZipTarget`, call this synchronously from the click handler so
 * the browser still sees the user gesture.
 */
export async function prepareSelectionZipTarget(
  entries: FileEntry[],
): Promise<ZipTarget | null> {
  const pickerWindow = window as WindowWithSavePicker
  if (typeof pickerWindow.showSaveFilePicker !== 'function') {
    return null
  }

  const fileHandle = await pickerWindow.showSaveFilePicker({
    suggestedName: selectionArchiveName(entries),
    types: [
      {
        description: 'ZIP 压缩包',
        accept: { 'application/zip': ['.zip'] },
      },
    ],
  })

  return {
    fileHandle,
    writable: await fileHandle.createWritable(),
  }
}

/**
 * Downloads several selected entries as one zip.
 *
 * @param roots The entries the user selected (files and/or folders).
 * @param entries The full flat list from `collectSelectionEntries`.
 */
export async function downloadSelectionZip(
  roots: FileEntry[],
  entries: FileEntry[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  target?: ZipTarget | null,
): Promise<Uint8Array | void> {
  const outermost = outermostRoots(roots)
  const items: ZipPlanItem[] = []
  for (const entry of entries) {
    const name = selectionName(entry, outermost)
    if (name === null || name === '') {
      continue
    }
    items.push({ entry, name })
  }

  const resolvedTarget =
    target === undefined ? await prepareSelectionZipTarget(outermost) : target
  return runZip(
    items,
    selectionArchiveName(outermost),
    onProgress,
    signal,
    resolvedTarget,
  )
}

/**
 * Downloads `path` as a zip.
 *
 * @param path The selected folder's absolute path.
 * @param entries Entries to archive (usually the folder's children).
 * @param onProgress Reports downloaded bytes and the total number of bytes.
 * @param signal Optional cancellation signal.
 * @param target A writable pre-opened by `prepareZipTarget`. Pass `null` when
 *   the browser has no save picker, or omit it to let this function open the
 *   picker itself (legacy callers).
 * @returns The zip bytes in Blob mode; `undefined` when written to disk.
 */
export async function downloadFolderZip(
  path: string,
  entries: FileEntry[],
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  target?: ZipTarget | null,
): Promise<Uint8Array | void> {
  const root = normalizeRoot(path)
  const items: ZipPlanItem[] = []
  for (const entry of entries) {
    const name = relativeName(entry, root)
    if (name === '') {
      continue
    }
    items.push({ entry, name })
  }

  const resolvedTarget =
    target === undefined ? await prepareZipTarget(root) : target
  return runZip(items, archiveName(root), onProgress, signal, resolvedTarget)
}

/**
 * Writes one archive from a ready-made plan.
 *
 * Only files are fetched; folders become explicit directory entries so empty
 * folders survive. Progress is reported in bytes.
 */
async function runZip(
  items: ZipPlanItem[],
  name: string,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
  target?: ZipTarget | null,
): Promise<Uint8Array | void> {
  const settings = useSettingsStore()
  const limitMiB = Math.max(1, Number(settings.settings.zipMemoryLimitMiB) || 1)
  const limitBytes = limitMiB * 1024 * 1024

  const files = items.filter((item) => item.entry.kind === 'file')
  const totalBytes = files.reduce(
    (sum, item) => sum + Math.max(0, item.entry.size),
    0,
  )

  const resolvedTarget = target ?? null

  // 没有“另存为”能力时先按总大小拦截，避免下载完才失败、白白消耗流量。
  if (resolvedTarget === null && totalBytes > limitBytes) {
    throw memoryLimitError(totalBytes, limitMiB)
  }

  const writable = resolvedTarget?.writable ?? null
  const bufferedChunks: Uint8Array[] = []
  let bufferedBytes = 0
  let overLimit = false
  let writeError: unknown = null
  let resolveFinished: () => void = () => {}
  let rejectFinished: (error: unknown) => void = () => {}
  let writeChain: Promise<void> = Promise.resolve()

  const finished = new Promise<void>((resolve, reject) => {
    resolveFinished = resolve
    rejectFinished = reject
  })

  const zip = new Zip((error, chunk, final) => {
    if (error) {
      rejectFinished(error)
      return
    }

    if (writable !== null) {
      const target = writable
      writeChain = writeChain
        .then(() => {
          if (writeError === null) {
            return target.write(chunk)
          }
          return undefined
        })
        .catch((error: unknown) => {
          // 写盘失败时先记下来，由下载主流程统一抛错并中断。
          writeError = error
        })
    } else {
      bufferedBytes += chunk.length
      if (bufferedBytes > limitBytes) {
        overLimit = true
      } else {
        bufferedChunks.push(chunk)
      }
    }

    if (final) {
      resolveFinished()
    }
  })

  let doneBytes = 0

  function checkCancelled(): void {
    if (signal?.aborted) {
      throw new DOMException('下载已取消', 'AbortError')
    }
  }

  function report(downloaded: number): void {
    doneBytes += downloaded
    onProgress?.(Math.min(doneBytes, totalBytes), totalBytes)
  }

  function checkOverflow(): void {
    if (writeError !== null) {
      throw writeError
    }
    if (overLimit) {
      throw memoryLimitError(totalBytes, limitMiB)
    }
  }

  function addDirectory(name: string): void {
    const entry = new ZipPassThrough(name)
    zip.add(entry)
    entry.push(new Uint8Array(0), true)
    checkOverflow()
  }

  async function addFile(entry: FileEntry, name: string): Promise<void> {
    checkCancelled()
    const response = await fetch(encodeEntryPath(entry.path), {
      credentials: 'same-origin',
      signal,
    })
    if (!response.ok) {
      throw new Error(
        `下载「${entry.name}」失败（HTTP ${response.status}）`,
      )
    }

    const stream = new ZipPassThrough(name)
    zip.add(stream)

    const body = response.body
    if (body === null || body === undefined) {
      const buffer = new Uint8Array(await response.arrayBuffer())
      stream.push(buffer, true)
      report(buffer.length)
    } else {
      const reader = body.getReader()
      for (;;) {
        checkCancelled()
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        if (value === undefined || value.length === 0) {
          continue
        }
        stream.push(value)
        report(value.length)
        checkOverflow()
      }
      stream.push(new Uint8Array(0), true)
    }

    checkOverflow()
    // 每完成一个文件再汇报一次，便于界面显示整体进度。
    onProgress?.(Math.min(doneBytes, totalBytes), totalBytes)
  }

  try {
    onProgress?.(0, totalBytes)

    checkCancelled()
    const directories = new Set<string>()
    for (const item of items) {
      addParentDirectories(item.name, directories)
      if (item.entry.kind === 'folder') {
        directories.add(`${item.name}/`)
      }
    }
    for (const directory of [...directories].sort()) {
      addDirectory(directory)
    }

    for (const { entry, name: fileName } of files) {
      await addFile(entry, fileName)
    }

    zip.end()
    await finished

    if (writable !== null) {
      await writeChain
      if (writeError !== null) {
        throw writeError
      }
      await writable.close()
      return
    }

    const zipped = new Uint8Array(
      bufferedChunks.reduce((sum, chunk) => sum + chunk.length, 0),
    )
    let offset = 0
    for (const chunk of bufferedChunks) {
      zipped.set(chunk, offset)
      offset += chunk.length
    }

    triggerBlobDownload(
      new Blob([zipped], { type: 'application/zip' }),
      name,
    )
    return zipped
  } catch (error) {
    if (writable !== null) {
      try {
        await writable.abort(error)
      } catch {
        // 中断失败时保留原始错误。
      }
    }
    throw error
  }
}
