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

/** 目录说明的展示位置。 */
export type ReadmePosition = 'top' | 'bottom' | 'popup'

/** 一条目录说明（内容存在数据库里，不是磁盘文件）。 */
export interface ReadmeNote {
  id: string
  /** 目标目录的绝对路径，根目录是 `/`。 */
  path: string
  /** 目录名（根目录为 `/`）。 */
  name: string
  /** Markdown 原文。 */
  content: string
  /** 展示位置：文件列表上方 / 下方 / 进入目录时弹窗。 */
  position: ReadmePosition
  /** 是否对子目录也生效。 */
  recursive: boolean
  createdAt: number
  updatedAt: number
}

/** 列表里的一行（不带全文，只给摘要）。 */
export interface ReadmeNoteSummary {
  id: string
  path: string
  name: string
  position: ReadmePosition
  recursive: boolean
  updatedAt: number
  /** 正文前若干字符，供列表预览。 */
  excerpt: string
}

/**
 * 浏览某个目录时实际生效的说明：目录自己有说明就是它自己；否则是最近的、
 * 开启了“子目录也显示”的祖先目录。`sourcePath` 是说明真正挂载的目录。
 */
export interface ResolvedReadmeNote extends ReadmeNote {
  sourcePath: string
}

/** `GET /api/readme-note` 的响应：每个位置最多一条，最多三条。 */
export interface ReadmeNoteResponse {
  notes: ResolvedReadmeNote[]
}

/** 目录说明的全局开关。 */
export interface ReadmeSettings {
  /** 是否在目录页渲染说明（关闭后接口仍可管理内容）。 */
  enabled: boolean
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
}

/** 批量操作里单条失败的原因。 */
export interface BatchFailure {
  path: string
  message: string
}

/**
 * Response body of `POST /api/files/batch-delete`：成功的路径与逐条失败原因。
 * 单条失败不影响其余条目，所以两个列表都可能非空。
 */
export interface BatchDeleteResult {
  deleted: string[]
  failed: BatchFailure[]
}

/**
 * Response body of `POST /api/files/batch-move`：每条移动前后的路径与失败原因。
 */
export interface BatchMoveResult {
  moved: Array<{ from: string; to: string }>
  failed: BatchFailure[]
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

/* -------------------------------------------------------------------------- */
/* 总览页的分享 / 登录 / 下载统计                                              */
/* -------------------------------------------------------------------------- */

/** 分享渠道：临时 token 下载链接，或公开目录链接。 */
export type ShareKind = 'token' | 'public'

/** 一条分享记录（`GET /api/shares`、`POST /api/shares`）。 */
export interface ShareItem {
  id: string
  /** 被分享内容的绝对路径。 */
  path: string
  name: string
  kind: ShareKind
  /** 失效时间；公开链接为 `null`。 */
  expiresAt: number | null
  /** 管理员是否已撤销。 */
  revoked: boolean
  /** 是否仍然有效（未撤销且未过期）。 */
  active: boolean
  createdAt: number
  lastAccessAt: number | null
  accessCount: number
  /** 本次生成（或当前可重建）的分享地址；列表接口按请求来源重建。 */
  url: string | null
}

/** 一条登录记录。 */
export interface LoginRecordItem {
  id: string
  at: number
  ip: string
  /** 可读设备描述，例如 `Chrome · Windows`；解析失败时为“未知设备”。 */
  device: string
  username: string
  success: boolean
}

/** 下载排行里的一项（按文件聚合）。 */
export interface DownloadRankItem {
  path: string
  name: string
  /** 该时间范围内被下载的次数。 */
  count: number
  /** 该时间范围内下载的字节数合计。 */
  size: number
}

/** 下载统计的时间范围。 */
export type DownloadRange = 'today' | '7d' | '30d' | 'all' | 'custom'

/** `GET /api/insights/downloads` 的响应。 */
export interface DownloadStatsResponse {
  range: DownloadRange
  /** 生效的起始时间（含），`all` 时为 0。 */
  from: number
  /** 生效的结束时间（含）。 */
  to: number
  /** 范围内的下载总次数。 */
  totalCount: number
  /** 范围内的下载总字节数。 */
  totalSize: number
  /** 范围内被下载的不同文件数。 */
  uniqueFiles: number
  /** 按下载渠道拆分：网页端、WebDAV、token 直链。 */
  bySource: {
    web: number
    webdav: number
    token: number
  }
  /** Top 10 排行，按下载次数降序。 */
  top: DownloadRankItem[]
}

/** 总览页顶部五张卡片的数据（`GET /api/insights/summary`）。 */
export interface InsightSummary {
  /** 分享总数（含已撤销、已过期）。 */
  shareTotal: number
  /** 当前有效分享数（未撤销且未过期）。 */
  shareActive: number
  /** 数据库类型展示名，例如 `Cloudflare D1`。 */
  databaseType: string
  /** 数据库引擎，例如 `SQLite`。 */
  databaseEngine: string
  /** 今日成功登录次数。 */
  todayLoginSuccess: number
  /** 今日失败登录次数。 */
  todayLoginFailure: number
  /** 最近一次登录成功的时间，没有则为 `null`。 */
  lastLoginAt: number | null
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
  /**
   * 登录记录与下载记录的保留天数。超过该天数的审计行会被自动清理，
   * 避免 `login_records` / `download_records` 无限增长。
   */
  analyticsRetentionDays: number
  /** 目录说明（README）的渲染与隐藏配置。 */
  readme: ReadmeSettings
}

/** Error envelope returned by every API route (design §10). */
export interface ApiErrorBody {
  error: {
    code: string
    message: string
  }
}
