import { and, count, desc, eq, gte, lt, lte, sql } from 'drizzle-orm'
import type {
  DownloadRange,
  DownloadStatsResponse,
  InsightSummary,
  LoginRecordItem,
  ShareItem,
} from '../shared/types'
import type { Context } from 'hono'
import { getDb } from './db/client'
import {
  downloadRecords,
  loginRecords,
  shares,
  type ShareRow,
} from './db/schema'
import type { Env } from './env'
import { getSiteSettings } from './settings'

/**
 * 运营数据（分享 / 登录 / 下载）的读写。
 *
 * 这三块数据只服务总览页，和文件树没有依赖关系，因此单独成模块：
 * - `record*` 只在请求成功/失败的关键节点写一行，绝不抛错打断主流程；
 * - `get*` 返回的数据形状直接对应 `src/shared/types.ts` 里的响应类型；
 * - 时间范围一律用毫秒时间戳 + 客户端时区偏移换算，Worker 自己跑在 UTC，
 *   不能直接 `new Date().setHours(0,0,0,0)`，否则“今日”会跟着 UTC 走。
 */

/** 一条时间范围：`from` 含、`to` 含，单位毫秒。 */
export interface TimeWindow {
  from: number
  to: number
}

/** 数据库类型的展示信息，总览页卡片直接显示。 */
const DATABASE_TYPE = 'Cloudflare D1'
const DATABASE_ENGINE = 'SQLite'

const DAY_MS = 86_400_000

/* -------------------------------------------------------------------------- */
/* 请求上下文辅助                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 取客户端 IP。Cloudflare 会把真实来源写进 `CF-Connecting-IP`；本地
 * `wrangler dev` 没有这个头时依次退化到 `X-Forwarded-For` 和空串。
 */
export function clientIp(c: Context<{ Bindings: Env }>): string {
  const direct = c.req.header('cf-connecting-ip')
  if (direct !== undefined && direct.trim() !== '') {
    return direct.trim()
  }
  const forwarded = c.req.header('x-forwarded-for')
  if (forwarded !== undefined && forwarded.trim() !== '') {
    return (forwarded.split(',')[0] ?? '').trim()
  }
  return ''
}

/**
 * 把 User-Agent 压成一句人话，表格式总览里只放得下这一列。
 * 识别顺序是“先浏览器后系统”，识别不出时返回“未知设备”，不留空。
 */
export function describeDevice(userAgent: string | null | undefined): string {
  if (userAgent === undefined || userAgent === null || userAgent.trim() === '') {
    return '未知设备'
  }
  const ua = userAgent

  const browser =
    /Edg\//.test(ua)
      ? 'Edge'
      : /OPR\/|Opera/.test(ua)
        ? 'Opera'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : /curl\//i.test(ua)
                ? 'curl'
                : /WebDAV/i.test(ua)
                  ? 'WebDAV 客户端'
                  : ''

  const system =
    /Windows NT/.test(ua)
      ? 'Windows'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad|iPod/.test(ua)
          ? 'iOS'
          : /Mac OS X/.test(ua)
            ? 'macOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : ''

  if (browser !== '' && system !== '') {
    return `${browser} · ${system}`
  }
  if (browser !== '') {
    return browser
  }
  if (system !== '') {
    return system
  }
  // 只剩一串机器可读的 UA 时截断，避免表格被撑破。
  return ua.length > 32 ? `${ua.slice(0, 32)}…` : ua
}

/* -------------------------------------------------------------------------- */
/* 时间窗口                                                                    */
/* -------------------------------------------------------------------------- */

/** 把客户端时区偏移（分钟，东为正）夹到合法区间。 */
export function clampTimezoneOffset(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.min(840, Math.max(-840, Math.round(value)))
}

/** 指定时区下“今天 00:00”的时间戳。 */
export function startOfDay(now: number, timezoneOffsetMinutes: number): number {
  const offsetMs = timezoneOffsetMinutes * 60_000
  return Math.floor((now + offsetMs) / DAY_MS) * DAY_MS - offsetMs
}

/**
 * 把 `range` 换算成时间窗口。
 *
 * - `today`：同一个时区的今天 00:00 到最后一毫秒；
 * - `7d` / `30d`：含今天在内的最近 N 个自然日；
 * - `all`：从 0 开始；
 * - `custom`：调用方传入的 `from` / `to`，缺失时退回今天。
 */
export function resolveWindow(
  range: DownloadRange,
  now: number,
  timezoneOffsetMinutes: number,
  custom?: { from?: number; to?: number },
): TimeWindow {
  const offsetMs = timezoneOffsetMinutes * 60_000
  const todayStart = startOfDay(now, timezoneOffsetMinutes)
  const todayEnd = todayStart + DAY_MS - 1

  switch (range) {
    case 'today':
      return { from: todayStart, to: todayEnd }
    case '7d':
      return { from: todayStart - 6 * DAY_MS, to: todayEnd }
    case '30d':
      return { from: todayStart - 29 * DAY_MS, to: todayEnd }
    case 'all':
      return { from: 0, to: todayEnd }
    case 'custom': {
      const from = custom?.from
      const to = custom?.to
      if (from === undefined && to === undefined) {
        return { from: todayStart, to: todayEnd }
      }
      const start = typeof from === 'number' && Number.isFinite(from) ? from : todayStart
      const end = typeof to === 'number' && Number.isFinite(to) ? to : todayEnd
      // 起止写反时交换，避免管理端填反日期后统计永远是 0。
      return start <= end ? { from: start, to: end } : { from: end, to: start }
    }
    default:
      return { from: todayStart - 6 * DAY_MS, to: todayEnd }
  }
}

/* -------------------------------------------------------------------------- */
/* 写入                                                                        */
/* -------------------------------------------------------------------------- */

/** 生成主键：Workers 里 `crypto.randomUUID()` 随时可用。 */
function newId(): string {
  return crypto.randomUUID()
}

/**
 * 清理节流：记录写入很频繁，但清理没必要每次请求都做。
 * 每个 isolate 内最多每小时清理一次；多 isolate 同时清也是幂等的。
 */
const PRUNE_INTERVAL_MS = 60 * 60 * 1000

let lastPruneAt = 0

/**
 * 删除早于 `retentionDays` 的登录记录与下载记录。
 * 分享记录是业务数据，不参与清理（撤销只置标记，不删行）。
 */
export async function pruneAnalytics(
  env: Env,
  retentionDays: number,
  now = Date.now(),
): Promise<void> {
  const cutoff = now - Math.max(1, retentionDays) * DAY_MS
  const db = getDb(env)

  await db.delete(loginRecords).where(lt(loginRecords.at, cutoff))
  await db.delete(downloadRecords).where(lt(downloadRecords.at, cutoff))
}

/**
 * 到点就按站点设置里的 `analyticsRetentionDays` 清理一次。
 * 任何失败都吞掉：统计清理绝不能影响登录或下载本身。
 */
export async function maybePruneAnalytics(env: Env, now = Date.now()): Promise<void> {
  if (now - lastPruneAt < PRUNE_INTERVAL_MS) {
    return
  }
  lastPruneAt = now
  try {
    const settings = await getSiteSettings(env)
    await pruneAnalytics(env, settings.analyticsRetentionDays, now)
  } catch {
    // 忽略：下次写入时还会再试。
  }
}

/** 仅用于测试：把清理节流重置为“可以立即清理”。 */
export function resetPruneThrottle(): void {
  lastPruneAt = 0
}

/**
 * 记录一次登录尝试。审计写入失败不能影响登录本身，因此吞掉异常；
 * 调用方拿到的是“尽力记录”的语义。
 */
export async function recordLogin(
  env: Env,
  input: {
    ip: string
    userAgent: string | null
    username: string
    success: boolean
    at?: number
  },
): Promise<void> {
  try {
    await getDb(env)
      .insert(loginRecords)
      .values({
        id: newId(),
        at: input.at ?? Date.now(),
        ip: input.ip,
        device: describeDevice(input.userAgent),
        userAgent: input.userAgent,
        username: input.username,
        success: input.success ? 1 : 0,
      })
    await maybePruneAnalytics(env)
  } catch {
    // 审计表还没迁移或 D1 写入失败时，登录流程照常继续。
  }
}

/**
 * 同一客户端对同一文件的续传合并窗口（毫秒）。
 *
 * 大文件下载经常被拆成很多 Range 请求：WebDAV 客户端的分段读取、浏览器
 * 断点续传、下载器的多线程分块。这些请求属于同一次下载，如果每个请求都
 * 单独记一行、并按整个文件大小累加，统计出来的流量会成倍虚高。
 * 只要距离上一条记录不超过这个窗口，就把字节数累加到同一条记录上。
 */
export const DOWNLOAD_MERGE_WINDOW_MS = 120_000

/**
 * 记录一次下载（实际写出的字节数）。同样尽力而为，失败不影响文件下载。
 *
 * `size` 是这次请求真正传输的字节数，不是文件总大小：Range 请求只算
 * `end - start + 1`。同一次下载的后续 Range 请求在合并窗口内累加到上一条
 * 记录，所以「下载次数」等于下载会话数，而不是 HTTP 请求数。
 */
export async function recordDownload(
  env: Env,
  input: {
    path: string
    name: string
    size: number
    ip: string
    source: 'web' | 'webdav' | 'token'
    at?: number
  },
): Promise<void> {
  try {
    const db = getDb(env)
    const at = input.at ?? Date.now()
    const bytes = Number.isFinite(input.size) ? Math.max(0, Math.trunc(input.size)) : 0

    const recent = await db
      .select({ id: downloadRecords.id })
      .from(downloadRecords)
      .where(
        and(
          eq(downloadRecords.path, input.path),
          eq(downloadRecords.ip, input.ip),
          eq(downloadRecords.source, input.source),
          gte(downloadRecords.at, at - DOWNLOAD_MERGE_WINDOW_MS),
        ),
      )
      .orderBy(desc(downloadRecords.at))
      .limit(1)
      .get()

    if (recent !== undefined) {
      // 用 SQL 自增而不是读改写，并发 Range 请求不会互相覆盖。
      await db
        .update(downloadRecords)
        .set({ at, size: sql`${downloadRecords.size} + ${bytes}` })
        .where(eq(downloadRecords.id, recent.id))
    } else {
      await db.insert(downloadRecords).values({
        id: newId(),
        at,
        path: input.path,
        name: input.name,
        size: bytes,
        ip: input.ip,
        source: input.source,
      })
    }

    await maybePruneAnalytics(env)
  } catch {
    // 同上：统计数据缺失比下载失败轻得多。
  }
}

/** 记录一次分享；返回写入后的行，供接口直接回显。 */
export async function recordShare(
  env: Env,
  input: {
    path: string
    name: string
    kind: 'token' | 'public'
    expiresAt: number | null
    at?: number
  },
): Promise<ShareRow> {
  const row: ShareRow = {
    id: newId(),
    path: input.path,
    name: input.name,
    kind: input.kind,
    expiresAt: input.expiresAt,
    active: 1,
    revokedAt: null,
    createdAt: input.at ?? Date.now(),
    lastAccessAt: null,
    accessCount: 0,
  }
  await getDb(env).insert(shares).values(row)
  return row
}

/** 撤销一条分享；不存在时返回 `false`。 */
export async function revokeShare(env: Env, id: string, now = Date.now()): Promise<boolean> {
  const db = getDb(env)
  const existing = await db.select({ id: shares.id }).from(shares).where(eq(shares.id, id)).get()
  if (existing === undefined) {
    return false
  }
  await db.update(shares).set({ active: 0, revokedAt: now }).where(eq(shares.id, id))
  return true
}

/* -------------------------------------------------------------------------- */
/* 读取                                                                        */
/* -------------------------------------------------------------------------- */

/** 把一行分享记录映射成接口对象。`url` 由调用方按请求来源拼接。 */
export function mapShareRow(row: ShareRow, now = Date.now()): ShareItem {
  return {
    id: row.id,
    path: row.path,
    name: row.name,
    kind: row.kind,
    expiresAt: row.expiresAt,
    revoked: row.active !== 1,
    active: row.active === 1 && (row.expiresAt === null || row.expiresAt > now),
    createdAt: row.createdAt,
    lastAccessAt: row.lastAccessAt,
    accessCount: row.accessCount,
    url: null,
  }
}

/** 最近分享记录，按创建时间倒序。 */
export async function listShares(env: Env, limit = 20): Promise<ShareItem[]> {
  const now = Date.now()
  const rows = await getDb(env)
    .select()
    .from(shares)
    .orderBy(desc(shares.createdAt))
    .limit(limit)
    .all()
  return rows.map((row) => mapShareRow(row, now))
}

/** 总览页顶部五张卡片需要的聚合值。 */
export async function getInsightSummary(
  env: Env,
  options: { now?: number; timezoneOffsetMinutes?: number } = {},
): Promise<InsightSummary> {
  const now = options.now ?? Date.now()
  const offset = clampTimezoneOffset(options.timezoneOffsetMinutes ?? 0)
  const todayStart = startOfDay(now, offset)
  const db = getDb(env)

  const [shareRows, loginRows, lastLoginRow] = await Promise.all([
    db
      .select({
        total: count(),
        active: sql<number>`COALESCE(SUM(
          CASE WHEN ${shares.active} = 1
            AND (${shares.expiresAt} IS NULL OR ${shares.expiresAt} > ${now})
          THEN 1 ELSE 0 END), 0)`,
      })
      .from(shares)
      .get(),
    db
      .select({
        success: sql<number>`COALESCE(SUM(CASE WHEN ${loginRecords.success} = 1 THEN 1 ELSE 0 END), 0)`,
        failure: sql<number>`COALESCE(SUM(CASE WHEN ${loginRecords.success} = 0 THEN 1 ELSE 0 END), 0)`,
      })
      .from(loginRecords)
      .where(gte(loginRecords.at, todayStart))
      .get(),
    db
      .select({ at: loginRecords.at })
      .from(loginRecords)
      .where(eq(loginRecords.success, 1))
      .orderBy(desc(loginRecords.at))
      .limit(1)
      .get(),
  ])

  return {
    shareTotal: toNumber(shareRows?.total),
    shareActive: toNumber(shareRows?.active),
    databaseType: DATABASE_TYPE,
    databaseEngine: DATABASE_ENGINE,
    todayLoginSuccess: toNumber(loginRows?.success),
    todayLoginFailure: toNumber(loginRows?.failure),
    lastLoginAt: lastLoginRow?.at ?? null,
  }
}

/** 最近登录记录，按时间倒序。 */
export async function listLoginRecords(env: Env, limit = 10): Promise<LoginRecordItem[]> {
  const rows = await getDb(env)
    .select()
    .from(loginRecords)
    .orderBy(desc(loginRecords.at))
    .limit(limit)
    .all()

  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    ip: row.ip,
    device: row.device,
    username: row.username ?? '',
    success: row.success === 1,
  }))
}

/** 下载统计：区间总量 + Top 10 排行。 */
export async function getDownloadStats(
  env: Env,
  options: {
    range: DownloadRange
    now?: number
    timezoneOffsetMinutes?: number
    from?: number
    to?: number
    limit?: number
  },
): Promise<DownloadStatsResponse> {
  const now = options.now ?? Date.now()
  const offset = clampTimezoneOffset(options.timezoneOffsetMinutes ?? 0)
  const window = resolveWindow(options.range, now, offset, {
    from: options.from,
    to: options.to,
  })
  const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 10)))

  const rangeCondition =
    options.range === 'all'
      ? lte(downloadRecords.at, window.to)
      : and(gte(downloadRecords.at, window.from), lte(downloadRecords.at, window.to))

  const db = getDb(env)
  const [totals, topRows, sourceRows] = await Promise.all([
    db
      .select({
        totalCount: count(),
        totalSize: sql<number>`COALESCE(SUM(${downloadRecords.size}), 0)`,
        uniqueFiles: sql<number>`COUNT(DISTINCT ${downloadRecords.path})`,
      })
      .from(downloadRecords)
      .where(rangeCondition)
      .get(),
    db
      .select({
        path: downloadRecords.path,
        name: sql<string>`MAX(${downloadRecords.name})`,
        count: count(),
        size: sql<number>`COALESCE(SUM(${downloadRecords.size}), 0)`,
      })
      .from(downloadRecords)
      .where(rangeCondition)
      .groupBy(downloadRecords.path)
      .orderBy(desc(sql`COUNT(*)`), desc(sql`COALESCE(SUM(${downloadRecords.size}), 0)`))
      .limit(limit)
      .all(),
    db
      .select({ source: downloadRecords.source, count: count() })
      .from(downloadRecords)
      .where(rangeCondition)
      .groupBy(downloadRecords.source)
      .all(),
  ])

  const bySource = { web: 0, webdav: 0, token: 0 }
  for (const row of sourceRows) {
    if (row.source === 'web' || row.source === 'webdav' || row.source === 'token') {
      bySource[row.source] = toNumber(row.count)
    }
  }

  return {
    range: options.range,
    from: window.from,
    to: window.to,
    totalCount: toNumber(totals?.totalCount),
    totalSize: toNumber(totals?.totalSize),
    uniqueFiles: toNumber(totals?.uniqueFiles),
    bySource,
    top: topRows.map((row) => ({
      path: row.path,
      name: row.name,
      count: toNumber(row.count),
      size: toNumber(row.size),
    })),
  }
}

function toNumber(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
