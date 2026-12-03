import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiErrorBody } from '../../shared/types'

/**
 * An error that should be returned to the client as-is. Anything that is not
 * an `ApiError` is treated as an unexpected failure and reported as a generic
 * 500 without leaking its message.
 */
export class ApiError extends Error {
  readonly code: string
  readonly status: ContentfulStatusCode

  constructor(code: string, status: ContentfulStatusCode, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

/** Serializes an `ApiError` into the shared `{ error: { code, message } }` envelope. */
export function jsonError(c: Context, error: ApiError): Response {
  const body: ApiErrorBody = {
    error: {
      code: error.code,
      message: error.message,
    },
  }
  return c.json(body, error.status)
}

/**
 * Route-level error handler: known `ApiError`s keep their status and message,
 * while unknown errors become a generic 500.
 */
export function handleError(c: Context, error: unknown): Response {
  if (error instanceof ApiError) {
    return jsonError(c, error)
  }
  return jsonError(c, new ApiError('INTERNAL_ERROR', 500, '服务器内部错误'))
}
