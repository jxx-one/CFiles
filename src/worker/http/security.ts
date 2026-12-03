import type { Env } from '../env'
import { getUploadMode } from '../settings'

/**
 * Builds the Content-Security-Policy for the SPA HTML.
 *
 * The CSP depends on the environment: presigned uploads send the browser
 * straight to `https://<account>.r2.cloudflarestorage.com`, which is a
 * different origin from the site, so that exact host must be allowed in
 * `connect-src`. Worker-proxied uploads stay same-origin. Only `env` is read
 * here because this runs for every static asset request through `app.notFound`.
 */
export function createContentSecurityPolicy(env: Env): string {
  const connectSources = ["'self'"]
  if (getUploadMode(env) === 'presigned') {
    // `getUploadMode` guarantees a non-empty account id for this branch.
    connectSources.push(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`)
  }

  return [
    "default-src 'self'",
    // 设置页允许填写外部 http(s) 的 Logo / 背景图。
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    // 第三方在线预览（Office / draw.io / Photopea）。
    "frame-src 'self' https://view.officeapps.live.com https://viewer.diagrams.net https://www.photopea.com",
    `connect-src ${connectSources.join(' ')}`,
  ].join('; ')
}

/**
 * Returns a copy of the response with the HTML hardening headers applied.
 * Used for the SPA shell and static asset responses, not API JSON.
 */
export function withSecurityHeaders(response: Response, env: Env): Response {
  const headers = new Headers(response.headers)
  headers.set('Content-Security-Policy', createContentSecurityPolicy(env))
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'same-origin')
  headers.set('X-Frame-Options', 'SAMEORIGIN')

  // 204/304 responses must not carry a body.
  if (response.status === 204 || response.status === 304) {
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * CSRF guard for mutating requests: when an `Origin` header is present it must
 * match the request origin. Requests without `Origin` (non-browser clients,
 * WebDAV) are allowed.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin')
  if (origin === null || origin === '') {
    return true
  }

  try {
    return origin === new URL(request.url).origin
  } catch {
    return false
  }
}
