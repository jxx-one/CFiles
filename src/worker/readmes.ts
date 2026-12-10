import { eq } from 'drizzle-orm'
import type {
  ReadmeNote,
  ReadmeNoteSummary,
  ResolvedReadmeNote,
} from '../shared/types'
import { getDb } from './db/client'
import { readmeNotes, type ReadmeNoteRow } from './db/schema'
import type { Env } from './env'
import { ApiError } from './http/errors'
import { getSiteSettings } from './settings'
import { resolvePath, type EntryRecord } from './files/crud'
import { canRead } from './files/listing'
import { normalizePath } from './files/paths'

/**
 * 目录说明（README）的增删改查与“生效说明”解析。
 *
 * 说明正文存在 D1 的 `readme_notes` 表里，和文件系统没有关系：浏览目录时按
 * “自己的说明优先，否则取最近的、开启了子目录继承的祖先”规则挑一条返回。
 */

/** 正文字节上限：说明存 D1 单行，过大既占空间也没必要。 */
export const README_MAX_BYTES = 256 * 1024

/** 列表摘要截取多少个字符。 */
const EXCERPT_LENGTH = 80

function toNumber(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** 把一行记录映射成接口对象。 */
function mapRow(row: ReadmeNoteRow): ReadmeNote {
  return {
    id: row.id,
    path: row.path,
    name: row.name,
    content: row.content,
    recursive: row.recursive === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** 列表摘要：去掉 Markdown 记号后截前 80 个字，够在表格里预览。 */
function makeExcerpt(content: string): string {
  const plain = content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > EXCERPT_LENGTH ? `${plain.slice(0, EXCERPT_LENGTH)}…` : plain
}

/**
 * 校验并规范化目标目录。
 *
 * 只接受确实存在的文件夹；根目录存成 `/`。目录名同时存下来，避免列表里只剩
 * 一串路径。
 */
async function resolveTargetFolder(env: Env, path: unknown): Promise<EntryRecord> {
  if (typeof path !== 'string' || path.trim() === '') {
    throw new ApiError('INVALID_BODY', 400, 'path 必须是目录路径')
  }
  const entry = await resolvePath(env, normalizePath(path.trim()))
  if (entry === null) {
    throw new ApiError('NOT_FOUND', 404, '目录不存在')
  }
  if (entry.kind !== 'folder') {
    throw new ApiError('NOT_A_FOLDER', 400, '只能给文件夹添加目录说明')
  }
  return entry
}

/** 校验正文：非空、不超过 256KB。 */
function validateContent(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ApiError('INVALID_BODY', 400, 'content 必须是字符串')
  }
  if (value.trim() === '') {
    throw new ApiError('INVALID_BODY', 400, '说明内容不能为空')
  }
  if (new TextEncoder().encode(value).byteLength > README_MAX_BYTES) {
    throw new ApiError('CONTENT_TOO_LARGE', 413, '说明内容不能超过 256KB')
  }
  return value
}

function validateRecursive(value: unknown): boolean {
  if (value === undefined) {
    return false
  }
  if (typeof value !== 'boolean') {
    throw new ApiError('INVALID_BODY', 400, 'recursive 必须是布尔值')
  }
  return value
}

/** 所有目录说明（管理员列表用）。 */
export async function listReadmeNotes(env: Env): Promise<ReadmeNoteSummary[]> {
  const rows = await getDb(env)
    .select()
    .from(readmeNotes)
    .orderBy(readmeNotes.path)
    .all()

  return rows.map((row) => ({
    id: row.id,
    path: row.path,
    name: row.name,
    recursive: row.recursive === 1,
    updatedAt: row.updatedAt,
    excerpt: makeExcerpt(row.content),
  }))
}

/** 读一条完整说明，用于编辑回显。 */
export async function getReadmeNote(env: Env, id: string): Promise<ReadmeNote> {
  const row = await getDb(env)
    .select()
    .from(readmeNotes)
    .where(eq(readmeNotes.id, id))
    .get()
  if (row === undefined) {
    throw new ApiError('NOT_FOUND', 404, '目录说明不存在')
  }
  return mapRow(row)
}

/** 新建：同一目录只能有一条说明。 */
export async function createReadmeNote(
  env: Env,
  input: { path: unknown; content: unknown; recursive: unknown },
): Promise<ReadmeNote> {
  const folder = await resolveTargetFolder(env, input.path)
  const content = validateContent(input.content)
  const recursive = validateRecursive(input.recursive)
  const now = Date.now()

  const db = getDb(env)
  const existing = await db
    .select({ id: readmeNotes.id })
    .from(readmeNotes)
    .where(eq(readmeNotes.path, folder.path))
    .get()
  if (existing !== undefined) {
    throw new ApiError('README_EXISTS', 409, '该目录已经有目录说明了，请直接编辑')
  }

  const row: ReadmeNoteRow = {
    id: crypto.randomUUID(),
    path: folder.path,
    name: folder.name === '' ? '/' : folder.name,
    content,
    recursive: recursive ? 1 : 0,
    createdAt: now,
    updatedAt: now,
  }
  await db.insert(readmeNotes).values(row)
  return mapRow(row)
}

/** 更新：内容、目标目录、子目录继承都可以改。 */
export async function updateReadmeNote(
  env: Env,
  id: string,
  input: { path?: unknown; content?: unknown; recursive?: unknown },
): Promise<ReadmeNote> {
  const existing = await getReadmeNote(env, id)

  const folder =
    input.path === undefined ? null : await resolveTargetFolder(env, input.path)
  const content =
    input.content === undefined ? existing.content : validateContent(input.content)
  const recursive =
    input.recursive === undefined
      ? existing.recursive
      : validateRecursive(input.recursive)
  const nextPath = folder === null ? existing.path : folder.path

  if (nextPath !== existing.path) {
    const conflict = await getDb(env)
      .select({ id: readmeNotes.id })
      .from(readmeNotes)
      .where(eq(readmeNotes.path, nextPath))
      .get()
    if (conflict !== undefined) {
      throw new ApiError('README_EXISTS', 409, '该目录已经有目录说明了')
    }
  }

  const now = Date.now()
  await getDb(env)
    .update(readmeNotes)
    .set({
      path: nextPath,
      name: folder === null ? existing.name : folder.name === '' ? '/' : folder.name,
      content,
      recursive: recursive ? 1 : 0,
      updatedAt: now,
    })
    .where(eq(readmeNotes.id, id))

  return { ...existing, path: nextPath, content, recursive, updatedAt: now }
}

/** 删除一条说明。 */
export async function deleteReadmeNote(env: Env, id: string): Promise<void> {
  const existing = await getDb(env)
    .select({ id: readmeNotes.id })
    .from(readmeNotes)
    .where(eq(readmeNotes.id, id))
    .get()
  if (existing === undefined) {
    throw new ApiError('NOT_FOUND', 404, '目录说明不存在')
  }
  await getDb(env).delete(readmeNotes).where(eq(readmeNotes.id, id))
}

/**
 * 解析某个目录实际生效的说明。
 *
 * 1. 目录自己有说明 → 用它；
 * 2. 否则在所有 `recursive = 1` 的说明里，找路径是当前目录祖先、且层级最深
 *    （路径最长）的那条；
 * 3. 没有就返回 `null`。
 *
 * 访客只能读公开子树，因此不可读的目录直接返回 `null`，不泄露说明是否存在。
 */
export async function resolveReadmeNote(
  env: Env,
  path: string,
  isAdmin: boolean,
): Promise<ResolvedReadmeNote | null> {
  const settings = await getSiteSettings(env)
  if (!settings.readme.enabled) {
    return null
  }

  const directory = await resolvePath(env, normalizePath(path))
  if (directory === null || directory.kind !== 'folder') {
    return null
  }
  if (!isAdmin && !(await canRead(env, directory, false))) {
    return null
  }

  const rows = await getDb(env).select().from(readmeNotes).all()
  const byPath = new Map(rows.map((row) => [row.path, row]))

  const own = byPath.get(directory.path)
  if (own !== undefined) {
    return { ...mapRow(own), sourcePath: own.path }
  }

  const target = directory.path === '/' ? '/' : `${directory.path}/`
  let best: ReadmeNoteRow | undefined
  for (const row of rows) {
    if (row.recursive !== 1) {
      continue
    }
    const prefix = row.path === '/' ? '/' : `${row.path}/`
    // 只接受严格的祖先（自身已经在上面处理）。
    if (!target.startsWith(prefix) || prefix.length >= target.length) {
      continue
    }
    if (best === undefined || row.path.length > best.path.length) {
      best = row
    }
  }

  return best === undefined ? null : { ...mapRow(best), sourcePath: best.path }
}
