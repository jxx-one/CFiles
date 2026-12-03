import { describe, expect, it } from 'vitest'
import { ApiError } from '../../src/worker/http/errors'
import {
  decodePathSegments,
  dedupeName,
  encodePathForUrl,
  joinPath,
  makeNameKey,
  normalizePath,
  pathIsUnder,
  pathSegments,
  validateEntryName,
} from '../../src/worker/files/paths'

describe('normalizePath', () => {
  it('collapses repeated slashes and strips the trailing slash', () => {
    expect(normalizePath('/a//b/')).toBe('/a/b')
  })

  it('adds a leading slash', () => {
    expect(normalizePath('a/b')).toBe('/a/b')
  })

  it('normalizes the empty path and the root to /', () => {
    expect(normalizePath('')).toBe('/')
    expect(normalizePath('/')).toBe('/')
    expect(normalizePath('///')).toBe('/')
  })

  it('keeps a single non-ASCII segment', () => {
    expect(normalizePath('/资料')).toBe('/资料')
  })
})

describe('pathSegments', () => {
  it('returns no segments for the root and empty path', () => {
    expect(pathSegments('/')).toEqual([])
    expect(pathSegments('')).toEqual([])
  })

  it('splits a path without empty segments', () => {
    expect(pathSegments('/a//b/')).toEqual(['a', 'b'])
    expect(pathSegments('a')).toEqual(['a'])
  })
})

describe('joinPath', () => {
  it('joins a name to the root', () => {
    expect(joinPath('/', 'a')).toBe('/a')
  })

  it('joins nested names and normalizes the result', () => {
    expect(joinPath('/a', 'b')).toBe('/a/b')
    expect(joinPath('/a/', 'b')).toBe('/a/b')
  })

  it('treats an empty name as the parent path', () => {
    expect(joinPath('/a', '')).toBe('/a')
  })
})

describe('validateEntryName', () => {
  it('accepts ordinary, dotted and non-ASCII names', () => {
    expect(() => validateEntryName('a.txt', false)).not.toThrow()
    expect(() => validateEntryName('资料 1.pdf', false)).not.toThrow()
    expect(() => validateEntryName('.env', false)).not.toThrow()
  })

  it('rejects slashes, backslashes and empty names', () => {
    expect(() => validateEntryName('a/b', false)).toThrow(ApiError)
    expect(() => validateEntryName('a\\b', false)).toThrow(ApiError)
    expect(() => validateEntryName('', false)).toThrow(ApiError)
  })

  it('rejects . and ..', () => {
    expect(() => validateEntryName('..', false)).toThrow(ApiError)
    expect(() => validateEntryName('.', false)).toThrow(ApiError)
  })

  it('rejects control characters', () => {
    expect(() => validateEntryName('a\u0000b', false)).toThrow(ApiError)
    expect(() => validateEntryName('a\nb', false)).toThrow(ApiError)
    expect(() => validateEntryName('a\u007Fb', false)).toThrow(ApiError)
    expect(() => validateEntryName('a\u0085b', false)).toThrow(ApiError)
  })

  it('enforces the 255-byte UTF-8 limit', () => {
    expect(() => validateEntryName('a'.repeat(255), false)).not.toThrow()
    expect(() => validateEntryName('a'.repeat(256), false)).toThrow(ApiError)
    // 85 * 3 = 255 bytes; 86 * 3 = 258 bytes.
    expect(() => validateEntryName('报'.repeat(85), false)).not.toThrow()
    expect(() => validateEntryName('报'.repeat(86), false)).toThrow(ApiError)
  })

  it('rejects reserved root names only at the root, case-insensitively', () => {
    for (const name of ['api', 'assets', 'favicon.ico', 'index.html', 'API']) {
      expect(() => validateEntryName(name, true)).toThrow(ApiError)
      expect(() => validateEntryName(name, false)).not.toThrow()
    }
  })

  it('reports INVALID_NAME with status 400', () => {
    try {
      validateEntryName('a/b', false)
      expect.unreachable('validateEntryName should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).code).toBe('INVALID_NAME')
      expect((error as ApiError).status).toBe(400)
    }
  })
})

describe('makeNameKey', () => {
  it('lowercases the name without touching other characters', () => {
    expect(makeNameKey('Hello.TXT')).toBe('hello.txt')
    expect(makeNameKey('资料.PDF')).toBe('资料.pdf')
  })
})

describe('dedupeName', () => {
  it('returns the desired name when there is no conflict', () => {
    expect(dedupeName('new.txt', new Set())).toBe('new.txt')
  })

  it('inserts the counter before the final extension', () => {
    expect(dedupeName('报告.pdf', new Set(['报告.pdf', '报告 (1).pdf']))).toBe('报告 (2).pdf')
  })

  it('appends the counter when there is no extension', () => {
    expect(dedupeName('notes', new Set(['notes']))).toBe('notes (1)')
  })

  it('treats a leading dot as part of the hidden file name', () => {
    expect(dedupeName('.env', new Set(['.env']))).toBe('.env (1)')
  })

  it('only splits at the final extension', () => {
    expect(dedupeName('报告 v1.2.pdf', new Set(['报告 v1.2.pdf']))).toBe('报告 v1.2 (1).pdf')
    expect(dedupeName('archive.tar.gz', new Set(['archive.tar.gz']))).toBe('archive.tar (1).gz')
  })

  it('compares case-insensitively through name keys', () => {
    expect(dedupeName('Readme.md', new Set(['readme.md']))).toBe('Readme (1).md')
  })

  it('skips counters that are already taken', () => {
    expect(dedupeName('a.txt', new Set(['a.txt', 'a (1).txt', 'a (3).txt']))).toBe('a (2).txt')
  })
})

describe('pathIsUnder', () => {
  it('accepts the same path and descendants', () => {
    expect(pathIsUnder('/a/b', '/a/b')).toBe(true)
    expect(pathIsUnder('/a/b/c', '/a/b')).toBe(true)
    expect(pathIsUnder('/a/b/', '/a')).toBe(true)
  })

  it('rejects siblings that only share a string prefix', () => {
    expect(pathIsUnder('/a/bc', '/a/b')).toBe(false)
  })

  it('handles the root as parent', () => {
    expect(pathIsUnder('/', '/')).toBe(true)
    expect(pathIsUnder('/a', '/')).toBe(true)
    expect(pathIsUnder('/', '/a')).toBe(false)
  })
})

describe('decodePathSegments', () => {
  it('returns no segments for the root', () => {
    expect(decodePathSegments('/')).toEqual([])
    expect(decodePathSegments('')).toBeNull()
  })

  it('strips a single trailing slash and decodes non-ASCII names', () => {
    expect(decodePathSegments('/docs/')).toEqual(['docs'])
    expect(decodePathSegments('/%E8%B5%84%E6%96%99/%E6%96%B9%E6%A1%88%201.pdf')).toEqual([
      '资料',
      '方案 1.pdf',
    ])
  })

  it('rejects malformed encoding, empty interior segments and encoded separators', () => {
    expect(decodePathSegments('/%ZZ')).toBeNull()
    expect(decodePathSegments('/a//b')).toBeNull()
    expect(decodePathSegments('/a%2Fb')).toBeNull()
    expect(decodePathSegments('/a%5Cb')).toBeNull()
  })

  it('rejects dot segments', () => {
    expect(decodePathSegments('/%2E')).toBeNull()
    expect(decodePathSegments('/%2E%2E')).toBeNull()
    expect(decodePathSegments('/./a')).toBeNull()
    expect(decodePathSegments('/../a')).toBeNull()
  })

  it('rejects a pathname without a leading slash', () => {
    expect(decodePathSegments('docs/a')).toBeNull()
  })
})

describe('encodePathForUrl', () => {
  it('encodes every segment while keeping the slashes', () => {
    expect(encodePathForUrl('/资料/方案 1.pdf')).toBe(
      '/%E8%B5%84%E6%96%99/%E6%96%B9%E6%A1%88%201.pdf',
    )
  })

  it('keeps ASCII paths unchanged', () => {
    expect(encodePathForUrl('/a/b.txt')).toBe('/a/b.txt')
  })

  it('encodes the root and reserved URL characters', () => {
    expect(encodePathForUrl('/')).toBe('/')
    expect(encodePathForUrl('/a#b?c')).toBe('/a%23b%3Fc')
  })

  it('encodes a literal percent sign so %2F cannot become a slash', () => {
    expect(encodePathForUrl('/a%2Fb')).toBe('/a%252Fb')
  })
})
