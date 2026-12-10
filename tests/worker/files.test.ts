import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import {
  type EntryRecord,
  createFolder,
  createTextFile,
  deleteEntry,
  moveEntry,
  readTextContent,
  renameEntry,
  resolvePath,
  setFolderPublic,
  writeTextContent,
} from '../../src/worker/files/crud'

const ADMIN_PASSWORD = env.CFILES_ADMIN_PASSWORD
const ORIGIN = 'https://example.com'
const TWO_MIB = 2 * 1024 * 1024

/** Basic Auth header for the administrator (the username is ignored). */
function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Basic ${btoa(`admin:${ADMIN_PASSWORD}`)}`,
    ...extra,
  }
}

interface RequestOptions {
  origin?: string | null
  auth?: boolean
}

/**
 * Sends a JSON request to the Worker. `origin: null` omits the Origin header;
 * `auth: false` sends no credentials. A string body is sent verbatim so tests
 * can exercise malformed JSON.
 */
async function sendJson(
  method: string,
  path: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (options.auth !== false) {
    Object.assign(headers, authHeaders())
  }
  if (options.origin !== null) {
    headers.Origin = options.origin ?? ORIGIN
  }

  return SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

/** Returns the current number of rows in `files` (the root row counts). */
async function countFileRows(): Promise<number> {
  const row = await env.CFILES_DB.prepare('SELECT COUNT(*) AS n FROM files').first<{ n: number }>()
  return row?.n ?? 0
}

/** Returns the raw row for a stored path, or `null` when it is missing. */
async function readRow(id: string): Promise<{ id: string; parent_id: string; name: string } | null> {
  return env.CFILES_DB.prepare('SELECT id, parent_id, name FROM files WHERE id = ?')
    .bind(id)
    .first<{ id: string; parent_id: string; name: string }>()
}

/** True when the R2 object exists. */
async function r2Exists(key: string): Promise<boolean> {
  return (await env.CFILES_BUCKET.head(key)) !== null
}

/** Creates a file under `parentPath` and returns its record. */
async function makeTextFile(
  parentPath: string,
  name: string,
  content: string,
): Promise<EntryRecord> {
  return createTextFile(env, parentPath, name, content)
}

describe('resolvePath', () => {
  it('returns the root record for /', async () => {
    const root = await resolvePath(env, '/')

    expect(root).not.toBeNull()
    expect(root).toMatchObject({
      id: 'root',
      parentId: '',
      name: '',
      kind: 'folder',
      size: 0,
      contentType: null,
      r2Key: null,
      etag: null,
      isPublic: false,
      path: '/',
    })
  })

  it('returns null for a missing entry', async () => {
    await expect(resolvePath(env, '/missing')).resolves.toBeNull()
  })

  it('rejects . and .. path segments with INVALID_PATH', async () => {
    for (const path of ['/a/../b', '/.', '/..', '/a/./b']) {
      await expect(resolvePath(env, path)).rejects.toMatchObject({
        name: 'ApiError',
        code: 'INVALID_PATH',
        status: 400,
      })
    }
  })

  it('walks nested folders and rebuilds the path from stored names', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Notes')
    await makeTextFile('/Docs/Notes', 'Readme.TXT', 'hello')

    const entry = await resolvePath(env, '/docs/notes/readme.txt')

    expect(entry).not.toBeNull()
    expect(entry?.name).toBe('Readme.TXT')
    expect(entry?.path).toBe('/Docs/Notes/Readme.TXT')
  })

  it('returns null when a parent segment is a file', async () => {
    await makeTextFile('/', 'a.txt', 'x')

    await expect(resolvePath(env, '/a.txt/child')).resolves.toBeNull()
  })
})

describe('createFolder', () => {
  it('creates a folder row with the expected defaults', async () => {
    const entry = await createFolder(env, '/', 'Docs')

    expect(entry).toMatchObject({
      parentId: 'root',
      name: 'Docs',
      kind: 'folder',
      size: 0,
      contentType: null,
      r2Key: null,
      etag: null,
      isPublic: false,
      path: '/Docs',
    })
    expect(entry.createdAt).toBeGreaterThan(0)
    expect(entry.updatedAt).toBe(entry.createdAt)

    const row = await readRow(entry.id)
    expect(row).toMatchObject({ parent_id: 'root', name: 'Docs' })
  })

  it('creates nested folders', async () => {
    await createFolder(env, '/', 'Docs')

    const entry = await createFolder(env, '/Docs', '子目录')

    expect(entry.path).toBe('/Docs/子目录')
  })

  it('returns 404 when the parent does not exist', async () => {
    await expect(createFolder(env, '/nope', 'x')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
  })

  it('returns 400 NOT_A_FOLDER when the parent is a file', async () => {
    await makeTextFile('/', 'a.txt', 'x')

    await expect(createFolder(env, '/a.txt', 'child')).rejects.toMatchObject({
      code: 'NOT_A_FOLDER',
      status: 400,
    })
  })

  it('rejects an empty file name', async () => {
    await expect(createFolder(env, '/', '')).rejects.toMatchObject({
      code: 'INVALID_NAME',
      status: 400,
    })
  })

  it('rejects root-reserved names only at the root', async () => {
    await expect(createFolder(env, '/', 'api')).rejects.toMatchObject({
      code: 'INVALID_NAME',
      status: 400,
    })

    await createFolder(env, '/', 'Docs')
    await expect(createFolder(env, '/Docs', 'api')).resolves.toMatchObject({
      name: 'api',
      path: '/Docs/api',
    })
  })

  it('returns 409 NAME_CONFLICT for a case-insensitive duplicate', async () => {
    await createFolder(env, '/', 'Docs')

    await expect(createFolder(env, '/', 'docs')).rejects.toMatchObject({
      code: 'NAME_CONFLICT',
      status: 409,
    })
  })
})

describe('createTextFile', () => {
  it('stores content in R2 and records size, contentType and etag', async () => {
    const content = '你好，CFiles'
    const entry = await makeTextFile('/', 'note.txt', content)

    expect(entry).toMatchObject({
      parentId: 'root',
      name: 'note.txt',
      kind: 'file',
      contentType: 'text/plain; charset=utf-8',
      size: new TextEncoder().encode(content).length,
      isPublic: false,
      path: '/note.txt',
    })
    expect(entry.r2Key).toBe(`objects/${entry.id}`)
    expect(entry.etag).toMatch(/^[0-9a-f]{32}$/)

    const object = await env.CFILES_BUCKET.get(entry.r2Key ?? '')
    expect(object).not.toBeNull()
    expect(await object?.text()).toBe(content)
  })

  it('computes size from UTF-8 bytes, not characters', async () => {
    const entry = await makeTextFile('/', 'cn.txt', '中文')

    expect(entry.size).toBe(6)
  })

  it('accepts exactly 2 MiB of content', async () => {
    const content = 'a'.repeat(TWO_MIB)
    const entry = await makeTextFile('/', 'big.txt', content)

    expect(entry.size).toBe(TWO_MIB)
  })

  it('rejects content larger than 2 MiB with 413 CONTENT_TOO_LARGE', async () => {
    await expect(makeTextFile('/', 'too-big.txt', 'a'.repeat(TWO_MIB + 1))).rejects.toMatchObject({
      code: 'CONTENT_TOO_LARGE',
      status: 413,
    })
    // Nothing was persisted.
    await expect(resolvePath(env, '/too-big.txt')).resolves.toBeNull()
  })

  it('returns 409 for a duplicate name', async () => {
    await makeTextFile('/', 'a.txt', 'x')

    await expect(makeTextFile('/', 'A.TXT', 'y')).rejects.toMatchObject({
      code: 'NAME_CONFLICT',
      status: 409,
    })
  })

  it('rejects a missing parent or a file parent', async () => {
    await expect(makeTextFile('/nope', 'a.txt', 'x')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await makeTextFile('/', 'parent.txt', 'x')
    await expect(makeTextFile('/parent.txt', 'a.txt', 'x')).rejects.toMatchObject({
      code: 'NOT_A_FOLDER',
    })
  })
})

describe('renameEntry', () => {
  it('renames an entry and returns the new path', async () => {
    await createFolder(env, '/', 'Docs')
    await makeTextFile('/Docs', 'old.txt', 'x')

    const renamed = await renameEntry(env, '/Docs/old.txt', 'new.txt')

    expect(renamed.name).toBe('new.txt')
    expect(renamed.path).toBe('/Docs/new.txt')
    await expect(resolvePath(env, '/Docs/old.txt')).resolves.toBeNull()
    await expect(resolvePath(env, '/Docs/new.txt')).resolves.toMatchObject({ name: 'new.txt' })
  })

  it('returns the record unchanged when the nameKey is unchanged', async () => {
    const entry = await createFolder(env, '/', 'Docs')

    const renamed = await renameEntry(env, '/Docs', 'docs')

    expect(renamed).toEqual(entry)
  })

  it('rejects renaming the root with ROOT_PROTECTED', async () => {
    await expect(renameEntry(env, '/', 'x')).rejects.toMatchObject({
      code: 'ROOT_PROTECTED',
      status: 400,
    })
  })

  it('returns 404 when the source is missing', async () => {
    await expect(renameEntry(env, '/nope', 'x')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
  })

  it('returns 409 on a name collision', async () => {
    await createFolder(env, '/', 'a')
    await createFolder(env, '/', 'b')

    await expect(renameEntry(env, '/a', 'B')).rejects.toMatchObject({
      code: 'NAME_CONFLICT',
      status: 409,
    })
  })

  it('validates root-reserved names against the source parent', async () => {
    await createFolder(env, '/', 'Docs')

    await expect(renameEntry(env, '/Docs', 'api')).rejects.toMatchObject({
      code: 'INVALID_NAME',
      status: 400,
    })

    await createFolder(env, '/Docs', 'inner')
    await expect(renameEntry(env, '/Docs/inner', 'api')).resolves.toMatchObject({
      path: '/Docs/api',
    })
  })
})

describe('moveEntry', () => {
  it('moves a file to another folder and recomputes its path', async () => {
    await createFolder(env, '/', 'Docs')
    const file = await makeTextFile('/', 'a.txt', 'x')

    const moved = await moveEntry(env, '/a.txt', '/Docs')

    expect(moved.id).toBe(file.id)
    expect(moved.parentId).not.toBe('root')
    expect(moved.path).toBe('/Docs/a.txt')
    await expect(resolvePath(env, '/a.txt')).resolves.toBeNull()
    await expect(resolvePath(env, '/Docs/a.txt')).resolves.toMatchObject({ id: file.id })
  })

  it('moves a folder with its subtree', async () => {
    await createFolder(env, '/', 'Docs')
    await makeTextFile('/Docs', 'a.txt', 'x')
    await createFolder(env, '/', 'Archive')

    const moved = await moveEntry(env, '/Docs', '/Archive')

    expect(moved.path).toBe('/Archive/Docs')
    await expect(resolvePath(env, '/Archive/Docs/a.txt')).resolves.toMatchObject({
      path: '/Archive/Docs/a.txt',
    })
  })

  it('rejects moving the root', async () => {
    await createFolder(env, '/', 'Docs')

    await expect(moveEntry(env, '/', '/Docs')).rejects.toMatchObject({
      code: 'ROOT_PROTECTED',
      status: 400,
    })
  })

  it('returns 404 for a missing source or destination', async () => {
    await expect(moveEntry(env, '/nope', '/')).rejects.toMatchObject({ code: 'NOT_FOUND' })

    await createFolder(env, '/', 'Docs')
    await expect(moveEntry(env, '/Docs', '/nope')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('returns 400 NOT_A_FOLDER when the destination is a file', async () => {
    await makeTextFile('/', 'a.txt', 'x')
    await makeTextFile('/', 'b.txt', 'y')

    await expect(moveEntry(env, '/a.txt', '/b.txt')).rejects.toMatchObject({
      code: 'NOT_A_FOLDER',
      status: 400,
    })
  })

  it('rejects moving a folder into itself or its own subtree', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Sub')

    await expect(moveEntry(env, '/Docs', '/Docs')).rejects.toMatchObject({
      code: 'INVALID_MOVE',
      status: 400,
    })
    await expect(moveEntry(env, '/Docs', '/Docs/Sub')).rejects.toMatchObject({
      code: 'INVALID_MOVE',
      status: 400,
    })
  })

  it('returns the record unchanged when the parent is unchanged', async () => {
    const entry = await createFolder(env, '/', 'Docs')

    await expect(moveEntry(env, '/Docs', '/')).resolves.toEqual(entry)
  })

  it('returns 409 on a destination name collision', async () => {
    await createFolder(env, '/', 'Docs')
    await makeTextFile('/', 'a.txt', 'x')
    await makeTextFile('/Docs', 'a.txt', 'y')

    await expect(moveEntry(env, '/a.txt', '/Docs')).rejects.toMatchObject({
      code: 'NAME_CONFLICT',
      status: 409,
    })
  })

  it('rejects moving a nested entry with a root-reserved name to the root', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'api')

    await expect(moveEntry(env, '/Docs/api', '/')).rejects.toMatchObject({
      code: 'INVALID_NAME',
      status: 400,
    })
    // The entry stayed where it was and never appeared at the root.
    await expect(resolvePath(env, '/Docs/api')).resolves.toMatchObject({ name: 'api' })
    await expect(resolvePath(env, '/api')).resolves.toBeNull()
  })

  it('still moves a normally named entry to the root', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'normal')

    const moved = await moveEntry(env, '/Docs/normal', '/')

    expect(moved.path).toBe('/normal')
    await expect(resolvePath(env, '/normal')).resolves.toMatchObject({ name: 'normal' })
  })
})

describe('deleteEntry', () => {
  it('recursively deletes the subtree rows and R2 objects', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Sub')
    const first = await makeTextFile('/Docs', 'a.txt', 'a')
    const second = await makeTextFile('/Docs/Sub', 'b.txt', 'b')
    const keep = await makeTextFile('/', 'keep.txt', 'keep')

    const before = await countFileRows()
    await deleteEntry(env, '/Docs')

    expect(await countFileRows()).toBe(before - 4)
    await expect(resolvePath(env, '/Docs')).resolves.toBeNull()
    await expect(resolvePath(env, '/Docs/Sub/b.txt')).resolves.toBeNull()
    expect(await r2Exists(first.r2Key ?? '')).toBe(false)
    expect(await r2Exists(second.r2Key ?? '')).toBe(false)
    expect(await r2Exists(keep.r2Key ?? '')).toBe(true)
    await expect(readRow(first.id)).resolves.toBeNull()
  })

  it('deletes a single file', async () => {
    const file = await makeTextFile('/', 'a.txt', 'x')

    await deleteEntry(env, '/a.txt')

    await expect(readRow(file.id)).resolves.toBeNull()
    expect(await r2Exists(file.r2Key ?? '')).toBe(false)
  })

  it('rejects deleting the root', async () => {
    await expect(deleteEntry(env, '/')).rejects.toMatchObject({
      code: 'ROOT_PROTECTED',
      status: 400,
    })
  })

  it('returns 404 for a missing entry', async () => {
    await expect(deleteEntry(env, '/nope')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('setFolderPublic', () => {
  it('toggles a folder and persists the flag', async () => {
    const folder = await createFolder(env, '/', 'Docs')

    const publicEntry = await setFolderPublic(env, '/Docs', true)

    expect(publicEntry.isPublic).toBe(true)
    expect(publicEntry.path).toBe('/Docs')
    const row = await env.CFILES_DB.prepare('SELECT is_public FROM files WHERE id = ?')
      .bind(folder.id)
      .first<{ is_public: number }>()
    expect(row?.is_public).toBe(1)

    await expect(setFolderPublic(env, '/Docs', false)).resolves.toMatchObject({ isPublic: false })
  })

  it('rejects toggling the root folder with ROOT_PROTECTED', async () => {
    await expect(setFolderPublic(env, '/', true)).rejects.toMatchObject({
      code: 'ROOT_PROTECTED',
      status: 400,
    })
    const root = await resolvePath(env, '/')
    expect(root?.isPublic).toBe(false)
  })

  it('rejects files with NOT_A_FOLDER', async () => {
    await makeTextFile('/', 'a.txt', 'x')

    await expect(setFolderPublic(env, '/a.txt', true)).rejects.toMatchObject({
      code: 'NOT_A_FOLDER',
      status: 400,
    })
  })

  it('returns 404 for a missing entry', async () => {
    await expect(setFolderPublic(env, '/nope', true)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('readTextContent / writeTextContent', () => {
  it('reads UTF-8 content with updatedAt and etag', async () => {
    const entry = await makeTextFile('/', 'note.txt', '第一行\n第二行')

    const result = await readTextContent(env, '/note.txt')

    expect(result.content).toBe('第一行\n第二行')
    expect(result.updatedAt).toBe(entry.updatedAt)
    expect(result.etag).toBe(entry.etag)
  })

  it('rejects folders, missing entries and oversized files', async () => {
    await createFolder(env, '/', 'Docs')
    await expect(readTextContent(env, '/Docs')).rejects.toMatchObject({
      code: 'NOT_A_FOLDER',
      status: 400,
    })
    await expect(readTextContent(env, '/nope')).rejects.toMatchObject({ code: 'NOT_FOUND' })

    const big = await makeTextFile('/', 'big.txt', 'a'.repeat(TWO_MIB))
    await env.CFILES_DB.prepare('UPDATE files SET size = ? WHERE id = ?')
      .bind(TWO_MIB + 1, big.id)
      .run()
    await expect(readTextContent(env, '/big.txt')).rejects.toMatchObject({
      code: 'CONTENT_TOO_LARGE',
      status: 413,
    })
  })

  it('returns 404 NOT_FOUND when the R2 object is missing', async () => {
    const entry = await makeTextFile('/', 'note.txt', 'x')
    await env.CFILES_BUCKET.delete(entry.r2Key ?? '')

    await expect(readTextContent(env, '/note.txt')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    })
  })

  it('rejects invalid UTF-8 with NOT_TEXT', async () => {
    const entry = await makeTextFile('/', 'note.txt', 'x')
    await env.CFILES_BUCKET.put(entry.r2Key ?? '', new Uint8Array([0xff, 0xfe, 0xfd]))

    await expect(readTextContent(env, '/note.txt')).rejects.toMatchObject({
      code: 'NOT_TEXT',
      status: 400,
    })
  })

  it('writes content and updates size, etag and updatedAt', async () => {
    const entry = await makeTextFile('/', 'note.txt', 'old')
    const before = await readTextContent(env, '/note.txt')

    const updated = await writeTextContent(env, '/note.txt', '新内容', before.updatedAt)

    expect(updated.size).toBe(new TextEncoder().encode('新内容').length)
    expect(updated.etag).not.toBe(entry.etag)
    expect(updated.contentType).toBe('text/plain; charset=utf-8')
    const after = await readTextContent(env, '/note.txt')
    expect(after.content).toBe('新内容')
    expect(after.etag).toBe(updated.etag)
  })

  it('returns 409 EDIT_CONFLICT when baseUpdatedAt is stale', async () => {
    await makeTextFile('/', 'note.txt', 'old')

    await expect(writeTextContent(env, '/note.txt', 'new', 0)).rejects.toMatchObject({
      code: 'EDIT_CONFLICT',
      status: 409,
    })
  })

  it('rejects oversized writes and folder writes', async () => {
    const entry = await makeTextFile('/', 'note.txt', 'x')
    const { updatedAt } = await readTextContent(env, '/note.txt')

    await expect(writeTextContent(env, '/note.txt', 'a'.repeat(TWO_MIB + 1), updatedAt)).rejects.toMatchObject(
      { code: 'CONTENT_TOO_LARGE', status: 413 },
    )

    await createFolder(env, '/', 'Docs')
    await expect(writeTextContent(env, '/Docs', 'x', 0)).rejects.toMatchObject({
      code: 'NOT_A_FOLDER',
    })
    expect(entry.id).toBeTruthy()
  })

  it('returns 404 for a missing entry', async () => {
    await expect(writeTextContent(env, '/nope', 'x', 0)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })
})

describe('file routes', () => {
  it('POST /api/folder creates a folder and returns 201', async () => {
    const response = await sendJson('POST', '/api/folder', { parentPath: '/', name: 'Docs' })

    expect(response.status).toBe(201)
    const body = (await response.json()) as { entry: EntryRecord }
    expect(body.entry).toMatchObject({ name: 'Docs', kind: 'folder', path: '/Docs' })
  })

  it('POST /api/text-file creates a text file and returns 201', async () => {
    const response = await sendJson('POST', '/api/text-file', {
      parentPath: '/',
      name: 'note.txt',
      content: 'hello',
    })

    expect(response.status).toBe(201)
    const body = (await response.json()) as { entry: EntryRecord }
    expect(body.entry).toMatchObject({
      name: 'note.txt',
      kind: 'file',
      size: 5,
      contentType: 'text/plain; charset=utf-8',
    })
  })

  it('PATCH /api/file chains rename, move and public toggle', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/', 'Archive')
    await createFolder(env, '/Archive', 'Sub')
    const file = await makeTextFile('/Docs', 'note.txt', 'x')

    const response = await sendJson('PATCH', '/api/file', {
      path: '/Docs/note.txt',
      name: 'renamed.txt',
      parentPath: '/Archive/Sub',
    })

    expect(response.status).toBe(200)
    const body = (await response.json()) as { entry: EntryRecord }
    expect(body.entry).toMatchObject({ id: file.id, name: 'renamed.txt', path: '/Archive/Sub/renamed.txt' })

    const toggled = await sendJson('PATCH', '/api/file', { path: '/Archive', isPublic: true })
    expect(toggled.status).toBe(200)
    await expect(toggled.json()).resolves.toMatchObject({ entry: { isPublic: true } })
  })

  it('PATCH /api/file rejects isPublic on a file with NOT_A_FOLDER', async () => {
    await makeTextFile('/', 'note.txt', 'x')

    const response = await sendJson('PATCH', '/api/file', { path: '/note.txt', isPublic: true })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_A_FOLDER' } })
  })

  it('PATCH /api/file rejects moving a root-reserved name to the root', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'api')

    const response = await sendJson('PATCH', '/api/file', {
      path: '/Docs/api',
      parentPath: '/',
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_NAME' } })
    await expect(resolvePath(env, '/Docs/api')).resolves.toMatchObject({ name: 'api' })
    await expect(resolvePath(env, '/api')).resolves.toBeNull()
  })

  it('DELETE /api/file deletes and returns 204 with no body', async () => {
    await makeTextFile('/', 'note.txt', 'x')

    const response = await SELF.fetch(`${ORIGIN}/api/file?path=${encodeURIComponent('/note.txt')}`, {
      method: 'DELETE',
      headers: authHeaders({ Origin: ORIGIN }),
    })

    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    await expect(resolvePath(env, '/note.txt')).resolves.toBeNull()
  })

  it('POST /api/files/batch-delete deletes every selected entry', async () => {
    await createFolder(env, '/', 'Docs')
    await makeTextFile('/Docs', 'a.txt', 'a')
    await makeTextFile('/', 'b.txt', 'b')

    const response = await sendJson('POST', '/api/files/batch-delete', {
      paths: ['/Docs', '/b.txt'],
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      deleted: ['/Docs', '/b.txt'],
      failed: [],
    })
    await expect(resolvePath(env, '/Docs')).resolves.toBeNull()
    await expect(resolvePath(env, '/b.txt')).resolves.toBeNull()
  })

  it('POST /api/files/batch-delete keeps only the outermost selection', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Notes')
    await makeTextFile('/Docs/Notes', 'a.txt', 'a')

    const response = await sendJson('POST', '/api/files/batch-delete', {
      paths: ['/Docs', '/Docs/Notes', '/Docs/Notes/a.txt', '/Docs/Notes/a.txt'],
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      deleted: ['/Docs'],
      failed: [],
    })
    await expect(resolvePath(env, '/Docs/Notes/a.txt')).resolves.toBeNull()
  })

  it('POST /api/files/batch-delete reports a missing path and deletes the rest', async () => {
    await makeTextFile('/', 'a.txt', 'a')

    const response = await sendJson('POST', '/api/files/batch-delete', {
      paths: ['/nope', '/a.txt'],
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      deleted: ['/a.txt'],
      failed: [{ path: '/nope', message: '文件或文件夹不存在' }],
    })
  })

  it('POST /api/files/batch-delete rejects the root and malformed bodies', async () => {
    const root = await sendJson('POST', '/api/files/batch-delete', {
      paths: ['/', '/a'],
    })
    expect(root.status).toBe(400)
    await expect(root.json()).resolves.toMatchObject({ error: { code: 'ROOT_PROTECTED' } })

    const empty = await sendJson('POST', '/api/files/batch-delete', { paths: [] })
    expect(empty.status).toBe(400)
    await expect(empty.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })

    const notArray = await sendJson('POST', '/api/files/batch-delete', { paths: '/a' })
    expect(notArray.status).toBe(400)

    const badItem = await sendJson('POST', '/api/files/batch-delete', { paths: ['/a', 1] })
    expect(badItem.status).toBe(400)

    const tooMany = await sendJson('POST', '/api/files/batch-delete', {
      paths: Array.from({ length: 501 }, (_, index) => `/f${index}`),
    })
    expect(tooMany.status).toBe(400)
  })

  it('POST /api/files/batch-move moves every selected entry', async () => {
    await createFolder(env, '/', 'Docs')
    await makeTextFile('/', 'a.txt', 'a')
    await createFolder(env, '/', 'Target')

    const response = await sendJson('POST', '/api/files/batch-move', {
      paths: ['/a.txt', '/Docs'],
      parentPath: '/Target',
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      moved: [
        { from: '/a.txt', to: '/Target/a.txt' },
        { from: '/Docs', to: '/Target/Docs' },
      ],
      failed: [],
    })
    await expect(resolvePath(env, '/Target/a.txt')).resolves.toMatchObject({
      kind: 'file',
    })
    await expect(resolvePath(env, '/Target/Docs')).resolves.toMatchObject({
      kind: 'folder',
    })
  })

  it('POST /api/files/batch-move reports per-entry failures', async () => {
    await createFolder(env, '/', 'Target')
    await makeTextFile('/', 'a.txt', 'a')
    await makeTextFile('/Target', 'a.txt', 'existing')
    await createFolder(env, '/', 'Docs')

    const response = await sendJson('POST', '/api/files/batch-move', {
      paths: ['/a.txt', '/Docs', '/nope'],
      parentPath: '/Target',
    })

    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      moved: Array<{ from: string; to: string }>
      failed: Array<{ path: string; message: string }>
    }
    expect(body.moved).toEqual([{ from: '/Docs', to: '/Target/Docs' }])
    expect(body.failed.map((item) => item.path).sort()).toEqual(['/a.txt', '/nope'])
    // 冲突的那一条必须原地保留，不能被“移动”掉。
    await expect(resolvePath(env, '/a.txt')).resolves.toMatchObject({ kind: 'file' })
  })

  it('POST /api/files/batch-move validates the target folder', async () => {
    const missing = await sendJson('POST', '/api/files/batch-move', {
      paths: ['/a'],
      parentPath: '/nope',
    })
    expect(missing.status).toBe(404)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } })

    await makeTextFile('/', 'a.txt', 'a')
    const notFolder = await sendJson('POST', '/api/files/batch-move', {
      paths: ['/a.txt'],
      parentPath: '/a.txt',
    })
    expect(notFolder.status).toBe(400)
    await expect(notFolder.json()).resolves.toMatchObject({
      error: { code: 'NOT_A_FOLDER' },
    })

    const noTarget = await sendJson('POST', '/api/files/batch-move', {
      paths: ['/a.txt'],
    })
    expect(noTarget.status).toBe(400)
    await expect(noTarget.json()).resolves.toMatchObject({
      error: { code: 'INVALID_BODY' },
    })
  })

  it('GET /api/content returns the text and PUT /api/content updates it', async () => {
    const file = await makeTextFile('/', 'note.txt', 'old')

    const read = await SELF.fetch(`${ORIGIN}/api/content?path=${encodeURIComponent('/note.txt')}`, {
      headers: authHeaders(),
    })
    expect(read.status).toBe(200)
    const readBody = (await read.json()) as { content: string; updatedAt: number; etag: string }
    expect(readBody.content).toBe('old')
    expect(readBody.updatedAt).toBe(file.updatedAt)

    const write = await sendJson('PUT', '/api/content', {
      path: '/note.txt',
      content: 'new',
      baseUpdatedAt: readBody.updatedAt,
    })
    expect(write.status).toBe(200)
    await expect(write.json()).resolves.toMatchObject({ entry: { size: 3 } })

    const stale = await sendJson('PUT', '/api/content', {
      path: '/note.txt',
      content: 'again',
      baseUpdatedAt: readBody.updatedAt,
    })
    expect(stale.status).toBe(409)
    await expect(stale.json()).resolves.toMatchObject({ error: { code: 'EDIT_CONFLICT' } })
  })

  it('returns 400 INVALID_BODY for malformed JSON and wrong field types', async () => {
    const malformed = await sendJson('POST', '/api/folder', '{not json')
    expect(malformed.status).toBe(400)
    await expect(malformed.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })

    const missing = await sendJson('POST', '/api/text-file', { parentPath: '/' })
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })

    const wrongType = await sendJson('PATCH', '/api/file', { path: '/x', name: 123 })
    expect(wrongType.status).toBe(400)
    await expect(wrongType.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })

    const empty = await sendJson('PATCH', '/api/file', {})
    expect(empty.status).toBe(400)

    const noPath = await SELF.fetch(`${ORIGIN}/api/content`, { headers: authHeaders() })
    expect(noPath.status).toBe(400)
    await expect(noPath.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })
  })

  it('returns 404 from PATCH when the path is missing', async () => {
    const response = await sendJson('PATCH', '/api/file', { path: '/nope', name: 'x' })

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } })
  })

  it('rejects guests with 401 on every route', async () => {
    const requests: Array<Promise<Response>> = [
      sendJson('POST', '/api/folder', { parentPath: '/', name: 'x' }, { auth: false }),
      sendJson('POST', '/api/text-file', { parentPath: '/', name: 'x', content: '' }, { auth: false }),
      sendJson('PATCH', '/api/file', { path: '/x', name: 'y' }, { auth: false }),
      SELF.fetch(`${ORIGIN}/api/file?path=/x`, { method: 'DELETE' }),
      sendJson('POST', '/api/files/batch-delete', { paths: ['/x'] }, { auth: false }),
      sendJson(
        'POST',
        '/api/files/batch-move',
        { paths: ['/x'], parentPath: '/' },
        { auth: false },
      ),
      SELF.fetch(`${ORIGIN}/api/content?path=/x`),
      sendJson('PUT', '/api/content', { path: '/x', content: '', baseUpdatedAt: 0 }, { auth: false }),
    ]

    const responses = await Promise.all(requests)
    for (const response of responses) {
      expect(response.status).toBe(401)
    }
  })

  it('rejects cross-origin mutations with 403', async () => {
    const responses = await Promise.all([
      sendJson('POST', '/api/folder', { parentPath: '/', name: 'x' }, { origin: 'https://evil.example' }),
      sendJson(
        'POST',
        '/api/text-file',
        { parentPath: '/', name: 'x', content: '' },
        { origin: 'https://evil.example' },
      ),
      sendJson('PATCH', '/api/file', { path: '/x', name: 'y' }, { origin: 'https://evil.example' }),
      SELF.fetch(`${ORIGIN}/api/file?path=/x`, {
        method: 'DELETE',
        headers: authHeaders({ Origin: 'https://evil.example' }),
      }),
      sendJson(
        'POST',
        '/api/files/batch-delete',
        { paths: ['/x'] },
        { origin: 'https://evil.example' },
      ),
      sendJson(
        'POST',
        '/api/files/batch-move',
        { paths: ['/x'], parentPath: '/' },
        { origin: 'https://evil.example' },
      ),
      sendJson(
        'PUT',
        '/api/content',
        { path: '/x', content: '', baseUpdatedAt: 0 },
        { origin: 'https://evil.example' },
      ),
    ])

    for (const response of responses) {
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'FORBIDDEN' } })
    }
  })
})
