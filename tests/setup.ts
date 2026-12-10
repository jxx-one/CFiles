import { env } from 'cloudflare:test'
import { beforeEach } from 'vitest'

/**
 * Migration SQL is bundled at build time so tests never touch the filesystem
 * from inside the Workers runtime. `import: 'default'` with `query: '?raw'`
 * gives us each file's contents as a string.
 */
const migrationModules = import.meta.glob('../migrations/*.sql', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>

const STATEMENT_BREAKPOINT = '--> statement-breakpoint'

const migrationSql = Object.entries(migrationModules)
  .sort(([left], [right]) => left.localeCompare(right))
  .map(([, sql]) => sql)

/** Tables in the schema, listed children-first so DROP order is safe. */
const TABLES = [
  'upload_parts',
  'uploads',
  'dav_locks',
  'settings',
  'files',
  'shares',
  'login_records',
  'download_records',
  'readme_notes',
] as const

/**
 * Drops every application table, re-applies all migrations in order (which
 * includes the root-folder seed) and is safe to call before every test.
 */
export async function resetDb(): Promise<void> {
  for (const table of TABLES) {
    await env.CFILES_DB.exec(`DROP TABLE IF EXISTS ${table}`)
  }

  const statements: D1PreparedStatement[] = []
  for (const sql of migrationSql) {
    for (const statement of sql.split(STATEMENT_BREAKPOINT)) {
      const trimmed = statement.trim()
      if (trimmed !== '') {
        // `exec` splits on newlines, which breaks multi-line DDL, so run each
        // migration statement through `batch` instead.
        statements.push(env.CFILES_DB.prepare(trimmed))
      }
    }
  }
  if (statements.length > 0) {
    await env.CFILES_DB.batch(statements)
  }
}

beforeEach(async () => {
  await resetDb()
})
