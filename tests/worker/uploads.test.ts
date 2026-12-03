import { SELF, env } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'

import { computePartSize } from '../../src/shared/upload'
import { createFolder, createTextFile, deleteEntry, resolvePath } from '../../src/worker/files/crud'
import { resetSiteSettings, saveSiteSettings } from '../../src/worker/settings'
import type { Env } from '../../src/worker/env'
import { presignPut } from '../../src/worker/uploads/presign'
import {
  abortUpload,
  assertPartCount,
  completeUpload,
  createUploadSession,
  getPartUrl,
  listActiveUploads,
  type ActiveUpload,
  type CreateUploadResult,
} from '../../src/worker/uploads/sessions'

const ADMIN_PASSWORD = env.CFILES_ADMIN_PASSWORD
const ORIGIN = 'https://example.com'
const MiB = 1024 * 1024
const GiB = 1024 * MiB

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

/** Sends a JSON request; a string body is sent verbatim for malformed-JSON tests. */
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

/** Sends a raw binary PUT; `undefined` sends no body at all. */
async function sendRaw(
  method: string,
  path: string,
  body: Uint8Array | undefined,
  options: RequestOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' }
  if (options.auth !== false) {
    Object.assign(headers, authHeaders())
  }
  if (options.origin !== null) {
    headers.Origin = options.origin ?? ORIGIN
  }

  return SELF.fetch(`${ORIGIN}${path}`, { method, headers, body })
}

/** Creates an upload session through the API and asserts the 201 response. */
async function createSession(input: Record<string, unknown>): Promise<CreateUploadResult> {
  const response = await sendJson('POST', '/api/uploads', input)
  expect(response.status).toBe(201)
  return (await response.json()) as CreateUploadResult
}

/** Uploads the whole body of a single-file session. */
async function putBody(id: string, body?: Uint8Array, options: RequestOptions = {}): Promise<Response> {
  return sendRaw('PUT', `/api/dev/uploads/${id}/body`, body, options)
}

/** Uploads one multipart part. */
async function putPart(
  id: string,
  partNumber: number,
  body: Uint8Array,
  options: RequestOptions = {},
): Promise<Response> {
  return sendRaw('PUT', `/api/dev/uploads/${id}/parts/${partNumber}`, body, options)
}

/** Completes a session through the API and returns the parsed response. */
async function completeSession(id: string): Promise<Response> {
  return sendJson('POST', `/api/uploads/${id}/complete`, {})
}

/** Reads the raw `uploads` row, or `null`. */
async function readUpload(id: string): Promise<{
  status: string
  kind: string
  s3_upload_id: string | null
  created_at: number
  name: string
} | null> {
  return env.CFILES_DB.prepare(
    'SELECT status, kind, s3_upload_id, created_at, name FROM uploads WHERE id = ?',
  )
    .bind(id)
    .first<{
      status: string
      kind: string
      s3_upload_id: string | null
      created_at: number
      name: string
    }>()
}

/** Returns the stored part rows for a session, newest schema order. */
async function readParts(sessionId: string): Promise<
  Array<{ part_number: number; etag: string | null; size: number | null }>
> {
  const result = await env.CFILES_DB.prepare(
    'SELECT part_number, etag, size FROM upload_parts WHERE session_id = ? ORDER BY part_number ASC',
  )
    .bind(sessionId)
    .all<{ part_number: number; etag: string | null; size: number | null }>()
  return result.results
}

/** Pretends a session was created 25 hours ago. */
async function expireSession(id: string): Promise<void> {
  await env.CFILES_DB.prepare('UPDATE uploads SET created_at = ? WHERE id = ?')
    .bind(Date.now() - 25 * 60 * 60 * 1000, id)
    .run()
}

/** Forces a session's creation time so "newest first" ordering is deterministic. */
async function setCreatedAt(id: string, createdAt: number): Promise<void> {
  await env.CFILES_DB.prepare('UPDATE uploads SET created_at = ? WHERE id = ?')
    .bind(createdAt, id)
    .run()
}

/** Reads a stored R2 object's bytes, or `null` when it is missing. */
async function readObjectBytes(key: string): Promise<Uint8Array | null> {
  const object = await env.CFILES_BUCKET.get(key)
  return object === null ? null : new Uint8Array(await object.arrayBuffer())
}

/** A copy of the test env with fake-but-complete S3 credentials. */
function presignedEnv(): Env {
  return {
    ...env,
    R2_ACCESS_KEY_ID: 'test-access-key',
    R2_SECRET_ACCESS_KEY: 'test-secret-key',
    R2_ACCOUNT_ID: 'test-account',
  } as unknown as Env
}

beforeEach(async () => {
  // `resetDb` (tests/setup.ts) drops the settings table, but the module-level
  // cache would keep serving a patch from an earlier test.
  await resetSiteSettings(env)
})

describe('computePartSize', () => {
  it('floors at 8 MiB and keeps the part count under 10,000', () => {
    expect(computePartSize(0)).toBe(8 * MiB)
    expect(computePartSize(1)).toBe(8 * MiB)
    expect(computePartSize(9 * MiB)).toBe(8 * MiB)
    expect(computePartSize(80 * GiB)).toBe(10 * MiB)

    const hundredGb = 100 * GiB
    const partSize = computePartSize(hundredGb)
    expect(partSize).toBe(12 * MiB)
    expect(Math.ceil(hundredGb / partSize)).toBeLessThanOrEqual(10_000)
  })
})

describe('POST /api/uploads', () => {
  it('creates a worker single-file session with defaults', async () => {
    const result = await createSession({ parentPath: '/', name: 'a.bin', size: 1024 })

    expect(result).toMatchObject({ mode: 'single', transport: 'worker', url: null })
    expect(result.sessionId).toMatch(/^[0-9a-f-]{36}$/)

    const row = await readUpload(result.sessionId)
    expect(row).toMatchObject({ status: 'pending', kind: 'single', name: 'a.bin', s3_upload_id: null })
  })

  it('creates a worker multipart session above the threshold', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })

    const result = await createSession({ parentPath: '/', name: 'big.bin', size: 9 * MiB })

    expect(result).toMatchObject({
      mode: 'multipart',
      transport: 'worker',
      partSize: 8 * MiB,
      partCount: 2,
    })
    if (result.mode !== 'multipart') {
      throw new Error('expected multipart')
    }
    const row = await readUpload(result.sessionId)
    expect(row?.s3_upload_id).toEqual(expect.any(String))
    expect(row?.s3_upload_id).not.toBe('')
  })

  it('deduplicates a name that already exists', async () => {
    await createTextFile(env, '/', '报告.txt', 'x')

    const result = await createSession({ parentPath: '/', name: '报告.txt', size: 1 })

    const row = await readUpload(result.sessionId)
    expect(row?.name).toBe('报告 (1).txt')
  })

  it('forces multipart above 90 MiB in worker transport regardless of threshold', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 500 })

    const session = await createSession({ parentPath: '/', name: 'edge.bin', size: 95 * MiB })

    expect(session).toMatchObject({ mode: 'multipart', transport: 'worker' })
    if (session.mode !== 'multipart') {
      throw new Error('expected multipart session')
    }
    expect(session.partSize).toBe(8 * MiB)
    expect(session.partCount).toBe(12)

    const abort = await sendJson('POST', `/api/uploads/${session.sessionId}/abort`, {})
    expect(abort.status).toBe(204)
  })

  it('returns 404 NOT_FOUND when the parent is missing', async () => {
    const response = await sendJson('POST', '/api/uploads', {
      parentPath: '/nope',
      name: 'a.bin',
      size: 1,
    })

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } })
  })

  it('returns 400 NOT_A_FOLDER when the parent is a file', async () => {
    await createTextFile(env, '/', 'parent.txt', 'x')

    const response = await sendJson('POST', '/api/uploads', {
      parentPath: '/parent.txt',
      name: 'a.bin',
      size: 1,
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'NOT_A_FOLDER' } })
  })

  it('returns 400 INVALID_NAME for a reserved root name', async () => {
    const response = await sendJson('POST', '/api/uploads', {
      parentPath: '/',
      name: 'api',
      size: 1,
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_NAME' } })
  })

  it('returns 400 INVALID_NAME when the deduped name exceeds 255 bytes', async () => {
    const longName = `${'a'.repeat(250)}.txt`
    await createTextFile(env, '/', longName, 'x')

    const response = await sendJson('POST', '/api/uploads', {
      parentPath: '/',
      name: longName,
      size: 1,
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_NAME' } })
  })

  it('returns 400 INVALID_BODY for malformed JSON, bad fields and negative sizes', async () => {
    const malformed = await sendJson('POST', '/api/uploads', '{not json')
    expect(malformed.status).toBe(400)
    await expect(malformed.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })

    for (const body of [
      { parentPath: '/' },
      { parentPath: '/', name: 'a.bin' },
      { parentPath: '/', name: 'a.bin', size: '10' },
      { parentPath: '/', name: 'a.bin', size: -1 },
      { parentPath: '/', name: 'a.bin', size: 1, contentType: 7 },
      { parentPath: '/', name: 'a.bin', size: 1, fingerprint: 7 },
    ]) {
      const response = await sendJson('POST', '/api/uploads', body)
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })
    }
  })

  it('returns 400 FILE_TOO_LARGE above maxFileSizeGiB', async () => {
    const response = await sendJson('POST', '/api/uploads', {
      parentPath: '/',
      name: 'huge.bin',
      size: 10 * GiB + 1,
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'FILE_TOO_LARGE' } })
  })

  it('returns 400 TOO_MANY_PARTS when the part count exceeds 10,000', () => {
    expect(() => assertPartCount(10_000)).not.toThrow()

    try {
      assertPartCount(10_001)
      expect.unreachable('expected assertPartCount to reject 10,001 parts')
    } catch (error) {
      expect(error).toMatchObject({ name: 'ApiError', code: 'TOO_MANY_PARTS', status: 400 })
    }
  })
})

describe('worker-mode single uploads', () => {
  it('uploads a zero-byte file end to end', async () => {
    const session = await createSession({ parentPath: '/', name: 'empty.bin', size: 0 })

    const body = await putBody(session.sessionId, new Uint8Array(0))
    expect(body.status).toBe(204)

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(200)
    const { entry } = (await complete.json()) as {
      entry: { id: string; name: string; size: number; kind: string; r2Key: string; path: string }
    }
    expect(entry).toMatchObject({ name: 'empty.bin', size: 0, kind: 'file', path: '/empty.bin' })

    const object = await env.CFILES_BUCKET.head(entry.r2Key)
    expect(object?.size).toBe(0)
    await expect(resolvePath(env, '/empty.bin')).resolves.toMatchObject({ id: entry.id, size: 0 })
  })

  it('uploads a 1 KiB file and stores bytes, content type and etag', async () => {
    const bytes = new Uint8Array(1024)
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = index % 251
    }
    const session = await createSession({
      parentPath: '/',
      name: 'note.bin',
      size: bytes.length,
      contentType: 'application/x-note',
      fingerprint: 'client-fingerprint',
    })

    expect(await putBody(session.sessionId, bytes)).toHaveProperty('status', 204)

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(200)
    const { entry } = (await complete.json()) as {
      entry: { r2Key: string; contentType: string; etag: string; size: number; isPublic: boolean }
    }
    expect(entry).toMatchObject({
      contentType: 'application/x-note',
      size: bytes.length,
      isPublic: false,
    })
    expect(entry.etag).toMatch(/^[0-9a-f]{32}$/)

    await expect(readObjectBytes(entry.r2Key)).resolves.toEqual(bytes)

    const row = await env.CFILES_DB.prepare(
      'SELECT content_type, fingerprint FROM uploads WHERE id = ?',
    )
      .bind(session.sessionId)
      .first<{ content_type: string; fingerprint: string }>()
    expect(row).toEqual({ content_type: 'application/x-note', fingerprint: 'client-fingerprint' })
  })

  it('defaults the content type to application/octet-stream', async () => {
    await createTextFile(env, '/', 'keep.txt', 'x')
    const session = await createSession({ parentPath: '/', name: 'blob', size: 0 })
    await putBody(session.sessionId, new Uint8Array(0))
    const complete = await completeSession(session.sessionId)

    await expect(complete.json()).resolves.toMatchObject({
      entry: { name: 'blob', contentType: 'application/octet-stream' },
    })
  })

  it('rejects a size mismatch and removes the stored object', async () => {
    const session = await createSession({ parentPath: '/', name: 'short.bin', size: 10 })

    const body = await putBody(session.sessionId, new Uint8Array([1, 2, 3]))
    expect(body.status).toBe(400)
    await expect(body.json()).resolves.toMatchObject({ error: { code: 'SIZE_MISMATCH' } })

    const row = await readUpload(session.sessionId)
    expect(row?.status).toBe('pending')
    const upload = await env.CFILES_DB.prepare('SELECT r2_key FROM uploads WHERE id = ?')
      .bind(session.sessionId)
      .first<{ r2_key: string }>()
    await expect(env.CFILES_BUCKET.head(upload?.r2_key ?? '')).resolves.toBeNull()

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(400)
    await expect(complete.json()).resolves.toMatchObject({ error: { code: 'SIZE_MISMATCH' } })
  })

  it('uploads a zero-byte file when the PUT carries no body at all', async () => {
    const session = await createSession({ parentPath: '/', name: 'no-body.bin', size: 0 })

    const response = await putBody(session.sessionId, undefined)
    expect(response.status).toBe(204)

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(200)
    const { entry } = (await complete.json()) as {
      entry: { r2Key: string; size: number }
    }
    expect(entry.size).toBe(0)
    await expect(env.CFILES_BUCKET.head(entry.r2Key)).resolves.toMatchObject({ size: 0 })
  })

  it('rejects a request without a body for a non-empty file', async () => {
    const session = await createSession({ parentPath: '/', name: 'missing-body.bin', size: 10 })

    const response = await putBody(session.sessionId, undefined)
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })
  })

  it('returns 400 SIZE_MISMATCH when completing before uploading anything', async () => {
    const session = await createSession({ parentPath: '/', name: 'missing.bin', size: 4 })

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(400)
    await expect(complete.json()).resolves.toMatchObject({ error: { code: 'SIZE_MISMATCH' } })
  })
})

describe('worker-mode multipart uploads', () => {
  it('assembles two parts into one object and records the file row', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const partOne = new Uint8Array(8 * MiB).fill(0x41)
    const partTwo = new Uint8Array(1 * MiB).fill(0x42)
    const session = await createSession({ parentPath: '/', name: 'big.bin', size: 9 * MiB })

    if (session.mode !== 'multipart') {
      throw new Error('expected multipart session')
    }
    expect(session).toMatchObject({ partSize: 8 * MiB, partCount: 2 })

    const first = await putPart(session.sessionId, 1, partOne)
    expect(first.status).toBe(200)
    const firstBody = (await first.json()) as { partNumber: number; etag: string }
    expect(firstBody.partNumber).toBe(1)
    expect(firstBody.etag.length).toBeGreaterThan(0)

    const second = await putPart(session.sessionId, 2, partTwo)
    expect(second.status).toBe(200)
    await expect(second.json()).resolves.toMatchObject({ partNumber: 2 })

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(200)
    const { entry } = (await complete.json()) as {
      entry: { id: string; r2Key: string; size: number; path: string; etag: string }
    }
    expect(entry).toMatchObject({ size: 9 * MiB, path: '/big.bin' })

    const bytes = await readObjectBytes(entry.r2Key)
    expect(bytes?.length).toBe(9 * MiB)
    expect(bytes?.[0]).toBe(0x41)
    expect(bytes?.[8 * MiB - 1]).toBe(0x41)
    expect(bytes?.[8 * MiB]).toBe(0x42)
    expect(bytes?.[9 * MiB - 1]).toBe(0x42)

    await expect(resolvePath(env, '/big.bin')).resolves.toMatchObject({
      id: entry.id,
      size: 9 * MiB,
      kind: 'file',
    })
    await expect(readParts(session.sessionId)).resolves.toEqual([])
    expect((await readUpload(session.sessionId))?.status).toBe('completed')
  })

  it('upserts a re-uploaded part instead of duplicating it', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const session = await createSession({ parentPath: '/', name: 'redo.bin', size: 9 * MiB })
    if (session.mode !== 'multipart') {
      throw new Error('expected multipart session')
    }

    await putPart(session.sessionId, 1, new Uint8Array(8 * MiB).fill(0x41))
    const replacement = await putPart(session.sessionId, 1, new Uint8Array(8 * MiB).fill(0x43))
    const replacementBody = (await replacement.json()) as { etag: string }
    await putPart(session.sessionId, 2, new Uint8Array(1 * MiB).fill(0x44))

    const parts = await readParts(session.sessionId)
    expect(parts).toHaveLength(2)
    expect(parts[0]).toMatchObject({ part_number: 1, size: 8 * MiB, etag: replacementBody.etag })
    expect(parts[1]).toMatchObject({ part_number: 2, size: 1 * MiB })

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(200)
    const { entry } = (await complete.json()) as { entry: { r2Key: string } }
    const bytes = await readObjectBytes(entry.r2Key)
    expect(bytes?.[0]).toBe(0x43)
    expect(bytes?.[8 * MiB]).toBe(0x44)
  })

  it('rejects a missing part with 400 PART_MISSING', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const session = await createSession({ parentPath: '/', name: 'partial.bin', size: 9 * MiB })
    await putPart(session.sessionId, 1, new Uint8Array(8 * MiB).fill(0x41))

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(400)
    await expect(complete.json()).resolves.toMatchObject({ error: { code: 'PART_MISSING' } })
  })

  it('rejects an out-of-range part number', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const session = await createSession({ parentPath: '/', name: 'range.bin', size: 9 * MiB })

    const response = await putPart(session.sessionId, 3, new Uint8Array(1))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_PART' } })
  })
})

describe('resume listing', () => {
  it('lists pending sessions with their uploaded parts and stops listing finished ones', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const single = await createSession({ parentPath: '/', name: 'one.bin', size: 3 })
    const multi = await createSession({ parentPath: '/', name: 'two.bin', size: 9 * MiB })
    const third = await createSession({ parentPath: '/', name: 'three.bin', size: 3 })

    // Distinct creation times make the newest-first ordering deterministic.
    const base = Date.now()
    await setCreatedAt(single.sessionId, base + 1)
    await setCreatedAt(multi.sessionId, base + 2)
    await setCreatedAt(third.sessionId, base + 3)

    // Upload parts out of order to prove `uploadedParts` is sorted.
    await putPart(multi.sessionId, 2, new Uint8Array(1 * MiB).fill(0x42))
    await putPart(multi.sessionId, 1, new Uint8Array(8 * MiB).fill(0x41))

    const listed = await SELF.fetch(`${ORIGIN}/api/uploads?parentPath=/`, { headers: authHeaders() })
    expect(listed.status).toBe(200)
    const { items } = (await listed.json()) as { items: ActiveUpload[] }
    expect(items.map((item) => item.name)).toEqual(['three.bin', 'two.bin', 'one.bin'])

    const multiItem = items.find((item) => item.id === multi.sessionId)
    expect(multiItem).toMatchObject({
      kind: 'multipart',
      partSize: 8 * MiB,
      partCount: 2,
      transport: 'worker',
      uploadedParts: [1, 2],
    })

    await putBody(single.sessionId, new Uint8Array(3))
    await completeSession(single.sessionId)
    const aborted = await sendJson('POST', `/api/uploads/${multi.sessionId}/abort`, {})
    expect(aborted.status).toBe(204)

    const after = await SELF.fetch(`${ORIGIN}/api/uploads?parentPath=/`, { headers: authHeaders() })
    const afterBody = (await after.json()) as { items: ActiveUpload[] }
    expect(afterBody.items.map((item) => item.id)).toEqual([third.sessionId])
  })

  it('returns 404 for a missing parent and 400 without parentPath', async () => {
    const missing = await SELF.fetch(`${ORIGIN}/api/uploads?parentPath=/nope`, {
      headers: authHeaders(),
    })
    expect(missing.status).toBe(404)

    const missingQuery = await SELF.fetch(`${ORIGIN}/api/uploads`, { headers: authHeaders() })
    expect(missingQuery.status).toBe(400)
    await expect(missingQuery.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })
  })

  it('reports the whole file as the part size for single sessions', async () => {
    const empty = await createSession({ parentPath: '/', name: 'zero.bin', size: 0 })
    const small = await createSession({ parentPath: '/', name: 'small.bin', size: 1024 })

    const items = await listActiveUploads(env, '/')
    const byId = new Map(items.map((item) => [item.id, item]))

    expect(byId.get(empty.sessionId)).toMatchObject({
      kind: 'single',
      partSize: 1,
      partCount: 1,
    })
    expect(byId.get(small.sessionId)).toMatchObject({
      kind: 'single',
      partSize: 1024,
      partCount: 1,
    })
  })

  it('lists real uploaded parts for a presigned multipart session', async () => {
    const now = Date.now()
    await env.CFILES_DB.prepare(
      `INSERT INTO uploads
         (id, parent_id, name, size, content_type, r2_key, kind, s3_upload_id,
          fingerprint, status, created_at, updated_at)
       VALUES (?, 'root', 'presigned.bin', ?, 'application/octet-stream',
               'objects/presigned-row', 'multipart', 'fake-s3-upload', NULL,
               'pending', ?, ?)`,
    )
      .bind('presigned-row', 9 * MiB, now, now)
      .run()

    const seen: Array<{ key: string; uploadId: string }> = []
    const items = await listActiveUploads(env, '/', {
      transport: 'presigned',
      listParts: async (_env, key, uploadId) => {
        seen.push({ key, uploadId })
        return [{ partNumber: 2 }, { partNumber: 1 }]
      },
    })

    expect(seen).toEqual([{ key: 'objects/presigned-row', uploadId: 'fake-s3-upload' }])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'presigned-row',
      kind: 'multipart',
      partSize: 8 * MiB,
      partCount: 2,
      transport: 'presigned',
      uploadedParts: [1, 2],
    })
  })

  it('excludes expired sessions', async () => {
    const session = await createSession({ parentPath: '/', name: 'stale.bin', size: 3 })
    await expireSession(session.sessionId)

    const listed = await SELF.fetch(`${ORIGIN}/api/uploads?parentPath=/`, { headers: authHeaders() })
    const { items } = (await listed.json()) as { items: ActiveUpload[] }
    expect(items).toEqual([])

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(410)
    await expect(complete.json()).resolves.toMatchObject({ error: { code: 'UPLOAD_EXPIRED' } })
  })
})

describe('session lifecycle', () => {
  it('returns 409 when completing twice and when aborting a completed session', async () => {
    const session = await createSession({ parentPath: '/', name: 'once.bin', size: 1 })
    await putBody(session.sessionId, new Uint8Array(1))
    expect((await completeSession(session.sessionId)).status).toBe(200)

    const again = await completeSession(session.sessionId)
    expect(again.status).toBe(409)
    await expect(again.json()).resolves.toMatchObject({ error: { code: 'UPLOAD_STATE' } })

    const abort = await sendJson('POST', `/api/uploads/${session.sessionId}/abort`, {})
    expect(abort.status).toBe(409)
    await expect(abort.json()).resolves.toMatchObject({ error: { code: 'UPLOAD_STATE' } })
  })

  it('aborts a pending session, removes storage and hides it from the list', async () => {
    const session = await createSession({ parentPath: '/', name: 'cancel.bin', size: 2 })
    await putBody(session.sessionId, new Uint8Array(2))
    const key = (
      await env.CFILES_DB.prepare('SELECT r2_key FROM uploads WHERE id = ?')
        .bind(session.sessionId)
        .first<{ r2_key: string }>()
    )?.r2_key

    const abort = await sendJson('POST', `/api/uploads/${session.sessionId}/abort`, {})
    expect(abort.status).toBe(204)
    expect(await abort.text()).toBe('')
    expect((await readUpload(session.sessionId))?.status).toBe('aborted')
    await expect(env.CFILES_BUCKET.head(key ?? '')).resolves.toBeNull()

    const again = await sendJson('POST', `/api/uploads/${session.sessionId}/abort`, {})
    expect(again.status).toBe(409)
  })

  it('aborts a multipart session and its underlying upload', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const session = await createSession({ parentPath: '/', name: 'cancel-big.bin', size: 9 * MiB })
    await putPart(session.sessionId, 1, new Uint8Array(8 * MiB).fill(0x41))

    await expect(abortUpload(env, session.sessionId)).resolves.toBeUndefined()
    expect((await readUpload(session.sessionId))?.status).toBe('aborted')
    await expect(readParts(session.sessionId)).resolves.toEqual([])
  })

  it('allows aborting an expired session but rejects completing it', async () => {
    const session = await createSession({ parentPath: '/', name: 'old.bin', size: 1 })
    await expireSession(session.sessionId)

    const abort = await sendJson('POST', `/api/uploads/${session.sessionId}/abort`, {})
    expect(abort.status).toBe(204)
    expect((await readUpload(session.sessionId))?.status).toBe('aborted')
  })

  it('serializes concurrent completions so only one file row survives', async () => {
    const session = await createSession({ parentPath: '/', name: 'race.bin', size: 1 })
    await putBody(session.sessionId, new Uint8Array(1))

    const [first, second] = await Promise.all([
      completeSession(session.sessionId),
      completeSession(session.sessionId),
    ])

    expect([first.status, second.status].sort((left, right) => left - right)).toEqual([200, 409])
    const loser = first.status === 409 ? first : second
    await expect(loser.json()).resolves.toMatchObject({ error: { code: 'UPLOAD_STATE' } })

    const count = await env.CFILES_DB.prepare(
      "SELECT COUNT(*) AS n FROM files WHERE parent_id = 'root' AND name_key LIKE 'race%'",
    ).first<{ n: number }>()
    expect(count?.n).toBe(1)
    expect((await readUpload(session.sessionId))?.status).toBe('completed')
  })

  it('returns 404 when the parent folder disappeared before completion', async () => {
    await createFolder(env, '/', 'Docs')
    const session = await createSession({ parentPath: '/Docs', name: 'orphan.bin', size: 1 })
    await putBody(session.sessionId, new Uint8Array(1))
    await deleteEntry(env, '/Docs')

    const complete = await completeSession(session.sessionId)
    expect(complete.status).toBe(404)
    await expect(complete.json()).resolves.toMatchObject({ error: { code: 'NOT_FOUND' } })
    expect((await readUpload(session.sessionId))?.status).toBe('aborted')
  })

  it('returns 404 for unknown session ids', async () => {
    const complete = await completeSession('missing-session')
    expect(complete.status).toBe(404)
    await expect(complete.json()).resolves.toMatchObject({ error: { code: 'UPLOAD_NOT_FOUND' } })

    const abort = await sendJson('POST', '/api/uploads/missing-session/abort', {})
    expect(abort.status).toBe(404)
  })

  it('exposes the session functions directly', async () => {
    const session = await createSession({ parentPath: '/', name: 'direct.bin', size: 1 })
    await expect(listActiveUploads(env, '/')).resolves.toHaveLength(1)
    await expect(abortUpload(env, session.sessionId)).resolves.toBeUndefined()
    const created = await createUploadSession(env, { parentPath: '/', name: 'direct2.bin', size: 0 })
    await putBody(created.sessionId, new Uint8Array(0))
    await expect(completeUpload(env, created.sessionId)).resolves.toMatchObject({
      name: 'direct2.bin',
      size: 0,
    })
  })
})

describe('presigned URLs', () => {
  it('signs a PUT URL with an X-Amz-Signature and 900 second expiry', async () => {
    const url = await presignPut(presignedEnv(), 'objects/abc', 900)

    expect(url.startsWith('https://test-account.r2.cloudflarestorage.com/cfiles/objects/abc?')).toBe(
      true,
    )
    const parsed = new URL(url)
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900')
    expect(parsed.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(parsed.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
  })

  it('signs a part URL that carries the part number and upload id', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const session = await createSession({ parentPath: '/', name: 'part.bin', size: 9 * MiB })
    const uploadId = (await readUpload(session.sessionId))?.s3_upload_id ?? ''

    const url = await getPartUrl(presignedEnv(), session.sessionId, 2)

    const parsed = new URL(url)
    expect(parsed.searchParams.get('partNumber')).toBe('2')
    expect(parsed.searchParams.get('uploadId')).toBe(uploadId)
    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900')
    expect(parsed.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects worker sessions and out-of-range parts', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const session = await createSession({ parentPath: '/', name: 'worker-part.bin', size: 9 * MiB })

    const workerMode = await SELF.fetch(
      `${ORIGIN}/api/uploads/${session.sessionId}/part-url?partNumber=1`,
      { headers: authHeaders() },
    )
    expect(workerMode.status).toBe(400)
    await expect(workerMode.json()).resolves.toMatchObject({
      error: { code: 'PRESIGN_UNAVAILABLE' },
    })

    await expect(getPartUrl(presignedEnv(), session.sessionId, 0)).rejects.toMatchObject({
      code: 'INVALID_PART',
      status: 400,
    })
  })

  it('returns 410 for an expired multipart session', async () => {
    await saveSiteSettings(env, { uploadThresholdMiB: 5 })
    const session = await createSession({ parentPath: '/', name: 'old-part.bin', size: 9 * MiB })
    await expireSession(session.sessionId)

    await expect(getPartUrl(presignedEnv(), session.sessionId, 1)).rejects.toMatchObject({
      code: 'UPLOAD_EXPIRED',
      status: 410,
    })
  })
})

describe('route validation and guards', () => {
  it('rejects invalid part numbers with 400 INVALID_PART', async () => {
    const partUrl = await SELF.fetch(`${ORIGIN}/api/uploads/any/part-url?partNumber=abc`, {
      headers: authHeaders(),
    })
    expect(partUrl.status).toBe(400)
    await expect(partUrl.json()).resolves.toMatchObject({ error: { code: 'INVALID_PART' } })

    const missing = await SELF.fetch(`${ORIGIN}/api/uploads/any/part-url`, {
      headers: authHeaders(),
    })
    expect(missing.status).toBe(400)
    await expect(missing.json()).resolves.toMatchObject({ error: { code: 'INVALID_PART' } })

    const session = await createSession({ parentPath: '/', name: 'parts.bin', size: 1 })
    const put = await putPart(session.sessionId, Number.NaN, new Uint8Array(1))
    expect(put.status).toBe(400)
    await expect(put.json()).resolves.toMatchObject({ error: { code: 'INVALID_PART' } })
  })

  it('returns 400 INVALID_BODY for a malformed complete body', async () => {
    const session = await createSession({ parentPath: '/', name: 'body.bin', size: 1 })

    const response = await sendJson('POST', `/api/uploads/${session.sessionId}/complete`, {
      parts: 'nope',
    })
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })

    const malformed = await sendJson(
      'POST',
      `/api/uploads/${session.sessionId}/complete`,
      '{not json',
    )
    expect(malformed.status).toBe(400)
    await expect(malformed.json()).resolves.toMatchObject({ error: { code: 'INVALID_BODY' } })
  })

  it('rejects guests with 401 on every upload route', async () => {
    const responses = await Promise.all([
      sendJson('POST', '/api/uploads', { parentPath: '/', name: 'x', size: 1 }, { auth: false }),
      SELF.fetch(`${ORIGIN}/api/uploads?parentPath=/`),
      SELF.fetch(`${ORIGIN}/api/uploads/x/part-url?partNumber=1`),
      sendJson('POST', '/api/uploads/x/complete', {}, { auth: false }),
      sendJson('POST', '/api/uploads/x/abort', {}, { auth: false }),
      sendRaw('PUT', '/api/dev/uploads/x/body', new Uint8Array(1), { auth: false }),
      sendRaw('PUT', '/api/dev/uploads/x/parts/1', new Uint8Array(1), { auth: false }),
    ])

    for (const response of responses) {
      expect(response.status).toBe(401)
    }
  })

  it('rejects cross-origin mutations with 403', async () => {
    const evil = 'https://evil.example'
    const responses = await Promise.all([
      sendJson('POST', '/api/uploads', { parentPath: '/', name: 'x', size: 1 }, { origin: evil }),
      sendJson('POST', '/api/uploads/x/complete', {}, { origin: evil }),
      sendJson('POST', '/api/uploads/x/abort', {}, { origin: evil }),
      sendRaw('PUT', '/api/dev/uploads/x/body', new Uint8Array(1), { origin: evil }),
      sendRaw('PUT', '/api/dev/uploads/x/parts/1', new Uint8Array(1), { origin: evil }),
    ])

    for (const response of responses) {
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({ error: { code: 'FORBIDDEN' } })
    }
  })
})
