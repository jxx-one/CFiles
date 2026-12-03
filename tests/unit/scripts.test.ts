import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { buildCorsBody, parseOrigins } from '../../scripts/setup-r2-cors.mjs'
import { findOrphanKeys, parseD1Keys, parseListObjectsXml } from '../../scripts/cleanup-orphans.mjs'

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const prepareScript = join(repositoryRoot, 'scripts', 'prepare-wrangler.mjs')
const sourceConfig = join(repositoryRoot, 'wrangler.jsonc')
const placeholderDatabaseId = '00000000-0000-0000-0000-000000000000'

const temporaryDirectories: string[] = []

function createWorkspace(): string {
  const directory = mkdtempSync(join(tmpdir(), 'cfiles-prepare-'))
  temporaryDirectories.push(directory)
  writeFileSync(join(directory, 'wrangler.jsonc'), readFileSync(sourceConfig, 'utf8'), 'utf8')
  return directory
}

function runPrepare(
  directory: string,
  extraEnv: Record<string, string>,
): ReturnType<typeof spawnSync> {
  const env = { ...process.env }
  delete env.CFILES_D1_DATABASE_ID
  delete env.R2_BUCKET_NAME
  return spawnSync(process.execPath, [prepareScript], {
    cwd: directory,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
  })
}

afterEach(() => {
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop()
    if (directory !== undefined) {
      rmSync(directory, { recursive: true, force: true })
    }
  }
})

describe('prepare-wrangler.mjs', () => {
  it('缺少 CFILES_D1_DATABASE_ID 时以退出码 1 结束并给出中文提示', () => {
    const directory = createWorkspace()
    const result = runPrepare(directory, { R2_BUCKET_NAME: 'cfiles-prod' })

    expect(result.status).toBe(1)
    expect(`${result.stderr}${result.stdout}`).toContain('CFILES_D1_DATABASE_ID')
  })

  it('缺少 R2_BUCKET_NAME 时以退出码 1 结束并给出中文提示', () => {
    const directory = createWorkspace()
    const result = runPrepare(directory, {
      CFILES_D1_DATABASE_ID: '11111111-2222-3333-4444-555555555555',
    })

    expect(result.status).toBe(1)
    expect(`${result.stderr}${result.stdout}`).toContain('R2_BUCKET_NAME')
  })

  it('替换全 0 UUID 和 cfiles 桶名，写出 wrangler.deploy.jsonc 且不改动原文件', () => {
    const directory = createWorkspace()
    const originalBefore = readFileSync(join(directory, 'wrangler.jsonc'), 'utf8')
    const result = runPrepare(directory, {
      CFILES_D1_DATABASE_ID: '11111111-2222-3333-4444-555555555555',
      R2_BUCKET_NAME: 'cfiles-production-bucket',
    })

    expect(result.status).toBe(0)

    const generatedPath = join(directory, 'wrangler.deploy.jsonc')
    expect(existsSync(generatedPath)).toBe(true)

    const generated = readFileSync(generatedPath, 'utf8')
    expect(generated).toContain('"database_id": "11111111-2222-3333-4444-555555555555"')
    expect(generated).toContain('"bucket_name": "cfiles-production-bucket"')
    expect(generated).not.toContain(placeholderDatabaseId)
    expect(generated).not.toContain('"bucket_name": "cfiles"')

    expect(readFileSync(join(directory, 'wrangler.jsonc'), 'utf8')).toBe(originalBefore)
  })
})

describe('setup-r2-cors.mjs 纯函数', () => {
  it('拆分并去重来源，生成符合 Cloudflare R2 API 的 CORS 规则', () => {
    const origins = parseOrigins('https://files.example.com/, https://alt.example.com,https://files.example.com')
    const body = buildCorsBody(origins)

    expect(origins).toEqual(['https://files.example.com', 'https://alt.example.com'])
    expect(body.rules).toHaveLength(1)

    const rule = body.rules[0]
    expect(rule.allowed.origins).toEqual(['https://files.example.com', 'https://alt.example.com'])
    expect(rule.allowed.methods).toEqual(['GET', 'HEAD', 'PUT'])
    expect(rule.allowed.headers).toEqual(['*'])
    expect(rule.exposeHeaders).toEqual(['ETag'])
    expect(rule.maxAgeSeconds).toBe(3600)
  })
})

describe('cleanup-orphans.mjs 纯函数', () => {
  it('解析 ListObjectsV2 XML 与 wrangler d1 --json 输出', () => {
    const listing = parseListObjectsXml(
      '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>next-page</NextContinuationToken>' +
        '<Contents><Key>objects/a</Key></Contents><Contents><Key>objects/b</Key></Contents></ListBucketResult>',
    )
    expect(listing.keys).toEqual(['objects/a', 'objects/b'])
    expect(listing.isTruncated).toBe(true)
    expect(listing.nextToken).toBe('next-page')

    const keys = parseD1Keys(
      '▲ [WARNING] something\n[{"results":[{"r2_key":"objects/a"},{"r2_key":null}],"success":true}]',
    )
    expect(keys.has('objects/a')).toBe(true)
    expect(keys.size).toBe(1)
  })

  it('只把 D1 未引用的对象视为孤立对象', () => {
    const orphans = findOrphanKeys(['objects/a', 'objects/b', 'objects/c'], new Set(['objects/a']))
    expect(orphans).toEqual(['objects/b', 'objects/c'])
  })
})
