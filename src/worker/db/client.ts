import { drizzle } from 'drizzle-orm/d1'
import type { Env } from '../env'

/**
 * Creates a Drizzle client for the D1 binding. A client is cheap to create, so
 * call this per request rather than caching it across invocations.
 */
export function getDb(env: Env) {
  return drizzle(env.CFILES_DB)
}

export type Db = ReturnType<typeof getDb>
