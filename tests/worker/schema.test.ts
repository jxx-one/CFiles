import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { resetDb } from '../setup'

describe('database schema', () => {
  it('creates every table from the migrations', async () => {
    await resetDb()

    const { results } = await env.CFILES_DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    ).all<{ name: string }>()

    expect(results.map((row) => row.name).sort()).toEqual([
      'dav_locks',
      'download_records',
      'files',
      'login_records',
      'readme_notes',
      'settings',
      'shares',
      'upload_parts',
      'uploads',
    ])
  })

  it('seeds the root folder from the migrations', async () => {
    await resetDb()

    const { results } = await env.CFILES_DB.prepare("SELECT * FROM files WHERE id = 'root'").all()

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      id: 'root',
      parent_id: '',
      name: '',
      name_key: '',
      kind: 'folder',
      size: 0,
      is_public: 0,
    })
    expect(typeof results[0]?.created_at).toBe('number')
    expect(typeof results[0]?.updated_at).toBe('number')
  })

  it('rejects two entries with the same parent_id and name_key', async () => {
    await resetDb()

    const insert = (id: string, name: string, nameKey: string) => {
      const now = Date.now()
      return env.CFILES_DB.prepare(
        `INSERT INTO files (id, parent_id, name, name_key, kind, size, is_public, created_at, updated_at)
         VALUES (?, 'root', ?, ?, 'file', 1, 0, ?, ?)`,
      )
        .bind(id, name, nameKey, now, now)
        .run()
    }

    await insert('file-a', 'Hello.txt', 'hello.txt')

    await expect(insert('file-b', 'hello.TXT', 'hello.txt')).rejects.toThrow(/UNIQUE/i)
  })
})
