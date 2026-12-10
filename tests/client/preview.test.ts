import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TextEditorDialog from '../../src/client/components/TextEditorDialog.vue'
import PreviewDialog from '../../src/client/components/PreviewDialog.vue'
import TextViewer from '../../src/client/components/TextViewer.vue'
import {
  drawioViewerUrl,
  escapeHtml,
  externalViewerFor,
  isPreviewable,
  officeViewerUrl,
  photopeaUrl,
  previewKind,
  renderMarkdown,
  subtitleCandidates,
} from '../../src/client/lib/preview'
import type { PreviewKind } from '../../src/client/lib/preview'
import type { FileEntry } from '../../src/shared/types'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function textResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
}

function fileEntry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: 'notes.txt',
    path: '/notes.txt',
    kind: 'file',
    size: 1024,
    contentType: 'text/plain',
    updatedAt: Date.UTC(2024, 0, 2, 3, 4),
    isPublic: false,
    inheritedPublic: false,
    canPreview: true,
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('previewKind', () => {
  it('classifies common extensions', () => {
    const cases: Array<[string, string | null, PreviewKind]> = [
      ['photo.png', 'image/png', 'image'],
      ['photo.JPG', 'image/jpeg', 'image'],
      ['logo.svg', 'image/svg+xml', 'image'],
      ['notes.txt', 'text/plain', 'text'],
      ['index.html', 'text/html', 'text'],
      ['feed.xml', 'application/xml', 'text'],
      ['README.md', 'text/markdown', 'markdown'],
      ['report.pdf', 'application/pdf', 'pdf'],
      ['clip.mp4', 'video/mp4', 'video'],
      ['song.mp3', 'audio/mpeg', 'audio'],
      ['brand.ttf', 'font/ttf', 'font'],
      ['合同.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'office'],
      ['flow.drawio', null, 'office'],
      ['设计.psd', 'image/vnd.adobe.photoshop', 'office'],
      ['archive.zip', 'application/zip', 'unknown'],
      ['no-extension', null, 'unknown'],
    ]

    for (const [name, contentType, expected] of cases) {
      expect(previewKind(name, contentType), name).toBe(expected)
    }
  })

  it('is extension-first and falls back to the MIME type', () => {
    // 扩展名优先：伪装成图片的 .txt 仍然按文本处理。
    expect(previewKind('notes.txt', 'image/png')).toBe('text')
    // 未知/没有扩展名时使用 MIME。
    expect(previewKind('blob', 'image/png')).toBe('image')
    expect(previewKind('blob', 'image/svg+xml')).toBe('image')
    expect(previewKind('blob', 'application/pdf')).toBe('pdf')
    expect(previewKind('blob', 'video/mp4')).toBe('video')
    expect(previewKind('blob', 'audio/mpeg')).toBe('audio')
    expect(previewKind('blob', 'font/woff2')).toBe('font')
    expect(previewKind('blob', 'text/markdown')).toBe('markdown')
    expect(previewKind('blob', 'text/html')).toBe('text')
    expect(previewKind('blob', 'text/plain')).toBe('text')
    expect(
      previewKind(
        'blob',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    ).toBe('office')
    expect(previewKind('blob', 'application/octet-stream')).toBe('unknown')
    expect(previewKind('blob', null)).toBe('unknown')
  })
})

describe('isPreviewable', () => {
  it('includes active content that the worker marks as not inline-previewable', () => {
    expect(
      isPreviewable(
        fileEntry({ name: 'page.html', contentType: 'text/html', canPreview: false }),
      ),
    ).toBe(true)
    expect(
      isPreviewable(
        fileEntry({ name: 'logo.svg', contentType: 'image/svg+xml', canPreview: false }),
      ),
    ).toBe(true)
    expect(
      isPreviewable(
        fileEntry({ name: 'app.js', contentType: 'text/javascript', canPreview: false }),
      ),
    ).toBe(true)
  })

  it('requires externalViewer for office types and rejects unknowns/folders', () => {
    const docx = fileEntry({
      name: '合同.docx',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      canPreview: false,
    })
    expect(isPreviewable(docx, false)).toBe(false)
    expect(isPreviewable(docx, true)).toBe(true)

    expect(
      isPreviewable(
        fileEntry({ name: 'archive.zip', contentType: 'application/zip' }),
      ),
    ).toBe(false)
    expect(
      isPreviewable(fileEntry({ kind: 'folder', canPreview: false })),
    ).toBe(false)
  })
})

describe('subtitleCandidates', () => {
  it('discovers name.* and name.language.* subtitle siblings', () => {
    const movie = fileEntry({
      name: 'movie.mp4',
      path: '/v/movie.mp4',
      contentType: 'video/mp4',
    })
    const items = [
      movie,
      fileEntry({ name: 'movie.srt', path: '/v/movie.srt', contentType: null }),
      fileEntry({
        name: 'movie.zh-CN.vtt',
        path: '/v/movie.zh-CN.vtt',
        contentType: null,
      }),
      fileEntry({ name: 'other.ass', path: '/v/other.ass', contentType: null }),
      fileEntry({ name: 'movie.txt', path: '/v/movie.txt', contentType: 'text/plain' }),
    ]

    const candidates = subtitleCandidates(movie, items)

    expect(candidates.map((candidate) => candidate.label)).toEqual([
      '字幕',
      'zh-CN',
    ])
    expect(candidates.map((candidate) => candidate.extension)).toEqual([
      'srt',
      'vtt',
    ])
  })
})

describe('renderMarkdown', () => {
  it('renders common Markdown into HTML', () => {
    const html = renderMarkdown('# 标题\n\n正文 **粗体**')

    expect(html).toContain('<h1>标题</h1>')
    expect(html).toContain('<strong>粗体</strong>')
  })

  it('strips script tags and event handlers with DOMPurify', () => {
    const html = renderMarkdown(
      '安全 <script>alert("xss")</script><img src="x" onerror="alert(1)">',
    )

    expect(html).toContain('安全')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('onerror')
  })

  it('renders math with KaTeX', () => {
    const html = renderMarkdown('质能方程 $E=mc^2$')

    expect(html).toContain('katex')
  })

  it('resolves relative URLs from the Markdown file directory once', () => {
    const flat = renderMarkdown('![x](img.png)', {
      basePath: '/docs/notes.md',
    })
    expect(flat).toContain('src="/docs/img.png"')

    const nested = renderMarkdown('[附件](sub/a.txt)', {
      basePath: '/a/b/notes.md',
    })
    expect(nested).toContain('href="/a/b/sub/a.txt"')
  })

  it('single-encodes Chinese and space filenames without %25 double encoding', () => {
    const image = renderMarkdown('![x](<中文 图片.png>)', {
      basePath: '/docs/notes.md',
    })
    expect(image).not.toContain('%25')
    expect(image).toContain(
      'src="/docs/%E4%B8%AD%E6%96%87%20%E5%9B%BE%E7%89%87.png"',
    )

    const nested = renderMarkdown('[附件](<sub/文件 名.pdf>)', {
      basePath: '/docs/notes.md',
    })
    expect(nested).not.toContain('%25')
    expect(nested).toContain(
      'href="/docs/sub/%E6%96%87%E4%BB%B6%20%E5%90%8D.pdf"',
    )

    const encoded = renderMarkdown('![a](img%20a.png)', {
      basePath: '/docs/notes.md',
    })
    expect(encoded).toContain('src="/docs/img%20a.png"')
    expect(encoded).not.toContain('%2520')
  })
})

describe('escapeHtml', () => {
  it('escapes angle brackets and quotes so HTML shows as source', () => {
    expect(escapeHtml('<h1>标题</h1>')).toBe('&lt;h1&gt;标题&lt;/h1&gt;')
    expect(escapeHtml(`a "b" 'c' & d`)).toBe(
      'a &quot;b&quot; &#39;c&#39; &amp; d',
    )
  })
})

describe('external viewer helpers', () => {
  const fileUrl = 'https://files.example.com/文档/报告 final.docx'

  it('picks the right third-party viewer by extension', () => {
    expect(externalViewerFor('合同.docx')).toBe('office')
    expect(externalViewerFor('预算.xlsx')).toBe('office')
    expect(externalViewerFor('flow.drawio')).toBe('drawio')
    expect(externalViewerFor('海报.psd')).toBe('photopea')
    expect(externalViewerFor('readme.txt')).toBeNull()
  })

  it('builds Office, draw.io and Photopea URLs from the file URL', () => {
    const office = officeViewerUrl(fileUrl)
    expect(office.startsWith('https://view.officeapps.live.com/')).toBe(true)
    expect(office).toContain(encodeURIComponent(fileUrl))

    const drawio = drawioViewerUrl(fileUrl)
    expect(drawio).toContain('viewer.diagrams.net')
    expect(drawio).toContain(encodeURIComponent(fileUrl))

    const photopea = photopeaUrl(fileUrl)
    const prefix = 'https://www.photopea.com/#'
    expect(photopea.startsWith(prefix)).toBe(true)
    const config = JSON.parse(decodeURIComponent(photopea.slice(prefix.length))) as {
      files: string[]
    }
    expect(config.files).toEqual([fileUrl])
  })
})

describe('TextViewer', () => {
  function mountViewer(entry: FileEntry) {
    return mount(TextViewer, {
      props: { entry },
      global: { plugins: [] },
      attachTo: document.body,
    })
  }

  it('shows HTML as escaped source text instead of rendering it', async () => {
    const source = "<script>alert('x')</script><h1>Hi</h1>"
    const fetchMock = vi.fn(async () => textResponse(source))
    vi.stubGlobal('fetch', fetchMock)

    const entry = fileEntry({
      name: 'page.html',
      path: '/page.html',
      contentType: 'text/html',
      size: source.length,
    })
    const wrapper = mountViewer(entry)
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith(
      '/page.html',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    // 源码以转义文本显示：页面上不存在真正的 <h1> 元素。
    expect(wrapper.find('h1').exists()).toBe(false)
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.text()).toContain('<h1>Hi</h1>')
    expect(wrapper.html()).not.toContain('<h1>Hi</h1>')
  })

  it('refuses to fetch files larger than the 2 MiB text guard', async () => {
    const fetchMock = vi.fn(async () => textResponse('x'))
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mountViewer(fileEntry({ size: 3 * 1024 * 1024 }))
    await flushPromises()

    expect(fetchMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('文件过大')
  })
})

describe('PreviewDialog', () => {
  it('dispatches text files to TextViewer and navigates across siblings', async () => {
    const fetchMock = vi.fn(async () => textResponse('hello'))
    vi.stubGlobal('fetch', fetchMock)

    const entry = fileEntry({
      name: 'a.txt',
      path: '/a.txt',
      contentType: 'text/plain',
      size: 5,
    })
    const sibling = fileEntry({
      name: 'b.png',
      path: '/b.png',
      contentType: 'image/png',
      size: 10,
    })

    const wrapper = mount(PreviewDialog, {
      props: { modelValue: true, entry, items: [entry, sibling] },
      global: {
        plugins: [],
        stubs: { teleport: true },
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.findComponent(TextViewer).exists()).toBe(true)
    expect(wrapper.text()).toContain('a.txt')

    await wrapper.find('[aria-label="下一个文件"]').trigger('click')

    const navigated = wrapper.emitted('navigate')
    expect(navigated).toBeTruthy()
    expect((navigated?.[0]?.[0] as FileEntry).path).toBe('/b.png')
  })

  it('includes active-content siblings but excludes unknown types', async () => {
    const fetchMock = vi.fn(async () => textResponse('hello'))
    vi.stubGlobal('fetch', fetchMock)

    const entry = fileEntry({ name: 'a.txt', path: '/a.txt' })
    const html = fileEntry({
      name: 'page.html',
      path: '/page.html',
      contentType: 'text/html',
      canPreview: false,
    })
    const zip = fileEntry({
      name: 'a.zip',
      path: '/a.zip',
      contentType: 'application/zip',
      canPreview: false,
    })

    const wrapper = mount(PreviewDialog, {
      props: { modelValue: true, entry, items: [entry, html, zip] },
      global: {
        plugins: [],
        stubs: { teleport: true },
      },
      attachTo: document.body,
    })
    await flushPromises()

    // text + html 参与导航；zip 被排除。
    expect(wrapper.text()).toContain('1 / 2')

    await wrapper.find('[aria-label="下一个文件"]').trigger('click')
    const navigated = wrapper.emitted('navigate')
    expect((navigated?.[0]?.[0] as FileEntry).path).toBe('/page.html')
  })

  it('never sends the natural URL for private external previews', async () => {
    const entry = fileEntry({
      name: 'secret.docx',
      path: '/secret.docx',
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      canPreview: false,
      isPublic: false,
      inheritedPublic: false,
    })

    const wrapper = mount(PreviewDialog, {
      props: {
        modelValue: true,
        entry,
        items: [entry],
        externalViewer: true,
        externalLoading: true,
      },
      global: {
        plugins: [],
        stubs: { teleport: true },
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.text()).toContain('正在生成临时预览链接')
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('/secret.docx')
    // token 直链不显示“在新标签打开”。
    expect(
      wrapper.find('[aria-label="在新标签打开第三方预览"]').exists(),
    ).toBe(false)

    const tokenUrl = 'https://cdn.example.com/secret.docx?token=abc'
    await wrapper.setProps({
      externalLoading: false,
      externalUrl: tokenUrl,
    })
    await flushPromises()

    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    expect(String(iframe.attributes('src'))).toContain(
      encodeURIComponent(tokenUrl),
    )
    expect(
      wrapper.find('[aria-label="在新标签打开第三方预览"]').exists(),
    ).toBe(false)

    await wrapper.setProps({ externalUrl: undefined, externalError: '生成失败' })
    await flushPromises()

    expect(wrapper.text()).toContain('临时预览链接生成失败')
    expect(wrapper.find('iframe').exists()).toBe(false)
  })
})

describe('TextEditorDialog', () => {
  interface MountEditorOptions {
    putResponse?: () => Response
    getResponse?: () => Response
  }

  async function mountEditor(options: MountEditorOptions = {}) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/content') && method === 'GET') {
        return (
          options.getResponse?.() ??
          jsonResponse({
            content: '第一行\n第二行',
            updatedAt: 123,
            etag: 'etag-1',
          })
        )
      }
      if (url === '/api/content' && method === 'PUT') {
        return (
          options.putResponse?.() ??
          jsonResponse({
            entry: fileEntry({ updatedAt: 456 }),
          })
        )
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: '未找到' } }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(TextEditorDialog, {
      props: { modelValue: true, entry: fileEntry() },
      global: {
        plugins: [],
        stubs: { teleport: true },
      },
      attachTo: document.body,
    })
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await flushPromises()

    return { wrapper, fetchMock }
  }

  function query(testId: string): HTMLElement | null {
    return document.body.querySelector(`[data-testid="${testId}"]`)
  }

  async function typeIntoEditor(value: string): Promise<void> {
    const textarea = query('editor') as HTMLTextAreaElement | null
    expect(textarea).toBeTruthy()
    textarea!.value = value
    textarea!.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
  }

  it('loads content and saves with PUT /api/content', async () => {
    const { wrapper, fetchMock } = await mountEditor()

    const textarea = query('editor') as HTMLTextAreaElement | null
    expect(textarea?.value).toBe('第一行\n第二行')
    expect(document.body.textContent).toContain('1')

    await typeIntoEditor('第一行\n第二行（已修改）')
    query('save')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    const putCall = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === '/api/content' && init?.method === 'PUT',
    )
    expect(putCall).toBeTruthy()
    expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({
      path: '/notes.txt',
      content: '第一行\n第二行（已修改）',
      baseUpdatedAt: 123,
    })

    expect(wrapper.emitted('saved')).toBeTruthy()
  })

  it('shows the conflict message with overwrite and reload choices on 409', async () => {
    const { fetchMock } = await mountEditor({
      putResponse: () =>
        jsonResponse(
          { error: { code: 'EDIT_CONFLICT', message: '文件已被修改，请刷新后重试' } },
          409,
        ),
    })

    await typeIntoEditor('新的内容')
    query('save')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    const putCount = fetchMock.mock.calls.filter(
      ([input, init]) => String(input) === '/api/content' && init?.method === 'PUT',
    ).length
    expect(putCount).toBe(1)

    expect(document.body.textContent).toContain('文件已被修改')
    expect(query('overwrite')).toBeTruthy()
    expect(query('reload')).toBeTruthy()
  })

  it('overwrite keeps the local edits and uses a fresh baseUpdatedAt', async () => {
    let getCount = 0
    let putCount = 0
    const { fetchMock } = await mountEditor({
      getResponse: () => {
        getCount += 1
        return getCount === 1
          ? jsonResponse({
              content: '服务端旧内容',
              updatedAt: 123,
              etag: 'e1',
            })
          : jsonResponse({
              content: '服务端新内容',
              updatedAt: 999,
              etag: 'e2',
            })
      },
      putResponse: () => {
        putCount += 1
        return putCount === 1
          ? jsonResponse(
              {
                error: {
                  code: 'EDIT_CONFLICT',
                  message: '文件已被修改，请刷新后重试',
                },
              },
              409,
            )
          : jsonResponse({ entry: fileEntry({ updatedAt: 1000 }) })
      },
    })

    await typeIntoEditor('我的修改')
    query('save')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(query('overwrite')).toBeTruthy()

    query('overwrite')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    const putCalls = fetchMock.mock.calls.filter(
      ([input, init]) => String(input) === '/api/content' && init?.method === 'PUT',
    )
    expect(putCalls).toHaveLength(2)
    expect(JSON.parse(String(putCalls[1]?.[1]?.body))).toEqual({
      path: '/notes.txt',
      content: '我的修改',
      baseUpdatedAt: 999,
    })
  })

  it('emits error for non-409 save failures', async () => {
    const { wrapper } = await mountEditor({
      putResponse: () =>
        jsonResponse(
          { error: { code: 'SERVER_ERROR', message: '服务器繁忙，请稍后重试' } },
          500,
        ),
    })

    await typeIntoEditor('新的内容')
    query('save')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    const errors = wrapper.emitted('error')
    expect(errors).toBeTruthy()
    expect(String(errors?.[0]?.[0])).toContain('服务器繁忙')
  })
})

describe('renderFooter', () => {
  it('keeps simple layout HTML such as a centred paragraph', async () => {
    const { renderFooter } = await import('../../src/client/lib/preview')

    const html = renderFooter('<p align="center">✨ 云窝窝 · Made with ❤️ & ☕ ✨</p>')

    expect(html).toContain('align="center"')
    expect(html).toContain('云窝窝')
    expect(html).toContain('❤️')
  })

  it('strips scripts, event handlers and javascript: links', async () => {
    const { renderFooter } = await import('../../src/client/lib/preview')

    const html = renderFooter(
      '<p onclick="alert(1)">hi</p><script>alert(2)</script><a href="javascript:alert(3)">x</a>',
    )

    expect(html).not.toContain('onclick')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('javascript:')
  })

  it('returns an empty string for blank input', async () => {
    const { renderFooter } = await import('../../src/client/lib/preview')
    expect(renderFooter('   ')).toBe('')
  })
})
