import { asc, eq } from 'drizzle-orm'
import { getDb } from '../db/client'
import { files, type FileRow } from '../db/schema'
import type { Env } from '../env'
import type { EntryRecord } from '../files/crud'
import { encodePathForUrl, joinPath } from '../files/paths'
import { lockPathKey, type DavLockRecord } from './locks'

/**
 * WebDAV XML rendering and PROPFIND traversal.
 *
 * All text that lands in XML goes through `escapeXml`; hrefs are built with
 * `encodePathForUrl` so Chinese names, spaces and `&` survive a round trip.
 * Collections always carry a trailing slash (the root is exactly `/`).
 */

/** Depth supported by PROPFIND: `0`, `1`, or the capped `infinity`. */
export type PropfindDepth = 0 | 1 | 'infinity'

/** Content type of `httpd/unix-directory` reported for collections. */
const DIRECTORY_CONTENT_TYPE = 'httpd/unix-directory'

/** Content type reported for files that have no stored MIME type. */
const DEFAULT_FILE_CONTENT_TYPE = 'application/octet-stream'

/** Hard caps for a `Depth: infinity` PROPFIND on the Workers free plan. */
export const MAX_PROPFIND_LEVELS = 32
export const MAX_PROPFIND_ENTRIES = 5000

/** Escapes a text value for XML element content. */
export function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Escapes a value for a double-quoted XML attribute. */
function escapeXmlAttribute(value: string): string {
  return escapeXml(value).replace(/"/g, '&quot;')
}

/** Builds the `<D:href>` value for an entry; collections end with `/`. */
export function davHref(path: string, kind: 'file' | 'folder'): string {
  const encoded = encodePathForUrl(path)
  if (kind !== 'folder') {
    return encoded
  }
  return encoded.endsWith('/') ? encoded : `${encoded}/`
}

/** Rebuilds a `files` row as an entry record rooted at `path`. */
function toRecord(row: FileRow, path: string): EntryRecord {
  return {
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    kind: row.kind,
    size: row.size,
    contentType: row.contentType,
    r2Key: row.r2Key,
    etag: row.etag,
    isPublic: row.isPublic === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    path,
  }
}

/**
 * Collects the target plus its descendants for a PROPFIND response.
 *
 * `Depth: 0` returns only the target, `Depth: 1` the target and its direct
 * children, and `infinity` walks breadth-first up to 32 levels and 5000 total
 * entries so a deep tree cannot exhaust the Worker's CPU or memory.
 */
export async function collectEntries(
  env: Env,
  target: EntryRecord,
  depth: PropfindDepth,
): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [target]
  if (depth === 0 || target.kind !== 'folder') {
    return entries
  }

  const db = getDb(env)
  let frontier: Array<{ entry: EntryRecord; level: number }> = [{ entry: target, level: 0 }]

  while (frontier.length > 0 && entries.length < MAX_PROPFIND_ENTRIES) {
    const nextFrontier: Array<{ entry: EntryRecord; level: number }> = []

    for (const { entry, level } of frontier) {
      if (depth === 1 && level >= 1) {
        continue
      }
      if (depth === 'infinity' && level >= MAX_PROPFIND_LEVELS) {
        continue
      }

      const rows = await db
        .select()
        .from(files)
        .where(eq(files.parentId, entry.id))
        .orderBy(asc(files.nameKey), asc(files.id))
        .all()

      for (const row of rows) {
        if (entries.length >= MAX_PROPFIND_ENTRIES) {
          break
        }
        const record = toRecord(row, joinPath(entry.path, row.name))
        entries.push(record)
        if (record.kind === 'folder') {
          nextFrontier.push({ entry: record, level: level + 1 })
        }
      }
      if (entries.length >= MAX_PROPFIND_ENTRIES) {
        break
      }
    }

    frontier = nextFrontier
  }

  return entries
}

/** Quotes a stored etag for the `getetag` property. */
function quotedEtag(etag: string | null): string {
  const value = etag ?? ''
  return value.startsWith('"') || value.startsWith('W/"') ? value : `"${value}"`
}

/** Remaining lock lifetime in whole seconds, never below one. */
function remainingSeconds(lock: DavLockRecord, now: number): number {
  return Math.max(1, Math.ceil((lock.expiresAt - now) / 1000))
}

/** Renders one `<D:activelock>` element. */
function renderActivelock(lock: DavLockRecord, now: number): string {
  const parts: string[] = [
    '<D:activelock>',
    '<D:locktype><D:write/></D:locktype>',
    '<D:lockscope><D:exclusive/></D:lockscope>',
    `<D:depth>${lock.depth === 'infinity' ? 'infinity' : '0'}</D:depth>`,
  ]
  if (lock.owner !== null) {
    parts.push(`<D:owner>${escapeXml(lock.owner)}</D:owner>`)
  }
  parts.push(
    `<D:timeout>Second-${remainingSeconds(lock, now)}</D:timeout>`,
    `<D:locktoken><D:href>${escapeXml(lock.token)}</D:href></D:locktoken>`,
    `<D:lockroot><D:href>${escapeXml(encodePathForUrl(lock.path))}</D:href></D:lockroot>`,
    '</D:activelock>',
  )
  return parts.join('')
}

/** Renders the `<D:lockdiscovery>` element for zero or more active locks. */
export function renderLockDiscovery(locks: DavLockRecord[]): string {
  if (locks.length === 0) {
    return '<D:lockdiscovery/>'
  }
  const now = Date.now()
  return `<D:lockdiscovery>${locks.map((lock) => renderActivelock(lock, now)).join('')}</D:lockdiscovery>`
}

/** Renders a complete LOCK response body wrapping one activelock. */
export function renderLockResponse(lock: DavLockRecord): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<D:prop xmlns:D="DAV:">',
    renderLockDiscovery([lock]),
    '</D:prop>',
  ].join('')
}

/** Renders one `<D:response>` for a PROPFIND entry. */
function renderPropfindEntry(entry: EntryRecord, locks: DavLockRecord[]): string {
  const isFolder = entry.kind === 'folder'
  const displayName = entry.path === '/' ? '/' : entry.name
  const contentType = isFolder
    ? DIRECTORY_CONTENT_TYPE
    : (entry.contentType ?? DEFAULT_FILE_CONTENT_TYPE)

  const parts: string[] = [
    '<D:response>',
    `<D:href>${escapeXml(davHref(entry.path, entry.kind))}</D:href>`,
    '<D:propstat>',
    '<D:prop>',
    `<D:displayname>${escapeXml(displayName)}</D:displayname>`,
    `<D:resourcetype>${isFolder ? '<D:collection/>' : ''}</D:resourcetype>`,
    `<D:getlastmodified>${new Date(entry.updatedAt).toUTCString()}</D:getlastmodified>`,
    `<D:creationdate>${new Date(entry.createdAt).toISOString()}</D:creationdate>`,
    `<D:getcontenttype>${escapeXml(contentType)}</D:getcontenttype>`,
  ]

  if (!isFolder) {
    parts.push(`<D:getetag>${escapeXml(quotedEtag(entry.etag))}</D:getetag>`)
  }

  // Collections report length 0. No folder etag is emitted: child writes do
  // not touch the parent row, so a folder etag would go stale immediately.
  parts.push(
    `<D:getcontentlength>${isFolder ? 0 : entry.size}</D:getcontentlength>`,
    '<D:supportedlock>',
    '<D:lockentry>',
    '<D:lockscope><D:exclusive/></D:lockscope>',
    '<D:locktype><D:write/></D:locktype>',
    '</D:lockentry>',
    '</D:supportedlock>',
    renderLockDiscovery(locks),
    '</D:prop>',
    '<D:status>HTTP/1.1 200 OK</D:status>',
    '</D:propstat>',
    '</D:response>',
  )

  return parts.join('')
}

/** Renders a complete 207 multi-status body for PROPFIND. */
export function renderPropfindMultistatus(
  entries: EntryRecord[],
  locksByPath: Map<string, DavLockRecord[]> = new Map(),
): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<D:multistatus xmlns:D="DAV:">',
    ...entries.map((entry) =>
      renderPropfindEntry(entry, locksByPath.get(lockPathKey(entry.path)) ?? []),
    ),
    '</D:multistatus>',
  ].join('')
}

/**
 * Extracts the top-level property names inside the request's first `<prop>`
 * element. Nested elements (such as a value wrapper) are ignored, and names
 * keep their namespace prefix so the response can answer with the same tag.
 */
export function extractPropNames(xml: string): string[] {
  const propMatch =
    /<(?:[A-Za-z_][\w.-]*:)?prop(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?prop\s*>/i.exec(xml)
  if (propMatch === null) {
    return []
  }

  const content = propMatch[1] ?? ''
  const names: string[] = []
  const seen = new Set<string>()
  let depth = 0

  // Matches an opening or closing element tag with an optional namespace
  // prefix. Comments, processing instructions and declarations do not start
  // with a name character and are skipped.
  const tagPattern = /<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)((?:\s[^>]*)?)(\/?)>/g
  let match: RegExpExecArray | null
  while ((match = tagPattern.exec(content)) !== null) {
    const closing = match[1] === '/'
    const name = match[2] ?? ''
    const selfClosing = match[4] === '/'

    if (closing) {
      depth = Math.max(0, depth - 1)
      continue
    }

    if (depth === 0 && name !== '' && !seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
    if (!selfClosing) {
      depth += 1
    }
  }

  return names
}

/**
 * Collects the `xmlns[:prefix]="uri"` declarations from a request body so the
 * PROPPATCH answer can declare the same prefixes it echoes. The `D` prefix is
 * skipped because the response always binds it to `DAV:` itself.
 */
export function extractNamespaceDeclarations(xml: string): Array<[string, string]> {
  const declarations: Array<[string, string]> = []
  const seen = new Set<string>()
  const pattern = /\sxmlns(?::([A-Za-z_][\w.-]*))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g

  let match: RegExpExecArray | null
  while ((match = pattern.exec(xml)) !== null) {
    const prefix = match[1] ?? ''
    if (prefix === 'D' || seen.has(prefix)) {
      continue
    }
    seen.add(prefix)
    declarations.push([prefix, match[2] ?? match[3] ?? ''])
  }

  return declarations
}

/** Qualifies an unprefixed property with the default DAV prefix. */
function qualifyPropertyName(name: string): string {
  return name.includes(':') ? name : `D:${name}`
}

/**
 * Renders the 207 answer to a PROPPATCH. This server does not persist any
 * properties, so every well-formed property is reported as forbidden. Every
 * namespace prefix used by a property is declared on the multistatus root so
 * the response stays well-formed XML.
 */
export function renderProppatchMultistatus(
  href: string,
  propertyNames: string[],
  namespaces: Array<[string, string]> = [],
): string {
  const seen = new Set<string>()
  const properties = propertyNames
    .map(qualifyPropertyName)
    .filter((name) => {
      if (seen.has(name)) {
        return false
      }
      seen.add(name)
      return true
    })
    .map((name) => `<${name}/>`)
    .join('')

  const declarations = namespaces
    .map(([prefix, uri]) => {
      const attribute = prefix === '' ? 'xmlns' : `xmlns:${prefix}`
      return ` ${attribute}="${escapeXmlAttribute(uri)}"`
    })
    .join('')

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<D:multistatus xmlns:D="DAV:"${declarations}>`,
    '<D:response>',
    `<D:href>${escapeXml(href)}</D:href>`,
    '<D:propstat>',
    `<D:prop>${properties}</D:prop>`,
    '<D:status>HTTP/1.1 403 Forbidden</D:status>',
    '</D:propstat>',
    '</D:response>',
    '</D:multistatus>',
  ].join('')
}
