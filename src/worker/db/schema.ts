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
