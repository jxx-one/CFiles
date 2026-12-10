import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { issueSession } from '../../src/worker/auth'
import { createFolder, createTextFile, setFolderPublic } from '../../src/worker/files/crud'
import { README_MAX_BYTES } from '../../src/worker/readmes'
import { clearSettingsCache, saveSiteSettings } from '../../src/worker/settings'

const ORIGIN = 'https://example.com'

/** Returns a valid admin session cookie pair (`cfiles_session=<token>`). */
async function adminCookie(): Promise<string> {
  return (await issueSession(env)).split(';')[0] ?? ''
}

interface FetchOptions {
  admin?: boolean
  method?: string
  body?: unknown
}

/** Fetches a route with an optional admin session cookie and JSON body. */
async function fetchRoute(path: string, options: FetchOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (options.admin === true) {
    headers.Cookie = await adminCookie()
  }
  const method = options.method ?? 'GET'
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    headers['Origin'] = ORIGIN
  } else if (method !== 'GET') {
    headers['Origin'] = ORIGIN
  }
  return SELF.fetch(`${ORIGIN}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}

/** Creates a folder under `parentPath` (optionally public) and returns its path. */
async function makeFolder(name: string, isPublic = false, parentPath = '/'): Promise<string> {
  const folder = await createFolder(env, parentPath, name)
  if (isPublic) {
    await setFolderPublic(env, folder.path, true)
  }
  return folder.path
}

interface CreateNoteInput {
  path: string
  content?: string
  position?: 'top' | 'bottom' | 'popup'
  recursive?: boolean
}

/** Creates one directory note through the admin API and returns its id. */
async function createNote(input: CreateNoteInput): Promise<{ id: string; path: string; position: string }> {
  const response = await fetchRoute('/api/readme-notes', {
    admin: true,
    method: 'POST',
    body: {
      path: input.path,
      content: input.content ?? '# 目录说明',
      position: input.position ?? 'top',
      recursive: input.recursive ?? false,
    },
  })
  expect(response.status).toBe(201)
  const body = (await response.json()) as {
    note: { id: string; path: string; position: string }
  }
  return body.note
}

interface ResolvedNote {
  position: string
  sourcePath: string
  content: string
}

/** Resolves the effective notes for a path. */
async function resolveNotes(path: string, admin = true): Promise<ResolvedNote[]> {
  const response = await fetchRoute(
    `/api/readme-note?path=${encodeURIComponent(path)}`,
    { admin },
  )
  expect(response.status).toBe(200)
  const body = (await response.json()) as { notes: ResolvedNote[] }
  return body.notes
}

describe('目录说明 CRUD', () => {
  it('requires an admin session for the management endpoints', async () => {
    expect((await fetchRoute('/api/readme-notes')).status).toBe(401)

    const created = await fetchRoute('/api/readme-notes', {
      method: 'POST',
      body: { path: '/', content: '# x' },
    })
    expect(created.status).toBe(401)
  })

  it('creates a note for a folder and lists it with position and excerpt', async () => {
    const folderPath = await makeFolder('Docs')
    const note = await createNote({
      path: folderPath,
      content: '# 说明\n\n这里是正文。',
      position: 'bottom',
    })

    expect(note.path).toBe('/Docs')
    expect(note.position).toBe('bottom')

    const list = (await (
      await fetchRoute('/api/readme-notes', { admin: true })
    ).json()) as {
      items: { path: string; position: string; excerpt: string; recursive: boolean }[]
    }

    expect(list.items).toHaveLength(1)
    expect(list.items[0]).toMatchObject({ path: '/Docs', position: 'bottom', recursive: false })
    expect(list.items[0]?.excerpt).toContain('说明')

    const detail = (await (
      await fetchRoute(`/api/readme-notes/${note.id}`, { admin: true })
    ).json()) as { note: { content: string; position: string } }
    expect(detail.note.content).toContain('这里是正文')
    expect(detail.note.position).toBe('bottom')
  })

  it('allows one note per position and rejects a duplicate position', async () => {
    const folderPath = await makeFolder('Docs')
    await createNote({ path: folderPath, position: 'top' })
    await createNote({ path: folderPath, position: 'bottom' })
    await createNote({ path: folderPath, position: 'popup' })

    const duplicate = await fetchRoute('/api/readme-notes', {
      admin: true,
      method: 'POST',
      body: { path: '/Docs', content: '# again', position: 'top' },
    })
    expect(duplicate.status).toBe(409)
    await expect(duplicate.json()).resolves.toMatchObject({
      error: { code: 'README_EXISTS' },
    })

    const list = (await (
      await fetchRoute('/api/readme-notes', { admin: true })
    ).json()) as { items: { position: string }[] }
    expect(list.items.map((item) => item.position)).toEqual(['top', 'bottom', 'popup'])
  })

  it('rejects a missing folder, a file path, an unknown position and empty content', async () => {
    const folderPath = await makeFolder('Docs')
    await createNote({ path: folderPath })

    const missing = await fetchRoute('/api/readme-notes', {
      admin: true,
      method: 'POST',
      body: { path: '/nope', content: '# x' },
    })
    expect(missing.status).toBe(404)

    await createTextFile(env, '/', 'file.txt', 'x')
    const onFile = await fetchRoute('/api/readme-notes', {
      admin: true,
      method: 'POST',
      body: { path: '/file.txt', content: '# x' },
    })
    expect(onFile.status).toBe(400)
    await expect(onFile.json()).resolves.toMatchObject({
      error: { code: 'NOT_A_FOLDER' },
    })

    const badPosition = await fetchRoute('/api/readme-notes', {
      admin: true,
      method: 'POST',
      body: { path: '/Docs', content: '# x', position: 'sidebar' },
    })
    expect(badPosition.status).toBe(400)

    const empty = await fetchRoute('/api/readme-notes', {
      admin: true,
      method: 'POST',
      body: { path: '/Docs', content: '   ' },
    })
    expect(empty.status).toBe(400)
  })

  it('rejects content larger than the limit', async () => {
    await makeFolder('Docs')

    const response = await fetchRoute('/api/readme-notes', {
      admin: true,
      method: 'POST',
      body: { path: '/Docs', content: 'a'.repeat(README_MAX_BYTES + 1) },
    })

    expect(response.status).toBe(413)
  })

  it('updates content, position, recursion and target folder', async () => {
    const docs = await makeFolder('Docs')
    await makeFolder('Other')
    const note = await createNote({ path: docs })

    const updated = await fetchRoute(`/api/readme-notes/${note.id}`, {
      admin: true,
      method: 'PUT',
      body: { content: '# 新内容', position: 'popup', recursive: true, path: '/Other' },
    })
    expect(updated.status).toBe(200)
    await expect(updated.json()).resolves.toMatchObject({
      note: { path: '/Other', content: '# 新内容', position: 'popup', recursive: true },
    })

    // 不能改到已经有同位置说明的目录上。
    const conflictSource = await makeFolder('Third')
    await createNote({ path: conflictSource, position: 'popup' })
    const conflict = await fetchRoute(`/api/readme-notes/${note.id}`, {
      admin: true,
      method: 'PUT',
      body: { path: '/Third' },
    })
    expect(conflict.status).toBe(409)
  })

  it('deletes a note', async () => {
    const folderPath = await makeFolder('Docs')
    const note = await createNote({ path: folderPath })

    const removed = await fetchRoute(`/api/readme-notes/${note.id}`, {
      admin: true,
      method: 'DELETE',
    })
    expect(removed.status).toBe(204)

    const again = await fetchRoute(`/api/readme-notes/${note.id}`, {
      admin: true,
      method: 'DELETE',
    })
    expect(again.status).toBe(404)

    const list = (await (
      await fetchRoute('/api/readme-notes', { admin: true })
    ).json()) as { items: unknown[] }
    expect(list.items).toHaveLength(0)
  })
})

describe('解析目录说明', () => {
  it('returns all three positions in order', async () => {
    const folderPath = await makeFolder('Docs')
    await createNote({ path: folderPath, position: 'popup', content: '# 弹窗' })
    await createNote({ path: folderPath, position: 'top', content: '# 顶部' })
    await createNote({ path: folderPath, position: 'bottom', content: '# 底部' })

    const notes = await resolveNotes('/Docs')

    expect(notes.map((note) => note.position)).toEqual(['top', 'bottom', 'popup'])
    expect(notes.map((note) => note.sourcePath)).toEqual(['/Docs', '/Docs', '/Docs'])
  })

  it('inherits per position from the nearest ancestor with recursion enabled', async () => {
    const root = await makeFolder('Docs')
    await createFolder(env, root, 'Sub')
    await createNote({ path: root, position: 'top', content: '# 根顶部', recursive: true })
    await createNote({ path: root, position: 'bottom', content: '# 根底部', recursive: true })

    const notes = await resolveNotes('/Docs/Sub')

    expect(notes.map((note) => note.position)).toEqual(['top', 'bottom'])
    expect(notes.every((note) => note.sourcePath === '/Docs')).toBe(true)
  })

  it('does not inherit when recursion is off', async () => {
    const root = await makeFolder('Docs')
    await createFolder(env, root, 'Sub')
    await createNote({ path: root, position: 'top', recursive: false })

    await expect(resolveNotes('/Docs/Sub')).resolves.toEqual([])
  })

  it('prefers the child note for the same position', async () => {
    const root = await makeFolder('Docs')
    await createFolder(env, root, 'Sub')
    await createNote({ path: root, position: 'top', content: '# 根顶部', recursive: true })
    await createNote({ path: '/Docs/Sub', position: 'top', content: '# 子顶部' })

    const notes = await resolveNotes('/Docs/Sub')

    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ position: 'top', sourcePath: '/Docs/Sub', content: '# 子顶部' })
  })

  it('returns nothing when rendering is disabled globally', async () => {
    const folderPath = await makeFolder('Docs')
    await createNote({ path: folderPath })

    await saveSiteSettings(env, { readme: { enabled: false } })
    clearSettingsCache()
    await expect(resolveNotes('/Docs')).resolves.toEqual([])

    await saveSiteSettings(env, { readme: { enabled: true } })
    clearSettingsCache()
    await expect(resolveNotes('/Docs')).resolves.toHaveLength(1)
  })

  it('hides notes on private folders from guests', async () => {
    await makeFolder('Private')
    await createNote({ path: '/Private', content: '# 私有说明' })

    await expect(resolveNotes('/Private', false)).resolves.toEqual([])
    await expect(resolveNotes('/Private', true)).resolves.toHaveLength(1)
  })

  it('serves inherited notes to guests inside a public subtree', async () => {
    await makeFolder('Pub', true)
    await createFolder(env, '/Pub', 'Sub')
    await createNote({ path: '/Pub', position: 'top', content: '# 公开说明', recursive: true })

    const notes = await resolveNotes('/Pub/Sub', false)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ sourcePath: '/Pub', content: '# 公开说明' })
  })

  it('returns an empty list for a missing path and requires the query parameter', async () => {
    await expect(resolveNotes('/nope')).resolves.toEqual([])

    const missing = await fetchRoute('/api/readme-note', { admin: true })
    expect(missing.status).toBe(400)
  })
})
