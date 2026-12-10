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

/** Creates a folder under `/` (optionally public) and returns its path. */
async function makeFolder(name: string, isPublic = false, parentPath = '/'): Promise<string> {
  const folder = await createFolder(env, parentPath, name)
  if (isPublic) {
    await setFolderPublic(env, folder.path, true)
  }
  return folder.path
}

/** Creates one directory note through the admin API and returns its id. */
async function createNote(input: {
  path: string
  content?: string
  recursive?: boolean
}): Promise<{ id: string; path: string }> {
  const response = await fetchRoute('/api/readme-notes', {
    admin: true,
    method: 'POST',
    body: {
      path: input.path,
      content: input.content ?? '# 目录说明',
      recursive: input.recursive ?? false,
    },
  })
  expect(response.status).toBe(201)
  const body = (await response.json()) as { note: { id: string; path: string } }
  return body.note
}

/** Resolves the effective note for a path as an admin. */
async function resolveNote(path: string, admin = true): Promise<{ sourcePath: string; content: string } | null> {
  const response = await fetchRoute(
    `/api/readme-note?path=${encodeURIComponent(path)}`,
    { admin },
  )
  expect(response.status).toBe(200)
  const body = (await response.json()) as {
    note: { sourcePath: string; content: string } | null
  }
  return body.note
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

  it('creates a note for a folder and lists it with an excerpt', async () => {
    const folderPath = await makeFolder('Docs')
    const note = await createNote({
      path: folderPath,
      content: '# 说明\n\n这里是正文。',
    })

    expect(note.path).toBe('/Docs')

    const list = (await (
      await fetchRoute('/api/readme-notes', { admin: true })
    ).json()) as { items: { path: string; excerpt: string; recursive: boolean }[] }

    expect(list.items).toHaveLength(1)
    expect(list.items[0]).toMatchObject({ path: '/Docs', recursive: false })
    expect(list.items[0]?.excerpt).toContain('说明')

    const detail = (await (
      await fetchRoute(`/api/readme-notes/${note.id}`, { admin: true })
    ).json()) as { note: { content: string } }
    expect(detail.note.content).toContain('这里是正文')
  })

  it('rejects a duplicate, a missing folder, a file path and empty content', async () => {
    const folderPath = await makeFolder('Docs')
    await createNote({ path: folderPath })

    const duplicate = await fetchRoute('/api/readme-notes', {
      admin: true,
      method: 'POST',
      body: { path: '/Docs', content: '# again' },
    })
    expect(duplicate.status).toBe(409)
    await expect(duplicate.json()).resolves.toMatchObject({
      error: { code: 'README_EXISTS' },
    })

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

  it('updates content, recursion and target folder', async () => {
    const docs = await makeFolder('Docs')
    await makeFolder('Other')
    const note = await createNote({ path: docs })

    const updated = await fetchRoute(`/api/readme-notes/${note.id}`, {
      admin: true,
      method: 'PUT',
      body: { content: '# 新内容', recursive: true, path: '/Other' },
    })
    expect(updated.status).toBe(200)
    await expect(updated.json()).resolves.toMatchObject({
      note: { path: '/Other', content: '# 新内容', recursive: true },
    })

    // 不能改到已经有说明的目录上。
    const conflictSource = await makeFolder('Third')
    await createNote({ path: conflictSource })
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
  it('returns the note attached to the directory itself', async () => {
    const folderPath = await makeFolder('Docs')
    await createNote({ path: folderPath, content: '# 自己的说明' })

    await expect(resolveNote('/Docs')).resolves.toMatchObject({
      sourcePath: '/Docs',
      content: '# 自己的说明',
    })
  })

  it('inherits the nearest ancestor note when recursion is on', async () => {
    const root = await makeFolder('Docs')
    await makePackage('/Docs')
    await createNote({ path: root, content: '# 根说明', recursive: true })

    await expect(resolveNote('/Docs/Sub')).resolves.toMatchObject({
      sourcePath: '/Docs',
      content: '# 根说明',
    })
  })

  it('does not inherit when recursion is off', async () => {
    const root = await makeFolder('Docs')
    await makePackage('/Docs')
    await createNote({ path: root, content: '# 只在本层', recursive: false })

    await expect(resolveNote('/Docs/Sub')).resolves.toBeNull()
  })

  it('prefers the child note over an inherited ancestor note', async () => {
    const root = await makeFolder('Docs')
    await makePackage('/Docs')
    await createNote({ path: root, content: '# 根说明', recursive: true })
    await createNote({ path: '/Docs/Sub', content: '# 子目录说明' })

    await expect(resolveNote('/Docs/Sub')).resolves.toMatchObject({
      sourcePath: '/Docs/Sub',
      content: '# 子目录说明',
    })
  })

  it('returns null when rendering is disabled globally', async () => {
    const folderPath = await makeFolder('Docs')
    await createNote({ path: folderPath })

    await saveSiteSettings(env, { readme: { enabled: false } })
    clearSettingsCache()

    await expect(resolveNote('/Docs')).resolves.toBeNull()

    await saveSiteSettings(env, { readme: { enabled: true } })
    clearSettingsCache()
    await expect(resolveNote('/Docs')).resolves.not.toBeNull()
  })

  it('hides notes on private folders from guests', async () => {
    await makeFolder('Private')
    await createNote({ path: '/Private', content: '# 私有说明' })

    await expect(resolveNote('/Private', false)).resolves.toBeNull()
    await expect(resolveNote('/Private', true)).resolves.not.toBeNull()
  })

  it('serves inherited notes to guests inside a public subtree', async () => {
    await makeFolder('Pub', true)
    await makePackage('/Pub')
    await createNote({ path: '/Pub', content: '# 公开说明', recursive: true })

    await expect(resolveNote('/Pub/Sub', false)).resolves.toMatchObject({
      sourcePath: '/Pub',
      content: '# 公开说明',
    })
  })

  it('returns null for a missing path and requires the query parameter', async () => {
    await expect(resolveNote('/nope')).resolves.toBeNull()

    const missing = await fetchRoute('/api/readme-note', { admin: true })
    expect(missing.status).toBe(400)
  })
})

/** Creates `/parent/Sub` so inheritance tests have a sub-directory. */
async function makePackage(parentPath: string): Promise<void> {
  await createFolder(env, parentPath, 'Sub')
}
