import { computePartSize } from '../../shared/upload'
import { getDb } from '../db/client'
import { uploadParts } from '../db/schema'
import type { Env } from '../env'
import { ApiError } from '../http/errors'
import { loadUploadSession } from './sessions'

/**
 * Worker-proxied uploads.
 *
 * Used when R2 S3 credentials are not configured (local development and the
 * test suite). Bodies are streamed straight into R2 through the binding; the
 * Worker never holds a whole file in memory.
 */

function uploadNotFound(): ApiError {
  return new ApiError('UPLOAD_NOT_FOUND', 404, '上传会话不存在')
}

function uploadState(): ApiError {
  return new ApiError('UPLOAD_STATE', 409, '上传会话状态不允许此操作')
}

function invalidBody(message: string): ApiError {
  return new ApiError('INVALID_BODY', 400, message)
}

function invalidPart(message = '分片编号不正确'): ApiError {
  return new ApiError('INVALID_PART', 400, message)
}

/**
 * Streams a single-file session's body into R2, then verifies the stored size.
 * A mismatch removes the object so a retry starts from a clean slate.
 */
export async function workerUploadBody(
  env: Env,
  sessionId: string,
  body: ReadableStream<Uint8Array> | null,
): Promise<void> {
  const row = await loadUploadSession(env, sessionId)
  if (row === null) {
    throw uploadNotFound()
  }
  if (row.status !== 'pending') {
    throw uploadState()
  }
  if (row.kind !== 'single') {
    throw invalidBody('该会话不是单文件上传')
  }
  // A zero-byte PUT may arrive with no body at all (`request.body === null`);
  // treat it as an empty payload, matching WebDAV PUT.
  const content = body ?? (row.size === 0 ? new Uint8Array(0) : null)
  if (content === null) {
    throw invalidBody('请求体不能为空')
  }

  await env.CFILES_BUCKET.put(row.r2Key, content, {
    httpMetadata: { contentType: row.contentType ?? 'application/octet-stream' },
  })

  const object = await env.CFILES_BUCKET.head(row.r2Key)
  if (object === null || object.size !== row.size) {
    try {
      await env.CFILES_BUCKET.delete(row.r2Key)
    } catch {
      // Best-effort cleanup; the size mismatch error is what matters.
    }
    throw new ApiError('SIZE_MISMATCH', 400, '上传大小与声明不一致')
  }
}

/**
 * Streams one multipart part into R2 via the resumable upload and records its
 * ETag and byte count. A re-uploaded part replaces its previous row.
 */
export async function workerUploadPart(
  env: Env,
  sessionId: string,
  partNumber: number,
  body: ReadableStream<Uint8Array> | null,
): Promise<string> {
  const row = await loadUploadSession(env, sessionId)
  if (row === null) {
    throw uploadNotFound()
  }
  if (row.status !== 'pending') {
    throw uploadState()
  }
  if (row.kind !== 'multipart') {
    throw invalidPart('该会话不是分片上传')
  }
  if (row.s3UploadId === null) {
    throw new ApiError('STORAGE_ERROR', 500, '对象存储操作失败')
  }

  const partSize = computePartSize(row.size)
  const partCount = Math.max(1, Math.ceil(row.size / partSize))
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > partCount) {
    throw invalidPart()
  }
  if (body === null) {
    throw invalidBody('请求体不能为空')
  }

  // R2's `uploadPart` requires a stream with a known length. Every part except
  // the last is exactly `partSize` bytes, so a `FixedLengthStream` both supplies
  // that length and rejects a body that does not match the declared size.
  const expectedLength =
    partNumber < partCount ? partSize : row.size - partSize * (partCount - 1)
  const fixed = new FixedLengthStream(expectedLength)

  let uploaded: R2UploadedPart
  try {
    ;[uploaded] = await Promise.all([
      env.CFILES_BUCKET.resumeMultipartUpload(row.r2Key, row.s3UploadId).uploadPart(
        partNumber,
        fixed.readable,
      ),
      body.pipeTo(fixed.writable),
    ])
  } catch {
    throw new ApiError('SIZE_MISMATCH', 400, '上传大小与声明不一致')
  }

  const now = Date.now()
  await getDb(env)
    .insert(uploadParts)
    .values({
      sessionId: row.id,
      partNumber,
      etag: uploaded.etag,
      size: expectedLength,
      completedAt: now,
    })
    .onConflictDoUpdate({
      target: [uploadParts.sessionId, uploadParts.partNumber],
      set: { etag: uploaded.etag, size: expectedLength, completedAt: now },
    })
    .run()

  return uploaded.etag
}
