import { AwsClient } from 'aws4fetch'
import type { Env } from '../env'
import { ApiError } from '../http/errors'

/**
 * R2's S3-compatible API helpers built on `aws4fetch`.
 *
 * Only the multipart and presign operations the upload flow needs are
 * implemented. Request bodies are never buffered by the Worker: presigned PUTs
 * go straight from the browser to R2, and multipart completion only sends a
 * small XML document.
 */

/** Default lifetime of a presigned URL: 15 minutes. */
const DEFAULT_EXPIRES_SECONDS = 900

/** Bucket name used when `R2_BUCKET_NAME` is not configured. */
const DEFAULT_BUCKET = 'cfiles'

/** Upper bound for `ListParts` pages, guarding against a broken marker loop. */
const MAX_LIST_PAGES = 1000

function storageError(): ApiError {
  return new ApiError('STORAGE_ERROR', 500, '对象存储操作失败')
}

/** Creates a signed S3 client for R2, or throws when credentials are missing. */
function createClient(env: Env): AwsClient {
  const accessKeyId = env.R2_ACCESS_KEY_ID
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY
  if (accessKeyId === undefined || accessKeyId === '' || secretAccessKey === undefined || secretAccessKey === '') {
    throw storageError()
  }
  return new AwsClient({
    accessKeyId,
    secretAccessKey,
    service: 's3',
    region: 'auto',
  })
}

/**
 * Builds the S3 object URL:
 * `https://<account>.r2.cloudflarestorage.com/<bucket>/<key>`.
 * Each key segment is encoded separately so `objects/<uuid>` stays readable.
 */
function objectUrl(env: Env, key: string): URL {
  const accountId = env.R2_ACCOUNT_ID
  if (accountId === undefined || accountId === '') {
    throw storageError()
  }
  const bucket = env.R2_BUCKET_NAME ?? DEFAULT_BUCKET
  const encodedKey = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return new URL(
    `https://${accountId}.r2.cloudflarestorage.com/${encodeURIComponent(bucket)}/${encodedKey}`,
  )
}

/** Signs a request and rejects non-2xx responses with `STORAGE_ERROR`. */
async function signedFetch(env: Env, url: URL, init: RequestInit): Promise<Response> {
  const request = await createClient(env).sign(url, init)
  const response = await fetch(request)
  if (!response.ok) {
    throw storageError()
  }
  return response
}

/** Returns the text of the first `<tag>` element, or `null`. */
function readTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)
  if (match === null) {
    return null
  }
  return decodeXml(match[1] ?? '')
}

/** Decodes the five XML entities S3 can put inside element text. */
function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Escapes the characters that may not appear inside an XML text node. */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Removes the `W/` prefix and surrounding quotes from an ETag token. */
function stripEtag(value: string): string {
  let result = value.trim()
  if (result.startsWith('W/')) {
    result = result.slice(2).trim()
  }
  if (result.length >= 2 && result.startsWith('"') && result.endsWith('"')) {
    result = result.slice(1, -1)
  }
  return result
}

/** Quotes an ETag for the `CompleteMultipartUpload` XML, if it is not quoted. */
function quoteEtag(value: string): string {
  return value.startsWith('"') ? value : `"${value}"`
}

/**
 * Signs a `PUT` URL valid for `expiresSeconds`, letting the browser upload the
 * object body directly to R2.
 */
export async function presignPut(
  env: Env,
  key: string,
  expiresSeconds: number = DEFAULT_EXPIRES_SECONDS,
): Promise<string> {
  const url = objectUrl(env, key)
  url.searchParams.set('X-Amz-Expires', String(expiresSeconds))
  const request = await createClient(env).sign(url, {
    method: 'PUT',
    aws: { signQuery: true },
  })
  return request.url
}

/**
 * Signs a `PUT` URL for one multipart part. The S3 upload id and part number
 * are part of the query string, so the signature covers them.
 */
export async function presignPartUrl(
  env: Env,
  key: string,
  uploadId: string,
  partNumber: number,
  expiresSeconds: number = DEFAULT_EXPIRES_SECONDS,
): Promise<string> {
  const url = objectUrl(env, key)
  url.searchParams.set('partNumber', String(partNumber))
  url.searchParams.set('uploadId', uploadId)
  url.searchParams.set('X-Amz-Expires', String(expiresSeconds))
  const request = await createClient(env).sign(url, {
    method: 'PUT',
    aws: { signQuery: true },
  })
  return request.url
}

/** Starts an S3 multipart upload and returns its upload id. */
export async function createMultipart(env: Env, key: string): Promise<string> {
  const url = objectUrl(env, key)
  url.searchParams.set('uploads', '')
  const response = await signedFetch(env, url, { method: 'POST' })
  const xml = await response.text()
  const uploadId = readTag(xml, 'UploadId')
  if (uploadId === null || uploadId === '') {
    throw storageError()
  }
  return uploadId
}

/**
 * Lists every uploaded part of an S3 multipart upload, following
 * `part-number-marker` pagination until `IsTruncated` is false.
 */
export async function listParts(
  env: Env,
  key: string,
  uploadId: string,
): Promise<{ partNumber: number; etag: string; size: number }[]> {
  const parts: { partNumber: number; etag: string; size: number }[] = []
  let marker: number | null = null

  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const url = objectUrl(env, key)
    url.searchParams.set('uploadId', uploadId)
    if (marker !== null) {
      url.searchParams.set('part-number-marker', String(marker))
    }

    const response = await signedFetch(env, url, { method: 'GET' })
    const xml = await response.text()

    for (const block of xml.match(/<Part>[\s\S]*?<\/Part>/g) ?? []) {
      const partNumberText = readTag(block, 'PartNumber')
      const etag = stripEtag(readTag(block, 'ETag') ?? '')
      const sizeText = readTag(block, 'Size')
      const partNumber = partNumberText === null ? Number.NaN : Number(partNumberText)
      const size = sizeText === null ? Number.NaN : Number(sizeText)
      if (!Number.isInteger(partNumber) || etag === '') {
        continue
      }
      parts.push({ partNumber, etag, size: Number.isFinite(size) ? size : 0 })
    }

    if (!/<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml)) {
      return parts
    }

    const nextMarker = readTag(xml, 'NextPartNumberMarker')
    const parsedMarker = nextMarker === null ? Number.NaN : Number(nextMarker)
    marker = Number.isInteger(parsedMarker)
      ? parsedMarker
      : (parts[parts.length - 1]?.partNumber ?? null)
    if (marker === null) {
      throw storageError()
    }
  }

  throw storageError()
}

/** Completes an S3 multipart upload with the supplied parts. */
export async function completeMultipart(
  env: Env,
  key: string,
  uploadId: string,
  parts: { partNumber: number; etag: string }[],
): Promise<void> {
  const body = `<CompleteMultipartUpload>${[...parts]
    .sort((left, right) => left.partNumber - right.partNumber)
    .map(
      (part) =>
        `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${escapeXml(
          quoteEtag(part.etag),
        )}</ETag></Part>`,
    )
    .join('')}</CompleteMultipartUpload>`

  const url = objectUrl(env, key)
  url.searchParams.set('uploadId', uploadId)
  await signedFetch(env, url, {
    method: 'POST',
    headers: { 'content-type': 'application/xml' },
    body,
  })
}

/** Aborts an S3 multipart upload. */
export async function abortMultipart(env: Env, key: string, uploadId: string): Promise<void> {
  const url = objectUrl(env, key)
  url.searchParams.set('uploadId', uploadId)
  await signedFetch(env, url, { method: 'DELETE' })
}
