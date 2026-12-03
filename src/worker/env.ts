export interface Env {
  /** D1 database used for the file tree, upload sessions, WebDAV locks and settings. */
  CFILES_DB: D1Database
  /** R2 bucket that stores file objects under `objects/<uuid>`. */
  CFILES_BUCKET: R2Bucket
  /** Static assets binding for the built Vue application. */
  ASSETS: Fetcher

  /** Username for the single administrator account. */
  CFILES_ADMIN_USERNAME: string
  /** Password for the single administrator account. */
  CFILES_ADMIN_PASSWORD: string
  /** Secret used to sign administrator session cookies. */
  CFILES_SESSION_SECRET: string
  /** Secret used to sign natural-path access tokens. */
  CFILES_TOKEN_SECRET: string

  /** Optional R2 S3 API credentials used for presigned uploads. */
  R2_ACCESS_KEY_ID?: string
  R2_SECRET_ACCESS_KEY?: string
  R2_ACCOUNT_ID?: string
  /** Optional R2 bucket name for the S3 API; defaults to `cfiles`. */
  R2_BUCKET_NAME?: string
  /** Public origin used for R2 CORS and absolute links. */
  CFILES_PUBLIC_ORIGIN?: string

  /** Build metadata injected during deployment. */
  CFILES_BUILD_COMMIT?: string
  CFILES_BUILD_TIME?: string
}
