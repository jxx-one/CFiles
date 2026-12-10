import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

/**
 * The file tree. Paths are never stored: each row points at its parent, and a
 * path is resolved by walking `parent_id` segments. The root folder is the row
 * with `id = 'root'`, `parent_id = ''`, `name = ''` and `name_key = ''`.
 *
 * Case-insensitive names are enforced by the unique `(parent_id, name_key)`
 * index; `name_key` is always `name.toLowerCase()`. Do not rely on SQLite
 * `COLLATE NOCASE`, which D1 does not guarantee across indexes.
 */
export const files = sqliteTable(
  'files',
  {
    id: text('id').primaryKey(),
    parentId: text('parent_id').notNull(),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    kind: text('kind', { enum: ['file', 'folder'] }).notNull(),
    size: integer('size').notNull().default(0),
    contentType: text('content_type'),
    r2Key: text('r2_key'),
    etag: text('etag'),
    isPublic: integer('is_public').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('files_parent_name_key_unique').on(table.parentId, table.nameKey),
    index('files_parent_id_idx').on(table.parentId),
    index('files_name_idx').on(table.name),
    index('files_is_public_idx').on(table.isPublic),
  ],
)

/**
 * Upload sessions. `r2_key` is allocated when the session starts so the worker
 * can hand out presigned URLs before the object exists. `fingerprint` matches
 * a resumable upload to a previously started session.
 */
export const uploads = sqliteTable('uploads', {
  id: text('id').primaryKey(),
  parentId: text('parent_id').notNull(),
  name: text('name').notNull(),
  size: integer('size').notNull(),
  contentType: text('content_type'),
  r2Key: text('r2_key').notNull(),
  kind: text('kind', { enum: ['single', 'multipart'] }).notNull(),
  s3UploadId: text('s3_upload_id'),
  fingerprint: text('fingerprint'),
  status: text('status', { enum: ['pending', 'completed', 'aborted'] }).notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

/** One row per successfully uploaded multipart part (1..10000). */
export const uploadParts = sqliteTable(
  'upload_parts',
  {
    sessionId: text('session_id').notNull(),
    partNumber: integer('part_number').notNull(),
    etag: text('etag'),
    size: integer('size'),
    completedAt: integer('completed_at'),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.partNumber] })],
)

/** WebDAV locks, keyed by their opaque lock token. */
export const davLocks = sqliteTable('dav_locks', {
  token: text('token').primaryKey(),
  path: text('path').notNull(),
  depth: text('depth', { enum: ['0', 'infinity'] }).notNull(),
  owner: text('owner'),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
})

/**
 * Site settings overrides. Only admin-changed fields are stored as JSON; the
 * defaults live in code and are merged at read time. Deleting the row restores
 * the defaults.
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

/**
 * 分享记录。每次管理员生成一个分享链接（临时 token 链接或公开目录链接）都会
 * 落一行，总览页的“分享总数 / 当前有效分享数”就读这张表。
 *
 * `active` 只表示管理员是否撤销过；是否失效还要看 `expires_at`，因此“有效
 * 分享数”的判定是 `active = 1 AND (expires_at IS NULL OR expires_at > now)`。
 */
export const shares = sqliteTable(
  'shares',
  {
    id: text('id').primaryKey(),
    /** 被分享内容的绝对路径（自然路径，不含域名）。 */
    path: text('path').notNull(),
    /** 分享时的显示名，避免文件改名后列表变成空白。 */
    name: text('name').notNull(),
    /** `token` = 带签名 token 的临时下载链接；`public` = 公开目录链接。 */
    kind: text('kind', { enum: ['token', 'public'] }).notNull(),
    /** 过期时间（毫秒时间戳）；公开链接不过期，存 `null`。 */
    expiresAt: integer('expires_at'),
    /** 1 = 未撤销，0 = 管理员已撤销。 */
    active: integer('active').notNull().default(1),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
    /** 最近一次被访问的时间，用于判断分享是否还有人用。 */
    lastAccessAt: integer('last_access_at'),
    accessCount: integer('access_count').notNull().default(0),
  },
  (table) => [
    index('shares_path_idx').on(table.path),
    index('shares_active_idx').on(table.active),
    index('shares_created_at_idx').on(table.createdAt),
  ],
)

/**
 * 目录说明（README）。
 *
 * 内容存在数据库里，不是磁盘上的文件：管理员在后台给某个目录写一段 Markdown
 * 说明。一个目录最多三条：`top` 显示在文件列表上方、`bottom` 显示在下方、
 * `popup` 在进入目录时弹窗展示（每个位置各一条，由 (path, position) 唯一索引
 * 保证）。`recursive = 1` 时，该目录的所有子目录也会显示这段说明。
 */
export const readmeNotes = sqliteTable(
  'readme_notes',
  {
    id: text('id').primaryKey(),
    /** 目标目录的绝对路径，根目录是 `/`。 */
    path: text('path').notNull(),
    /** 目录名（根目录存 `/`），用于列表展示，目录改名后不自动跟随。 */
    name: text('name').notNull(),
    /** Markdown 原文，长度上限由接口校验（256KB）。 */
    content: text('content').notNull(),
    /** 展示位置：文件列表上方 / 下方 / 进入目录时弹窗。 */
    position: text('position', { enum: ['top', 'bottom', 'popup'] })
      .notNull()
      .default('top'),
    /** 1 = 子目录也显示这段说明，0 = 只在当前目录显示。 */
    recursive: integer('recursive').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('readme_notes_path_position_unique').on(table.path, table.position),
  ],
)

/**
 * 登录审计。每次 `POST /api/auth/login` 尝试（成功或失败）落一行，只记录 IP、
 * 设备描述和用户名，绝不记录密码。总览页的登录卡片与“最近登录记录”读这张表。
 */
export const loginRecords = sqliteTable(
  'login_records',
  {
    id: text('id').primaryKey(),
    /** 尝试时间（毫秒时间戳）。 */
    at: integer('at').notNull(),
    /** 客户端 IP，缺失时为空串。 */
    ip: text('ip').notNull().default(''),
    /** 由 User-Agent 解析出的可读设备描述，例如 `Chrome · Windows`。 */
    device: text('device').notNull().default(''),
    /** 原始 User-Agent，排障时用；可能为空。 */
    userAgent: text('user_agent'),
    /** 提交的用户名；失败尝试也记录，便于发现撞库。 */
    username: text('username'),
    /** 1 = 登录成功，0 = 登录失败。 */
    success: integer('success').notNull(),
  },
  (table) => [
    index('login_records_at_idx').on(table.at),
    index('login_records_success_idx').on(table.success),
  ],
)

/**
 * 下载记录。文件以附件方式被下载时落一行（网页端、WebDAV、token 直链），
 * 总览页的下载统计与 Top 10 排行都基于这张表。
 */
export const downloadRecords = sqliteTable(
  'download_records',
  {
    id: text('id').primaryKey(),
    /** 下载时间（毫秒时间戳）。 */
    at: integer('at').notNull(),
    /** 文件绝对路径；文件改名后历史记录仍按当时的路径聚合。 */
    path: text('path').notNull(),
    /** 下载时的文件名。 */
    name: text('name').notNull(),
    /** 文件大小（字节），用于统计流量。 */
    size: integer('size').notNull().default(0),
    /** 客户端 IP，缺失时为空串。 */
    ip: text('ip').notNull().default(''),
    /** 下载渠道：网页端、WebDAV 或 token 直链。 */
    source: text('source', { enum: ['web', 'webdav', 'token'] }).notNull().default('web'),
  },
  (table) => [
    index('download_records_at_idx').on(table.at),
    index('download_records_path_idx').on(table.path),
  ],
)

export type FileRow = typeof files.$inferSelect
export type NewFileRow = typeof files.$inferInsert
export type UploadRow = typeof uploads.$inferSelect
export type NewUploadRow = typeof uploads.$inferInsert
export type UploadPartRow = typeof uploadParts.$inferSelect
export type NewUploadPartRow = typeof uploadParts.$inferInsert
export type DavLockRow = typeof davLocks.$inferSelect
export type NewDavLockRow = typeof davLocks.$inferInsert
export type SettingRow = typeof settings.$inferSelect
export type NewSettingRow = typeof settings.$inferInsert
export type ShareRow = typeof shares.$inferSelect
export type NewShareRow = typeof shares.$inferInsert
export type ReadmeNoteRow = typeof readmeNotes.$inferSelect
export type NewReadmeNoteRow = typeof readmeNotes.$inferInsert
export type LoginRecordRow = typeof loginRecords.$inferSelect
export type NewLoginRecordRow = typeof loginRecords.$inferInsert
export type DownloadRecordRow = typeof downloadRecords.$inferSelect
export type NewDownloadRecordRow = typeof downloadRecords.$inferInsert
