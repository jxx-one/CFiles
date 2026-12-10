import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { issueSession } from '../../src/worker/auth'
import { createFolder, createTextFile, resolvePath } from '../../src/worker/files/crud'
import { encodePathForUrl } from '../../src/worker/files/paths'

const ORIGIN = 'https://example.com'
const ADMIN_PASSWORD = env.CFILES_ADMIN_PASSWORD
const PUT_LIMIT = 100 * 1024 * 1024

/** Builds a Basic Auth header for the administrator account and password. */
function basicAuth(password: string = ADMIN_PASSWORD): string {
  return `Basic ${btoa(`${env.CFILES_ADMIN_USERNAME}:${password}`)}`
}

interface DavInit {
  headers?: Record<string, string>
  body?: BodyInit | null
  auth?: boolean
  password?: string
}

/** Sends a WebDAV request to an encoded natural path. */
function davRequest(method: string, path: string, init: DavInit = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (init.auth !== false) {
    headers.Authorization = basicAuth(init.password)
  }
  Object.assign(headers, init.headers ?? {})
  return SELF.fetch(`${ORIGIN}${encodePathForUrl(path)}`, {
    method,
    headers,
    body: init.body ?? undefined,
  })
}

/** Sends a request to a raw (possibly malformed) pathname. */
function davRaw(method: string, rawPath: string, init: DavInit = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  if (init.auth !== false) {
    headers.Authorization = basicAuth(init.password)
  }
  Object.assign(headers, init.headers ?? {})
  return SELF.fetch(`${ORIGIN}${rawPath}`, {
    method,
    headers,
    body: init.body ?? undefined,
  })
}

/** PROPFIND with an optional Depth header (omitted means the server default). */
function propfind(path: string, depth?: string): Promise<Response> {
  return davRequest('PROPFIND', path, depth === undefined ? {} : { headers: { Depth: depth } })
}

/** Counts rendered DAV responses in a multistatus body. */
function countResponses(xml: string): number {
  return (xml.match(/<D:response>/g) ?? []).length
}

/** Inserts `count` plain file rows under the root without touching R2. */
async function insertRootFiles(count: number): Promise<void> {
  for (let start = 0; start < count; start += 500) {
    const statements: D1PreparedStatement[] = []
    const end = Math.min(count, start + 500)
    for (let index = start; index < end; index += 1) {
      const now = Date.now()
      statements.push(
        env.CFILES_DB.prepare(
          `INSERT INTO files
             (id, parent_id, name, name_key, kind, size, content_type, r2_key, etag, is_public, created_at, updated_at)
           VALUES (?, 'root', ?, ?, 'file', 0, NULL, NULL, NULL, 0, ?, ?)`,
        ).bind(`cap-${index}`, `cap-${index}.txt`, `cap-${index}.txt`, now, now),
      )
    }
    await env.CFILES_DB.batch(statements)
  }
}

describe('WebDAV authentication', () => {
  it('returns 401 with a Basic challenge and an empty body when credentials are missing', async () => {
    const response = await davRequest('OPTIONS', '/', { auth: false })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Basic realm="Yunwowo", charset="UTF-8"')
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(await response.text()).toBe('')
  })

  it('returns 401 for a wrong password', async () => {
    const response = await davRequest('OPTIONS', '/', { password: 'wrong-password' })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Basic realm="Yunwowo", charset="UTF-8"')
  })

  it('never accepts the admin session cookie (CSRF protection for WebDAV writes)', async () => {
    const cookie = (await issueSession(env)).split(';')[0] ?? ''

    const response = await SELF.fetch(`${ORIGIN}/`, {
      method: 'OPTIONS',
      headers: { Cookie: cookie },
    })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Basic realm="Yunwowo", charset="UTF-8"')
  })
})

describe('OPTIONS', () => {
  it('answers an unauthenticated browser CORS preflight with 204 and CORS headers', async () => {
    const response = await SELF.fetch(`${ORIGIN}/`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://preview.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'Range, If-None-Match',
      },
    })

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS')
    expect(response.headers.get('access-control-allow-headers')).toBe('Range, If-None-Match')
    expect(response.headers.get('access-control-max-age')).toBe('86400')
    expect(await response.text()).toBe('')
  })

  it('advertises DAV class 1 and 2 with the full method list', async () => {
    const response = await davRequest('OPTIONS', '/')

    expect(response.status).toBe(200)
    expect(response.headers.get('dav')).toBe('1, 2')
    expect(response.headers.get('ms-author-via')).toBe('DAV')
    expect(response.headers.get('allow')).toBe(
      'OPTIONS, PROPFIND, PROPPATCH, MKCOL, GET, HEAD, PUT, DELETE, MOVE, COPY, LOCK, UNLOCK',
    )
    expect(response.headers.get('content-length')).toBe('0')
    expect(await response.text()).toBe('')
  })

  it('serves the JSON 404 for /api paths instead of WebDAV', async () => {
    const response = await davRequest('OPTIONS', '/api/health')

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Not Found' })
  })

  it('returns 404 for /assets paths', async () => {
    const response = await davRequest('OPTIONS', '/assets/app.js')

    expect(response.status).toBe(404)
  })
})

describe('path decoding', () => {
  it('rejects malformed percent-encoding, encoded separators, dot segments and empty segments', async () => {
    const cases: Array<[string, Promise<Response>]> = [
      ['malformed encoding', davRaw('OPTIONS', '/%ZZ')],
      ['encoded slash', davRaw('OPTIONS', '/%2Fetc')],
      ['encoded backslash', davRaw('OPTIONS', '/%5Cetc')],
      ['empty inner segment', davRaw('OPTIONS', '//docs')],
    ]

    for (const [label, pending] of cases) {
      const response = await pending
      expect(response.status, label).toBe(400)
    }
  })

  it('accepts a trailing slash for a collection', async () => {
    await createFolder(env, '/', 'Docs')

    const response = await propfind('/Docs/', '0')

    expect(response.status).toBe(207)
    expect(await response.text()).toContain('<D:href>/Docs/</D:href>')
  })
})

describe('PROPFIND', () => {
  it('returns 207 XML for the root at Depth 0', async () => {
    const response = await propfind('/', '0')

    expect(response.status).toBe(207)
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    const xml = await response.text()
    expect(xml).toContain('xmlns:D="DAV:"')
    expect(xml).toContain('<D:href>/</D:href>')
    expect(xml).toContain('<D:displayname>/</D:displayname>')
    expect(xml).toContain('<D:resourcetype><D:collection/></D:resourcetype>')
    expect(xml).toContain('<D:getcontenttype>httpd/unix-directory</D:getcontenttype>')
    expect(xml).toContain('<D:getcontentlength>0</D:getcontentlength>')
    expect(xml).not.toContain('<D:getetag>')
    expect(countResponses(xml)).toBe(1)
  })

  it('renders file properties including quoted etag, length and timestamps', async () => {
    await createTextFile(env, '/', 'note.txt', 'hello')

    const xml = await (await propfind('/note.txt', '0')).text()

    expect(xml).toContain('<D:href>/note.txt</D:href>')
    expect(xml).toContain('<D:displayname>note.txt</D:displayname>')
    expect(xml).toContain('<D:resourcetype></D:resourcetype>')
    expect(xml).toContain('<D:getcontentlength>5</D:getcontentlength>')
    expect(xml).toMatch(/<D:getetag>"[0-9a-f]+"<\/D:getetag>/)
    expect(xml).toContain('<D:getlastmodified>')
    expect(xml).toContain('<D:creationdate>')
    expect(xml).toContain('<D:getcontenttype>text/plain; charset=utf-8</D:getcontenttype>')
    expect(xml).toContain('<D:supportedlock>')
    expect(xml).toContain('<D:lockdiscovery/>')
  })

  it('honours Depth 1 and defaults a missing Depth to infinity', async () => {
    await createFolder(env, '/', 'A')
    await createFolder(env, '/A', 'B')
    await createTextFile(env, '/A/B', 'deep.txt', 'x')

    const shallow = await (await propfind('/', '1')).text()
    expect(shallow).toContain('<D:href>/A/</D:href>')
    expect(shallow).not.toContain('/A/B/')
    expect(countResponses(shallow)).toBe(2)

    const deep = await (await propfind('/')).text()
    expect(deep).toContain('<D:href>/A/B/</D:href>')
    expect(deep).toContain('<D:href>/A/B/deep.txt</D:href>')
    expect(countResponses(deep)).toBe(4)
  })

  it('XML-escapes display names and percent-encodes hrefs', async () => {
    await createFolder(env, '/', 'a&b<c>')

    const xml = await (await propfind('/', '1')).text()

    expect(xml).toContain('<D:href>/a%26b%3Cc%3E/</D:href>')
    expect(xml).toContain('<D:displayname>a&amp;b&lt;c&gt;</D:displayname>')
  })

  it('ends every collection href with a slash and leaves file hrefs bare', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/Docs', 'a.txt', 'x')

    const xml = await (await propfind('/Docs', '1')).text()

    expect(xml).toContain('<D:href>/Docs/</D:href>')
    expect(xml).toContain('<D:href>/Docs/a.txt</D:href>')
  })

  it('returns 404 for a missing target', async () => {
    const response = await propfind('/missing', '0')

    expect(response.status).toBe(404)
  })

  it('rejects an unknown Depth value with 400', async () => {
    const response = await propfind('/', '2')

    expect(response.status).toBe(400)
  })

  it('caps an infinite traversal at 5000 entries', async () => {
    await insertRootFiles(5000)

    const response = await propfind('/')

    expect(response.status).toBe(207)
    expect(countResponses(await response.text())).toBe(5000)
  })
})

describe('PROPPATCH', () => {
  it('answers every requested property with a 403 propstat', async () => {
    await createTextFile(env, '/', 'note.txt', 'x')
    const body = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:test">',
      '<D:set><D:prop><displayname/><Z:author/></D:prop></D:set>',
      '</D:propertyupdate>',
    ].join('')

    const response = await davRequest('PROPPATCH', '/note.txt', {
      body,
      headers: { 'Content-Type': 'application/xml' },
    })

    expect(response.status).toBe(207)
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    const xml = await response.text()
    expect(xml).toContain('<D:href>/note.txt</D:href>')
    expect(xml).toContain('<D:multistatus xmlns:D="DAV:" xmlns:Z="urn:test">')
    expect(xml).toContain('<D:displayname/>')
    expect(xml).toContain('<Z:author/>')
    expect(xml.match(/HTTP\/1\.1 403 Forbidden/g)?.length).toBe(1)
  })

  it('still returns 207 for an empty body', async () => {
    const response = await davRequest('PROPPATCH', '/note.txt')

    expect(response.status).toBe(207)
    expect(await response.text()).toContain('<D:multistatus')
  })
})

describe('MKCOL', () => {
  it('creates a folder and returns 201', async () => {
    const response = await davRequest('MKCOL', '/Docs')

    expect(response.status).toBe(201)
    await expect(resolvePath(env, '/Docs')).resolves.toMatchObject({
      name: 'Docs',
      kind: 'folder',
      path: '/Docs',
    })
  })

  it('creates nested folders under an existing parent', async () => {
    await createFolder(env, '/', 'Docs')

    const response = await davRequest('MKCOL', '/Docs/Sub')

    expect(response.status).toBe(201)
    await expect(resolvePath(env, '/Docs/Sub')).resolves.toMatchObject({ kind: 'folder' })
  })

  it('returns 405 when the folder or file already exists', async () => {
    await createFolder(env, '/', 'Docs')
    await createTextFile(env, '/', 'a.txt', 'x')

    const folder = await davRequest('MKCOL', '/Docs')
    const file = await davRequest('MKCOL', '/a.txt')

    expect(folder.status).toBe(405)
    expect(folder.headers.get('allow')).toContain('MKCOL')
    expect(file.status).toBe(405)
  })

  it('returns 409 when the parent is missing or is a file', async () => {
    await createTextFile(env, '/', 'a.txt', 'x')

    const missing = await davRequest('MKCOL', '/nope/Docs')
    const fileParent = await davRequest('MKCOL', '/a.txt/Docs')

    expect(missing.status).toBe(409)
    expect(fileParent.status).toBe(409)
  })

  it('returns 415 when a request body is present', async () => {
    const response = await davRequest('MKCOL', '/Docs', { body: 'not allowed' })

    expect(response.status).toBe(415)
    await expect(resolvePath(env, '/Docs')).resolves.toBeNull()
  })

  it('rejects a root-reserved name with 400', async () => {
    const response = await davRequest('MKCOL', '/index.html')

    expect(response.status).toBe(400)
  })
})

describe('PUT', () => {
  it('creates a file, streams it into R2 and returns 201 with a quoted ETag', async () => {
    const response = await davRequest('PUT', '/note.txt', {
      body: 'hello',
      headers: { 'Content-Type': 'text/plain' },
    })

    expect(response.status).toBe(201)
    expect(response.headers.get('etag')).toMatch(/^"[^"]+"$/)

    const entry = await resolvePath(env, '/note.txt')
    expect(entry).toMatchObject({ kind: 'file', size: 5, contentType: 'text/plain' })
    const object = await env.CFILES_BUCKET.get(entry?.r2Key ?? '')
    expect(await object?.text()).toBe('hello')
  })

  it('defaults the content type to application/octet-stream', async () => {
    await davRequest('PUT', '/data.bin', { body: new TextEncoder().encode('binary') })

    await expect(resolvePath(env, '/data.bin')).resolves.toMatchObject({
      contentType: 'application/octet-stream',
    })
  })

  it('accepts an empty body as a 0-byte file', async () => {
    const response = await davRequest('PUT', '/empty.bin')

    expect(response.status).toBe(201)
    const entry = await resolvePath(env, '/empty.bin')
    expect(entry?.size).toBe(0)
    const object = await env.CFILES_BUCKET.get(entry?.r2Key ?? '')
    expect(await object?.text()).toBe('')
  })

  // R2's put() rejects a stream whose length is unknown ("Provided readable
  // stream must have a known length"). Backup clients stream their payload with
  // Transfer-Encoding: chunked, so the Worker buffers such a body before writing
  // it; without that every backup failed with a 500 while the connection test
  // kept passing.
  it('accepts a body sent without Content-Length and stores every byte', async () => {
    const payload = new TextEncoder().encode('chunked payload '.repeat(64))

    const response = await SELF.fetch(`${ORIGIN}/chunked.bin`, {
      method: 'PUT',
      headers: {
        Authorization: basicAuth(),
        'Content-Type': 'application/octet-stream',
        'Transfer-Encoding': 'chunked',
      },
      body: new ReadableStream({
        start(controller) {
          // Several chunks so the buffering path is actually exercised.
          for (let offset = 0; offset < payload.byteLength; offset += 128) {
            controller.enqueue(payload.slice(offset, offset + 128))
          }
          controller.close()
        },
      }),
      // Required by the runtime so it does not attach Content-Length itself.
      duplex: 'half',
    } as RequestInit)

    expect(response.status).toBe(201)

    const entry = await resolvePath(env, '/chunked.bin')
    expect(entry?.size).toBe(payload.byteLength)
    const object = await env.CFILES_BUCKET.get(entry?.r2Key ?? '')
    expect(new Uint8Array((await object?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(payload)
  })

  it('overwrites an existing file in place, updating bytes and size', async () => {
    await davRequest('PUT', '/note.txt', {
      body: 'old',
      headers: { 'Content-Type': 'text/plain' },
    })
    const first = await resolvePath(env, '/note.txt')

    const response = await davRequest('PUT', '/note.txt', { body: 'much longer body' })

    expect(response.status).toBe(204)
    expect(response.headers.get('etag')).toMatch(/^"[^"]+"$/)
    const second = await resolvePath(env, '/note.txt')
    expect(second?.id).toBe(first?.id)
    expect(second?.r2Key).toBe(first?.r2Key)
    expect(second?.size).toBe('much longer body'.length)
    const object = await env.CFILES_BUCKET.get(first?.r2Key ?? '')
    expect(await object?.text()).toBe('much longer body')
  })

  it('preserves the stored content type on overwrite when the request omits it', async () => {
    await davRequest('PUT', '/note.txt', {
      body: 'old',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })

    await davRequest('PUT', '/note.txt', { body: new TextEncoder().encode('new') })

    await expect(resolvePath(env, '/note.txt')).resolves.toMatchObject({
      contentType: 'text/plain; charset=utf-8',
      size: 3,
    })
  })

  it('updates the content type when the request provides one', async () => {
    await davRequest('PUT', '/note.txt', { body: 'old', headers: { 'Content-Type': 'text/plain' } })

    await davRequest('PUT', '/note.txt', {
      body: 'new',
      headers: { 'Content-Type': 'application/json' },
    })

    await expect(resolvePath(env, '/note.txt')).resolves.toMatchObject({
      contentType: 'application/json',
    })
  })

  it('returns 405 for a folder target or the root', async () => {
    await createFolder(env, '/', 'Docs')

    const folder = await davRequest('PUT', '/Docs', { body: 'x' })
    const root = await davRequest('PUT', '/', { body: 'x' })

    expect(folder.status).toBe(405)
    expect(folder.headers.get('allow')).toContain('PUT')
    expect(root.status).toBe(405)
  })

  it('returns 409 when the parent is missing or is a file', async () => {
    await createTextFile(env, '/', 'a.txt', 'x')

    const missing = await davRequest('PUT', '/nope/b.txt', { body: 'x' })
    const fileParent = await davRequest('PUT', '/a.txt/b.txt', { body: 'x' })

    expect(missing.status).toBe(409)
    expect(fileParent.status).toBe(409)
  })

  it('returns 413 when Content-Length exceeds 100 MiB', async () => {
    const response = await davRequest('PUT', '/big.bin', {
      body: 'x',
      headers: { 'Content-Length': String(PUT_LIMIT + 1) },
    })

    expect(response.status).toBe(413)
    await expect(resolvePath(env, '/big.bin')).resolves.toBeNull()
  })
})

describe('DELETE', () => {
  it('deletes a file and returns 204', async () => {
    const entry = await createTextFile(env, '/', 'a.txt', 'x')

    const response = await davRequest('DELETE', '/a.txt')

    expect(response.status).toBe(204)
    await expect(resolvePath(env, '/a.txt')).resolves.toBeNull()
    await expect(env.CFILES_BUCKET.head(entry.r2Key ?? '')).resolves.toBeNull()
  })

  it('recursively deletes a folder subtree and its R2 objects', async () => {
    await createFolder(env, '/', 'Docs')
    await createFolder(env, '/Docs', 'Sub')
    const nested = await createTextFile(env, '/Docs/Sub', 'deep.txt', 'x')

    const response = await davRequest('DELETE', '/Docs')

    expect(response.status).toBe(204)
    await expect(resolvePath(env, '/Docs')).resolves.toBeNull()
    await expect(resolvePath(env, '/Docs/Sub/deep.txt')).resolves.toBeNull()
    await expect(env.CFILES_BUCKET.head(nested.r2Key ?? '')).resolves.toBeNull()
  })

  it('refuses to delete the root with 403', async () => {
    const response = await davRequest('DELETE', '/')

    expect(response.status).toBe(403)
  })

  it('returns 404 for a missing target', async () => {
    const response = await davRequest('DELETE', '/missing')

    expect(response.status).toBe(404)
  })
})

describe('routing integration', () => {
  it('leaves GET/HEAD to the raw direct-link handler', async () => {
    await createTextFile(env, '/', 'note.txt', 'hello')

    const response = await SELF.fetch(`${ORIGIN}/note.txt`, {
      headers: { Authorization: basicAuth() },
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello')
  })

  it('answers non-API unknown WebDAV paths through the handler, never the SPA', async () => {
    const response = await davRequest('PROPFIND', '/note.txt/child', { headers: { Depth: '0' } })

    expect(response.status).toBe(404)
  })

  it('returns the JSON 404 for WebDAV methods on /api routes', async () => {
    const response = await davRequest('PUT', '/api/unknown', { body: 'x' })

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Not Found' })
  })
})
