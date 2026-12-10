import type {
  ReadmeNote,
  ReadmeNoteSummary,
  ReadmePosition,
  ResolvedReadmeNote,
} from '../../shared/types'
import { api } from './client'

/**
 * 目录说明接口。
 *
 * 说明内容存在数据库里；浏览目录时用 `fetchReadmeNotesForPath(path)` 拿“实际
 * 生效”的说明（每个位置最多一条：顶部 / 底部 / 弹窗）。
 */

export const README_POSITIONS: readonly ReadmePosition[] = ['top', 'bottom', 'popup']

function toText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function toNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function normalizePosition(value: unknown): ReadmePosition {
  return value === 'bottom' || value === 'popup' ? value : 'top'
}

function normalizeNote(raw: unknown): ReadmeNote | null {
  if (raw === null || typeof raw !== 'object') {
    return null
  }
  const source = raw as Partial<ReadmeNote>
  if (typeof source.id !== 'string' || typeof source.path !== 'string') {
    return null
  }
  return {
    id: source.id,
    path: source.path,
    name: toText(source.name, source.path),
    content: toText(source.content),
    position: normalizePosition(source.position),
    recursive: source.recursive === true,
    createdAt: toNumber(source.createdAt),
    updatedAt: toNumber(source.updatedAt),
  }
}

/** 某个目录实际生效的说明（按 top → bottom → popup 排序，最多三条）。 */
export async function fetchReadmeNotesForPath(
  path: string,
): Promise<ResolvedReadmeNote[]> {
  const raw = await api.get<{ notes?: unknown }>(
    `/api/readme-note?path=${encodeURIComponent(path)}`,
  )
  const items = Array.isArray(raw?.notes) ? raw.notes : []
  return items
    .map((item) => {
      const note = normalizeNote(item)
      if (note === null) {
        return null
      }
      const source = (item ?? {}) as Partial<ResolvedReadmeNote>
      return { ...note, sourcePath: toText(source.sourcePath, note.path) }
    })
    .filter((note): note is ResolvedReadmeNote => note !== null)
    .sort(
      (left, right) =>
        README_POSITIONS.indexOf(left.position) - README_POSITIONS.indexOf(right.position),
    )
}

/** 管理端列表（只有摘要，不含全文）。 */
export async function fetchReadmeNotes(): Promise<ReadmeNoteSummary[]> {
  const raw = await api.get<{ items?: unknown }>('/api/readme-notes')
  const items = Array.isArray(raw?.items) ? raw.items : []
  return items.map((item, index) => {
    const source = (item ?? {}) as Partial<ReadmeNoteSummary>
    return {
      id: toText(source.id) || `note-${index}`,
      path: toText(source.path),
      name: toText(source.name, toText(source.path, '/')),
      position: normalizePosition(source.position),
      recursive: source.recursive === true,
      updatedAt: toNumber(source.updatedAt),
      excerpt: toText(source.excerpt),
    }
  })
}

/** 单条完整内容，编辑时回显。 */
export async function fetchReadmeNoteDetail(id: string): Promise<ReadmeNote> {
  const raw = await api.get<{ note?: unknown }>(
    `/api/readme-notes/${encodeURIComponent(id)}`,
  )
  const note = normalizeNote(raw?.note)
  if (note === null) {
    throw new Error('目录说明不存在')
  }
  return note
}

export interface ReadmeNoteInput {
  path: string
  content: string
  position: ReadmePosition
  recursive: boolean
}

export async function createReadmeNote(input: ReadmeNoteInput): Promise<ReadmeNote> {
  const raw = await api.post<{ note?: unknown }>('/api/readme-notes', input)
  const note = normalizeNote(raw?.note)
  if (note === null) {
    throw new Error('保存后没有返回目录说明内容')
  }
  return note
}

export async function updateReadmeNote(
  id: string,
  input: ReadmeNoteInput,
): Promise<ReadmeNote> {
  const raw = await api.put<{ note?: unknown }>(
    `/api/readme-notes/${encodeURIComponent(id)}`,
    input,
  )
  const note = normalizeNote(raw?.note)
  if (note === null) {
    throw new Error('保存后没有返回目录说明内容')
  }
  return note
}

export async function deleteReadmeNote(id: string): Promise<void> {
  await api.del(`/api/readme-notes/${encodeURIComponent(id)}`)
}
