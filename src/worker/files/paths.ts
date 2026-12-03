import { ApiError } from '../http/errors'

/**
 * Root-level names that would collide with the Worker's API routes or with
 * static assets served by the ASSETS binding. They are rejected only when an
 * entry is created directly under `/`, and matching is case-insensitive to stay
 * consistent with the case-insensitive `name_key` uniqueness rule.
 */
const RESERVED_ROOT_NAMES: ReadonlySet<string> = new Set([
  'api',
  'assets',
  'favicon.ico',
  'index.html',
])

/** Maximum length of one path segment, measured in UTF-8 bytes. */
const MAX_NAME_BYTES = 255

/** Unicode "control" category: C0, DEL and C1 control characters. */
const CONTROL_CHARACTER = /\p{Cc}/u

const textEncoder = new TextEncoder()

/**
 * Normalizes a URL path: one leading `/`, no repeated slashes and no trailing
 * slash (except for the root `/`). Empty input normalizes to `/`.
 */
export function normalizePath(input: string): string {
  const withLeadingSlash = input.startsWith('/') ? input : `/${input}`
  const collapsed = withLeadingSlash.replace(/\/+/g, '/')
  if (collapsed === '/') {
    return '/'
  }
  return collapsed.replace(/\/+$/, '')
}

/** Returns the non-empty segments of a path. The root yields an empty list. */
export function pathSegments(path: string): string[] {
  return normalizePath(path)
    .split('/')
    .filter((segment) => segment !== '')
}

/** Joins a single name to a parent path and normalizes the result. */
export function joinPath(parent: string, name: string): string {
  return normalizePath(`${normalizePath(parent)}/${name}`)
}

/**
 * Decodes a URL pathname into its segments.
 *
 * One leading and one trailing slash are stripped (the root returns `[]`).
 * Each segment is percent-decoded; malformed encoding, empty interior
 * segments, `.`/`..` and any segment decoding to `/` or `\` make the whole
 * path invalid (`null`). Used by both the raw direct-link handler and WebDAV.
 */
export function decodePathSegments(pathname: string): string[] | null {
  if (!pathname.startsWith('/')) {
    return null
  }

  let path = pathname.slice(1)
  if (path === '') {
    return []
  }
  if (path.endsWith('/')) {
    path = path.slice(0, -1)
  }
  if (path === '') {
    return []
  }

  const segments: string[] = []
  for (const raw of path.split('/')) {
    if (raw === '') {
      return null
    }

    let decoded: string
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      return null
    }

    if (decoded === '' || decoded === '.' || decoded === '..') {
      return null
    }
    if (decoded.includes('/') || decoded.includes('\\')) {
      return null
    }
    segments.push(decoded)
  }

  return segments
}

/**
 * Validates a single file or folder name.
 *
 * Rejects empty names, `.`/`..`, path separators, control characters and names
 * longer than 255 UTF-8 bytes. Root-level reserved names are rejected only
 * when `atRoot` is true.
 */
export function validateEntryName(name: string, atRoot: boolean): void {
  if (name === '') {
    throw invalidName('文件名不能为空')
  }
  if (name === '.' || name === '..') {
    throw invalidName('文件名不能是 . 或 ..')
  }
  if (name.includes('/') || name.includes('\\') || CONTROL_CHARACTER.test(name)) {
    throw invalidName('文件名不能包含 /、\\ 或控制字符')
  }
  if (textEncoder.encode(name).length > MAX_NAME_BYTES) {
    throw invalidName('文件名不能超过 255 字节')
  }
  if (atRoot && RESERVED_ROOT_NAMES.has(makeNameKey(name))) {
    throw invalidName(`"${name}" 是系统保留名称`)
  }
}

/**
 * The comparison key stored in `files.name_key`. Names are unique per folder
 * case-insensitively, so every lookup and uniqueness check goes through this.
 */
export function makeNameKey(name: string): string {
  return name.toLowerCase()
}

/**
 * Returns `desired` if its name key is free; otherwise inserts ` (n)` before
 * the final extension (or appends it when there is no extension) until an
 * unused name is found.
 *
 * A leading dot does not start an extension (`.env` -> `.env (1)`), and the
 * extension is only the part after the final dot (`报告 v1.2.pdf` ->
 * `报告 v1.2 (1).pdf`).
 */
export function dedupeName(desired: string, existingNameKeys: Set<string>): string {
  if (!existingNameKeys.has(makeNameKey(desired))) {
    return desired
  }
  const { stem, extension } = splitFinalExtension(desired)
  for (let counter = 1; ; counter += 1) {
    const candidate = `${stem} (${counter})${extension}`
    if (!existingNameKeys.has(makeNameKey(candidate))) {
      return candidate
    }
  }
}

/** True when `child` is `parent` itself or a descendant of it. */
export function pathIsUnder(child: string, parent: string): boolean {
  const normalizedChild = normalizePath(child)
  const normalizedParent = normalizePath(parent)
  if (normalizedChild === normalizedParent) {
    return true
  }
  if (normalizedParent === '/') {
    // Every normalized path is absolute, so everything is under the root.
    return true
  }
  return normalizedChild.startsWith(`${normalizedParent}/`)
}

/**
 * Percent-encodes every path segment with `encodeURIComponent` while keeping
 * the `/` separators. A literal `%2F` inside a segment becomes `%252F`, so it
 * can never be decoded into an extra path boundary.
 */
export function encodePathForUrl(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function invalidName(message: string): ApiError {
  return new ApiError('INVALID_NAME', 400, message)
}

function splitFinalExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) {
    return { stem: name, extension: '' }
  }
  return { stem: name.slice(0, dot), extension: name.slice(dot) }
}
