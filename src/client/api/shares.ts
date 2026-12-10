import type { ShareItem, ShareKind } from '../../shared/types'
import { api } from './client'

/**
 * 分享记录接口。
 *
 * 后端只返回记录本身；token 分享的签名链接不会被存库（存了就等于泄露凭据），
 * 因此 `url` 只有公开链接才会回填。页面据此决定“复制”按钮是否可用。
 */

function toText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function toNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalize(raw: unknown, index: number): ShareItem {
  const source = (raw ?? {}) as Partial<ShareItem>
  const kind: ShareKind = source.kind === 'token' ? 'token' : 'public'
  return {
    id: toText(source.id) || `share-${index}`,
    path: toText(source.path),
    name: toText(source.name, toText(source.path, '未知文件')),
    kind,
    expiresAt: toNumberOrNull(source.expiresAt),
    revoked: source.revoked === true,
    active: source.active === true,
    createdAt: typeof source.createdAt === 'number' ? source.createdAt : 0,
    lastAccessAt: toNumberOrNull(source.lastAccessAt),
    accessCount: typeof source.accessCount === 'number' ? source.accessCount : 0,
    url: typeof source.url === 'string' && source.url !== '' ? source.url : null,
  }
}

export async function fetchShares(limit = 100): Promise<ShareItem[]> {
  const raw = await api.get<{ items?: unknown }>(`/api/shares?limit=${limit}`)
  const items = Array.isArray(raw?.items) ? raw.items : []
  return items.map((item, index) => normalize(item, index))
}

/** 撤销一条分享；已撤销或不存在时后端返回 404，由调用方提示。 */
export async function revokeShare(id: string): Promise<void> {
  await api.post(`/api/shares/${encodeURIComponent(id)}/revoke`)
}
