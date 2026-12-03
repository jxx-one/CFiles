/**
 * Inline-preview policy shared by the Worker and the Vue client.
 *
 * Previewing a file means the browser renders it in place (an image, a video,
 * a PDF, a text document). Active content such as HTML, SVG and XML can run
 * script or fetch resources, so it is never previewed inline regardless of the
 * stored MIME type.
 *
 * Folders have no preview; callers must check `kind === 'file'` first.
 */

/** Extensions the browser can render safely in place. */
const PREVIEW_EXTENSIONS: ReadonlySet<string> = new Set([
  // Images
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'bmp',
  'ico',
  'cur',
  // Video
  'mp4',
  'webm',
  'ogv',
  'mov',
  'm4v',
  // Audio
  'mp3',
  'wav',
  'ogg',
  'oga',
  'flac',
  'm4a',
  'aac',
  'opus',
  // Documents
  'pdf',
  // Text
  'txt',
  'md',
  'markdown',
  'mdown',
  'log',
  'csv',
  'tsv',
  'json',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'cfg',
  'env',
  'js',
  'jsx',
  'ts',
  'tsx',
  'css',
  'scss',
  'less',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'rb',
  'php',
  'sh',
  'bash',
  'zsh',
  'sql',
  'graphql',
  'gql',
  // Fonts
  'ttf',
  'otf',
  'woff',
  'woff2',
])

/** Active content that must never render inline, even when the type says text. */
const ACTIVE_EXTENSIONS: ReadonlySet<string> = new Set(['html', 'htm', 'svg', 'xml', 'xhtml'])

/** Returns the lowercased final extension, or `null` when there is none. */
function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.')
  if (dot === -1 || dot === name.length - 1) {
    return null
  }
  return name.slice(dot + 1).toLowerCase()
}

/** Applies the contentType fallback used when the extension is unknown. */
function previewableContentType(contentType: string | null): boolean {
  if (contentType === null) {
    return false
  }
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mime === '') {
    return false
  }

  if (mime.startsWith('image/')) {
    return !mime.includes('svg')
  }
  if (mime.startsWith('video/') || mime.startsWith('audio/')) {
    return true
  }
  if (mime === 'application/pdf') {
    return true
  }
  if (mime.startsWith('text/')) {
    return !mime.includes('html') && !mime.includes('xml')
  }
  if (mime.startsWith('font/')) {
    return true
  }
  return false
}

/**
 * Whether a file can be previewed inline. The extension decides first; an
 * unknown extension falls back to the stored MIME type. Folders are not
 * files, so callers must also require `kind === 'file'`.
 */
export function canPreview(name: string, contentType: string | null): boolean {
  const extension = extensionOf(name)
  if (extension !== null) {
    if (PREVIEW_EXTENSIONS.has(extension)) {
      return true
    }
    if (ACTIVE_EXTENSIONS.has(extension)) {
      return false
    }
  }
  return previewableContentType(contentType)
}
