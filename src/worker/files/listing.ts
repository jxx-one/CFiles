import { and, asc, count, desc, eq, inArray, like, sql } from 'drizzle-orm'
import { canPreview } from '../../shared/preview'
import type {
  BreadcrumbItem,
  FileEntry,
  ListResponse,
  SearchItem,
  SearchResponse,
  StatsResponse,
} from '../../shared/types'
import { getDb } from '../db/client'
import { files, type FileRow } from '../db/schema'
import type { Env } from '../env'
import { ApiError } from '../http/errors'
import { getSiteSettings } from '../settings'
import { resolvePath, type EntryRecord } from './crud'
import { joinPath, makeNameKey, normalizePath, pathSegments } from './paths'

/** README candidates, in display priority order (nameKey is lowercase). */
const README_NAME_KEYS = ['readme.md', 'readme.txt', 'readme'] as const

/** Guests search at most this many raw rows before permission filtering. */
const GUEST_SEARCH_LIMIT = 1000

/** Hard stop for parent-chain walks, so corrupt data cannot loop forever. */
const MAX_DEPTH = 1024

/** Options accepted by `listDirectory`. */
export interface ListOptions {
  page?: number
  pageSize?: number
  sort?: string
  order?: string
  /** Admins bypass every public-read check. */
  isAdmin: boolean
}

/** Options accepted by `searchEntries`. */
export interface SearchOptions {
  page?: number
  pageSize?: number
  /** Admins bypass every public-read check. */
  isAdmin: boolean
}

/* -------------------------------------------------------------------------- */
/* Query parsing and errors                                                   */
/* -------------------------------------------------------------------------- */

function invalidQuery(message: string): ApiError {
  return new ApiError('INVALID_QUERY', 400, message)
}

function notFound(): ApiError {
  return new ApiError('NOT_FOUND', 404, '文件或文件夹不存在')
}

function notAFolder(): ApiError {
  return new ApiError('NOT_A_FOLDER', 400, '该路径不是文件夹')
}

function checkPage(page: number | undefined): number {
  if (page === undefined) {
    return 1
  }
  if (!Number.isInteger(page) || page < 1) {
    throw invalidQuery('page 必须是大于等于 1 的整数')
  }
  return page
}

async function checkPageSize(env: Env, pageSize: number | undefined): Promise<number> {
  if (pageSize === undefined) {
    return (await getSiteSettings(env)).pageSize
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
    throw invalidQuery('pageSize 必须是 1 到 500 之间的整数')
  }
  return pageSize
}

function checkSort(sort: string | undefined): 'name' | 'size' | 'updatedAt' {
  if (sort === undefined) {
    return 'name'
  }
  if (sort === 'name' || sort === 'size' || sort === 'updatedAt') {
    return sort
  }
  throw invalidQuery('sort 只能是 name、size 或 updatedAt')
}

function checkOrder(order: string | undefined): 'asc' | 'desc' {
  if (order === undefined) {
    return 'asc'
  }
  if (order === 'asc' || order === 'desc') {
    return order
  }
  throw invalidQuery('order 只能是 asc 或 desc')
}

/* -------------------------------------------------------------------------- */
/* Path and breadcrumb helpers                                                */
/* -------------------------------------------------------------------------- */

/** Prefix of `path` that keeps `segmentCount - depth` segments. */
function pathAtDepth(path: string, depth: number): string {
  const segments = pathSegments(path)
  const keep = segments.length - depth
  if (keep <= 0) {
    return '/'
  }
  return `/${segments.slice(0, keep).join('/')}`
}

/** Builds cumulative breadcrumbs from `startIndex` to the end of `path`. */
function buildBreadcrumb(path: string, startIndex: number): BreadcrumbItem[] {
  const segments = pathSegments(path)
  const crumbs: BreadcrumbItem[] = []
  for (let index = Math.max(0, startIndex); index < segments.length; index += 1) {
    const name = segments[index]
    if (name === undefined) {
      continue
    }
    crumbs.push({ name, path: `/${segments.slice(0, index + 1).join('/')}` })
  }
  return crumbs
}

/* -------------------------------------------------------------------------- */
/* Ancestry (per-entry walks, used for a single directory)                    */
/* -------------------------------------------------------------------------- */

interface AncestryInfo {
  /** The entry itself is a folder marked public. */
  selfPublic: boolean
  /** Any strict ancestor folder is public. */
  ancestorPublic: boolean
  /** Hops from the entry to the nearest public folder at or above it. */
  nearestPublicDepth: number | null
}

async function walkAncestry(env: Env, entry: EntryRecord): Promise<AncestryInfo> {
  const db = getDb(env)
  const selfPublic = entry.kind === 'folder' && entry.isPublic
  let ancestorPublic = false
  let nearestPublicDepth: number | null = selfPublic ? 0 : null

  const seen = new Set<string>()
  let parentId = entry.parentId
  let depth = 1
  while (parentId !== '' && depth <= MAX_DEPTH) {
    if (seen.has(parentId)) {
      break
    }
    seen.add(parentId)

    const row = await db
      .select({ parentId: files.parentId, isPublic: files.isPublic })
      .from(files)
      .where(eq(files.id, parentId))
      .get()
    if (row === undefined) {
      break
    }
    if (row.isPublic === 1) {
      ancestorPublic = true
      if (nearestPublicDepth === null) {
        nearestPublicDepth = depth
      }
    }
    parentId = row.parentId
    depth += 1
  }

  return { selfPublic, ancestorPublic, nearestPublicDepth }
}

/* -------------------------------------------------------------------------- */
/* Folder index (bulk walks, used for search, public roots and stats)         */
/* -------------------------------------------------------------------------- */

interface FolderNode {
  id: string
  parentId: string
  name: string
  isPublic: boolean
  size: number
  contentType: string | null
  updatedAt: number
}

/** Loads every folder once so paths and public ancestry can be computed in memory. */
async function loadFolderIndex(env: Env): Promise<Map<string, FolderNode>> {
  const rows = await getDb(env)
    .select({
      id: files.id,
      parentId: files.parentId,
      name: files.name,
      isPublic: files.isPublic,
      size: files.size,
      contentType: files.contentType,
      updatedAt: files.updatedAt,
    })
    .from(files)
    .where(eq(files.kind, 'folder'))
    .all()

  const index = new Map<string, FolderNode>()
  for (const row of rows) {
    index.set(row.id, {
      id: row.id,
      parentId: row.parentId,
      name: row.name,
      isPublic: row.isPublic === 1,
      size: row.size,
      contentType: row.contentType,
      updatedAt: row.updatedAt,
    })
  }
  return index
}

/** Rebuilds the absolute path of a folder from the index, or `null` if broken. */
function folderPathOf(index: Map<string, FolderNode>, folderId: string): string | null {
  if (folderId === 'root') {
    return '/'
  }

  let current = index.get(folderId)
  if (current === undefined) {
    return null
  }

  const names: string[] = []
  const seen = new Set<string>()
  while (true) {
    if (seen.has(current.id)) {
      return null
    }
    seen.add(current.id)
    names.push(current.name)

    if (current.parentId === 'root') {
      names.reverse()
      return `/${names.join('/')}`
    }
    if (current.parentId === '') {
      return null
    }
    const parent = index.get(current.parentId)
    if (parent === undefined) {
      return null
    }
    current = parent
  }
}

/** True when any ancestor folder of `parentId` is public (the chain includes root). */
function ancestorPublicInIndex(index: Map<string, FolderNode>, parentId: string): boolean {
  const seen = new Set<string>()
  let currentId = parentId
  while (currentId !== '') {
    if (seen.has(currentId)) {
      return false
    }
    seen.add(currentId)

    const folder = index.get(currentId)
    if (folder === undefined) {
      return false
    }
    if (folder.isPublic) {
      return true
    }
    currentId = folder.parentId
  }
  return false
}

/** Path of the nearest public folder at or above `parentId`, or `null`. */
function ancestorPublicPath(index: Map<string, FolderNode>, parentId: string): string | null {
  const seen = new Set<string>()
  let currentId = parentId
  while (currentId !== '') {
    if (seen.has(currentId)) {
      return null
    }
    seen.add(currentId)

    const folder = index.get(currentId)
    if (folder === undefined) {
      return null
    }
    if (folder.isPublic) {
      return folderPathOf(index, folder.id)
    }
    currentId = folder.parentId
  }
  return null
}

/** Whether a row is readable by a guest, using the folder index. */
function canReadInIndex(index: Map<string, FolderNode>, row: FileRow): boolean {
  if (row.id === 'root' || row.isPublic === 1) {
    return true
  }
  return ancestorPublicInIndex(index, row.parentId)
}

/** Nearest public root path for a search row (the row itself may be the root). */
function nearestPublicRootPath(index: Map<string, FolderNode>, row: FileRow): string | null {
  if (row.kind === 'folder' && row.isPublic === 1) {
    return folderPathOf(index, row.id)
  }
  return ancestorPublicPath(index, row.parentId)
}

/**
 * Rewrites a guest path so segments above the nearest public root disappear.
 * `/private/public/a.txt` with public root `/private/public` becomes
 * `/public/a.txt`; a top-level public root leaves the path unchanged.
 */
function guestDisplayPath(fullPath: string, publicRootPath: string | null): string {
  if (publicRootPath === null || publicRootPath === '/') {
    return fullPath
  }
  const rootSegments = pathSegments(publicRootPath)
  const start = rootSegments.length - 1
  if (start <= 0) {
    return fullPath
  }
  return `/${pathSegments(fullPath).slice(start).join('/')}`
}

/* -------------------------------------------------------------------------- */
/* Row mapping                                                                */
/* -------------------------------------------------------------------------- */

function mapRowToEntry(row: FileRow, path: string, inheritedPublic: boolean): FileEntry {
  return {
    name: row.name,
    path,
    kind: row.kind,
    size: row.size,
    contentType: row.kind === 'folder' ? null : row.contentType,
    updatedAt: row.updatedAt,
    isPublic: row.isPublic === 1,
    inheritedPublic,
    canPreview: row.kind === 'file' && canPreview(row.name, row.contentType),
  }
}

function mapRowToSearchItem(
  row: FileRow,
  path: string,
  displayPath: string,
  inheritedPublic: boolean,
): SearchItem {
  return { ...mapRowToEntry(row, path, inheritedPublic), displayPath }
}

function mapEntryRecord(entry: EntryRecord, inheritedPublic: boolean): FileEntry {
  return {
    name: entry.name,
    path: entry.path,
    kind: entry.kind,
    size: entry.size,
    contentType: entry.kind === 'folder' ? null : entry.contentType,
    updatedAt: entry.updatedAt,
    isPublic: entry.isPublic,
    inheritedPublic,
    canPreview: entry.kind === 'file' && canPreview(entry.name, entry.contentType),
  }
}

function publicRootEntry(index: Map<string, FolderNode>, folder: FolderNode): FileEntry {
  return {
    name: folder.name,
    path: folderPathOf(index, folder.id) ?? '/',
    kind: 'folder',
    size: folder.size,
    contentType: null,
    updatedAt: folder.updatedAt,
    isPublic: folder.isPublic,
    inheritedPublic: false,
    canPreview: false,
  }
}

function toNumber(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Lists one directory. Guests see public roots at `/` and readable subtrees
 * elsewhere; admins see everything. Private or missing guest paths are 404s.
 */
export async function listDirectory(
  env: Env,
  path: string,
  opts: ListOptions,
): Promise<ListResponse> {
  const page = checkPage(opts.page)
  const pageSize = await checkPageSize(env, opts.pageSize)
  const sort = checkSort(opts.sort)
  const order = checkOrder(opts.order)
  const offset = (page - 1) * pageSize

  const directory = await resolvePath(env, normalizePath(path))
  if (directory === null) {
    throw notFound()
  }
  if (!opts.isAdmin && !(await canRead(env, directory, false))) {
    throw notFound()
  }
  if (directory.kind !== 'folder') {
    throw notAFolder()
  }

  // A guest at `/` sees the entry points only; private ancestor names never leak.
  if (!opts.isAdmin && directory.id === 'root') {
    const roots = await listPublicRoots(env)
    return {
      path: '/',
      breadcrumb: [],
      publicRoot: null,
      items: roots.slice(offset, offset + pageSize),
      total: roots.length,
      page,
      pageSize,
      readme: null,
    }
  }

  const db = getDb(env)
  const sortColumn =
    sort === 'name' ? files.nameKey : sort === 'size' ? files.size : files.updatedAt
  const sortDirection = order === 'desc' ? desc(sortColumn) : asc(sortColumn)

  const [rows, countRows, readmeRows, ancestry] = await Promise.all([
    db
      .select()
      .from(files)
      .where(eq(files.parentId, directory.id))
      .orderBy(sql`(${files.kind} = 'folder') DESC`, sortDirection, asc(files.nameKey))
      .limit(pageSize)
      .offset(offset)
      .all(),
    db.select({ value: count() }).from(files).where(eq(files.parentId, directory.id)),
    db
      .select({ name: files.name, nameKey: files.nameKey })
      .from(files)
      .where(
        and(
          eq(files.parentId, directory.id),
          inArray(files.nameKey, [...README_NAME_KEYS]),
          eq(files.kind, 'file'),
        ),
      )
      .all(),
    walkAncestry(env, directory),
  ])

  // Children of this directory inherit public access from the directory itself
  // and every ancestor, so compute it once instead of once per row.
  const inheritedPublic = ancestry.selfPublic || ancestry.ancestorPublic
  const items = rows.map((row) =>
    mapRowToEntry(row, joinPath(directory.path, row.name), inheritedPublic),
  )

  let publicRoot: string | null = null
  let breadcrumbStart = 0
  if (!opts.isAdmin) {
    publicRoot =
      ancestry.nearestPublicDepth === null
        ? null
        : pathAtDepth(directory.path, ancestry.nearestPublicDepth)
    breadcrumbStart =
      publicRoot === null || publicRoot === '/' ? 0 : pathSegments(publicRoot).length - 1
  }

  // README.md 优先于 README.txt，再优先于无扩展名的 README；大小写由
  // nameKey 统一处理，文件夹永远不会被当成 README。
  const readmeRow = README_NAME_KEYS.map((nameKey) =>
    readmeRows.find((row) => row.nameKey === nameKey),
  ).find((row) => row !== undefined)
  const readme =
    readmeRow === undefined
      ? null
      : { name: readmeRow.name, path: joinPath(directory.path, readmeRow.name) }

  return {
    path: directory.path,
    breadcrumb: buildBreadcrumb(directory.path, breadcrumbStart),
    publicRoot,
    items,
    total: countRows[0]?.value ?? 0,
    page,
    pageSize,
    readme,
  }
}

/**
 * Returns the folders a guest can enter from the home page: public folders
 * whose ancestors are not public. When the root row itself was made public,
 * its top-level folders stand in for it.
 */
export async function listPublicRoots(env: Env): Promise<FileEntry[]> {
  const index = await loadFolderIndex(env)
  const root = index.get('root')
  const roots: FileEntry[] = []

  if (root !== undefined && root.isPublic) {
    for (const folder of index.values()) {
      if (folder.id === 'root' || folder.parentId !== 'root') {
        continue
      }
      roots.push(publicRootEntry(index, folder))
    }
  } else {
    for (const folder of index.values()) {
      if (folder.id === 'root' || !folder.isPublic) {
        continue
      }
      if (ancestorPublicInIndex(index, folder.parentId)) {
        continue
      }
      roots.push(publicRootEntry(index, folder))
    }
  }

  roots.sort((left, right) => {
    const leftKey = makeNameKey(left.name)
    const rightKey = makeNameKey(right.name)
    if (leftKey !== rightKey) {
      return leftKey < rightKey ? -1 : 1
    }
    return left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  })
  return roots
}

/**
 * Searches entry names case-insensitively. Admins paginate in SQL; guests
 * fetch a bounded set, drop everything unreadable and paginate in memory.
 */
export async function searchEntries(
  env: Env,
  q: string,
  opts: SearchOptions,
): Promise<SearchResponse> {
  const page = checkPage(opts.page)
  const pageSize = await checkPageSize(env, opts.pageSize)
  const offset = (page - 1) * pageSize
  const trimmed = q.trim()

  if (trimmed === '') {
    return { q: '', items: [], total: 0, page, pageSize }
  }

  const db = getDb(env)
  const match = like(files.nameKey, `%${makeNameKey(trimmed)}%`)

  if (opts.isAdmin) {
    const [rows, totalRows] = await Promise.all([
      db
        .select()
        .from(files)
        .where(match)
        .orderBy(desc(files.updatedAt), asc(files.nameKey))
        .limit(pageSize)
        .offset(offset)
        .all(),
      db.select({ value: count() }).from(files).where(match),
    ])

    const index = await loadFolderIndex(env)
    const items: SearchItem[] = []
    for (const row of rows) {
      const parentPath = folderPathOf(index, row.parentId)
      if (parentPath === null) {
        continue
      }
      const path = joinPath(parentPath, row.name)
      items.push(
        mapRowToSearchItem(row, path, path, ancestorPublicInIndex(index, row.parentId)),
      )
    }
    return { q: trimmed, items, total: totalRows[0]?.value ?? 0, page, pageSize }
  }

  const rows = await db
    .select()
    .from(files)
    .where(match)
    .orderBy(desc(files.updatedAt), asc(files.nameKey))
    .limit(GUEST_SEARCH_LIMIT)
    .all()

  const index = await loadFolderIndex(env)
  const readable = rows.filter((row) => canReadInIndex(index, row))
  const pageRows = readable.slice(offset, offset + pageSize)

  const items: SearchItem[] = []
  for (const row of pageRows) {
    const parentPath = folderPathOf(index, row.parentId)
    if (parentPath === null) {
      continue
    }
    const path = joinPath(parentPath, row.name)
    const publicRootPath = nearestPublicRootPath(index, row)
    items.push(
      mapRowToSearchItem(
        row,
        path,
        guestDisplayPath(path, publicRootPath),
        ancestorPublicInIndex(index, row.parentId),
      ),
    )
  }
  return { q: trimmed, items, total: readable.length, page, pageSize }
}

/** Aggregates the dashboard counters, MIME buckets and the ten newest files. */
export async function getStats(env: Env): Promise<StatsResponse> {
  const db = getDb(env)

  const [aggregateRows, recentRows, index] = await Promise.all([
    db
      .select({
        fileCount: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'file' THEN 1 ELSE 0 END), 0)`,
        folderCount: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'folder' AND ${files.id} <> 'root' THEN 1 ELSE 0 END), 0)`,
        totalSize: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'file' THEN ${files.size} ELSE 0 END), 0)`,
        publicFolderCount: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'folder' AND ${files.id} <> 'root' AND ${files.isPublic} = 1 THEN 1 ELSE 0 END), 0)`,
        images: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'file' AND lower(${files.contentType}) LIKE 'image/%' THEN ${files.size} ELSE 0 END), 0)`,
        videos: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'file' AND lower(${files.contentType}) LIKE 'video/%' THEN ${files.size} ELSE 0 END), 0)`,
        audio: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'file' AND lower(${files.contentType}) LIKE 'audio/%' THEN ${files.size} ELSE 0 END), 0)`,
        documents: sql<number>`COALESCE(SUM(CASE WHEN ${files.kind} = 'file' AND (lower(${files.contentType}) LIKE 'application/pdf%' OR lower(${files.contentType}) = 'application/msword' OR lower(${files.contentType}) LIKE 'application/vnd.%' OR lower(${files.contentType}) LIKE 'text/%' OR lower(${files.contentType}) LIKE 'application/json%') THEN ${files.size} ELSE 0 END), 0)`,
      })
      .from(files),
    db
      .select()
      .from(files)
      .where(eq(files.kind, 'file'))
      .orderBy(desc(files.updatedAt), asc(files.nameKey))
      .limit(10)
      .all(),
    loadFolderIndex(env),
  ])

  const aggregate = aggregateRows[0]
  const totalSize = toNumber(aggregate?.totalSize)
  const images = toNumber(aggregate?.images)
  const videos = toNumber(aggregate?.videos)
  const audio = toNumber(aggregate?.audio)
  const documents = toNumber(aggregate?.documents)

  const recent: FileEntry[] = []
  for (const row of recentRows) {
    const parentPath = folderPathOf(index, row.parentId)
    if (parentPath === null) {
      continue
    }
    recent.push(
      mapRowToEntry(
        row,
        joinPath(parentPath, row.name),
        ancestorPublicInIndex(index, row.parentId),
      ),
    )
  }

  return {
    fileCount: toNumber(aggregate?.fileCount),
    folderCount: toNumber(aggregate?.folderCount),
    totalSize,
    publicFolderCount: toNumber(aggregate?.publicFolderCount),
    recent,
    byType: {
      images,
      videos,
      audio,
      documents,
      other: totalSize - images - videos - audio - documents,
    },
  }
}

/**
 * Whether a viewer may read an entry: admins always, the root always, and
 * guests when the entry or any ancestor folder is public.
 */
export async function canRead(env: Env, entry: EntryRecord, isAdmin: boolean): Promise<boolean> {
  if (isAdmin || entry.id === 'root' || entry.isPublic) {
    return true
  }

  const db = getDb(env)
  const seen = new Set<string>()
  let parentId = entry.parentId
  let depth = 0
  while (parentId !== '' && depth < MAX_DEPTH) {
    if (seen.has(parentId)) {
      return false
    }
    seen.add(parentId)

    const row = await db
      .select({ parentId: files.parentId, isPublic: files.isPublic })
      .from(files)
      .where(eq(files.id, parentId))
      .get()
    if (row === undefined) {
      return false
    }
    if (row.isPublic === 1) {
      return true
    }
    parentId = row.parentId
    depth += 1
  }
  return false
}

/** Metadata for one path, with guest reads restricted to public subtrees. */
export async function getEntry(env: Env, path: string, isAdmin: boolean): Promise<FileEntry> {
  const entry = await resolvePath(env, normalizePath(path))
  if (entry === null) {
    throw notFound()
  }
  if (!isAdmin && !(await canRead(env, entry, false))) {
    throw notFound()
  }
  const ancestry = await walkAncestry(env, entry)
  return mapEntryRecord(entry, ancestry.ancestorPublic)
}
