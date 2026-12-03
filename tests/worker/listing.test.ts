import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { canPreview } from '../../src/shared/preview'
import { issueSession } from '../../src/worker/auth'
import {
  createFolder,
  createTextFile,
  resolvePath,
  setFolderPublic,
  type EntryRecord,
} from '../../src/worker/files/crud'
import {
  canRead,
  getEntry,
  getStats,
  listDirectory,
  listPublicRoots,
  searchEntries,
} from '../../src/worker/files/listing'

const ORIGIN = 'https://example.com'

/** Returns a valid admin session cookie pair (`cfiles_session=<token>`). */
async function adminCookie(): Promise<string> {
  return (await issueSession(env)).split(';')[0] ?? ''
}

interface FetchOptions {
  admin?: boolean
}

/** Fetches a route with an optional admin session cookie. */
async function fetchRoute(path: string, options: FetchOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.admin === true) {
    headers.Cookie = await adminCookie()
  }
  return SELF.fetch(`${ORIGIN}${path}`, { headers })
}

/** Creates a folder and optionally marks it public. */
async function makeFolder(parentPath: string, name: string, isPublic = false): Promise<EntryRecord> {
  const folder = await createFolder(env, parentPath, name)
  if (isPublic) {
    return setFolderPublic(env, folder.path, true)
  }
  return folder
}

interface FileOptions {
  contentType?: string
  size?: number
  updatedAt?: number
  content?: string
}

/** Creates a text file, then overrides metadata columns for listing/stats tests. */
async function makeFile(
  parentPath: string,
  name: string,
  options: FileOptions = {},
): Promise<EntryRecord> {
  const created = await createTextFile(env, parentPath, name, options.content ?? 'x')
  const assignments: string[] = []
  const values: Array<string | number> = []
  if (options.contentType !== undefined) {
    assignments.push('content_type = ?')
    values.push(options.contentType)
  }
  if (options.size !== undefined) {
    assignments.push('size = ?')
    values.push(options.size)
  }
  if (options.updatedAt !== undefined) {
    assignments.push('updated_at = ?')
    values.push(options.updatedAt)
  }
  if (assignments.length > 0) {
    await env.CFILES_DB.prepare(`UPDATE files SET ${assignments.join(', ')} WHERE id = ?`)
      .bind(...values, created.id)
      .run()
  }
  const updated = await resolvePath(env, created.path)
  if (updated === null) {
    throw new Error(`file ${created.path} disappeared`)
  }
  return updated
}

/** Names of a listing result in order. */
function names(items: Array<{ name: string }>): string[] {
  return items.map((item) => item.name)
}

/** Resolves a non-null entry or throws (keeps the tests readable). */
async function mustResolve(path: string): Promise<EntryRecord> {
  const entry = await resolvePath(env, path)
  if (entry === null) {
    throw new Error(`expected ${path} to exist`)
  }
  return entry
}

describe('canPreview', () => {
  it('allows common passive extensions', () => {
    expect(canPreview('photo.PNG', null)).toBe(true)
    expect(canPreview('clip.mp4', null)).toBe(true)
    expect(canPreview('song.mp3', null)).toBe(true)
    expect(canPreview('paper.pdf', null)).toBe(true)
    expect(canPreview('notes.txt', null)).toBe(true)
    expect(canPreview('main.ts', null)).toBe(true)
    expect(canPreview('font.woff2', null)).toBe(true)
    expect(canPreview('.env', null)).toBe(true)
  })

  it('rejects active content regardless of contentType', () => {
    expect(canPreview('page.html', 'text/plain')).toBe(false)
    expect(canPreview('page.htm', null)).toBe(false)
    expect(canPreview('icon.svg', 'image/svg+xml')).toBe(false)
    expect(canPreview('data.xml', 'text/xml')).toBe(false)
    expect(canPreview('page.xhtml', null)).toBe(false)
  })

  it('falls back to contentType when the extension is unknown', () => {
    expect(canPreview('blob', 'text/plain; charset=utf-8')).toBe(true)
    expect(canPreview('blob', 'image/png')).toBe(true)
    expect(canPreview('blob', 'image/svg+xml')).toBe(false)
    expect(canPreview('blob', 'video/mp4')).toBe(true)
    expect(canPreview('blob', 'audio/mpeg')).toBe(true)
    expect(canPreview('blob', 'application/pdf')).toBe(true)
    expect(canPreview('blob', 'font/woff2')).toBe(true)
    expect(canPreview('blob', 'text/html')).toBe(false)
    expect(canPreview('blob', 'text/xml')).toBe(false)
    expect(canPreview('blob', 'application/octet-stream')).toBe(false)
  })

  it('returns false for folders and unknown files', () => {
    expect(canPreview('folder', null)).toBe(false)
    expect(canPreview('archive.tar.gz', 'application/gzip')).toBe(false)
    expect(canPreview('noextension', null)).toBe(false)
  })
})

describe('listPublicRoots', () => {
  it('returns public folders with no public ancestor, sorted by name key', async () => {
    await makeFolder('/', 'PubA', true)
    await makeFolder('/PubA', 'Sub', true)
    await makeFolder('/', 'Private')
    await makeFolder('/Private', 'PubC', true)

    const roots = await listPublicRoots(env)

    expect(names(roots)).toEqual(['PubA', 'PubC'])
    expect(roots[0]).toMatchObject({
      name: 'PubA',
      path: '/PubA',
      kind: 'folder',
      isPublic: true,
      inheritedPublic: false,
      canPreview: false,
    })
    expect(roots[1]).toMatchObject({
      name: 'PubC',
      path: '/Private/PubC',
      isPublic: true,
      inheritedPublic: false,
    })
  })

  it('treats top-level folders as public roots when the root row is public', async () => {
    await makeFolder('/', 'Top1')
    await makeFolder('/', 'Top2', true)
    await makeFolder('/Top1', 'Inner')
    await env.CFILES_DB.prepare("UPDATE files SET is_public = 1 WHERE id = 'root'").run()

    const roots = await listPublicRoots(env)

    expect(names(roots)).toEqual(['Top1', 'Top2'])
    expect(roots.map((root) => root.path)).toEqual(['/Top1', '/Top2'])
    expect(roots.every((root) => root.kind === 'folder')).toBe(true)
  })
})

describe('listDirectory for guests', () => {
  it('shows only top-level public folders at the root', async () => {
    await makeFolder('/', 'PubA', true)
    await makeFolder('/', 'Hidden')
    await makeFolder('/Hidden', 'PubC', true)

    const result = await listDirectory(env, '/', { isAdmin: false })

    expect(result).toMatchObject({
      path: '/',
      breadcrumb: [],
      publicRoot: null,
      readme: null,
      total: 2,
      page: 1,
      pageSize: 100,
    })
    expect(names(result.items)).toEqual(['PubA', 'PubC'])
    expect(result.items.every((item) => item.inheritedPublic === false)).toBe(true)
  })

  it('paginates the public roots', async () => {
    await makeFolder('/', 'PubA', true)
    await makeFolder('/', 'PubB', true)
    await makeFolder('/', 'PubC', true)

    const second = await listDirectory(env, '/', { isAdmin: false, page: 2, pageSize: 2 })

    expect(second.total).toBe(3)
    expect(names(second.items)).toEqual(['PubC'])
  })

  it('lists a public subtree with a public-root breadcrumb and README', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFolder('/Pub', 'Sub')
    await makeFile('/Pub', 'README.md', { content: '# hi' })
    await makeFile('/Pub', 'a.txt')
    await makeFile('/Pub/Sub', 'nested.txt')

    const result = await listDirectory(env, '/pub', { isAdmin: false })

    expect(result).toMatchObject({
      path: '/Pub',
      publicRoot: '/Pub',
      breadcrumb: [{ name: 'Pub', path: '/Pub' }],
      readme: { name: 'README.md', path: '/Pub/README.md' },
      total: 3,
    })
    // Folders first, then nameKey order.
    expect(names(result.items)).toEqual(['Sub', 'a.txt', 'README.md'])
    expect(result.items.every((item) => item.inheritedPublic)).toBe(true)
    expect(result.items[0]).toMatchObject({
      name: 'Sub',
      kind: 'folder',
      isPublic: false,
      canPreview: false,
    })
    expect(result.items[1]).toMatchObject({ name: 'a.txt', canPreview: true })
    expect(result.items[2]).toMatchObject({ name: 'README.md', canPreview: true })
  })

  it('lets guests read children of a public folder even when the child is private', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFolder('/Pub', 'Secret')
    await makeFile('/Pub/Secret', 'inside.txt')

    const result = await listDirectory(env, '/Pub/Secret', { isAdmin: false })

    expect(result.publicRoot).toBe('/Pub')
    expect(result.breadcrumb).toEqual([
      { name: 'Pub', path: '/Pub' },
      { name: 'Secret', path: '/Pub/Secret' },
    ])
    expect(names(result.items)).toEqual(['inside.txt'])
    expect(result.items[0]?.inheritedPublic).toBe(true)
  })

  it('uses the nearest public root, including the directory itself', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFolder('/Pub', 'Nested', true)
    await makeFile('/Pub/Nested', 'deep.txt')

    const nested = await listDirectory(env, '/Pub/Nested', { isAdmin: false })
    expect(nested.publicRoot).toBe('/Pub/Nested')
    expect(nested.breadcrumb).toEqual([{ name: 'Nested', path: '/Pub/Nested' }])

    const deeper = await listDirectory(env, '/Pub', { isAdmin: false })
    expect(deeper.publicRoot).toBe('/Pub')
  })

  it('hides a nested public root path behind its public root on listing', async () => {
    await makeFolder('/', 'Private')
    await makeFolder('/Private', 'PubB', true)
    await makeFile('/Private/PubB', 'x.txt')

    const result = await listDirectory(env, '/Private/PubB', { isAdmin: false })

    expect(result.publicRoot).toBe('/Private/PubB')
    expect(result.breadcrumb).toEqual([{ name: 'PubB', path: '/Private/PubB' }])
    expect(result.items[0]?.path).toBe('/Private/PubB/x.txt')
  })

  it('matches README.md case-insensitively', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFile('/Pub', 'ReadMe.MD', { content: '# hi' })

    const result = await listDirectory(env, '/Pub', { isAdmin: false })

    expect(result.readme).toEqual({ name: 'ReadMe.MD', path: '/Pub/ReadMe.MD' })
  })

  it('matches README.txt and prefers it over a bare README', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFile('/Pub', 'README.txt', { content: '# txt' })
    await makeFile('/Pub', 'readme')

    const result = await listDirectory(env, '/Pub', { isAdmin: false })

    expect(result.readme).toEqual({
      name: 'README.txt',
      path: '/Pub/README.txt',
    })
  })

  it('prefers README.md over README.txt and bare README', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFile('/Pub', 'README', { content: '# bare' })
    await makeFile('/Pub', 'README.txt', { content: '# txt' })
    await makeFile('/Pub', 'readme.md', { content: '# md' })

    const result = await listDirectory(env, '/Pub', { isAdmin: false })

    expect(result.readme).toEqual({ name: 'readme.md', path: '/Pub/readme.md' })
  })

  it('falls back to a bare README', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFile('/Pub', 'README', { content: '# bare' })

    const result = await listDirectory(env, '/Pub', { isAdmin: false })

    expect(result.readme).toEqual({ name: 'README', path: '/Pub/README' })
  })

  it('does not treat a folder named README.md as the README', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFolder('/Pub', 'readme.md')

    const result = await listDirectory(env, '/Pub', { isAdmin: false })

    expect(result.readme).toBeNull()
  })

  it('does not treat a folder named readme.txt as the README', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFolder('/Pub', 'readme.txt')

    const result = await listDirectory(env, '/Pub', { isAdmin: false })

    expect(result.readme).toBeNull()
  })

  it('returns 404 for private and missing paths', async () => {
    await makeFolder('/', 'Private')
    await makeFile('/Private', 'secret.txt')

    await expect(listDirectory(env, '/Private', { isAdmin: false })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
    await expect(listDirectory(env, '/Private/secret.txt', { isAdmin: false })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
    await expect(listDirectory(env, '/missing', { isAdmin: false })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
  })
})

describe('listDirectory for admins', () => {
  it('lists the root with an empty breadcrumb and no public root', async () => {
    await makeFolder('/', 'Private')
    await makeFile('/', 'note.txt')

    const result = await listDirectory(env, '/', { isAdmin: true })

    expect(result).toMatchObject({ path: '/', breadcrumb: [], publicRoot: null })
    expect(names(result.items)).toEqual(['Private', 'note.txt'])
  })

  it('shows every breadcrumb segment and private paths', async () => {
    await makeFolder('/', 'Private')
    await makeFolder('/Private', 'PubC', true)
    await makeFile('/Private/PubC', 'x.txt')

    const result = await listDirectory(env, '/private/pubc', { isAdmin: true })

    expect(result).toMatchObject({
      path: '/Private/PubC',
      publicRoot: null,
      breadcrumb: [
        { name: 'Private', path: '/Private' },
        { name: 'PubC', path: '/Private/PubC' },
      ],
    })
    expect(result.items.every((item) => item.inheritedPublic)).toBe(true)
  })
})

describe('listDirectory sorting and pagination', () => {
  async function buildSortFixture(): Promise<void> {
    await makeFolder('/', 'Sort')
    await makeFolder('/Sort', 'zeta')
    await makeFolder('/Sort', 'Alpha')
    await makeFile('/Sort', 'b.txt', { size: 10, updatedAt: 2_000 })
    await makeFile('/Sort', 'a.txt', { size: 20, updatedAt: 1_000 })
    await makeFile('/Sort', 'c.txt', { size: 5, updatedAt: 3_000 })
  }

  it('keeps folders first under name ascending and descending', async () => {
    await buildSortFixture()

    const ascending = await listDirectory(env, '/Sort', { isAdmin: true, pageSize: 500 })
    expect(names(ascending.items)).toEqual(['Alpha', 'zeta', 'a.txt', 'b.txt', 'c.txt'])

    const descending = await listDirectory(env, '/Sort', {
      isAdmin: true,
      pageSize: 500,
      order: 'desc',
    })
    expect(names(descending.items)).toEqual(['zeta', 'Alpha', 'c.txt', 'b.txt', 'a.txt'])
  })

  it('keeps folders first under size and updatedAt sorting', async () => {
    await buildSortFixture()

    const bySize = await listDirectory(env, '/Sort', {
      isAdmin: true,
      pageSize: 500,
      sort: 'size',
      order: 'desc',
    })
    expect(names(bySize.items)).toEqual(['Alpha', 'zeta', 'a.txt', 'b.txt', 'c.txt'])

    const byUpdated = await listDirectory(env, '/Sort', {
      isAdmin: true,
      pageSize: 500,
      sort: 'updatedAt',
      order: 'desc',
    })
    expect(names(byUpdated.items)).toEqual(['Alpha', 'zeta', 'c.txt', 'b.txt', 'a.txt'])
  })

  it('sorts names by nameKey so case does not matter', async () => {
    await makeFolder('/', 'Sort')
    await makeFile('/Sort', 'B.txt')
    await makeFile('/Sort', 'a.txt')

    const result = await listDirectory(env, '/Sort', { isAdmin: true, pageSize: 500 })
    expect(names(result.items)).toEqual(['a.txt', 'B.txt'])
  })

  it('paginates with totals and returns an empty page past the end', async () => {
    await buildSortFixture()

    const first = await listDirectory(env, '/Sort', { isAdmin: true, page: 1, pageSize: 2 })
    expect(first.total).toBe(5)
    expect(names(first.items)).toEqual(['Alpha', 'zeta'])

    const third = await listDirectory(env, '/Sort', { isAdmin: true, page: 3, pageSize: 2 })
    expect(third.total).toBe(5)
    expect(names(third.items)).toEqual(['c.txt'])

    const beyond = await listDirectory(env, '/Sort', { isAdmin: true, page: 9, pageSize: 2 })
    expect(beyond.total).toBe(5)
    expect(beyond.items).toEqual([])
  })

  it('rejects invalid paging and sorting with INVALID_QUERY', async () => {
    await makeFolder('/', 'Sort')

    for (const opts of [
      { page: 0 },
      { page: -1 },
      { page: 1.5 },
      { page: Number.NaN },
      { pageSize: 0 },
      { pageSize: 501 },
      { pageSize: 1.5 },
      { sort: 'date' },
      { order: 'up' },
    ] as const) {
      await expect(
        listDirectory(env, '/Sort', { isAdmin: true, ...opts }),
      ).rejects.toMatchObject({ code: 'INVALID_QUERY', status: 400 })
    }
  })

  it('uses the configured page size by default', async () => {
    await makeFolder('/', 'Many')
    for (let index = 0; index < 12; index += 1) {
      await makeFile('/Many', `f${String(index).padStart(2, '0')}.txt`)
    }

    await env.CFILES_DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('site', ?, ?)",
    )
      .bind(JSON.stringify({ pageSize: 10 }), Date.now())
      .run()
    const { clearSettingsCache } = await import('../../src/worker/settings')
    clearSettingsCache()

    const result = await listDirectory(env, '/Many', { isAdmin: true })
    expect(result.pageSize).toBe(10)
    expect(result.total).toBe(12)
    expect(result.items).toHaveLength(10)

    clearSettingsCache()
  })
})

describe('searchEntries', () => {
  async function buildSearchFixture(): Promise<void> {
    await makeFolder('/', 'Private')
    await makeFolder('/Private', 'PubB', true)
    await makeFolder('/Private/PubB', 'sub')
    await makeFile('/Private/PubB', 'x.md', { updatedAt: 3_000 })
    await makeFile('/Private/PubB/sub', 'x2.md', { updatedAt: 2_000 })
    await makeFile('/Private', 'secret-x.md', { updatedAt: 4_000 })
    await makeFolder('/', 'Public2', true)
    await makeFile('/Public2', 'y.md', { updatedAt: 1_000 })
  }

  it('returns an empty result for a blank query', async () => {
    const result = await searchEntries(env, '   ', { isAdmin: false })

    expect(result).toEqual({ q: '', items: [], total: 0, page: 1, pageSize: 100 })
  })

  it('gives admins every match with the full navigable path as displayPath', async () => {
    await buildSearchFixture()

    const result = await searchEntries(env, 'X', { isAdmin: true })

    expect(result.q).toBe('X')
    expect(result.total).toBe(3)
    expect(names(result.items)).toEqual(['secret-x.md', 'x.md', 'x2.md'])
    expect(result.items.every((item) => item.displayPath === item.path)).toBe(true)
    expect(result.items.map((item) => item.path)).toEqual([
      '/Private/secret-x.md',
      '/Private/PubB/x.md',
      '/Private/PubB/sub/x2.md',
    ])
  })

  it('filters guest results to readable subtrees and strips private ancestors', async () => {
    await buildSearchFixture()

    const result = await searchEntries(env, 'x', { isAdmin: false })

    expect(result.total).toBe(2)
    expect(names(result.items)).toEqual(['x.md', 'x2.md'])
    expect(result.items.map((item) => item.path)).toEqual([
      '/Private/PubB/x.md',
      '/Private/PubB/sub/x2.md',
    ])
    expect(result.items.map((item) => item.displayPath)).toEqual([
      '/PubB/x.md',
      '/PubB/sub/x2.md',
    ])
  })

  it('keeps the full path as displayPath for a top-level public root', async () => {
    await buildSearchFixture()

    const result = await searchEntries(env, 'y', { isAdmin: false })

    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({
      name: 'y.md',
      path: '/Public2/y.md',
      displayPath: '/Public2/y.md',
    })
  })

  it('paginates admin and guest results', async () => {
    await buildSearchFixture()

    const adminSecond = await searchEntries(env, 'x', { isAdmin: true, page: 2, pageSize: 2 })
    expect(adminSecond.total).toBe(3)
    expect(names(adminSecond.items)).toEqual(['x2.md'])

    const guestSecond = await searchEntries(env, 'x', { isAdmin: false, page: 2, pageSize: 1 })
    expect(guestSecond.total).toBe(2)
    expect(names(guestSecond.items)).toEqual(['x2.md'])
  })

  it('rejects invalid paging with INVALID_QUERY', async () => {
    for (const opts of [
      { page: 0 },
      { pageSize: 501 },
      { pageSize: 0 },
    ] as const) {
      await expect(searchEntries(env, 'x', { isAdmin: true, ...opts })).rejects.toMatchObject({
        code: 'INVALID_QUERY',
        status: 400,
      })
    }
  })
})

describe('getStats', () => {
  it('aggregates counts, sizes and MIME buckets', async () => {
    await makeFolder('/', 'Media', true)
    await makeFolder('/', 'Docs')
    await makeFolder('/', 'Empty')
    await makeFile('/Media', 'pic.png', { contentType: 'image/png', size: 100 })
    await makeFile('/Media', 'clip.mp4', { contentType: 'video/mp4', size: 200 })
    await makeFile('/Media', 'song.mp3', { contentType: 'audio/mpeg', size: 300 })
    await makeFile('/Docs', 'paper.pdf', { contentType: 'application/pdf', size: 400 })
    await makeFile('/Docs', 'report.docx', {
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 500,
    })
    await makeFile('/Docs', 'readme.txt', { contentType: 'text/plain; charset=utf-8', size: 600 })
    await makeFile('/Docs', 'data.json', { contentType: 'application/json', size: 700 })
    await makeFile('/', 'other.bin', { contentType: 'application/octet-stream', size: 800 })

    const stats = await getStats(env)

    expect(stats).toMatchObject({
      fileCount: 8,
      folderCount: 3,
      totalSize: 3600,
      publicFolderCount: 1,
      byType: {
        images: 100,
        videos: 200,
        audio: 300,
        documents: 2200,
        other: 800,
      },
    })
  })

  it('returns the ten most recently updated files with paths and flags', async () => {
    await makeFolder('/', 'Media', true)
    for (let index = 1; index <= 12; index += 1) {
      await makeFile('/Media', `f${String(index).padStart(2, '0')}.txt`, {
        updatedAt: 1_000 + index,
      })
    }

    const stats = await getStats(env)

    expect(stats.recent).toHaveLength(10)
    expect(stats.recent.map((item) => item.name)).toEqual([
      'f12.txt',
      'f11.txt',
      'f10.txt',
      'f09.txt',
      'f08.txt',
      'f07.txt',
      'f06.txt',
      'f05.txt',
      'f04.txt',
      'f03.txt',
    ])
    expect(stats.recent[0]).toMatchObject({
      path: '/Media/f12.txt',
      kind: 'file',
      inheritedPublic: true,
      isPublic: false,
      canPreview: true,
    })
  })
})

describe('canRead', () => {
  it('allows admins, the root, and public subtrees only', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFolder('/Pub', 'Child')
    await makeFile('/Pub/Child', 'x.txt')
    await makeFolder('/', 'Private')
    await makeFile('/Private', 'secret.txt')

    const root = await mustResolve('/')
    const pub = await mustResolve('/Pub')
    const child = await mustResolve('/Pub/Child')
    const file = await mustResolve('/Pub/Child/x.txt')
    const privateFolder = await mustResolve('/Private')
    const secret = await mustResolve('/Private/secret.txt')

    await expect(canRead(env, root, false)).resolves.toBe(true)
    await expect(canRead(env, pub, false)).resolves.toBe(true)
    await expect(canRead(env, child, false)).resolves.toBe(true)
    await expect(canRead(env, file, false)).resolves.toBe(true)
    await expect(canRead(env, privateFolder, false)).resolves.toBe(false)
    await expect(canRead(env, secret, false)).resolves.toBe(false)
    await expect(canRead(env, secret, true)).resolves.toBe(true)
  })
})

describe('getEntry', () => {
  it('maps a single entry with preview and inheritance flags', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFile('/Pub', 'photo.png', { contentType: 'image/png' })

    const entry = await getEntry(env, '/Pub/photo.png', false)

    expect(entry).toMatchObject({
      name: 'photo.png',
      path: '/Pub/photo.png',
      kind: 'file',
      isPublic: false,
      inheritedPublic: true,
      canPreview: true,
    })
  })

  it('returns 404 for missing and unreadable paths', async () => {
    await makeFolder('/', 'Private')
    await makeFile('/Private', 'secret.txt')

    await expect(getEntry(env, '/Private/secret.txt', false)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
    await expect(getEntry(env, '/missing', true)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
  })
})

describe('listing routes', () => {
  it('GET /api/list serves guests the public root and admins everything', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFolder('/', 'Private')

    const guest = await fetchRoute('/api/list?path=/')
    expect(guest.status).toBe(200)
    await expect(guest.json()).resolves.toMatchObject({
      path: '/',
      publicRoot: null,
      total: 1,
      items: [{ name: 'Pub' }],
    })

    const admin = await fetchRoute('/api/list?path=/', { admin: true })
    expect(admin.status).toBe(200)
    const adminBody = (await admin.json()) as { items: Array<{ name: string }> }
    expect(adminBody.items.map((item) => item.name)).toEqual(['Private', 'Pub'])
  })

  it('GET /api/list returns 404 for guest private paths and 400 for missing path', async () => {
    await makeFolder('/', 'Private')

    const privatePath = await fetchRoute('/api/list?path=/Private')
    expect(privatePath.status).toBe(404)
    await expect(privatePath.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } })

    const missing = await fetchRoute('/api/list')
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'INVALID_QUERY' } })
  })

  it('GET /api/list rejects invalid query values', async () => {
    await makeFolder('/', 'Pub', true)

    for (const query of [
      'path=/&page=0',
      'path=/&page=abc',
      'path=/&pageSize=501',
      'path=/&pageSize=0',
      'path=/&sort=date',
      'path=/&order=up',
    ]) {
      const response = await fetchRoute(`/api/list?${query}`)
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_QUERY' } })
    }
  })

  it('GET /api/public-roots returns the public roots', async () => {
    await makeFolder('/', 'PubA', true)
    await makeFolder('/', 'Hidden')

    const response = await fetchRoute('/api/public-roots')
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      items: [{ name: 'PubA', path: '/PubA', inheritedPublic: false }],
    })
  })

  it('GET /api/search filters guests and pages admins', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFile('/Pub', 'x.md')
    await makeFolder('/', 'Private')
    await makeFile('/Private', 'secret-x.md')

    const guest = await fetchRoute('/api/search?q=x')
    expect(guest.status).toBe(200)
    const guestBody = (await guest.json()) as { total: number; items: Array<{ displayPath: string }> }
    expect(guestBody.total).toBe(1)
    expect(guestBody.items[0]?.displayPath).toBe('/Pub/x.md')

    const admin = await fetchRoute('/api/search?q=x', { admin: true })
    expect(admin.status).toBe(200)
    await expect(admin.json()).resolves.toMatchObject({ total: 2 })

    const missing = await fetchRoute('/api/search')
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'INVALID_QUERY' } })

    const invalid = await fetchRoute('/api/search?q=x&page=0')
    expect(invalid.status).toBe(400)
    await expect(invalid.json()).resolves.toMatchObject({ error: { code: 'INVALID_QUERY' } })
  })

  it('GET /api/stats requires an admin session', async () => {
    const guest = await fetchRoute('/api/stats')
    expect(guest.status).toBe(401)
    await expect(guest.json()).resolves.toMatchObject({ error: { code: 'UNAUTHORIZED' } })

    const admin = await fetchRoute('/api/stats', { admin: true })
    expect(admin.status).toBe(200)
    await expect(admin.json()).resolves.toMatchObject({
      fileCount: 0,
      folderCount: 0,
      totalSize: 0,
      publicFolderCount: 0,
      recent: [],
    })
  })

  it('GET /api/file serves readable entries and hides private ones from guests', async () => {
    await makeFolder('/', 'Pub', true)
    await makeFile('/Pub', 'a.txt')
    await makeFolder('/', 'Private')
    await makeFile('/Private', 'secret.txt')

    const guest = await fetchRoute('/api/file?path=/Pub/a.txt')
    expect(guest.status).toBe(200)
    await expect(guest.json()).resolves.toMatchObject({
      entry: { path: '/Pub/a.txt', inheritedPublic: true, canPreview: true },
    })

    const hidden = await fetchRoute('/api/file?path=/Private/secret.txt')
    expect(hidden.status).toBe(404)
    await expect(hidden.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } })

    const admin = await fetchRoute('/api/file?path=/Private/secret.txt', { admin: true })
    expect(admin.status).toBe(200)

    const missing = await fetchRoute('/api/file')
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'INVALID_QUERY' } })

    const absent = await fetchRoute('/api/file?path=/nope')
    expect(absent.status).toBe(404)
  })
})
