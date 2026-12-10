import { SELF, env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { issueFileToken, issueSession, verifyFileToken } from '../../src/worker/auth'
import { createFolder, createTextFile, setFolderPublic } from '../../src/worker/files/crud'
import { encodePathForUrl } from '../../src/worker/files/paths'
import { resetSiteSettings, saveSiteSettings } from '../../src/worker/settings'
import {
  isActiveContent,
  makeContentDisposition,
  parseRange,
} from '../../src/worker/files/raw'

const ORIGIN = 'https://example.com'
const HOUR_MS = 60 * 60 * 1000
const TTL_HOURS = 24

interface FileFixture {
  id: string
  path: string
  r2Key: string
  size: number
  updatedAt: number
}

/** Builds a Basic Auth header for the administrator (the username is ignored). */
function basicAuthHeader(): string {
  return `Basic ${btoa(`admin:${env.CFILES_ADMIN_PASSWORD}`)}`
}

/** Issues an administrator session and returns its `Cookie` value. */
async function adminCookie(): Promise<string> {
  const setCookie = await issueSession(env)
  return setCookie.split(';')[0] ?? ''
}

/** Creates a public folder (readable by guests) and returns it. */
async function makePublicFolder(name: string): Promise<{ id: string; path: string }> {
  const folder = await createFolder(env, '/', name)
  await setFolderPublic(env, `/${name}`, true)
  return folder
}

/**
 * Stores raw bytes in R2 and inserts the matching `files` row directly, so
 * tests can serve binary fixture types that `createTextFile` never produces.
 * The DB `etag` is left `NULL` to exercise the R2 `httpEtag` fallback.
 */
async function putFile(
  parentId: string,
  parentPath: string,
  name: string,
  data: string | Uint8Array,
  contentType: string | null,
): Promise<FileFixture> {
  const id = crypto.randomUUID()
  const r2Key = `objects/${id}`
  if (contentType === null) {
    await env.CFILES_BUCKET.put(r2Key, data)
  } else {
    await env.CFILES_BUCKET.put(r2Key, data, { httpMetadata: { contentType } })
  }

  const size = typeof data === 'string' ? new TextEncoder().encode(data).byteLength : data.byteLength
  const now = Date.now()
  await env.CFILES_DB.prepare(
    `INSERT INTO files
       (id, parent_id, name, name_key, kind, size, content_type, r2_key, etag, is_public, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'file', ?, ?, ?, NULL, 0, ?, ?)`,
  )
    .bind(id, parentId, name, name.toLowerCase(), size, contentType, r2Key, now, now)
    .run()

  const directory = parentPath === '/' ? '' : parentPath
  return { id, path: `${directory}/${name}`, r2Key, size, updatedAt: now }
}

/** Sends a request to the Worker under the test origin. */
function get(path: string, init: RequestInit = {}): Promise<Response> {
  return SELF.fetch(`${ORIGIN}${path}`, init)
}

describe('parseRange', () => {
  it('returns null when the header is missing or empty', () => {
    expect(parseRange(null, 10)).toBeNull()
    expect(parseRange('', 10)).toBeNull()
    expect(parseRange('   ', 10)).toBeNull()
  })

  it('parses start-end, with the end clamped to the last byte', () => {
    expect(parseRange('bytes=0-3', 10)).toEqual({ start: 0, end: 3 })
    expect(parseRange('bytes=2-100', 10)).toEqual({ start: 2, end: 9 })
    expect(parseRange('bytes=9-9', 10)).toEqual({ start: 9, end: 9 })
  })

  it('parses open-ended ranges', () => {
    expect(parseRange('bytes=4-', 10)).toEqual({ start: 4, end: 9 })
    expect(parseRange('bytes=0-', 10)).toEqual({ start: 0, end: 9 })
  })

  it('parses suffix ranges, clamping to the start of the file', () => {
    expect(parseRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 })
    expect(parseRange('bytes=-20', 10)).toEqual({ start: 0, end: 9 })
  })

  it('rejects a non-bytes unit, multiple ranges and malformed numbers', () => {
    expect(parseRange('items=0-3', 10)).toBe('invalid')
    expect(parseRange('bytes=0-3,5-6', 10)).toBe('invalid')
    expect(parseRange('bytes=abc', 10)).toBe('invalid')
    expect(parseRange('bytes=1-2-3', 10)).toBe('invalid')
    expect(parseRange('bytes=', 10)).toBe('invalid')
    expect(parseRange('bytes=-', 10)).toBe('invalid')
    expect(parseRange('bytes=3-1', 10)).toBe('invalid')
  })

  it('rejects a zero suffix length and any range on an empty file', () => {
    expect(parseRange('bytes=-0', 10)).toBe('invalid')
    expect(parseRange('bytes=0-3', 0)).toBe('invalid')
    expect(parseRange('bytes=-1', 0)).toBe('invalid')
  })

  it('rejects a start at or past the size', () => {
    expect(parseRange('bytes=10-', 10)).toBe('invalid')
    expect(parseRange('bytes=11-12', 10)).toBe('invalid')
  })
})

describe('isActiveContent', () => {
  it('flags active extensions case-insensitively', () => {
    for (const name of [
      'page.html',
      'page.HTM',
      'page.xhtml',
      'page.xht',
      'image.svg',
      'feed.xml',
      'style.xsl',
      'style.xslt',
      'app.js',
      'module.mjs',
      'legacy.cjs',
    ]) {
      expect(isActiveContent(name, null)).toBe(true)
    }
  })

  it('flags active MIME bases even when the extension is harmless', () => {
    for (const contentType of [
      'text/html',
      'text/html; charset=utf-8',
      'application/xhtml+xml',
      'image/svg+xml',
      'application/xml',
      'text/xml',
      'application/javascript',
      'text/javascript',
      'application/ecmascript',
      'text/ecmascript',
    ]) {
      expect(isActiveContent('note.txt', contentType)).toBe(true)
    }
  })

  it('leaves passive types inline', () => {
    expect(isActiveContent('photo.png', 'image/png')).toBe(false)
    expect(isActiveContent('doc.pdf', 'application/pdf')).toBe(false)
    expect(isActiveContent('note.txt', 'text/plain; charset=utf-8')).toBe(false)
    expect(isActiveContent('archive.tar.gz', 'application/gzip')).toBe(false)
  })
})

describe('makeContentDisposition', () => {
  it('uses inline by default and attachment when downloading', () => {
    expect(makeContentDisposition('photo.png', false)).toBe(
      `inline; filename="photo.png"; filename*=UTF-8''photo.png`,
    )
    expect(makeContentDisposition('photo.png', true)).toBe(
      `attachment; filename="photo.png"; filename*=UTF-8''photo.png`,
    )
  })

  it('builds an ASCII fallback and an RFC 5987 UTF-8 name for Chinese files', () => {
    expect(makeContentDisposition('报告 2024.pdf', false)).toBe(
      `inline; filename="__ 2024.pdf"; filename*=UTF-8''%E6%8A%A5%E5%91%8A%202024.pdf`,
    )
  })

  it('replaces quotes and backslashes in the fallback and encodes them in filename*', () => {
    expect(makeContentDisposition('a"b\\c.pdf', true)).toBe(
      `attachment; filename="a_b_c.pdf"; filename*=UTF-8''a%22b%5Cc.pdf`,
    )
  })

  it("percent-encodes '()* in the RFC 5987 component", () => {
    expect(makeContentDisposition('a(b)*c.txt', false)).toBe(
      `inline; filename="a(b)*c.txt"; filename*=UTF-8''a%28b%29%2Ac.txt`,
    )
  })
})

describe('direct links: permissions', () => {
  it('serves a public file to a guest with the full header set', async () => {
    const folder = await makePublicFolder('pub')
    const content = '0123456789'
    const file = await putFile(folder.id, '/pub', 'a.txt', content, 'text/plain')

    const response = await get('/pub/a.txt')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/plain')
    expect(response.headers.get('content-length')).toBe('10')
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('cache-control')).toBe('private, no-cache')
    expect(response.headers.get('content-disposition')).toMatch(/^inline;/)
    expect(response.headers.get('etag')).toMatch(/^".+"$/)
    expect(response.headers.get('last-modified')).toBe(new Date(file.updatedAt).toUTCString())
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await response.text()).toBe(content)
  })

  it('adds Access-Control-Allow-Origin only when the external viewer is enabled', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'a.txt', '0123456789', 'text/plain')

    try {
      const off = await get('/pub/a.txt')
      expect(off.status).toBe(200)
      expect(off.headers.get('access-control-allow-origin')).toBeNull()

      await saveSiteSettings(env, { externalViewer: true })
      const on = await get('/pub/a.txt')
      expect(on.status).toBe(200)
      expect(on.headers.get('access-control-allow-origin')).toBe('*')
      expect(on.headers.get('x-content-type-options')).toBe('nosniff')
    } finally {
      await resetSiteSettings(env)
    }
  })

  it('defaults a NULL content type to application/octet-stream', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'blob.bin', new Uint8Array([1, 2, 3]), null)

    const response = await get('/pub/blob.bin')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/octet-stream')
    expect((await response.arrayBuffer()).byteLength).toBe(3)
  })

  it('returns a plain 404 to guests for a private file and a missing path', async () => {
    const folder = await createFolder(env, '/', 'private')
    await putFile(folder.id, '/private', 'secret.txt', 'secret', 'text/plain')

    const priv = await get('/private/secret.txt')
    expect(priv.status).toBe(404)
    expect(await priv.text()).toBe('Not Found')
    expect(priv.headers.get('content-type')).not.toContain('text/html')

    const missing = await get('/nope/missing.txt')
    expect(missing.status).toBe(404)
    expect(await missing.text()).toBe('Not Found')
  })

  it('serves a private file to an administrator session cookie', async () => {
    const folder = await createFolder(env, '/', 'private')
    await putFile(folder.id, '/private', 'secret.txt', 'secret', 'text/plain')
    const cookie = await adminCookie()

    const response = await get('/private/secret.txt', { headers: { Cookie: cookie } })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('secret')
  })

  it('serves a private file to Basic Auth regardless of username', async () => {
    const folder = await createFolder(env, '/', 'private')
    await putFile(folder.id, '/private', 'secret.txt', 'secret', 'text/plain')

    const response = await get('/private/secret.txt', {
      headers: { Authorization: basicAuthHeader() },
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('secret')
  })

  it('serves a private file with a valid token and rejects tampered, expired or wrong-path tokens', async () => {
    const folder = await createFolder(env, '/', 'private')
    const file = await putFile(folder.id, '/private', 'secret.txt', 'secret', 'text/plain')
    const token = await issueFileToken(env, file.path, TTL_HOURS)

    const valid = await get(`/private/secret.txt?token=${encodeURIComponent(token)}`)
    expect(valid.status).toBe(200)
    expect(await valid.text()).toBe('secret')

    const tampered = (token[0] === 'e' ? 'f' : 'e') + token.slice(1)
    const tamperedResponse = await get(`/private/secret.txt?token=${encodeURIComponent(tampered)}`)
    expect(tamperedResponse.status).toBe(404)

    const expired = await issueFileToken(env, file.path, 1, Date.now() - 2 * HOUR_MS)
    const expiredResponse = await get(`/private/secret.txt?token=${encodeURIComponent(expired)}`)
    expect(expiredResponse.status).toBe(404)

    const otherPath = await issueFileToken(env, '/private/other.txt', TTL_HOURS)
    const wrongPath = await get(`/private/secret.txt?token=${encodeURIComponent(otherPath)}`)
    expect(wrongPath.status).toBe(404)
  })

  it('does not let a token authorize a folder', async () => {
    const folder = await createFolder(env, '/', 'private')
    const folderToken = await issueFileToken(env, folder.path, TTL_HOURS)

    const response = await get(`/private?token=${encodeURIComponent(folderToken)}`, {
      headers: { Accept: 'text/html' },
    })

    expect(response.status).toBe(404)
  })
})

describe('direct links: ranges and conditionals', () => {
  it('returns 206 with Content-Range for start-end, open-ended and suffix ranges', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'a.txt', '0123456789', 'text/plain')

    const first = await get('/pub/a.txt', { headers: { Range: 'bytes=0-3' } })
    expect(first.status).toBe(206)
    expect(first.headers.get('content-range')).toBe('bytes 0-3/10')
    expect(first.headers.get('content-length')).toBe('4')
    expect(await first.text()).toBe('0123')

    const open = await get('/pub/a.txt', { headers: { Range: 'bytes=4-' } })
    expect(open.status).toBe(206)
    expect(open.headers.get('content-range')).toBe('bytes 4-9/10')
    expect(await open.text()).toBe('456789')

    const suffix = await get('/pub/a.txt', { headers: { Range: 'bytes=-3' } })
    expect(suffix.status).toBe(206)
    expect(suffix.headers.get('content-range')).toBe('bytes 7-9/10')
    expect(await suffix.text()).toBe('789')

    const clamped = await get('/pub/a.txt', { headers: { Range: 'bytes=8-100' } })
    expect(clamped.status).toBe(206)
    expect(clamped.headers.get('content-range')).toBe('bytes 8-9/10')
    expect(await clamped.text()).toBe('89')
  })

  it('returns 416 with bytes */size for unsatisfiable, malformed, multi-range and empty-file ranges', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'a.txt', '0123456789', 'text/plain')

    for (const header of ['bytes=20-30', 'bytes=abc', 'bytes=0-1,3-4', 'bytes=-0']) {
      const response = await get('/pub/a.txt', { headers: { Range: header } })
      expect(response.status).toBe(416)
      expect(response.headers.get('content-range')).toBe('bytes */10')
      expect(await response.text()).toBe('')
    }

    await putFile(folder.id, '/pub', 'empty.txt', new Uint8Array(0), 'text/plain')
    const empty = await get('/pub/empty.txt', { headers: { Range: 'bytes=0-1' } })
    expect(empty.status).toBe(416)
    expect(empty.headers.get('content-range')).toBe('bytes */0')
    expect(await empty.text()).toBe('')
  })

  it('returns 304 when If-None-Match matches the ETag', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'a.txt', '0123456789', 'text/plain')

    const full = await get('/pub/a.txt')
    const etag = full.headers.get('etag') ?? ''
    expect(etag).toMatch(/^".+"$/)
    const bare = etag.replace(/^W\//, '').replace(/^"|"$/g, '')

    for (const header of [etag, bare, `W/${etag}`, `"nope", ${etag}`]) {
      const response = await get('/pub/a.txt', { headers: { 'If-None-Match': header } })
      expect(response.status).toBe(304)
      expect(await response.text()).toBe('')
      expect(response.headers.get('etag')).toBe(etag)
    }

    const mismatch = await get('/pub/a.txt', { headers: { 'If-None-Match': '"nope"' } })
    expect(mismatch.status).toBe(200)
    expect(await mismatch.text()).toBe('0123456789')
  })

  it('quotes the stored DB etag and honors it for 304', async () => {
    const folder = await makePublicFolder('pub')
    const entry = await createTextFile(env, '/pub', 'note.txt', 'hello')

    const full = await get('/pub/note.txt')
    expect(full.headers.get('etag')).toBe(`"${entry.etag}"`)

    const conditional = await get('/pub/note.txt', {
      headers: { 'If-None-Match': `"${entry.etag}"` },
    })
    expect(conditional.status).toBe(304)
    expect(await conditional.text()).toBe('')
  })

  it('returns 404 when the DB row exists but the R2 object is gone', async () => {
    const folder = await makePublicFolder('pub')
    const file = await putFile(folder.id, '/pub', 'a.txt', 'x', 'text/plain')
    await env.CFILES_BUCKET.delete(file.r2Key)

    const response = await get('/pub/a.txt')
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Not Found')
  })

  it('HEAD returns the full Content-Length, ignores Range and has no body', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'a.txt', '0123456789', 'text/plain')

    const plain = await get('/pub/a.txt', { method: 'HEAD' })
    expect(plain.status).toBe(200)
    expect(plain.headers.get('content-length')).toBe('10')
    expect(await plain.text()).toBe('')

    const ranged = await get('/pub/a.txt', { method: 'HEAD', headers: { Range: 'bytes=0-3' } })
    expect(ranged.status).toBe(200)
    expect(ranged.headers.get('content-length')).toBe('10')
    expect(ranged.headers.get('content-range')).toBeNull()
    expect(await ranged.text()).toBe('')

    const etag = plain.headers.get('etag') ?? ''
    const conditional = await get('/pub/a.txt', {
      method: 'HEAD',
      headers: { 'If-None-Match': etag },
    })
    expect(conditional.status).toBe(304)
    expect(await conditional.text()).toBe('')
  })
})

describe('direct links: content disposition', () => {
  it('forces attachment for HTML, SVG, XML and JavaScript', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'page.html', '<h1>x</h1>', 'text/html')
    await putFile(folder.id, '/pub', 'image.svg', '<svg/>', 'image/svg+xml')
    await putFile(folder.id, '/pub', 'feed.xml', '<rss/>', 'application/xml')
    await putFile(folder.id, '/pub', 'app.js', 'alert(1)', 'application/javascript')

    for (const name of ['page.html', 'image.svg', 'feed.xml', 'app.js']) {
      const response = await get(`/pub/${name}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-disposition')).toMatch(/^attachment;/)
    }
  })

  it('is active from the MIME type even with a harmless extension', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'evil.txt', '<script>x</script>', 'text/html')

    const response = await get('/pub/evil.txt')

    expect(response.headers.get('content-disposition')).toMatch(/^attachment;/)
  })

  it('serves images and PDFs inline unless download=1 is requested', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'photo.png', new Uint8Array([1]), 'image/png')
    await putFile(folder.id, '/pub', 'doc.pdf', '%PDF-1.4', 'application/pdf')

    const image = await get('/pub/photo.png')
    expect(image.headers.get('content-disposition')).toMatch(/^inline;/)

    const pdf = await get('/pub/doc.pdf')
    expect(pdf.headers.get('content-disposition')).toMatch(/^inline;/)

    const forced = await get('/pub/photo.png?download=1')
    expect(forced.headers.get('content-disposition')).toMatch(/^attachment;/)
  })
})

describe('direct links: folders and path handling', () => {
  it('redirects a readable folder to the hash route when HTML is accepted', async () => {
    await makePublicFolder('pub')

    const response = await get('/pub', { headers: { Accept: 'text/html' }, redirect: 'manual' })

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/#/files/pub')
  })

  it('URL-encodes the folder path in the redirect', async () => {
    await makePublicFolder('资料')

    const response = await get(encodePathForUrl('/资料'), {
      headers: { Accept: 'text/html' },
      redirect: 'manual',
    })

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(`/#/files${encodePathForUrl('/资料')}`)
  })

  it('returns 404 for a folder without an HTML Accept header', async () => {
    await makePublicFolder('pub')

    const response = await get('/pub')

    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Not Found')
  })

  it('returns 404 for a private folder even when HTML is accepted', async () => {
    await createFolder(env, '/', 'private')

    const response = await get('/private', { headers: { Accept: 'text/html' } })

    expect(response.status).toBe(404)
  })

  it('decodes Chinese, spaces and # in file names', async () => {
    const folder = await makePublicFolder('pub')
    const entry = await createTextFile(env, '/pub', '报告 2024 #1.txt', 'hello')

    const response = await get(encodePathForUrl(entry.path))

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello')
    expect(response.headers.get('content-disposition')).toContain('filename*=UTF-8')
  })

  it('accepts one trailing slash but rejects empty, dot, malformed and separator segments', async () => {
    const folder = await makePublicFolder('pub')
    await putFile(folder.id, '/pub', 'a.txt', 'hello', 'text/plain')

    const trailing = await get('/pub/a.txt/')
    expect(trailing.status).toBe(200)
    expect(await trailing.text()).toBe('hello')

    for (const path of [
      '/pub//a.txt',
      '/pub/%2e%2e/a.txt',
      '/pub/a%2Fb.txt',
      '/pub/a%5Cb.txt',
      '/pub/%E0%A4%A',
    ]) {
      const response = await get(path)
      expect(response.status).toBe(404)
    }
  })

  it('keeps /api/* JSON 404s and the SPA shell working', async () => {
    const api = await get('/api/unknown')
    expect(api.status).toBe(404)
    expect(api.headers.get('content-type')).toContain('application/json')
    expect(await api.json()).toEqual({ error: 'Not Found' })

    const root = await get('/')
    expect(root.status).toBe(200)
    expect(root.headers.get('content-type')).toContain('text/html')
  })
})

describe('POST /api/token', () => {
  interface TokenBody {
    url: string
    token: string
    expiresAt: number
  }

  async function postToken(body: unknown, headers: Record<string, string>): Promise<Response> {
    return SELF.fetch(`${ORIGIN}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  }

  it('issues a working token URL for a private file', async () => {
    const folder = await createFolder(env, '/', 'private')
    const file = await putFile(folder.id, '/private', 'secret.txt', 'secret', 'text/plain')

    const before = Date.now()
    const response = await postToken(
      { path: file.path },
      { Authorization: basicAuthHeader(), Origin: ORIGIN },
    )
    const after = Date.now()

    expect(response.status).toBe(200)
    const body = (await response.json()) as TokenBody
    expect(body.url).toBe(
      `${ORIGIN}${encodePathForUrl(file.path)}?token=${encodeURIComponent(body.token)}`,
    )
    expect(body.expiresAt).toBeGreaterThanOrEqual(before + TTL_HOURS * HOUR_MS - 1000)
    expect(body.expiresAt).toBeLessThanOrEqual(after + TTL_HOURS * HOUR_MS + 1000)
    await expect(verifyFileToken(env, file.path, body.token)).resolves.toBe(true)

    const download = await SELF.fetch(body.url)
    expect(download.status).toBe(200)
    expect(await download.text()).toBe('secret')
  })

  it('uses the resolved stored path casing when issuing the token', async () => {
    const folder = await makePublicFolder('Pub')
    const file = await putFile(folder.id, '/Pub', 'Report.TXT', 'hello', 'text/plain')

    const response = await postToken(
      { path: '/pub/report.txt' },
      { Authorization: basicAuthHeader(), Origin: ORIGIN },
    )

    expect(response.status).toBe(200)
    const body = (await response.json()) as TokenBody
    expect(body.url).toContain(encodePathForUrl('/Pub/Report.TXT'))
    await expect(verifyFileToken(env, file.path, body.token)).resolves.toBe(true)
  })

  it('requires admin, rejects cross-origin requests and validates the body', async () => {
    const folder = await createFolder(env, '/', 'private')
    const file = await putFile(folder.id, '/private', 'secret.txt', 'secret', 'text/plain')

    const guest = await postToken({ path: file.path }, { Origin: ORIGIN })
    expect(guest.status).toBe(401)

    const crossOrigin = await postToken(
      { path: file.path },
      { Authorization: basicAuthHeader(), Origin: 'https://evil.example' },
    )
    expect(crossOrigin.status).toBe(403)
    await expect(crossOrigin.json()).resolves.toMatchObject({ error: { code: 'FORBIDDEN' } })

    for (const body of ['{not json', {}, { path: 42 }]) {
      const invalid = await postToken(body, { Authorization: basicAuthHeader(), Origin: ORIGIN })
      expect(invalid.status).toBe(400)
      await expect(invalid.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })
    }
  })

  it('returns 404 for a missing path and 400 NOT_A_FILE for a folder', async () => {
    const folder = await createFolder(env, '/', 'private')

    const missing = await postToken(
      { path: '/private/missing.txt' },
      { Authorization: basicAuthHeader(), Origin: ORIGIN },
    )
    expect(missing.status).toBe(404)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } })

    const notAFile = await postToken(
      { path: folder.path },
      { Authorization: basicAuthHeader(), Origin: ORIGIN },
    )
    expect(notAFile.status).toBe(400)
    await expect(notAFile.json()).resolves.toMatchObject({ error: { code: 'NOT_A_FILE' } })
  })
})

describe('download accounting', () => {
  interface DownloadRow {
    path: string
    size: number
    ip: string
    source: string
  }

  /** 读取下载记录，按写入顺序返回。 */
  async function downloadRows(): Promise<DownloadRow[]> {
    const result = await env.CFILES_DB.prepare(
      'SELECT path, size, ip, source FROM download_records ORDER BY at ASC, rowid ASC',
    ).all<DownloadRow>()
    return result.results
  }

  /**
   * 一个 41MB 文件被拆成多个 Range 请求下载时，统计必须只算实际发出的字节，
   * 并把同一次下载合并成一条记录。修复前每个分片都按整个文件大小记一行，
   * 77 个分片会把 41MB 记成 3.1GB。
   */
  it('counts transferred bytes for ranged requests and merges one session', async () => {
    const folder = await makePublicFolder('big')
    const payload = new Uint8Array(3 * 1024 * 1024).fill(7)
    await putFile(folder.id, '/big', 'archive.zip', payload, 'application/zip')

    const chunk = 1024 * 1024
    for (let start = 0; start < payload.byteLength; start += chunk) {
      const end = Math.min(start + chunk - 1, payload.byteLength - 1)
      const response = await get('/big/archive.zip?download=1', {
        headers: { Range: `bytes=${start}-${end}` },
      })
      expect(response.status).toBe(206)
      await response.arrayBuffer()
    }

    const rows = await downloadRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ path: '/big/archive.zip', source: 'web' })
    expect(rows[0]?.size).toBe(payload.byteLength)
  })

  it('records a full download once at its real size', async () => {
    const folder = await makePublicFolder('one')
    await putFile(folder.id, '/one', 'doc.zip', '0123456789', 'application/zip')

    const response = await get('/one/doc.zip?download=1')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('0123456789')

    const rows = await downloadRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ path: '/one/doc.zip', size: 10, source: 'web' })
  })

  it('marks Basic-auth downloads as WebDAV and merges their ranges too', async () => {
    const folder = await createFolder(env, '/', 'dav')
    await setFolderPublic(env, '/dav', true)
    await putFile(folder.id, '/dav', 'backup.zip', '0123456789', 'application/zip')

    for (const range of ['bytes=0-4', 'bytes=5-9']) {
      const response = await get('/dav/backup.zip', {
        headers: { Range: range, Authorization: basicAuthHeader() },
      })
      expect(response.status).toBe(206)
      await response.arrayBuffer()
    }

    const rows = await downloadRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ path: '/dav/backup.zip', size: 10, source: 'webdav' })
  })

  it('does not count inline previews or HEAD probes', async () => {
    const folder = await makePublicFolder('view')
    await putFile(folder.id, '/view', 'photo.png', new Uint8Array([1, 2, 3]), 'image/png')

    const inline = await get('/view/photo.png')
    expect(inline.status).toBe(200)
    expect(inline.headers.get('content-disposition')).toMatch(/^inline;/)
    await inline.arrayBuffer()

    await get('/view/photo.png', { method: 'HEAD' })

    expect(await downloadRows()).toHaveLength(0)
  })

  it('keeps a later session in a separate row once the merge window passes', async () => {
    const folder = await makePublicFolder('again')
    await putFile(folder.id, '/again', 'again.zip', '0123456789', 'application/zip')

    const { recordDownload } = await import('../../src/worker/insights')
    const now = Date.now()
    const base = {
      path: '/again/again.zip',
      name: 'again.zip',
      size: 4,
      ip: '203.0.113.7',
      source: 'webdav' as const,
    }
    await recordDownload(env, { ...base, at: now })
    await recordDownload(env, { ...base, at: now + 30_000 })
    await recordDownload(env, { ...base, at: now + 5 * 60_000 })

    const rows = await downloadRows()
    expect(rows).toHaveLength(2)
    expect(rows[0]?.size).toBe(8)
    expect(rows[1]?.size).toBe(4)
  })
})
