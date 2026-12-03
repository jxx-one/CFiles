import { useUploadStore, type UploadItem } from '../stores/uploads'
import {
  walkDirectory,
  type FsDirectoryEntryLike,
  type FsEntryLike,
  type FsFileEntryLike,
  type UploadFileInput,
} from '../lib/chunks'

/**
 * Bridges browser drag/drop and file-input selections to the upload store.
 *
 * Folders are walked with `webkitGetAsEntry`/`createReader` so every nested
 * file reaches the queue with its relative path intact; the store then creates
 * the destination folders and resumes by fingerprint when possible.
 */

type ItemWithEntry = DataTransferItem & {
  webkitGetAsEntry?: () => FsEntryLike | null
}

/** Wraps a plain file list as queue input. */
export function filesFromFileList(files: FileList | File[]): UploadFileInput[] {
  return Array.from(files).map((file) => ({
    file,
    // `webkitdirectory` selections carry their folder path here; plain file
    // selections leave it empty and fall back to the bare name.
    relativePath: file.webkitRelativePath || file.name,
  }))
}

/**
 * Drops duplicates produced by entry walking plus `getAsFile`/`files`.
 *
 * The relative path is part of the key: two files with identical metadata in
 * different dropped folders are distinct uploads and must both survive.
 */
function dedupeUploadFiles(files: UploadFileInput[]): UploadFileInput[] {
  const seen = new Set<string>()
  const result: UploadFileInput[] = []
  for (const entry of files) {
    const key = `${entry.relativePath}:${entry.file.name}:${entry.file.size}:${entry.file.lastModified}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(entry)
  }
  return result
}

/**
 * Expands a drop into files and relative paths.
 *
 * Browsers invalidate `dataTransfer.items` as soon as the first asynchronous
 * step runs, so every synchronous API (`webkitGetAsEntry`, `getAsFile`,
 * `files`) is sampled up front. Only then are directory entries walked. Results
 * from entries, plain items and the fallback file list are merged and deduped.
 */
export async function filesFromDataTransfer(
  dataTransfer: DataTransfer,
): Promise<UploadFileInput[]> {
  const items = Array.from(dataTransfer.items ?? [])
  // Snapshot synchronously: do not await before these calls.
  const entries = items.map(
    (item) => (item as ItemWithEntry).webkitGetAsEntry?.() ?? null,
  )
  const itemFiles = items
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
  const listFiles = Array.from(dataTransfer.files ?? [])

  const results: UploadFileInput[] = []

  for (const entry of entries) {
    if (entry === null) {
      continue
    }
    // The DOM's `FileSystemEntry` base type does not expose `file` or
    // `createReader`; use its runtime discriminator to pick the concrete
    // structural shape our framework-free walker expects.
    const walkable = entry.isDirectory
      ? (entry as unknown as FsDirectoryEntryLike)
      : (entry as unknown as FsFileEntryLike)
    for await (const file of walkDirectory(walkable)) {
      results.push(file)
    }
  }

  // Chromium also lists files nested inside a dropped folder in
  // `dataTransfer.files`, using bare names. Merging those after an entry walk
  // would enqueue every folder file twice, so this list is only the fallback
  // for drops where neither entries nor item files produced anything.
  if (results.length === 0 && itemFiles.length === 0) {
    for (const file of listFiles) {
      results.push({ file, relativePath: file.name })
    }
    return dedupeUploadFiles(results)
  }

  for (const file of itemFiles) {
    results.push({ file, relativePath: file.name })
  }

  return dedupeUploadFiles(results)
}

export function useUpload() {
  const store = useUploadStore()

  /** Handles a drop event's payload: folders and plain files both work. */
  async function addDropped(
    dataTransfer: DataTransfer,
    parentPath: string,
  ): Promise<UploadItem[]> {
    const files = await filesFromDataTransfer(dataTransfer)
    if (files.length === 0) {
      return []
    }
    return store.addFiles(files, parentPath)
  }

  /** Handles `input[type=file]` selections (including `webkitdirectory`). */
  function addSelected(
    files: FileList | File[],
    parentPath: string,
  ): UploadItem[] {
    return store.addFiles(filesFromFileList(files), parentPath)
  }

  return { store, addDropped, addSelected }
}

export type UseUploadResult = ReturnType<typeof useUpload>
