import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { createFolder, createTextFile, resolvePath } from '../../src/worker/files/crud'
import { encodePathForUrl } from '../../src/worker/files/paths'

const ORIGIN = 'https://example.com'
const ADMIN_PASSWORD = env.CFILES_ADMIN_PASSWORD
const LOCK_BODY_MAX = 64 * 1024
const MAX_COPY_ENTRIES = 5000

/** Builds a Basic Auth header for the administrator account and password. */
function basicAuth(password: string = ADMIN_PASSWORD): string {
  return `Basic ${btoa(`${env.CFILES_ADMIN_USERNAME}:${password}`)}`
}

interface DavInit {
  headers?: Record<string, string>
  body?: BodyInit | null
}

/** Sends a WebDAV request to an encoded natural path. */
function davRequest(method: string, path: string, init: DavInit = {}): Promise<Response> {
  const headers: Record<string, string> = { Authorization: basicAuth() }
  Object.assign(headers, init.headers ?? {})
  return SELF.fetch(`${ORIGIN}${encodePathForUrl(path)}`, {
    method,
    headers,
    body: init.body ?? undefined,
  })
}

/** Builds an absolute Destination header on the test origin. */
function destination(path: string): string {
  return `${ORIGIN}${encodePathForUrl(path)}`
}

/** PROPFIND with an optional Depth header. */
function propfind(path: string, depth?: string): Promise<Response> {
  return davRequest('PROPFIND', path, depth === undefined ? {} : { headers: { Depth: depth } })
}

/** A lockinfo request body with one owner element. */
function lockInfo(owner = 'Alice'): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<D:lockinfo xmlns:D="DAV:">',
    '<D:lockscope><D:exclusive/></D:lockscope>',
    '<D:locktype><D:write/></D:locktype>',
    `<D:owner>${owner}</D:owner>`,
    '</D:lockinfo>',
  ].join('')
}

/** Creates a write lock and returns the raw Lock-Token value (without brackets). */
async function lockResource(
  path: string,
  options: { depth?: string; timeout?: string; owner?: string } = {},
): Promise<string> {
  const headers: Record<string, string> = {}
  if (options.depth !== undefined) {
    headers.Depth = options.depth
  }
  if (options.timeout !== undefined) {
    headers.Timeout = options.timeout
  }
  const response = await davRequest('LOCK', path, { headers, body: lockInfo(options.owner) })
  expect(response.status).toBe(200)
  return (response.headers.get('lock-token') ?? '').replace(/^<|>$/g, '')
}

/** Wraps a lock token in an `If` header value. */
function ifHeader(token: string): string {
  return `(<${token}>)`
}

/** Inserts a lock row directly, bypassing the HTTP handler. */
async function insertLock(input: {
  token: string
  path: string
  depth?: '0' | 'infinity'
  owner?: string | null
  expiresAt: number
}): Promise<void> {
  await env.CFILES_DB.prepare(
    `INSERT INTO dav_locks (token, path, depth, owner, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.token,
      input.path,
      input.depth ?? 'infinity',
      input.owner ?? null,
      input.expiresAt,
      Date.now(),
    )
    .run()
}

/** Reads one lock row by token. */
async function lockRow(token: string): Promise<{ expires_at: number; path: string } | null> {
  return env.CFILES_DB.prepare('SELECT expires_at, path FROM dav_locks WHERE token = ?')
    .bind(token)
    .first<{ expires_at: number; path: string }>()
}

/** Counts every row in the lock table. */
async function lockCount(): Promise<number> {
  const row = await env.CFILES_DB.prepare('SELECT COUNT(*) AS n FROM dav_locks').first<{ n: number }>()
  return row?.n ?? 0
}

/** Inserts plain file rows under a folder without touching R2. */
async function insertChildFiles(parentId: string, count: number, prefix = 'cap'): Promise<void> {
  for (let start = 0; start < count; start += 500) {
    const statements: D1PreparedStatement[] = []
    const end = Math.min(count, start + 500)
    for (let index = start; index < end; index += 1) {
      const now = Date.now()
      statements.push(
        env.CFILES_DB.prepare(
          `INSERT INTO files
             (id, parent_id, name, name_key, kind, size, content_type, r2_key, etag, is_public, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'file', 0, NULL, NULL, NULL, 0, ?, ?)`,
        ).bind(`${prefix}-${index}`, parentId, `${prefix}-${index}.txt`, `${prefix}-${index}.txt`, now, now),
      )
    }
    await env.CFILES_DB.batch(statements)
  }
}

/* -------------------------------------------------------------------------- */
/* MOVE                                                                       */
/* -------------------------------------------------------------------------- */

describe('MOVE', () => {
  it('renames a file in place without replacing its R2 object or row', async () => {
    const before = await createTextFile(env, '/', 'a.txt', 'hello')

    const response = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/b.txt') },
    })

    expect(response.status).toBe(201)
    await expect(resolvePath(env, '/a.txt')).resolves.toBeNull()
    const moved = await resolvePath(env, '/b.txt')
    expect(moved).toMatchObject({ id: before.id, name: 'b.txt', r2Key: before.r2Key, size: 5 })
    const object = await env.CFILES_BUCKET.get(before.r2Key ?? '')
    expect(await object?.text()).toBe('hello')
  })

  it('moves a folder subtree by changing only the folder row', async () => {
    await createFolder(env, '/', 'Archive')
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Sub')
    const deep = await createTextFile(env, '/Docs/Sub', 'deep.txt', 'x')

    const response = await davRequest('MOVE', '/Docs', {
      headers: { Destination: destination('/Archive/Docs') },
    })

    expect(response.status).toBe(201)
    await expect(resolvePath(env, '/Docs')).resolves.toBeNull()
    const movedDeep = await resolvePath(env, '/Archive/Docs/Sub/deep.txt')
    expect(movedDeep).toMatchObject({ id: deep.id, r2Key: deep.r2Key })
  })

  it('percent-encodes Chinese and space characters in the Destination header', async () => {
    await createTextFile(env, '/', '旧 文件.txt', 'hello')

    const response = await davRequest('MOVE', '/旧 文件.txt', {
      headers: { Destination: destination('/新 文件.txt') },
    })

    expect(response.status).toBe(201)
    await expect(resolvePath(env, '/新 文件.txt')).resolves.toMatchObject({ kind: 'file' })
    await expect(resolvePath(env, '/旧 文件.txt')).resolves.toBeNull()
  })

  it('returns 412 for Overwrite: F over an existing destination and 204 when overwritten', async () => {
    const source = await createTextFile(env, '/', 'a.txt', 'a')
    await createTextFile(env, '/', 'b.txt', 'b')

    const refused = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/b.txt'), Overwrite: 'F' },
    })
    expect(refused.status).toBe(412)
    await expect(resolvePath(env, '/a.txt')).resolves.not.toBeNull()
    await expect(resolvePath(env, '/b.txt')).resolves.not.toBeNull()

    const overwritten = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/b.txt'), Overwrite: 'T' },
    })
    expect(overwritten.status).toBe(204)
    await expect(resolvePath(env, '/a.txt')).resolves.toBeNull()
    await expect(resolvePath(env, '/b.txt')).resolves.toMatchObject({ id: source.id })
  })

  it('rejects moving the root, a missing source, a missing header and a cross-origin destination', async () => {
    await createTextFile(env, '/', 'a.txt', 'a')

    const root = await davRequest('MOVE', '/', { headers: { Destination: destination('/x') } })
    const missing = await davRequest('MOVE', '/missing', {
      headers: { Destination: destination('/x') },
    })
    const noHeader = await davRequest('MOVE', '/a.txt')
    const crossOrigin = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: 'https://other.example/x.txt' },
    })

    expect(root.status).toBe(403)
    expect(missing.status).toBe(404)
    expect(noHeader.status).toBe(400)
    expect(crossOrigin.status).toBe(502)
  })

  it('rejects moving a folder into itself with 409', async () => {
    await createFolder(env, '/', 'A')
    await createFolder(env, '/A', 'B')

    const response = await davRequest('MOVE', '/A', {
      headers: { Destination: destination('/A/B/C') },
    })

    expect(response.status).toBe(409)
    await expect(resolvePath(env, '/A/B')).resolves.not.toBeNull()
  })

  it('rejects moving onto an ancestor with 409 and leaves the source intact', async () => {
    await createFolder(env, '/', 'A')
    await createFolder(env, '/A', 'B')

    const response = await davRequest('MOVE', '/A/B', {
      headers: { Destination: destination('/A') },
    })

    expect(response.status).toBe(409)
    await expect(resolvePath(env, '/A/B')).resolves.not.toBeNull()
  })

  it('returns 409 for a missing destination parent and 400 for a root-reserved destination name', async () => {
    await createTextFile(env, '/', 'a.txt', 'a')

    const missingParent = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/nope/b.txt') },
    })
    const reserved = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/index.html') },
    })

    expect(missingParent.status).toBe(409)
    expect(reserved.status).toBe(400)
  })
})

/* -------------------------------------------------------------------------- */
/* COPY                                                                       */
/* -------------------------------------------------------------------------- */

describe('COPY', () => {
  it('copies a file into a fresh row with a new R2 object', async () => {
    const source = await createTextFile(env, '/', 'a.txt', 'hello')

    const response = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt') },
    })

    expect(response.status).toBe(201)
    const copy = await resolvePath(env, '/b.txt')
    expect(copy).toMatchObject({ name: 'b.txt', size: 5, contentType: source.contentType })
    expect(copy?.id).not.toBe(source.id)
    expect(copy?.r2Key).not.toBe(source.r2Key)
    const object = await env.CFILES_BUCKET.get(copy?.r2Key ?? '')
    expect(await object?.text()).toBe('hello')
    const original = await env.CFILES_BUCKET.get(source.r2Key ?? '')
    expect(await original?.text()).toBe('hello')
  })

  it('copies a folder recursively by default', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Sub')
    await createTextFile(env, '/Docs/Sub', 'deep.txt', 'deep')

    const response = await davRequest('COPY', '/Docs', {
      headers: { Destination: destination('/Backup') },
    })

    expect(response.status).toBe(201)
    const copiedFile = await resolvePath(env, '/Backup/Sub/deep.txt')
    expect(copiedFile).toMatchObject({ name: 'deep.txt', size: 4 })
    const object = await env.CFILES_BUCKET.get(copiedFile?.r2Key ?? '')
    expect(await object?.text()).toBe('deep')
  })

  it('copies only an empty folder with Depth: 0', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Sub')
    await createTextFile(env, '/Docs', 'a.txt', 'a')

    const response = await davRequest('COPY', '/Docs', {
      headers: { Destination: destination('/Empty'), Depth: '0' },
    })

    expect(response.status).toBe(201)
    await expect(resolvePath(env, '/Empty')).resolves.toMatchObject({ kind: 'folder' })
    await expect(resolvePath(env, '/Empty/Sub')).resolves.toBeNull()
    await expect(resolvePath(env, '/Empty/a.txt')).resolves.toBeNull()
  })

  it('ignores Depth on a file', async () => {
    await createTextFile(env, '/', 'a.txt', 'hello')

    const response = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt'), Depth: '0' },
    })

    expect(response.status).toBe(201)
    await expect(resolvePath(env, '/b.txt')).resolves.toMatchObject({ size: 5 })
  })

  it('returns 412 for Overwrite: F and replaces the destination when overwriting', async () => {
    await createTextFile(env, '/', 'a.txt', 'new content')
    await createTextFile(env, '/', 'b.txt', 'old')

    const refused = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt'), Overwrite: 'F' },
    })
    expect(refused.status).toBe(412)
    await expect(resolvePath(env, '/b.txt')).resolves.toMatchObject({ size: 3 })

    const overwritten = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt'), Overwrite: 'T' },
    })
    expect(overwritten.status).toBe(204)
    const replaced = await resolvePath(env, '/b.txt')
    expect(replaced?.size).toBe('new content'.length)
    const object = await env.CFILES_BUCKET.get(replaced?.r2Key ?? '')
    expect(await object?.text()).toBe('new content')
  })

  it('rejects copying the root, a missing source, a missing header, a cross-origin destination and an invalid Depth', async () => {
    await createTextFile(env, '/', 'a.txt', 'a')

    const root = await davRequest('COPY', '/', { headers: { Destination: destination('/x') } })
    const missing = await davRequest('COPY', '/missing', {
      headers: { Destination: destination('/x') },
    })
    const noHeader = await davRequest('COPY', '/a.txt')
    const crossOrigin = await davRequest('COPY', '/a.txt', {
      headers: { Destination: 'https://other.example/x.txt' },
    })
    const badDepth = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt'), Depth: '1' },
    })

    expect(root.status).toBe(403)
    expect(missing.status).toBe(404)
    expect(noHeader.status).toBe(400)
    expect(crossOrigin.status).toBe(502)
    expect(badDepth.status).toBe(400)
  })

  it('rejects copying a folder into itself or onto an ancestor', async () => {
    await createFolder(env, '/', 'A')
    await createFolder(env, '/A', 'B')

    const intoSelf = await davRequest('COPY', '/A', {
      headers: { Destination: destination('/A/B/C') },
    })
    const ontoParent = await davRequest('COPY', '/A/B', {
      headers: { Destination: destination('/A') },
    })

    expect(intoSelf.status).toBe(409)
    expect(ontoParent.status).toBe(409)
  })

  it('caps a single copy at 5000 entries with 507 and writes nothing', async () => {
    const docs = await createFolder(env, '/', 'Docs')
    await insertChildFiles(docs.id, MAX_COPY_ENTRIES)

    const response = await davRequest('COPY', '/Docs', {
      headers: { Destination: destination('/Backup') },
    })

    expect(response.status).toBe(507)
    await expect(resolvePath(env, '/Backup')).resolves.toBeNull()
  })
})

/* -------------------------------------------------------------------------- */
/* LOCK / UNLOCK                                                              */
/* -------------------------------------------------------------------------- */

describe('LOCK', () => {
  it('creates an exclusive write lock with a token, timeout and activelock body', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')

    const response = await davRequest('LOCK', '/note.txt', { body: lockInfo('Alice') })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    const token = (response.headers.get('lock-token') ?? '').replace(/^<|>$/g, '')
    expect(token).toMatch(/^opaquelocktoken:[0-9a-fA-F-]+$/)
    expect(response.headers.get('timeout')).toBe('Second-3600')

    const xml = await response.text()
    expect(xml).toContain('<D:lockdiscovery>')
    expect(xml).toContain('<D:activelock>')
    expect(xml).toContain('<D:locktype><D:write/></D:locktype>')
    expect(xml).toContain('<D:lockscope><D:exclusive/></D:lockscope>')
    expect(xml).toContain('<D:depth>infinity</D:depth>')
    expect(xml).toContain('<D:owner>Alice</D:owner>')
    expect(xml).toContain('<D:timeout>Second-3600</D:timeout>')
    expect(xml).toContain(`<D:locktoken><D:href>${token}</D:href></D:locktoken>`)
    expect(xml).toContain('<D:lockroot><D:href>/note.txt</D:href></D:lockroot>')
  })

  it('parses Depth 0 and clamps Timeout values', async () => {
    await createTextFile(env, '/', 'a.txt', 'x')
    await createTextFile(env, '/', 'b.txt', 'x')
    await createTextFile(env, '/', 'c.txt', 'x')
    await createTextFile(env, '/', 'd.txt', 'x')

    const shallow = await davRequest('LOCK', '/a.txt', {
      headers: { Depth: '0', Timeout: 'Second-120' },
      body: lockInfo(),
    })
    expect(shallow.headers.get('timeout')).toBe('Second-120')
    expect(await shallow.text()).toContain('<D:depth>0</D:depth>')

    const infinite = await davRequest('LOCK', '/b.txt', {
      headers: { Timeout: 'Infinite' },
      body: lockInfo(),
    })
    expect(infinite.headers.get('timeout')).toBe('Second-604800')

    const clamped = await davRequest('LOCK', '/c.txt', {
      headers: { Timeout: 'Second-9999999' },
      body: lockInfo(),
    })
    expect(clamped.headers.get('timeout')).toBe('Second-604800')

    const invalid = await davRequest('LOCK', '/d.txt', {
      headers: { Timeout: 'not-a-timeout' },
      body: lockInfo(),
    })
    expect(invalid.headers.get('timeout')).toBe('Second-3600')
  })

  it('rejects a missing target, an invalid Depth and an oversized body', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')

    const missing = await davRequest('LOCK', '/missing', { body: lockInfo() })
    const badDepth = await davRequest('LOCK', '/note.txt', {
      headers: { Depth: '1' },
      body: lockInfo(),
    })
    const oversized = await davRequest('LOCK', '/note.txt', {
      body: 'x'.repeat(LOCK_BODY_MAX + 1),
    })

    expect(missing.status).toBe(404)
    expect(badDepth.status).toBe(400)
    expect(oversized.status).toBe(413)
  })

  it('refreshes a lock with the same token and a new expiry', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    const token = await lockResource('/note.txt')
    const before = await lockRow(token)

    const response = await davRequest('LOCK', '/note.txt', {
      headers: { If: ifHeader(token), Timeout: 'Second-7200' },
      body: '',
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('lock-token')).toBe(`<${token}>`)
    expect(response.headers.get('timeout')).toBe('Second-7200')
    expect(await response.text()).toContain(`<D:locktoken><D:href>${token}</D:href></D:locktoken>`)
    const after = await lockRow(token)
    expect(after?.expires_at).toBeGreaterThan(before?.expires_at ?? 0)
    expect(await lockCount()).toBe(1)
  })

  it('returns 412 when an empty-body refresh has no matching lock token', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    await lockResource('/note.txt')

    const noHeader = await davRequest('LOCK', '/note.txt', { body: '' })
    const wrongToken = await davRequest('LOCK', '/note.txt', {
      headers: { If: '(<opaquelocktoken:00000000-0000-0000-0000-000000000000>)' },
      body: '',
    })

    expect(noHeader.status).toBe(412)
    expect(wrongToken.status).toBe(412)
  })

  it('refuses a second lock on an already locked resource with 423', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    await lockResource('/note.txt')

    const response = await davRequest('LOCK', '/note.txt', { body: lockInfo('Bob') })

    expect(response.status).toBe(423)
    expect(await lockCount()).toBe(1)
  })
})

describe('UNLOCK', () => {
  it('removes a lock and returns 204', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    const token = await lockResource('/note.txt')

    const response = await davRequest('UNLOCK', '/note.txt', {
      headers: { 'Lock-Token': `<${token}>` },
    })

    expect(response.status).toBe(204)
    expect(await lockCount()).toBe(0)
    await expect(davRequest('PUT', '/note.txt', { body: 'updated' })).resolves.toMatchObject({
      status: 204,
    })
  })

  it('accepts a bare token as well as a bracketed one', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    const token = await lockResource('/note.txt')

    const response = await davRequest('UNLOCK', '/note.txt', {
      headers: { 'Lock-Token': token },
    })

    expect(response.status).toBe(204)
  })

  it('returns 400 for a missing header and 409 for an unknown token or path mismatch', async () => {
    await createTextFile(env, '/', 'a.txt', 'x')
    await createTextFile(env, '/', 'b.txt', 'x')
    const token = await lockResource('/a.txt')

    const missing = await davRequest('UNLOCK', '/a.txt')
    const unknown = await davRequest('UNLOCK', '/a.txt', {
      headers: { 'Lock-Token': '(<opaquelocktoken:00000000-0000-0000-0000-000000000000>)' },
    })
    const wrongPath = await davRequest('UNLOCK', '/b.txt', {
      headers: { 'Lock-Token': `<${token}>` },
    })

    expect(missing.status).toBe(400)
    expect(unknown.status).toBe(409)
    expect(wrongPath.status).toBe(409)
    expect(await lockCount()).toBe(1)
  })
})

/* -------------------------------------------------------------------------- */
/* Lock enforcement                                                           */
/* -------------------------------------------------------------------------- */

describe('lock enforcement', () => {
  it('blocks PUT, DELETE, MKCOL and PROPPATCH with 423 until the token is supplied', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    await createFolder(env, '/', 'Locked')
    const token = await lockResource('/note.txt')
    await lockResource('/Locked')

    const put = await davRequest('PUT', '/note.txt', { body: 'blocked' })
    const del = await davRequest('DELETE', '/note.txt')
    const mkcol = await davRequest('MKCOL', '/Locked/New')
    const proppatch = await davRequest('PROPPATCH', '/note.txt', {
      body: '<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><D:displayname/></D:prop></D:set></D:propertyupdate>',
    })

    expect(put.status).toBe(423)
    expect(del.status).toBe(423)
    expect(mkcol.status).toBe(423)
    expect(proppatch.status).toBe(423)

    const allowedPut = await davRequest('PUT', '/note.txt', {
      headers: { If: ifHeader(token) },
      body: 'allowed',
    })
    const allowedDelete = await davRequest('DELETE', '/note.txt', {
      headers: { If: ifHeader(token) },
    })
    expect(allowedPut.status).toBe(204)
    expect(allowedDelete.status).toBe(204)
  })

  it('returns 423 for a wrong lock token and allows writes when no lock covers the target', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    await lockResource('/note.txt')

    const wrong = await davRequest('PUT', '/note.txt', {
      headers: { If: '(<opaquelocktoken:00000000-0000-0000-0000-000000000000>)' },
      body: 'x',
    })
    const freeCreate = await davRequest('PUT', '/free.txt', { body: 'x' })

    expect(wrong.status).toBe(423)
    expect(freeCreate.status).toBe(201)
  })

  it('does not let a Depth: 0 lock block a child write', async () => {
    await createFolder(env, '/', 'Docs')
    await lockResource('/Docs', { depth: '0' })

    const response = await davRequest('PUT', '/Docs/child.txt', { body: 'x' })

    expect(response.status).toBe(201)
  })

  it('lets an infinite-depth ancestor lock block a child write', async () => {
    await createFolder(env, '/', 'Docs')
    const token = await lockResource('/Docs')

    const blocked = await davRequest('PUT', '/Docs/child.txt', { body: 'x' })
    const allowed = await davRequest('PUT', '/Docs/child.txt', {
      headers: { If: ifHeader(token) },
      body: 'x',
    })

    expect(blocked.status).toBe(423)
    expect(allowed.status).toBe(201)
  })

  it('ignores and lazily deletes an expired lock', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    await insertLock({
      token: 'opaquelocktoken:11111111-1111-1111-1111-111111111111',
      path: '/note.txt',
      expiresAt: Date.now() - 1000,
    })

    const put = await davRequest('PUT', '/note.txt', { body: 'updated' })
    expect(put.status).toBe(204)
    expect(await lockCount()).toBe(0)

    const xml = await (await propfind('/note.txt', '0')).text()
    expect(xml).toContain('<D:lockdiscovery/>')
  })

  it('checks the MOVE source and destination locks', async () => {
    await createTextFile(env, '/', 'a.txt', 'x')
    await createTextFile(env, '/', 'b.txt', 'x')
    const sourceToken = await lockResource('/a.txt')
    const destToken = await lockResource('/b.txt')

    const lockedSource = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/c.txt') },
    })
    const lockedDest = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/b.txt'), If: ifHeader(sourceToken) },
    })
    const bothTokens = await davRequest('MOVE', '/a.txt', {
      headers: {
        Destination: destination('/b.txt'),
        If: `(<${sourceToken}>) (<${destToken}>)`,
      },
    })

    expect(lockedSource.status).toBe(423)
    expect(lockedDest.status).toBe(423)
    expect(bothTokens.status).toBe(204)
  })

  it('checks the COPY destination lock', async () => {
    await createTextFile(env, '/', 'a.txt', 'x')
    await createTextFile(env, '/', 'b.txt', 'x')
    const token = await lockResource('/b.txt')

    const blocked = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt') },
    })
    const allowed = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt'), If: ifHeader(token) },
    })

    expect(blocked.status).toBe(423)
    expect(allowed.status).toBe(204)
  })
})

/* -------------------------------------------------------------------------- */
/* PROPFIND lockdiscovery                                                     */
/* -------------------------------------------------------------------------- */

describe('PROPFIND lockdiscovery', () => {
  it('lists active locks with type, scope, depth, owner, timeout, token and root', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    const token = await lockResource('/note.txt', { owner: 'Alice', timeout: 'Second-600' })

    const response = await propfind('/note.txt', '0')

    expect(response.status).toBe(207)
    const xml = await response.text()
    expect(xml).toContain('<D:lockdiscovery>')
    expect(xml).toContain('<D:locktype><D:write/></D:locktype>')
    expect(xml).toContain('<D:lockscope><D:exclusive/></D:lockscope>')
    expect(xml).toContain('<D:depth>infinity</D:depth>')
    expect(xml).toContain('<D:owner>Alice</D:owner>')
    expect(xml).toMatch(/<D:timeout>Second-\d+<\/D:timeout>/)
    expect(xml).toContain(`<D:locktoken><D:href>${token}</D:href></D:locktoken>`)
    expect(xml).toContain('<D:lockroot><D:href>/note.txt</D:href></D:lockroot>')
  })

  it('omits the owner element when the lock has none', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    await davRequest('LOCK', '/note.txt', {
      body: '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>',
    })

    const xml = await (await propfind('/note.txt', '0')).text()

    expect(xml).toContain('<D:lockdiscovery>')
    expect(xml).not.toContain('<D:owner>')
  })

  it('renders an empty lockdiscovery for unlocked entries', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')

    const xml = await (await propfind('/note.txt', '0')).text()

    expect(xml).toContain('<D:lockdiscovery/>')
    expect(xml).not.toContain('<D:activelock>')
  })
})

/* -------------------------------------------------------------------------- */
/* Review round 1 regressions                                                 */
/* -------------------------------------------------------------------------- */

describe('case-variant destinations', () => {
  it('rejects MOVE onto a case-variant of the source and leaves the source intact', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/Docs', 'a.txt', 'a')

    const sameEntry = await davRequest('MOVE', '/Docs', {
      headers: { Destination: destination('/docs') },
    })
    const intoVariant = await davRequest('MOVE', '/Docs', {
      headers: { Destination: destination('/DOCS/Sub') },
    })

    expect(sameEntry.status).toBe(409)
    expect(intoVariant.status).toBe(409)
    await expect(resolvePath(env, '/Docs/a.txt')).resolves.toMatchObject({ name: 'a.txt' })
  })

  it('rejects COPY onto a case-variant of the source and leaves the source intact', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/Docs', 'a.txt', 'a')

    const sameEntry = await davRequest('COPY', '/Docs', {
      headers: { Destination: destination('/docs') },
    })
    const intoVariant = await davRequest('COPY', '/Docs', {
      headers: { Destination: destination('/DOCS/Sub') },
    })

    expect(sameEntry.status).toBe(409)
    expect(intoVariant.status).toBe(409)
    await expect(resolvePath(env, '/Docs/a.txt')).resolves.toMatchObject({ name: 'a.txt' })
  })
})

describe('case-insensitive lock matching', () => {
  it('applies a lock and UNLOCK regardless of path casing', async () => {
    await createFolder(env, '/', 'Docs')
    const token = await lockResource('/Docs')

    const blocked = await davRequest('PUT', '/DOCS/x', { body: 'x' })
    const allowed = await davRequest('PUT', '/DOCS/x', {
      headers: { If: ifHeader(token) },
      body: 'x',
    })
    const unlocked = await davRequest('UNLOCK', '/DOCS', {
      headers: { 'Lock-Token': `<${token}>` },
    })

    expect(blocked.status).toBe(423)
    expect(allowed.status).toBe(201)
    expect(unlocked.status).toBe(204)
  })

  it('matches locks under a case-variant destination during MOVE', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/', 'a.txt', 'x')
    const token = await lockResource('/Docs')

    const blocked = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/docs/moved.txt') },
    })
    const allowed = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/docs/moved.txt'), If: ifHeader(token) },
    })

    expect(blocked.status).toBe(423)
    expect(allowed.status).toBe(201)
    await expect(resolvePath(env, '/Docs/moved.txt')).resolves.not.toBeNull()
  })
})

describe('descendant locks', () => {
  it('blocks deleting a parent while a child is locked, and allows it with the token', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/Docs', 'child.txt', 'x')
    const token = await lockResource('/Docs/child.txt', { depth: '0' })

    const blocked = await davRequest('DELETE', '/Docs')
    const allowed = await davRequest('DELETE', '/Docs', { headers: { If: ifHeader(token) } })

    expect(blocked.status).toBe(423)
    expect(allowed.status).toBe(204)
    expect(await lockCount()).toBe(0)
  })

  it('blocks overwriting a parent with a locked child via MOVE and COPY', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/Docs', 'child.txt', 'x')
    await lockResource('/Docs/child.txt', { depth: '0' })
    await createFolder(env, '/', 'Other')

    const moved = await davRequest('MOVE', '/Other', {
      headers: { Destination: destination('/Docs') },
    })
    const copied = await davRequest('COPY', '/Other', {
      headers: { Destination: destination('/Docs') },
    })

    expect(moved.status).toBe(423)
    expect(copied.status).toBe(423)
    await expect(resolvePath(env, '/Docs/child.txt')).resolves.not.toBeNull()
  })
})

describe('lock lifecycle on MOVE and DELETE', () => {
  it('moves locks with the entry so the destination stays protected', async () => {
    await createTextFile(env, '/', 'a.txt', 'x')
    const token = await lockResource('/a.txt')

    const moved = await davRequest('MOVE', '/a.txt', {
      headers: { Destination: destination('/b.txt'), If: ifHeader(token) },
    })
    expect(moved.status).toBe(201)

    const blocked = await davRequest('PUT', '/b.txt', { body: 'x' })
    expect(blocked.status).toBe(423)

    const unlocked = await davRequest('UNLOCK', '/b.txt', {
      headers: { 'Lock-Token': `<${token}>` },
    })
    expect(unlocked.status).toBe(204)
    expect(await lockCount()).toBe(0)
  })

  it('removes locks at and below a deleted subtree', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/Docs', 'child.txt', 'x')
    // Lock the child first: an existing infinite parent lock would cover it.
    const childToken = await lockResource('/Docs/child.txt', { depth: '0' })
    const parentToken = await lockResource('/Docs')

    const response = await davRequest('DELETE', '/Docs', {
      headers: { If: `(<${parentToken}>) (<${childToken}>)` },
    })

    expect(response.status).toBe(204)
    expect(await lockCount()).toBe(0)
  })
})

describe('COPY overwrite safety', () => {
  it('keeps the old destination and its bytes when the staged copy fails', async () => {
    const source = await createTextFile(env, '/', 'a.txt', 'new')
    const existing = await createTextFile(env, '/', 'b.txt', 'old')
    await env.CFILES_BUCKET.delete(source.r2Key ?? '')

    const response = await davRequest('COPY', '/a.txt', {
      headers: { Destination: destination('/b.txt') },
    })

    expect(response.status).toBe(500)
    const after = await resolvePath(env, '/b.txt')
    expect(after?.id).toBe(existing.id)
    const object = await env.CFILES_BUCKET.get(existing.r2Key ?? '')
    expect(await object?.text()).toBe('old')
  })
})
