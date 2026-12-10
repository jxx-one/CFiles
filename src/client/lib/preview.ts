/**
 * 预览类型判定、Markdown 渲染与第三方预览地址的共享工具。
 *
 * 这里的判定与 Worker 的 `src/shared/preview.ts` 保持同一安全思路：先看扩展名，
 * 再看 MIME。HTML/XML/SVG 属于“主动内容”，HTML/XML 只能按源码显示，SVG 只通过
 * `<img>` 安全显示，绝不能直接执行。
 */

import DOMPurify from 'dompurify'
import katex from 'katex'
import { marked } from 'marked'
import Prism from 'prismjs'
import type { FileEntry } from '../../shared/types'
import { encodeEntryPath, joinFsPath } from './path'

// Prism 核心自带 markup/css/clike/javascript；这里按需补充常见语言。
// 加载失败时 `highlightSource` 会退回纯文本转义，不影响预览。
import 'prismjs/components/prism-json'
import 'prismjs/components/prism-yaml'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-jsx'
import 'prismjs/components/prism-tsx'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-sql'
import 'prismjs/components/prism-go'
import 'prismjs/components/prism-rust'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-c'
import 'prismjs/components/prism-cpp'
import 'prismjs/components/prism-csharp'
import 'prismjs/components/prism-ruby'
import 'prismjs/components/prism-php'
import 'prismjs/components/prism-scss'
import 'prismjs/components/prism-less'
import 'prismjs/components/prism-graphql'
import 'prismjs/components/prism-toml'
import 'prismjs/components/prism-ini'

/** 浏览器可预览的文件类别；`office` 需要使用第三方在线预览。 */
export type PreviewKind =
  | 'image'
  | 'text'
  | 'markdown'
  | 'pdf'
  | 'video'
  | 'audio'
  | 'font'
  | 'office'
  | 'unknown'

/** 文本预览/编辑的体积上限（与 Worker 的 2 MiB 上限一致）。 */
export const TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024

const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'bmp',
  'ico',
  'cur',
  // SVG 是主动内容，但作为图片通过 <img> 加载不会执行脚本。
  'svg',
])

const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  'mp4',
  'webm',
  'ogv',
  'mov',
  'm4v',
])

const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  'mp3',
  'wav',
  'ogg',
  'oga',
  'flac',
  'm4a',
  'aac',
  'opus',
])

const MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set([
  'md',
  'markdown',
  'mdown',
])

const FONT_EXTENSIONS: ReadonlySet<string> = new Set([
  'ttf',
  'otf',
  'woff',
  'woff2',
])

/** 以源码形式预览的文本/代码扩展名（HTML/XML 也在此，绝不执行）。 */
const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  'txt',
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
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'vue',
  'svelte',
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
  // 主动内容：应用内只显示源码。
  'html',
  'htm',
  'xhtml',
  'xml',
])

const OFFICE_EXTENSIONS: ReadonlySet<string> = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
])

const DRAWIO_EXTENSIONS: ReadonlySet<string> = new Set(['drawio', 'dio'])

const PHOTOPEA_EXTENSIONS: ReadonlySet<string> = new Set([
  'psd',
  'psb',
  'sketch',
  'xd',
  'fig',
  'ai',
  'eps',
])

/** 返回小写扩展名（不含点），没有扩展名时返回 `null`。 */
function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.')
  if (dot === -1 || dot === name.length - 1) {
    return null
  }
  return name.slice(dot + 1).toLowerCase()
}

function normalizeMime(contentType: string | null): string {
  return (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
}

/** 从 MIME 推断预览类别，作为扩展名未知时的兜底。 */
function kindFromMime(mime: string): PreviewKind {
  if (mime === '') {
    return 'unknown'
  }
  if (mime.startsWith('image/')) {
    return 'image'
  }
  if (mime.startsWith('video/')) {
    return 'video'
  }
  if (mime.startsWith('audio/')) {
    return 'audio'
  }
  if (mime === 'application/pdf') {
    return 'pdf'
  }
  if (
    mime.startsWith('font/') ||
    mime.startsWith('application/font') ||
    mime.startsWith('application/x-font') ||
    mime === 'application/vnd.ms-fontobject'
  ) {
    return 'font'
  }
  if (mime === 'text/markdown' || mime === 'text/x-markdown') {
    return 'markdown'
  }
  if (
    mime === 'application/msword' ||
    mime === 'application/rtf' ||
    mime === 'text/rtf' ||
    mime === 'image/vnd.adobe.photoshop' ||
    mime.startsWith('application/vnd.ms-') ||
    mime.startsWith('application/vnd.openxmlformats-officedocument.') ||
    mime.startsWith('application/vnd.oasis.opendocument.')
  ) {
    return 'office'
  }
  if (mime.startsWith('text/')) {
    // text/html、text/xml 等主动内容只按源码显示。
    return 'text'
  }
  return 'unknown'
}

/**
 * 判定一个文件的预览类别。扩展名优先，未知扩展名再看 MIME。
 * 文件夹没有预览，调用方需先判断 `kind === 'file'`。
 */
export function previewKind(
  name: string,
  contentType: string | null,
): PreviewKind {
  const extension = extensionOf(name)

  if (extension !== null) {
    if (IMAGE_EXTENSIONS.has(extension)) return 'image'
    if (VIDEO_EXTENSIONS.has(extension)) return 'video'
    if (AUDIO_EXTENSIONS.has(extension)) return 'audio'
    if (MARKDOWN_EXTENSIONS.has(extension)) return 'markdown'
    if (FONT_EXTENSIONS.has(extension)) return 'font'
    if (extension === 'pdf') return 'pdf'
    if (
      OFFICE_EXTENSIONS.has(extension) ||
      DRAWIO_EXTENSIONS.has(extension) ||
      PHOTOPEA_EXTENSIONS.has(extension)
    ) {
      return 'office'
    }
    if (TEXT_EXTENSIONS.has(extension)) return 'text'
  }

  return kindFromMime(normalizeMime(contentType))
}

/** 第三方在线预览服务。 */
export type ExternalViewerKind = 'office' | 'drawio' | 'photopea'

/** 判断文件应使用哪个第三方在线预览；本地可预览的文件返回 `null`。 */
export function externalViewerFor(name: string): ExternalViewerKind | null {
  const extension = extensionOf(name)
  if (extension === null) {
    return null
  }
  if (OFFICE_EXTENSIONS.has(extension)) return 'office'
  if (DRAWIO_EXTENSIONS.has(extension)) return 'drawio'
  if (PHOTOPEA_EXTENSIONS.has(extension)) return 'photopea'
  return null
}

/**
 * 客户端统一的“能否在本应用里预览”判断。
 *
 * 注意不能只看 Worker 的 `entry.canPreview`：Worker 为了让主动内容直链强制下载，
 * 会把 html/svg/xml/js 标记为不可预览，但应用内的安全查看器可以按源码 / `<img>`
 * 显示它们。Office 等类型则要求开启第三方预览。
 */
export function isPreviewable(
  entry: Pick<FileEntry, 'kind' | 'name' | 'contentType'>,
  externalViewer = false,
): boolean {
  if (entry.kind !== 'file') {
    return false
  }
  const kind = previewKind(entry.name, entry.contentType)
  if (kind === 'unknown') {
    return false
  }
  if (kind === 'office') {
    return externalViewer && externalViewerFor(entry.name) !== null
  }
  return true
}

/** 同目录字幕候选。 */
export interface SubtitleCandidate {
  item: FileEntry
  label: string
  lang: string | null
  extension: string
}

const SUBTITLE_EXTENSIONS: ReadonlySet<string> = new Set(['vtt', 'srt', 'ass'])

function baseName(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? name : name.slice(0, dot)
}

/**
 * 发现同目录字幕：
 * - `name.vtt|srt|ass`（默认字幕）
 * - `name.语言.vtt|srt|ass`（带语言标签）
 */
export function subtitleCandidates(
  entry: FileEntry,
  items: FileEntry[],
): SubtitleCandidate[] {
  const base = baseName(entry.name)
  const result: SubtitleCandidate[] = []

  for (const item of items) {
    if (item.kind !== 'file' || item.path === entry.path) {
      continue
    }
    const extension = extensionOf(item.name)
    if (extension === null || !SUBTITLE_EXTENSIONS.has(extension)) {
      continue
    }
    const itemBase = baseName(item.name)
    if (itemBase === base) {
      result.push({ item, label: '字幕', lang: null, extension })
    } else if (itemBase.startsWith(`${base}.`)) {
      const suffix = itemBase.slice(base.length + 1)
      result.push({ item, label: suffix, lang: suffix, extension })
    }
  }

  return result
}

/** Microsoft Office Online 的嵌入式查看地址。 */
export function officeViewerUrl(fileUrl: string): string {
  return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(fileUrl)}`
}

/** draw.io（diagrams.net）的嵌入式查看地址。 */
export function drawioViewerUrl(fileUrl: string): string {
  return `https://viewer.diagrams.net/?url=${encodeURIComponent(fileUrl)}&embed=1`
}

/**
 * Photopea 通过 URL hash 里的 JSON 打开远程文件。
 * 注意 hash 里的整个 JSON 都经过 `encodeURIComponent`。
 */
export function photopeaUrl(fileUrl: string): string {
  return `https://www.photopea.com/#${encodeURIComponent(
    JSON.stringify({ files: [fileUrl] }),
  )}`
}

/** HTML 转义，保证源码以文本显示而不是被浏览器执行。 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 扩展名到 Prism 语言标识的映射。 */
const PRISM_LANGUAGES: Readonly<Record<string, string>> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  tsx: 'tsx',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  ini: 'ini',
  conf: 'ini',
  cfg: 'ini',
  env: 'ini',
  css: 'css',
  scss: 'scss',
  less: 'less',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  html: 'markup',
  htm: 'markup',
  xhtml: 'markup',
  xml: 'markup',
}

/** 返回文件对应的 Prism 语言标识，未知时返回 `null`。 */
export function languageForName(name: string): string | null {
  const extension = extensionOf(name)
  return extension === null ? null : (PRISM_LANGUAGES[extension] ?? null)
}

/** HTML/XML/XHTML 这类主动内容只显示转义源码，不交给 Prism 生成标签。 */
export function isMarkupSource(name: string): boolean {
  const extension = extensionOf(name)
  return (
    extension === 'html' ||
    extension === 'htm' ||
    extension === 'xhtml' ||
    extension === 'xml'
  )
}

/** 用 Prism 高亮源码；没有对应语法时退回 HTML 转义后的纯文本。 */
export function highlightSource(code: string, language: string | null): string {
  if (language !== null) {
    const grammar = Prism.languages[language]
    if (grammar !== undefined) {
      try {
        return Prism.highlight(code, grammar, language)
      } catch {
        // 个别语言组件在异常输入下可能抛错，退回安全纯文本。
      }
    }
  }
  return escapeHtml(code)
}

function renderTex(tex: string, displayMode: boolean): string {
  const source = tex.trim()
  if (source === '') {
    return ''
  }
  try {
    return katex.renderToString(source, {
      displayMode,
      throwOnError: false,
      output: 'htmlAndMathml',
    })
  } catch {
    // KaTeX 失败时保留原样的 `$...$` 文本。
    return escapeHtml(displayMode ? `$$${tex}$$` : `$${tex}$`)
  }
}

/** 只替换代码块/行内代码之外的数学公式，避免破坏代码示例。 */
function replaceMath(source: string): string {
  return source
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g)
    .map((part, index) => {
      if (index % 2 === 1) {
        return part
      }
      let text = part.replace(/\$\$([\s\S]+?)\$\$/g, (_match, tex: string) =>
        renderTex(tex, true),
      )
      text = text.replace(
        /(^|[^\\$])\$([^\n$]+?)\$/g,
        (_match, prefix: string, tex: string) => `${prefix}${renderTex(tex, false)}`,
      )
      return text
    })
    .join('')
}

/** 把 Markdown 里的相对链接解析为 `directory` 下的自然路径。 */
function resolveRelativeUrls(html: string, directory: string): string {
  if (typeof DOMParser === 'undefined') {
    return html
  }
  const document = new DOMParser().parseFromString(
    `<div>${html}</div>`,
    'text/html',
  )
  const container = document.body.firstElementChild
  if (container === null) {
    return html
  }

  const rewrite = (element: Element, attribute: 'src' | 'href'): void => {
    const value = element.getAttribute(attribute)
    if (value === null || value === '') {
      return
    }
    if (
      value.startsWith('/') ||
      value.startsWith('#') ||
      value.startsWith('//') ||
      /^[a-z][a-z0-9+.-]*:/i.test(value)
    ) {
      return
    }
    const match = value.match(/^([^?#]*)([?#].*)?$/)
    const pathPart = match?.[1] ?? value
    if (pathPart === '') {
      return
    }
    const suffix = match?.[2] ?? ''
    // 先还原成普通路径（兼容已经编码过的相对链接），再统一编码一次。
    // 直接逐段 encodeURIComponent 会让 encodeEntryPath 把 `%` 再编码成 `%25`。
    let decodedPath: string
    try {
      decodedPath = decodeURIComponent(pathPart)
    } catch {
      // 非法百分号（例如字面量 `100%.png`）按原样处理，交给 encodeEntryPath。
      decodedPath = pathPart
    }
    element.setAttribute(
      attribute,
      `${encodeEntryPath(joinFsPath(directory, decodedPath))}${suffix}`,
    )
  }

  for (const image of container.querySelectorAll('img[src]')) {
    rewrite(image, 'src')
  }
  for (const link of container.querySelectorAll('a[href]')) {
    rewrite(link, 'href')
  }
  return container.innerHTML
}

export interface RenderMarkdownOptions {
  /** 当前 Markdown 文件的完整路径（例如 `/docs/notes.md`），用于解析相对图片/链接。 */
  basePath?: string
  /**
   * 直接指定“基准目录”（例如目录说明挂载的目录 `/docs`）。
   * 与 `basePath` 二选一，优先使用 `baseDir`。
   */
  baseDir?: string
}

/**
 * DOMPurify 需要一个完整的浏览器 DOM。真实浏览器里工作正常，但测试环境
 * （happy-dom）的 DOM 实现会让它解析出错（例如把 `<h1>` 拆掉、留下 `<script>`）。
 * 这里做一次探测：只有 DOMPurify 真正可用时才走它，否则使用下面的保守
 * 允许列表清洗器。生产环境始终优先使用 DOMPurify。
 */
const USE_DOMPURIFY = (() => {
  if (typeof DOMPurify.sanitize !== 'function') {
    return false
  }
  try {
    const probe = String(
      DOMPurify.sanitize('<h1>probe</h1><script>bad()</script>', {
        RETURN_TRUSTED_TYPE: false,
      }),
    )
    return probe.includes('<h1>') && !probe.includes('<script')
  } catch {
    return false
  }
})()

/** Markdown 输出允许保留的标签（含 KaTeX 生成的 MathML）。 */
const SAFE_MARKDOWN_TAGS: ReadonlySet<string> = new Set([
  'a', 'abbr', 'b', 'big', 'blockquote', 'br', 'caption', 'center', 'cite',
  'code', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption',
  'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input',
  'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'small',
  'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'var', 'wbr',
  // KaTeX / MathML
  'annotation', 'annotation-xml', 'math', 'menclose', 'merror', 'mfenced',
  'mfrac', 'mglyph', 'mi', 'mlabeledtr', 'mmultiscripts', 'mn', 'mo',
  'mover', 'mpadded', 'mphantom', 'mprescripts', 'mroot', 'mrow', 'ms',
  'mspace', 'msqrt', 'mstyle', 'msub', 'msubsup', 'msup', 'mtable', 'mtd',
  'mtext', 'mtr', 'munder', 'munderover', 'none', 'semantics',
])

/** 这些标签连同内容一起删除。 */
const DROP_MARKDOWN_TAGS: ReadonlySet<string> = new Set([
  'base', 'embed', 'form', 'frame', 'frameset', 'iframe', 'link', 'meta',
  'noembed', 'noframes', 'noscript', 'object', 'script', 'style', 'template',
  'title',
])

const URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  'action', 'background', 'formaction', 'href', 'poster', 'src', 'srcset',
  'xlink:href',
])

function scrubUrlAttribute(element: Element, name: string, value: string): void {
  if (/^\s*(javascript|vbscript|data:text\/html)/i.test(value)) {
    element.removeAttribute(name)
  }
}

/** 逐个元素清洗：去掉危险标签、事件属性和危险 URL 协议。 */
function scrubElement(element: Element): void {
  for (const child of Array.from(element.children)) {
    const tag = child.tagName.toLowerCase()
    if (DROP_MARKDOWN_TAGS.has(tag)) {
      child.remove()
      continue
    }
    if (!SAFE_MARKDOWN_TAGS.has(tag)) {
      child.remove()
      continue
    }
    for (const attribute of Array.from(child.attributes)) {
      const name = attribute.name.toLowerCase()
      if (name.startsWith('on') || name === 'style' || name === 'srcdoc') {
        child.removeAttribute(attribute.name)
        continue
      }
      if (URL_ATTRIBUTES.has(name)) {
        scrubUrlAttribute(child, attribute.name, attribute.value)
      }
    }
    scrubElement(child)
  }
}

/** DOMPurify 不可用时的保守清洗器（主要用于测试环境）。 */
function sanitizeMarkdownFallback(html: string): string {
  if (typeof document === 'undefined') {
    return escapeHtml(html)
  }
  const container = document.createElement('div')
  container.innerHTML = html
  scrubElement(container)
  return container.innerHTML
}

/**
 * 渲染页脚这类“管理员填写的富文本”。
 *
 * 页脚允许写简单 HTML（例如 `<p align="center">` 居中），所以这里不做 Markdown
 * 转换，只做白名单清洗：保留常见排版标签和 `align`/`href`/`target`/`rel`，
 * 脚本、样式、事件属性和危险链接协议一律去掉，返回值可以安全 `v-html`。
 */
export function renderFooter(source: string): string {
  const trimmed = source.trim()
  if (trimmed === '') {
    return ''
  }

  const sanitized = USE_DOMPURIFY
    ? String(
        DOMPurify.sanitize(trimmed, {
          FORBID_TAGS: [
            'script', 'style', 'iframe', 'object', 'embed', 'form',
            'link', 'meta', 'base',
          ],
          ALLOWED_ATTR: ['align', 'href', 'target', 'rel', 'title'],
        }),
      )
    : sanitizeMarkdownFallback(trimmed)

  // 新窗口打开的链接补 rel，避免 tabnabbing。
  return sanitized.replace(
    /<a\b([^>]*?)\btarget\s*=\s*["']?_blank["']?([^>]*)>/gi,
    (match, before: string, after: string) =>
      /\brel\s*=/.test(match)
        ? match
        : `<a${before}target="_blank" rel="noopener noreferrer"${after}>`,
  )
}

/**
 * 渲染 Markdown：KaTeX 数学公式 + marked + DOMPurify 清洗。
 * 返回的 HTML 已经移除脚本和事件处理器，可以安全地 `v-html`。
 */
export function renderMarkdown(
  source: string,
  options: RenderMarkdownOptions = {},
): string {
  const withMath = replaceMath(source)
  const raw = marked.parse(withMath, {
    async: false,
    gfm: true,
  }) as string

  const sanitized = USE_DOMPURIFY
    ? String(
        DOMPurify.sanitize(raw, {
          FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
        }),
      )
    : sanitizeMarkdownFallback(raw)

  if (options.baseDir !== undefined) {
    return resolveRelativeUrls(sanitized, options.baseDir)
  }
  if (options.basePath !== undefined) {
    // `basePath` 是 Markdown 文件的完整路径；取它的所在目录。
    const directory = options.basePath.slice(0, options.basePath.lastIndexOf('/')) || '/'
    return resolveRelativeUrls(sanitized, directory)
  }
  return sanitized
}
