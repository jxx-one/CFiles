#!/usr/bin/env node
/**
 * 清理 R2 中的孤立对象。
 *
 * 孤立对象 = R2 `objects/` 前缀下存在、但 D1 的 `files.r2_key` 与
 * `uploads.r2_key` 都没有引用的对象。这类对象通常来自上传失败或删除中断。
 *
 * 默认只做 dry-run（只打印，不删除）；加 `--delete` 才真正删除。
 * 需要 R2 S3 密钥和已登录的 wrangler（能访问远端 D1）。
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AwsClient } from 'aws4fetch'

/** 单个 `DeleteObjects` 请求最多删除的对象数（S3 限制）。 */
const DELETE_BATCH_SIZE = 1000

/** 从环境变量读取必填项，缺失或为空时抛出带中文说明的错误。 */
export function readRequiredEnv(name, env = process.env) {
  const value = env[name]
  if (value === undefined || value.trim() === '') {
    throw new Error(
      `缺少环境变量 ${name}。请在运行前设置该变量（部署脚本中来自 GitHub Secrets）。`,
    )
  }
  return value.trim()
}

/** 转义 XML 文本节点中的特殊字符。 */
export function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 解码 S3 返回的 XML 实体。 */
export function decodeXml(value) {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * 解析 `ListObjectsV2` 的 XML，返回本页对象键、是否还有下一页和下一页令牌。
 */
export function parseListObjectsXml(xml) {
  const keys = []
  for (const block of xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? []) {
    const match = /<Key>([\s\S]*?)<\/Key>/.exec(block)
    if (match !== null && match[1] !== undefined) {
      keys.push(decodeXml(match[1]))
    }
  }

  const truncatedMatch = /<IsTruncated>\s*(true|false)\s*<\/IsTruncated>/i.exec(xml)
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)

  return {
    keys,
    isTruncated: truncatedMatch !== null && truncatedMatch[1]?.toLowerCase() === 'true',
    nextToken: tokenMatch === null || tokenMatch[1] === undefined ? null : decodeXml(tokenMatch[1]),
  }
}

/**
 * 从 `wrangler d1 execute --json` 的输出中解析出所有 `r2_key`。
 * wrangler 偶尔会在 JSON 前面输出告警，因此从每个 `[` 位置尝试解析。
 */
export function parseD1Keys(raw) {
  const candidates = []
  let start = raw.indexOf('[')
  while (start !== -1) {
    candidates.push(start)
    start = raw.indexOf('[', start + 1)
  }

  let data = null
  for (const candidateStart of candidates) {
    const end = raw.lastIndexOf(']')
    if (end <= candidateStart) {
      continue
    }
    try {
      const parsed = JSON.parse(raw.slice(candidateStart, end + 1))
      if (Array.isArray(parsed)) {
        data = parsed
        break
      }
    } catch {
      // 继续尝试下一个 `[`。
    }
  }

  if (data === null) {
    throw new Error('无法解析 wrangler d1 execute --json 的输出，请确认 wrangler 已登录且数据库可访问。')
  }

  const keys = new Set()
  for (const item of data) {
    if (item === null || typeof item !== 'object') {
      continue
    }
    const results = Array.isArray(item.results) ? item.results : []
    for (const row of results) {
      if (row === null || typeof row !== 'object') {
        continue
      }
      const value = row.r2_key ?? row.r2Key
      if (typeof value === 'string' && value !== '') {
        keys.add(value)
      }
    }
  }
  return keys
}

/** 返回存在于 R2 但没有被 D1 引用的对象键。 */
export function findOrphanKeys(objectKeys, referencedKeys) {
  return objectKeys.filter((key) => !referencedKeys.has(key))
}

/** 生成 S3 `DeleteObjects` 请求体。 */
export function buildDeleteXml(keys) {
  const objects = keys
    .map((key) => `<Object><Key>${escapeXml(key)}</Key></Object>`)
    .join('')
  return `<Delete><Quiet>false</Quiet>${objects}</Delete>`
}

/** 解析 `DeleteObjects` 响应中的逐对象错误；全部成功时返回空数组。 */
export function parseDeleteErrors(xml) {
  const errors = []
  for (const block of xml.match(/<Error>[\s\S]*?<\/Error>/g) ?? []) {
    const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block)
    const codeMatch = /<Code>([\s\S]*?)<\/Code>/.exec(block)
    const messageMatch = /<Message>([\s\S]*?)<\/Message>/.exec(block)
    errors.push({
      key: keyMatch?.[1] === undefined ? '' : decodeXml(keyMatch[1]),
      code: codeMatch?.[1] === undefined ? '' : decodeXml(codeMatch[1]),
      message: messageMatch?.[1] === undefined ? '' : decodeXml(messageMatch[1]),
    })
  }
  return errors
}

/** 构造 R2 S3 接口的桶地址。 */
export function bucketUrl(accountId, bucketName) {
  return `https://${accountId}.r2.cloudflarestorage.com/${encodeURIComponent(bucketName)}`
}

/** 一次性读取全部 R2 必填配置；缺失时立即抛出中文错误。 */
export function readR2Config(env = process.env) {
  return {
    accountId: readRequiredEnv('R2_ACCOUNT_ID', env),
    accessKeyId: readRequiredEnv('R2_ACCESS_KEY_ID', env),
    secretAccessKey: readRequiredEnv('R2_SECRET_ACCESS_KEY', env),
    bucketName: readRequiredEnv('R2_BUCKET_NAME', env),
  }
}

/** 创建签名客户端。 */
function createClient(accessKeyId, secretAccessKey) {
  return new AwsClient({
    accessKeyId,
    secretAccessKey,
    service: 's3',
    region: 'auto',
  })
}

/**
 * 用本地 wrangler 的 JS 入口或 `npx wrangler` 执行命令。
 * 通过 `node node_modules/wrangler/bin/wrangler.js` 启动，避免 Windows 上
 * 直接 spawn `.cmd` 的问题。
 */
export function runWrangler(args, { cwd = process.cwd() } = {}) {
  const localBin = resolve(cwd, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  const command = existsSync(localBin) ? process.execPath : 'npx'
  const commandArgs = existsSync(localBin) ? [localBin, ...args] : ['wrangler', ...args]

  const result = spawnSync(command, commandArgs, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })

  if (result.error !== undefined) {
    throw new Error(`无法启动 wrangler：${result.error.message}`)
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().slice(0, 1000)
    throw new Error(`wrangler 执行失败（退出码 ${result.status}）：${detail}`)
  }
  return result.stdout
}

/** 选择用于读取 D1 的 Wrangler 配置。 */
export function resolveWranglerConfig(cwd = process.cwd(), env = process.env) {
  if (env.CFILES_WRANGLER_CONFIG !== undefined && env.CFILES_WRANGLER_CONFIG.trim() !== '') {
    return resolve(cwd, env.CFILES_WRANGLER_CONFIG.trim())
  }
  const deployConfig = resolve(cwd, 'wrangler.deploy.jsonc')
  return existsSync(deployConfig) ? deployConfig : resolve(cwd, 'wrangler.jsonc')
}

/** 通过 wrangler 读取 D1 中被引用的 r2_key 集合。 */
export function readReferencedKeys({ cwd = process.cwd(), env = process.env, run = runWrangler } = {}) {
  const binding = env.CFILES_D1_BINDING?.trim() || 'CFILES_DB'
  const config = resolveWranglerConfig(cwd, env)
  const sql =
    'SELECT r2_key FROM files WHERE r2_key IS NOT NULL UNION SELECT r2_key FROM uploads WHERE r2_key IS NOT NULL'
  const output = run(
    ['d1', 'execute', binding, '--remote', '--json', '--config', config, '--command', sql],
    { cwd },
  )
  return parseD1Keys(output)
}

/** 分页列出 R2 `objects/` 前缀下的全部对象键。 */
export async function listObjects({ env = process.env, fetchImpl = fetch, client } = {}) {
  const { accountId, bucketName, accessKeyId, secretAccessKey } = readR2Config(env)
  const s3 = client ?? createClient(accessKeyId, secretAccessKey)

  const keys = []
  let continuationToken = null
  for (;;) {
    const url = new URL(bucketUrl(accountId, bucketName))
    url.searchParams.set('list-type', '2')
    url.searchParams.set('prefix', 'objects/')
    if (continuationToken !== null) {
      url.searchParams.set('continuation-token', continuationToken)
    }

    const response = await fetchImpl(await s3.sign(url, { method: 'GET' }))
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 500)
      throw new Error(`列出 R2 对象失败（HTTP ${response.status}）${detail === '' ? '' : `：${detail}`}`)
    }

    const page = parseListObjectsXml(await response.text())
    keys.push(...page.keys)
    if (!page.isTruncated) {
      return keys
    }
    if (page.nextToken === null || page.nextToken === '') {
      throw new Error('R2 列表响应标记为未完成，但缺少 NextContinuationToken。')
    }
    continuationToken = page.nextToken
  }
}

/** 批量删除对象；失败时抛出包含具体键名和错误码的中文错误。 */
export async function deleteObjects(keys, { env = process.env, fetchImpl = fetch, client } = {}) {
  if (keys.length === 0) {
    return 0
  }

  const { accountId, bucketName, accessKeyId, secretAccessKey } = readR2Config(env)
  const s3 = client ?? createClient(accessKeyId, secretAccessKey)

  const url = new URL(bucketUrl(accountId, bucketName))
  url.search = 'delete'

  let deleted = 0
  for (let index = 0; index < keys.length; index += DELETE_BATCH_SIZE) {
    const batch = keys.slice(index, index + DELETE_BATCH_SIZE)
    const xml = buildDeleteXml(batch)
    const contentMd5 = createHash('md5').update(xml, 'utf8').digest('base64')

    const request = await s3.sign(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/xml',
        'content-md5': contentMd5,
      },
      body: xml,
    })

    const response = await fetchImpl(request)
    const body = await response.text().catch(() => '')
    if (!response.ok) {
      throw new Error(`删除 R2 对象失败（HTTP ${response.status}）：${body.slice(0, 500)}`)
    }

    const errors = parseDeleteErrors(body)
    if (errors.length > 0) {
      const summary = errors
        .slice(0, 10)
        .map((error) => `${error.key}（${error.code || '未知错误'}）`)
        .join('、')
      throw new Error(`部分对象删除失败：${summary}`)
    }
    deleted += batch.length
  }

  return deleted
}

/** 主流程：列出对象、对比 D1、打印孤立对象，必要时删除。 */
export async function cleanupOrphans({
  cwd = process.cwd(),
  env = process.env,
  deleteRequested = false,
  logger = console,
  fetchImpl = fetch,
  run = runWrangler,
} = {}) {
  // 先校验 R2 环境变量，缺少时直接给出中文提示，避免无谓地调用 wrangler。
  readR2Config(env)
  const referencedKeys = readReferencedKeys({ cwd, env, run })
  const objectKeys = await listObjects({ env, fetchImpl })
  const orphans = findOrphanKeys(objectKeys, referencedKeys)

  logger.log(`R2 objects/ 对象数：${objectKeys.length}，D1 引用数：${referencedKeys.size}。`)

  if (orphans.length === 0) {
    logger.log('没有发现孤立对象。')
    return { orphans, deleted: 0 }
  }

  logger.log(`发现 ${orphans.length} 个孤立对象：`)
  for (const key of orphans) {
    logger.log(`  - ${key}`)
  }

  if (!deleteRequested) {
    logger.log('当前为 dry-run，未删除任何对象。确认无误后加 --delete 重新运行。')
    return { orphans, deleted: 0 }
  }

  const deleted = await deleteObjects(orphans, { env, fetchImpl })
  logger.log(`已删除 ${deleted} 个孤立对象。`)
  return { orphans, deleted }
}

const HELP_TEXT = `用法：node scripts/cleanup-orphans.mjs [--delete]

列出 R2 objects/ 前缀下未被 D1 的 files.r2_key / uploads.r2_key 引用的对象。
默认 dry-run，只打印；加 --delete 才会真正删除。

必需环境变量：R2_ACCOUNT_ID、R2_ACCESS_KEY_ID、R2_SECRET_ACCESS_KEY、R2_BUCKET_NAME
可选环境变量：CFILES_D1_BINDING（默认 CFILES_DB）、CFILES_WRANGLER_CONFIG
`

/** CLI 入口。 */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP_TEXT)
    return
  }

  const knownFlags = new Set(['--delete', '--help', '-h'])
  const unknown = argv.filter((argument) => !knownFlags.has(argument))
  if (unknown.length > 0) {
    console.error(`[cleanup-orphans] 未知参数：${unknown.join(' ')}\n\n${HELP_TEXT}`)
    process.exitCode = 1
    return
  }

  try {
    await cleanupOrphans({ deleteRequested: argv.includes('--delete') })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[cleanup-orphans] ${message}`)
    process.exitCode = 1
  }
}

const isCli =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isCli) {
  main()
}
