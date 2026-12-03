#!/usr/bin/env node
/**
 * 生成部署专用的 Wrangler 配置。
 *
 * `wrangler.jsonc` 是提交到仓库的本地模板，其中的 D1 数据库 ID（全 0 UUID）
 * 和 R2 桶名（cfiles）只是占位值。部署时由 GitHub Actions 通过环境变量注入
 * 真实值，本脚本把它们替换后写入 `wrangler.deploy.jsonc`。
 *
 * 原文件永远不会被修改，敏感信息也不会写入仓库。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** `wrangler.jsonc` 中用于本地开发的全 0 D1 数据库 ID 占位符。 */
export const PLACEHOLDER_DATABASE_ID = '00000000-0000-0000-0000-000000000000'

/** `wrangler.jsonc` 中默认的 R2 桶名占位符。 */
export const DEFAULT_BUCKET_NAME = 'cfiles'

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

/**
 * 把模板中的占位值替换为真实值，返回新配置文本。
 * 纯函数，便于测试，不读写文件。
 */
export function renderWranglerConfig(source, { databaseId, bucketName }) {
  if (!source.includes(PLACEHOLDER_DATABASE_ID)) {
    throw new Error(
      `wrangler.jsonc 中未找到 D1 占位符 ${PLACEHOLDER_DATABASE_ID}，请确认模板没有被改动。`,
    )
  }

  const bucketPattern = /"bucket_name"\s*:\s*"cfiles"/g
  if (!/"bucket_name"\s*:\s*"cfiles"/.test(source)) {
    throw new Error('wrangler.jsonc 中未找到 R2 桶名占位符 "bucket_name": "cfiles"，请确认模板没有被改动。')
  }

  return source
    .split(PLACEHOLDER_DATABASE_ID)
    .join(databaseId)
    .replace(bucketPattern, `"bucket_name": ${JSON.stringify(bucketName)}`)
}

/**
 * 执行生成流程。默认读取当前目录下的 `wrangler.jsonc`，
 * 写出 `wrangler.deploy.jsonc`，返回输出路径。
 */
export function prepareWrangler({ cwd = process.cwd(), env = process.env, logger = console } = {}) {
  const databaseId = readRequiredEnv('CFILES_D1_DATABASE_ID', env)
  const bucketName = readRequiredEnv('R2_BUCKET_NAME', env)

  const inputPath = resolve(cwd, 'wrangler.jsonc')
  const outputPath = resolve(cwd, 'wrangler.deploy.jsonc')

  const source = readFileSync(inputPath, 'utf8')
  const generated = renderWranglerConfig(source, { databaseId, bucketName })

  // 只写新文件，绝不回写 wrangler.jsonc。
  writeFileSync(outputPath, generated, 'utf8')
  logger.log(`已生成 ${outputPath}（D1 数据库 ID 与 R2 桶名已注入）。`)
  return { inputPath, outputPath }
}

/** CLI 入口：失败时打印中文错误并以退出码 1 结束。 */
export function main() {
  try {
    prepareWrangler()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[prepare-wrangler] ${message}`)
    process.exitCode = 1
  }
}

const isCli =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isCli) {
  main()
}
