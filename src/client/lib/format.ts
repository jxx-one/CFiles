import type { FileEntry } from '../../shared/types'

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** Formats a byte count using 1024-based units and at most one decimal. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B'
  }

  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024
    unitIndex += 1
  }

  // 字节数不带小数；更大的单位最多保留一位小数，并去掉多余的 `.0`。
  const rounded =
    unitIndex === 0 ? Math.round(value) : Math.round(value * 10) / 10
  return `${rounded} ${BYTE_UNITS[unitIndex]}`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Formats an epoch-millisecond timestamp as local `YYYY-MM-DD HH:mm`. */
export function formatDate(ms: number): string {
  const date = new Date(ms)
  const year = date.getFullYear()
  const month = pad(date.getMonth() + 1)
  const day = pad(date.getDate())
  const hours = pad(date.getHours())
  const minutes = pad(date.getMinutes())
  return `${year}-${month}-${day} ${hours}:${minutes}`
}

/** Icons for extensions we can identify without looking at the MIME type. */
const EXTENSION_ICONS: Readonly<Record<string, string>> = {
  // 图片
  avif: 'mdi-file-image',
  bmp: 'mdi-file-image',
  gif: 'mdi-file-image',
  heic: 'mdi-file-image',
  ico: 'mdi-file-image',
  jpeg: 'mdi-file-image',
  jpg: 'mdi-file-image',
  png: 'mdi-file-image',
  svg: 'mdi-file-image',
  webp: 'mdi-file-image',
  // 视频
  avi: 'mdi-file-video',
  m4v: 'mdi-file-video',
  mkv: 'mdi-file-video',
  mov: 'mdi-file-video',
  mp4: 'mdi-file-video',
  webm: 'mdi-file-video',
  // 音频
  aac: 'mdi-file-music',
  flac: 'mdi-file-music',
  m4a: 'mdi-file-music',
  mp3: 'mdi-file-music',
  ogg: 'mdi-file-music',
  wav: 'mdi-file-music',
  // 文档
  pdf: 'mdi-file-pdf-box',
  doc: 'mdi-file-word-box',
  docx: 'mdi-file-word-box',
  odt: 'mdi-file-word-box',
  rtf: 'mdi-file-word-box',
  xls: 'mdi-file-excel-box',
  xlsx: 'mdi-file-excel-box',
  ods: 'mdi-file-excel-box',
  csv: 'mdi-file-excel-box',
  ppt: 'mdi-file-powerpoint-box',
  pptx: 'mdi-file-powerpoint-box',
  odp: 'mdi-file-powerpoint-box',
  md: 'mdi-file-document-outline',
  markdown: 'mdi-file-document-outline',
  txt: 'mdi-file-document-outline',
  log: 'mdi-file-document-outline',
  // 代码
  css: 'mdi-file-code-outline',
  go: 'mdi-file-code-outline',
  html: 'mdi-file-code-outline',
  java: 'mdi-file-code-outline',
  js: 'mdi-file-code-outline',
  json: 'mdi-file-code-outline',
  jsx: 'mdi-file-code-outline',
  php: 'mdi-file-code-outline',
  py: 'mdi-file-code-outline',
  rs: 'mdi-file-code-outline',
  sh: 'mdi-file-code-outline',
  sql: 'mdi-file-code-outline',
  ts: 'mdi-file-code-outline',
  tsx: 'mdi-file-code-outline',
  xml: 'mdi-file-code-outline',
  yaml: 'mdi-file-code-outline',
  yml: 'mdi-file-code-outline',
  // 压缩包
  '7z': 'mdi-zip-box',
  bz2: 'mdi-zip-box',
  gz: 'mdi-zip-box',
  rar: 'mdi-zip-box',
  tar: 'mdi-zip-box',
  xz: 'mdi-zip-box',
  zip: 'mdi-zip-box',
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.')
  if (index <= 0 || index === name.length - 1) {
    return ''
  }
  return name.slice(index + 1).toLowerCase()
}

/** Picks an mdi icon for a file or folder from its kind, extension and MIME. */
export function entryIcon(entry: Pick<FileEntry, 'kind' | 'name' | 'contentType'>): string {
  if (entry.kind === 'folder') {
    return 'mdi-folder'
  }

  const extension = extensionOf(entry.name)
  const byExtension = EXTENSION_ICONS[extension]
  if (byExtension !== undefined) {
    return byExtension
  }

  const mime = (entry.contentType ?? '').toLowerCase()
  if (mime.startsWith('image/')) return 'mdi-file-image'
  if (mime.startsWith('video/')) return 'mdi-file-video'
  if (mime.startsWith('audio/')) return 'mdi-file-music'
  if (mime === 'application/pdf') return 'mdi-file-pdf-box'
  if (mime.startsWith('text/')) return 'mdi-file-document-outline'
  if (
    mime === 'application/zip' ||
    mime === 'application/gzip' ||
    mime === 'application/x-tar' ||
    mime === 'application/x-7z-compressed'
  ) {
    return 'mdi-zip-box'
  }
  if (mime.includes('json') || mime.includes('javascript')) {
    return 'mdi-file-code-outline'
  }

  return 'mdi-file-outline'
}

/** 压缩包扩展名：用橙色强调，和下载发布包的观感一致。 */
const ARCHIVE_EXTENSIONS = new Set([
  '7z',
  'bz2',
  'gz',
  'rar',
  'tar',
  'xz',
  'zip',
])

/** 代码 / 脚本扩展名：用蓝色区分源码类文件。 */
const CODE_EXTENSIONS = new Set([
  'css',
  'go',
  'html',
  'java',
  'js',
  'json',
  'jsx',
  'php',
  'py',
  'rs',
  'sh',
  'sql',
  'ts',
  'tsx',
  'xml',
  'yaml',
  'yml',
])

/** 可执行 / 安装包扩展名：用绿色标注应用类产物。 */
const APP_EXTENSIONS = new Set(['apk', 'ipa', 'deb', 'rpm', 'exe', 'msi'])

/**
 * 按文件类型返回图标强调色；无法归类时返回 undefined，沿用主题默认色。
 * 颜色只用于文件图标，不改变站点主色与明暗主题。
 */
export function entryColor(
  entry: Pick<FileEntry, 'kind' | 'name' | 'contentType'>,
): string | undefined {
  if (entry.kind === 'folder') {
    return 'primary'
  }

  const extension = extensionOf(entry.name)
  if (ARCHIVE_EXTENSIONS.has(extension)) {
    return 'orange'
  }
  if (CODE_EXTENSIONS.has(extension)) {
    return 'blue'
  }
  if (APP_EXTENSIONS.has(extension)) {
    return 'green'
  }

  const mime = (entry.contentType ?? '').toLowerCase()
  if (
    mime === 'application/zip' ||
    mime === 'application/gzip' ||
    mime === 'application/x-tar' ||
    mime === 'application/x-7z-compressed'
  ) {
    return 'orange'
  }
  if (mime.includes('json') || mime.includes('javascript')) {
    return 'blue'
  }

  return undefined
}
