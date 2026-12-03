/**
 * 前端统一 API 封装：所有请求都带同源 Cookie，JSON 请求/响应，非 2xx 统一抛
 * `ApiError`，方便页面区分网络错误和业务错误。
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

type ApiErrorBody = {
  error?: {
    code?: unknown
    message?: unknown
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
  }

  // 只有显式传入 body 时才发送 JSON，避免给 GET / 无体请求乱加 Content-Type。
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }

  const response = await fetch(path, init)
  const text = await response.text()

  let data: unknown
  if (text !== '') {
    try {
      data = JSON.parse(text)
    } catch {
      data = undefined
    }
  }

  if (!response.ok) {
    const errorBody = data as ApiErrorBody | undefined
    const code =
      typeof errorBody?.error?.code === 'string'
        ? errorBody.error.code
        : 'HTTP_ERROR'
    const message =
      typeof errorBody?.error?.message === 'string'
        ? errorBody.error.message
        : `请求失败（HTTP ${response.status}）`
    throw new ApiError(response.status, code, message)
  }

  return data as T
}

export const api = {
  get: <T>(path: string): Promise<T> => request<T>('GET', path),
  post: <T>(path: string, body?: unknown): Promise<T> =>
    request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown): Promise<T> =>
    request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown): Promise<T> =>
    request<T>('PATCH', path, body),
  del: <T>(path: string, body?: unknown): Promise<T> =>
    request<T>('DELETE', path, body),
}
