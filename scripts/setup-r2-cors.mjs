#!/usr/bin/env node
/**
 * 通过 Cloudflare REST API 设置 R2 桶 CORS。
 *
 * 浏览器做预签名直传时需要跨域 PUT，并读取响应里的 ETag；因此必须允许
 * `CFILES_PUBLIC_ORIGIN` 的 PUT/GET/HEAD 并暴露 ETag。
 *
 * 注意：CORS 是桶级配置，不能用对象级 R2 S3 密钥修改。这里使用
 * `CLOUDFLARE_API_TOKEN`（需要 Workers R2 Storage: Edit 权限），
 * 而不是预签名上传用的 R2 S3 Access Key。
 *
 * 所有敏感信息都来自环境变量（GitHub Secrets），脚本不会打印密钥。
 */
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

/** 从环境变量读取必填项，缺失或为空时抛出带中文说明的错误。 */
export function readRequiredEnv(name, env = process.env) {
  const value = env[name]
  if (value === undefined || value.trim() === '') {
    throw new Error(
      `缺少环境变量 ${name}。请在 GitHub 仓库的 Settings → Secrets and variables → Actions 中配置后重试。`,
    )
  }
  return value.trim()
}

/** 拆分逗号分隔的来源列表，去掉首尾空白、末尾斜杠并去重。 */
export function parseOrigins(value) {
  const origins = value
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin !== '')
  return [...new Set(origins)]
}

/**
 * 生成 Cloudflare R2 CORS 接口的请求体。
 * 字段名与 wrangler 的 `r2 bucket cors set` 校验逻辑保持一致：
 * `rules[].allowed.{origins,methods,headers}`、`exposeHeaders`、`maxAgeSeconds`。
 */
export function buildCorsBody(origins) {
  if (origins.length === 0) {
    throw new Error('CFILES_PUBLIC_ORIGIN 不能为空，至少需要提供一个允许的来源。')
  }

  return {
    rules: [
      {
        allowed: {
          origins,
          methods: ['GET', 'HEAD', 'PUT'],
          headers: ['*'],
        },
        exposeHeaders: ['ETag'],
        maxAgeSeconds: 3600,
      },
    ],
  }
}

/** 构造 Cloudflare API 的桶 CORS 地址。 */
export function corsPolicyUrl(accountId, bucketName) {
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucketName)}/cors`
}

/** 从 Cloudflare API 的错误响应中提取可读信息。 */
function describeApiError(body) {
  try {
    const parsed = JSON.parse(body)
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      return parsed.errors
        .map((error) => `${error.code ?? '未知错误'} ${error.message ?? ''}`.trim())
        .join('；')
    }
  } catch {
    // 不是 JSON，直接截断原文。
  }
  return body.slice(0, 500)
}

/** 执行 PutBucketCors 请求。网络与鉴权都封装在此，导入时不会触发。 */
export async function setupR2Cors({ env = process.env, fetchImpl = fetch, logger = console } = {}) {
  const accountId = readRequiredEnv('CLOUDFLARE_ACCOUNT_ID', env)
  const apiToken = readRequiredEnv('CLOUDFLARE_API_TOKEN', env)
  const bucketName = readRequiredEnv('R2_BUCKET_NAME', env)
  const origins = parseOrigins(readRequiredEnv('CFILES_PUBLIC_ORIGIN', env))
  const body = buildCorsBody(origins)

  const response = await fetchImpl(corsPolicyUrl(accountId, bucketName), {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${apiToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  const text = await response.text().catch(() => '')
  let payload = null
  try {
    payload = text === '' ? null : JSON.parse(text)
  } catch {
    payload = null
  }

  if (!response.ok || (payload !== null && payload.success === false)) {
    const detail = describeApiError(text)
    throw new Error(
      `设置 R2 CORS 失败（HTTP ${response.status} ${response.statusText}）${detail === '' ? '' : `：${detail}`}`,
    )
  }

  logger.log(`已为 R2 桶 ${bucketName} 设置 CORS，允许来源：${origins.join(', ')}。`)
}

/** CLI 入口：失败时打印中文错误并以退出码 1 结束。 */
export function main() {
  setupR2Cors().catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[setup-r2-cors] ${message}`)
    process.exitCode = 1
  })
}

const isCli =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isCli) {
  main()
}
