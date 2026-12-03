/**
 * Types shared between the Worker API and the Vue client.
 *
 * These mirror the JSON contracts in the design document (§10.3) and are kept
 * free of runtime code so they can be imported from either runtime.
 */

/** Whether an entry stores file bytes or is a folder. */
export type EntryKind = 'file' | 'folder'

/** A single node in a directory listing or a public-root list. */
export interface FileEntry {
  name: string
  path: string
  kind: EntryKind
  size: number
  /** MIME type reported for files; `null` for folders and unknown types. */
  contentType: string | null
  /** Last modification time in milliseconds since the Unix epoch. */
  updatedAt: number
  /** Whether this exact entry is marked public. */
  isPublic: boolean
  /**
   * Whether an ancestor folder is public. Guests can read the entry even when
   * `isPublic` is false; the UI uses this to show “继承公开”.
   */
  inheritedPublic: boolean
  /** Whether the browser can preview the file inline. */
  canPreview: boolean
}

/** One clickable crumb in the path breadcrumb. */
export interface BreadcrumbItem {
  name: string
  path: string
}

/** Response body of `GET /api/list`. */
export interface ListResponse {
  path: string
  breadcrumb: BreadcrumbItem[]
  /** The top-most public folder the viewer can read, or `null` for admins. */
  publicRoot: string | null
  items: FileEntry[]
  total: number
  page: number
  pageSize: number
  /** A README entry in the listed directory, when one exists. */
  readme: BreadcrumbItem | null
}

/** One search hit: the entry plus the path shown to the viewer. */
export interface SearchItem extends FileEntry {
  /**
   * Path relative to the nearest public root for guests; the full navigable
   * path for admins. `path` always stays navigable from the site root.
   */
  displayPath: string
}

/** Response body of `GET /api/search`. */
export interface SearchResponse {
  q: string
  items: SearchItem[]
  total: number
  page: number
  pageSize: number
}

/** Dashboard overview returned by `GET /api/stats`. */
export interface StatsResponse {
  fileCount: number
  folderCount: number
  /** Total size of all files, in bytes. */
  totalSize: number
  /** Public folders, excluding the root row. */
  publicFolderCount: number
  /** The ten most recently updated files. */
  recent: FileEntry[]
  /** File size in bytes per MIME bucket; `other` covers everything else. */
  byType: {
    images: number
    videos: number
    audio: number
    documents: number
    other: number
  }
}

/** Theme selection used by site settings and the client. */
export type ThemeMode = 'system' | 'light' | 'dark'

/** A pair of brand colors, one per theme. */
export interface ThemeColors {
  primary: string
  secondary: string
}

/**
 * Site settings. Defaults live in `src/shared/site-config.ts` (Task 5); the
 * D1 `settings` row stores only the admin overrides, merged over the defaults.
 */
export interface SiteSettings {
  title: string
  logo: { light: string; dark: string }
  footer: string
  background: { light: string; dark: string }
  theme: { light: ThemeColors; dark: ThemeColors }
  defaultTheme: ThemeMode
  glassmorphism: { appbar: number; filelist: number; preview: number }
  pageSize: number
  preferPreview: boolean
  externalViewer: boolean
  tokenTtlHours: number
  uploadThresholdMiB: number
  maxFileSizeGiB: number
  zipMemoryLimitMiB: number
}

/** Error envelope returned by every API route (design §10). */
export interface ApiErrorBody {
  error: {
    code: string
    message: string
  }
}
