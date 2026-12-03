/**
 * Chunk slicing and folder-walking helpers for uploads.
 *
 * Kept free of Pinia/Vue so both the upload store and plain tests can use the
 * same rules. Directory entries are modeled structurally instead of importing
 * the DOM's `FileSystemEntry` types, which makes them easy to fake in tests.
 */

/** One file picked from a folder, with its path relative to the drop root. */
export interface UploadFileInput {
  file: File
  /** Slash-separated path including every folder below the drop root. */
  relativePath: string
}

/** Part count for `size` bytes with parts of `partSize` bytes (at least one). */
export function partCount(size: number, partSize: number): number {
  if (size <= 0) {
    return 1
  }
  return Math.ceil(size / partSize)
}

/** Byte length of one part; the final part may be shorter than `partSize`. */
export function partByteLength(
  size: number,
  partSize: number,
  partNumber: number,
): number {
  const start = (partNumber - 1) * partSize
  return Math.min(partSize, Math.max(0, size - start))
}

/** Slices one part out of a file/Blob. Part numbers are 1-based. */
export function slicePart(
  file: Blob,
  partSize: number,
  partNumber: number,
): Blob {
  const start = (partNumber - 1) * partSize
  return file.slice(start, Math.min(start + partSize, file.size))
}

/* -------------------------------------------------------------------------- */
/* Directory traversal                                                        */
/* -------------------------------------------------------------------------- */

/** The subset of `FileSystemFileEntry` used by the uploader. */
export interface FsFileEntryLike {
  isFile: true
  isDirectory: false
  name: string
  file: (
    success: (file: File) => void,
    error?: (error: unknown) => void,
  ) => void
}

/** The subset of `FileSystemDirectoryEntry` used by the uploader. */
export interface FsDirectoryEntryLike {
  isFile: false
  isDirectory: true
  name: string
  createReader: () => {
    readEntries: (
      success: (entries: FsEntryLike[]) => void,
      error?: (error: unknown) => void,
    ) => void
  }
}

export type FsEntryLike = FsFileEntryLike | FsDirectoryEntryLike

function readFileFromEntry(entry: FsFileEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject)
  })
}

/**
 * `readEntries` returns results in batches and signals the end with an empty
 * batch, so keep calling it until that happens.
 */
function readBatch(reader: {
  readEntries: (
    success: (entries: FsEntryLike[]) => void,
    error?: (error: unknown) => void,
  ) => void
}): Promise<FsEntryLike[]> {
  return new Promise((resolve, reject) => {
    reader.readEntries(resolve, reject)
  })
}

/**
 * Recursively yields every file under a dropped entry.
 *
 * `relativePath` includes the drop root's name, e.g. dropping `photos/` yields
 * `photos/a.jpg` and `photos/2024/b.jpg`. Callers turn those paths into folders
 * under the destination and upload each file into its folder.
 */
export async function* walkDirectory(
  entry: FsEntryLike,
  prefix = '',
): AsyncGenerator<UploadFileInput> {
  const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`

  if (entry.isFile) {
    const file = await readFileFromEntry(entry)
    yield { file, relativePath }
    return
  }

  const reader = entry.createReader()
  // A directory can be removed while it is being read; treat that as the end.
  for (;;) {
    let batch: FsEntryLike[]
    try {
      batch = await readBatch(reader)
    } catch {
      return
    }
    if (batch.length === 0) {
      return
    }
    for (const child of batch) {
      yield* walkDirectory(child, relativePath)
    }
  }
}
