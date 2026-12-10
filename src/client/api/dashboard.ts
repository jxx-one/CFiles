import type {
  DownloadRankItem,
  DownloadRange,
  DownloadStatsResponse,
  InsightSummary,
  LoginRecordItem,
  ShareItem,
} from '../../shared/types'
import { api } from './client'

/**
 * 总览页专用接口。
 *
 * 后端返回的字段一律经过这里归一化：旧版本服务端、失败降级或字段改名时，
 * 页面拿到的是稳定形状，不会出现 `undefined` 被渲染成 “NaN”。
 */

function toNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function toText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function normalizeSummary(raw: unknown): InsightSummary {
  const source = (raw ?? {}) as Partial<InsightSummary>
  return {
    shareTotal: toNumber(source.shareTotal),
    shareActive: toNumber(source.shareActive),
    databaseType: toText(source.databaseType, '未知'),
    databaseEngine: toText(source.databaseEngine, ''),
    todayLoginSuccess: toNumber(source.todayLoginSuccess),
    todayLoginFailure: toNumber(source.todayLoginFailure),
    lastLoginAt:
      typeof source.lastLoginAt === 'number' && Number.isFinite(source.lastLoginAt)
        ? source.lastLoginAt
        : null,
  }
}

function normalizeLogin(raw: unknown, index: number): LoginRecordItem {
  const source = (raw ?? {}) as Partial<LoginRecordItem>
  return {
    id: toText(source.id) || `login-${index}`,
    at: toNumber(source.at),
    ip: toText(source.ip),
    device: toText(source.device, '未知设备'),
    username: toText(source.username),
    success: source.success === true,
  }
}

function normalizeRank(raw: unknown): DownloadRankItem {
  const source = (raw ?? {}) as Partial<DownloadRankItem>
  return {
    path: toText(source.path),
    name: toText(source.name, toText(source.path, '未知文件')),
    count: toNumber(source.count),
    size: toNumber(source.size),
  }
}

function normalizeDownloads(raw: unknown, range: DownloadRange): DownloadStatsResponse {
  const source = (raw ?? {}) as Partial<DownloadStatsResponse>
  const top = Array.isArray(source.top) ? source.top.slice(0, 10).map(normalizeRank) : []
  const bySource = (source.bySource ?? {}) as Partial<DownloadStatsResponse['bySource']>
  return {
    range: (source.range ?? range) as DownloadRange,
    from: toNumber(source.from),
    to: toNumber(source.to),
    totalCount: toNumber(source.totalCount),
    totalSize: toNumber(source.totalSize),
    uniqueFiles: toNumber(source.uniqueFiles),
    bySource: {
      web: toNumber(bySource.web),
      webdav: toNumber(bySource.webdav),
      token: toNumber(bySource.token),
    },
    top,
  }
}

/** 浏览器时区相对 UTC 的偏移（分钟，东为正），后端用它算“今日”。 */
export function timezoneOffsetMinutes(): number {
  return -new Date().getTimezoneOffset()
}

export async function fetchInsightSummary(): Promise<InsightSummary> {
  const raw = await api.get<unknown>(
    `/api/insights/summary?tzOffset=${timezoneOffsetMinutes()}`,
  )
  return normalizeSummary(raw)
}

export async function fetchLoginRecords(limit = 10): Promise<LoginRecordItem[]> {
  const raw = await api.get<{ items?: unknown }>(`/api/insights/logins?limit=${limit}`)
  const items = Array.isArray(raw?.items) ? raw.items : []
  return items.map((item, index) => normalizeLogin(item, index))
}

export async function fetchDownloadStats(options: {
  range: DownloadRange
  from?: number
  to?: number
}): Promise<DownloadStatsResponse> {
  const params = new URLSearchParams({
    range: options.range,
    tzOffset: String(timezoneOffsetMinutes()),
  })
  if (options.from !== undefined) {
    params.set('from', String(options.from))
  }
  if (options.to !== undefined) {
    params.set('to', String(options.to))
  }
  const raw = await api.get<unknown>(`/api/insights/downloads?${params.toString()}`)
  return normalizeDownloads(raw, options.range)
}

/** 生成分享链接并记入分享表；`url` 是可直接复制给访客的地址。 */
export async function createShare(
  path: string,
  kind: 'token' | 'public',
): Promise<{ share: ShareItem | null; url: string; expiresAt: number | null }> {
  const raw = await api.post<{
    share?: ShareItem
    url?: unknown
    expiresAt?: unknown
  }>('/api/shares', { path, kind })
  return {
    share: (raw?.share ?? null) as ShareItem | null,
    url: toText(raw?.url),
    expiresAt:
      typeof raw?.expiresAt === 'number' && Number.isFinite(raw.expiresAt)
        ? raw.expiresAt
        : null,
  }
}
