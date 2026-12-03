import { eq, lte } from 'drizzle-orm'
import { getDb } from '../db/client'
import { davLocks, type DavLockRow } from '../db/schema'
import type { Env } from '../env'
import { joinPath, normalizePath, pathIsUnder } from '../files/paths'
import { ApiError } from '../http/errors'

/**
 * WebDAV write locks. A lock is a row keyed by an opaque
 * `opaquelocktoken:<uuid>` and bound to one normalized path. Locks expire on
 * their own: every query first deletes expired rows, so no background task is
 * needed and a stalled timer can never leave a resource locked forever.
 *
 * The file tree resolves names case-insensitively, so lock matching ignores
 * case as well: `/Docs` and `/DOCS` name the same resource. The stored path
 * keeps its original casing for display in `lockdiscovery`.
 */

export interface DavLockRecord {
  token: string
  path: string
  depth: '0' | 'infinity'
  owner: string | null
  expiresAt: number
  createdAt: number
}

/** Matches every lock token inside an `If` header. */
const IF_TOKEN_PATTERN = /opaquelocktoken:[0-9a-fA-F-]+/g

/**
 * Comparison key for lock paths. Mirrors `files.name_key`: the tree is
 * case-insensitive, so two differently-cased paths can be the same resource.
 */
export function lockPathKey(path: string): string {
  return normalizePath(path).toLowerCase()
}

function toRecord(row: DavLockRow): DavLockRecord {
  return {
    token: row.token,
    path: row.path,
    depth: row.depth,
    owner: row.owner,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  }
}

/** Deletes every expired lock row. Called lazily before each lock query. */
export async function cleanupExpiredLocks(env: Env): Promise<void> {
  await getDb(env).delete(davLocks).where(lte(davLocks.expiresAt, Date.now())).run()
}

/** True when an active lock at `lock.path` with `lock.depth` covers `target`. */
function lockCovers(lock: DavLockRecord, target: string): boolean {
  const targetKey = lockPathKey(target)
  if (lock.depth === 'infinity') {
    return pathIsUnder(targetKey, lockPathKey(lock.path))
  }
  return lockPathKey(lock.path) === targetKey
}

/** Every active lock that covers `path`, including ancestors with infinite depth. */
async function coveringLocks(env: Env, path: string): Promise<DavLockRecord[]> {
  await cleanupExpiredLocks(env)
  const rows = await getDb(env).select().from(davLocks).all()
  return rows.map(toRecord).filter((lock) => lockCovers(lock, path))
}

/** Collects the lock tokens named by an `If` header. */
function ifTokens(ifHeader: string | null): Set<string> {
  return new Set(ifHeader?.match(IF_TOKEN_PATTERN) ?? [])
}

/** Every active lock strictly below `path` (case-insensitive). */
async function descendantLocks(env: Env, path: string): Promise<DavLockRecord[]> {
  await cleanupExpiredLocks(env)
  const rows = await getDb(env).select().from(davLocks).all()
  const targetKey = lockPathKey(path)
  return rows.map(toRecord).filter((lock) => {
    const key = lockPathKey(lock.path)
    return key !== targetKey && pathIsUnder(key, targetKey)
  })
}

/**
 * Throws `423 LOCKED` unless every lock covering `path` is named in `ifHeader`.
 * With no covering lock the write is allowed. This is the single enforcement
 * point for PUT, DELETE, MKCOL, PROPPATCH, MOVE and COPY.
 */
export async function checkLock(env: Env, path: string, ifHeader: string | null): Promise<void> {
  const covering = await coveringLocks(env, path)
  if (covering.length === 0) {
    return
  }
  const provided = ifTokens(ifHeader)
  if (!covering.every((lock) => provided.has(lock.token))) {
    throw new ApiError('LOCKED', 423, '资源已被锁定')
  }
}

/**
 * Throws `423 LOCKED` unless every lock strictly below `path` is named in
 * `ifHeader`. Recursive deletes and destination overwrites call this so a lock
 * on a child can never be bypassed by deleting its parent.
 */
export async function checkDescendantLocks(
  env: Env,
  path: string,
  ifHeader: string | null,
): Promise<void> {
  const descendants = await descendantLocks(env, path)
  if (descendants.length === 0) {
    return
  }
  const provided = ifTokens(ifHeader)
  if (!descendants.every((lock) => provided.has(lock.token))) {
    throw new ApiError('LOCKED', 423, '资源已被锁定')
  }
}

/** Creates a lock unless an active lock already covers the resource. */
export async function createLock(
  env: Env,
  input: { path: string; depth: '0' | 'infinity'; timeoutSeconds: number; owner: string | null },
): Promise<DavLockRecord> {
  if ((await coveringLocks(env, input.path)).length > 0) {
    throw new ApiError('LOCKED', 423, '资源已被锁定')
  }

  const now = Date.now()
  const record: DavLockRecord = {
    token: `opaquelocktoken:${crypto.randomUUID()}`,
    path: normalizePath(input.path),
    depth: input.depth,
    owner: input.owner,
    expiresAt: now + input.timeoutSeconds * 1000,
    createdAt: now,
  }

  await getDb(env)
    .insert(davLocks)
    .values({
      token: record.token,
      path: record.path,
      depth: record.depth,
      owner: record.owner,
      expiresAt: record.expiresAt,
      createdAt: record.createdAt,
    })
    .run()

  return record
}

/** Looks up an unexpired lock by token; expired rows are cleaned first. */
export async function findLock(env: Env, token: string): Promise<DavLockRecord | null> {
  await cleanupExpiredLocks(env)
  const row = await getDb(env).select().from(davLocks).where(eq(davLocks.token, token)).get()
  return row === undefined ? null : toRecord(row)
}

/** Extends an existing lock, returning the updated record (`null` when gone). */
export async function refreshLock(
  env: Env,
  token: string,
  timeoutSeconds: number,
): Promise<DavLockRecord | null> {
  await cleanupExpiredLocks(env)
  const db = getDb(env)
  const row = await db.select().from(davLocks).where(eq(davLocks.token, token)).get()
  if (row === undefined) {
    return null
  }

  const expiresAt = Date.now() + timeoutSeconds * 1000
  await db.update(davLocks).set({ expiresAt }).where(eq(davLocks.token, token)).run()
  return { ...toRecord(row), expiresAt }
}

/** Deletes one lock; false when the token was unknown. */
export async function removeLock(env: Env, token: string): Promise<boolean> {
  const result = await getDb(env).delete(davLocks).where(eq(davLocks.token, token)).run()
  return (result.meta.changes ?? 0) > 0
}

/**
 * Relocates a MOVE's locks: every lock at `fromPath` or below is rewritten to
 * `toPath`, preserving the relative suffix (and the suffix's stored casing).
 */
export async function relocateLocks(env: Env, fromPath: string, toPath: string): Promise<void> {
  await cleanupExpiredLocks(env)
  const db = getDb(env)
  const rows = await db.select().from(davLocks).all()
  const fromBase = normalizePath(fromPath)
  const fromKey = lockPathKey(fromPath)
  const toBase = normalizePath(toPath)
  const suffixStart = fromBase === '/' ? 1 : fromBase.length + 1

  for (const row of rows) {
    const rowKey = lockPathKey(row.path)
    if (!pathIsUnder(rowKey, fromKey)) {
      continue
    }
    // The key and the stored path have the same length, so slicing the stored
    // path preserves the original casing of the suffix.
    const suffix = rowKey === fromKey ? '' : normalizePath(row.path).slice(suffixStart)
    const nextPath = suffix === '' ? toBase : joinPath(toBase, suffix)
    await db.update(davLocks).set({ path: nextPath }).where(eq(davLocks.token, row.token)).run()
  }
}

/** Removes every lock at `path` or below after that subtree is deleted. */
export async function removeLocksUnder(env: Env, path: string): Promise<void> {
  await cleanupExpiredLocks(env)
  const db = getDb(env)
  const rows = await db.select().from(davLocks).all()
  const targetKey = lockPathKey(path)
  for (const row of rows) {
    if (pathIsUnder(lockPathKey(row.path), targetKey)) {
      await db.delete(davLocks).where(eq(davLocks.token, row.token)).run()
    }
  }
}

/**
 * Loads the active locks stored at exactly these paths, keyed by
 * `lockPathKey` (case-insensitive). Used by PROPFIND `lockdiscovery`;
 * descendant locks do not apply.
 */
export async function activeLocksForPaths(
  env: Env,
  paths: string[],
): Promise<Map<string, DavLockRecord[]>> {
  const result = new Map<string, DavLockRecord[]>()
  const wanted = new Set(paths.map(lockPathKey))
  if (wanted.size === 0) {
    return result
  }

  await cleanupExpiredLocks(env)
  const rows = await getDb(env).select().from(davLocks).all()
  for (const row of rows) {
    const key = lockPathKey(row.path)
    if (!wanted.has(key)) {
      continue
    }
    const record = toRecord(row)
    const existing = result.get(key)
    if (existing === undefined) {
      result.set(key, [record])
    } else {
      existing.push(record)
    }
  }

  return result
}
