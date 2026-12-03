import type { FileEntry } from '../../shared/types'

/**
 * Percent-encodes each segment of a filesystem path for use in a URL.
 *
 * The leading slash is preserved and `encodeURIComponent` is applied per
 * segment, so slashes inside a name stay encoded (`%2F`) while the path
 * separators remain real slashes. An empty path normalizes to `/`.
 */
export function encodeEntryPath(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`
  if (normalized === '/') {
    return '/'
  }

  const segments = normalized.split('/').filter((segment) => segment !== '')
  return `/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`
}

/**
 * Builds a child path from a directory and an entry name without encoding.
 * Used when navigating folders and for display; encode it with
 * `encodeEntryPath` before putting it in a URL.
 */
export function joinFsPath(directory: string, name: string): string {
  if (directory === '/') {
    return `/${name}`
  }
  return `${directory}/${name}`
}

/** Natural, URL-safe path of an entry (created from its absolute path). */
export function entryPath(entry: Pick<FileEntry, 'path'>): string {
  return encodeEntryPath(entry.path)
}
