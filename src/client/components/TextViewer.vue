<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import 'katex/dist/katex.min.css'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'
import {
  escapeHtml,
  highlightSource,
  isMarkupSource,
  languageForName,
  previewKind,
  renderMarkdown,
  TEXT_PREVIEW_MAX_BYTES,
} from '../lib/preview'

const props = defineProps<{
  entry: FileEntry
}>()

const loading = ref(false)
const tooLarge = ref(false)
const error = ref('')
const content = ref('')

const kind = computed(() => previewKind(props.entry.name, props.entry.contentType))
const isMarkdown = computed(() => kind.value === 'markdown')
const markupSource = computed(() => isMarkupSource(props.entry.name))
const language = computed(() => languageForName(props.entry.name))

const lineCount = computed(() => {
  if (content.value === '') {
    return 1
  }
  return content.value.split('\n').length
})

const highlighted = computed(() =>
  markupSource.value
    ? escapeHtml(content.value)
    : highlightSource(content.value, language.value),
)

const renderedMarkdown = computed(() =>
  renderMarkdown(content.value, { basePath: props.entry.path }),
)

let requestId = 0

/** 拉取自然路径上的文本内容；HTML/XML 只作为源码显示。 */
async function load(): Promise<void> {
  const current = ++requestId
  content.value = ''
  error.value = ''

  if (props.entry.size > TEXT_PREVIEW_MAX_BYTES) {
    tooLarge.value = true
    loading.value = false
    return
  }

  tooLarge.value = false
  loading.value = true
  try {
    const response = await fetch(entryPath(props.entry), {
      credentials: 'same-origin',
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    const text = await response.text()
    if (current !== requestId) {
      return
    }
    if (text.length > TEXT_PREVIEW_MAX_BYTES) {
      tooLarge.value = true
      return
    }
    content.value = text
  } catch {
    if (current === requestId) {
      error.value = '文本加载失败，请稍后重试或直接下载文件。'
    }
  } finally {
    if (current === requestId) {
      loading.value = false
    }
  }
}

watch(() => props.entry.path, load, { immediate: true })

onBeforeUnmount(() => {
  requestId += 1
})
</script>

<template>
  <div class="text-viewer" data-testid="text-viewer">
    <v-progress-linear v-if="loading" indeterminate color="primary" />

    <v-alert
      v-else-if="tooLarge"
      type="warning"
      variant="tonal"
      data-testid="text-too-large"
    >
      文件过大（超过 2 MiB），无法在线预览，请直接下载。
    </v-alert>

    <v-alert v-else-if="error" type="error" variant="tonal">
      {{ error }}
    </v-alert>

    <div v-else class="text-viewer-content">
      <div class="text-viewer-meta text-caption text-medium-emphasis">
        {{ lineCount }} 行
      </div>

      <!-- Markdown：已用 DOMPurify 清洗，可安全 v-html。 -->
      <div
        v-if="isMarkdown"
        class="markdown-body"
        data-testid="markdown-body"
        v-html="renderedMarkdown"
      />

      <!-- HTML/XML：只显示转义后的源码，绝不渲染。 -->
      <pre
        v-else-if="markupSource"
        class="source-code source-only"
        data-testid="html-source"
      ><code>{{ content }}</code></pre>

      <!-- 其它文本/代码：Prism 高亮（输出已转义）。 -->
      <pre v-else class="source-code"><code v-html="highlighted" /></pre>
    </div>
  </div>
</template>

<style scoped>
.text-viewer {
  height: 100%;
  min-height: 200px;
  display: flex;
  flex-direction: column;
}

.text-viewer-content {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.text-viewer-meta {
  padding: 4px 2px 8px;
}

.source-code {
  margin: 0;
  padding: 16px;
  border-radius: 8px;
  background: rgba(var(--v-theme-on-surface), 0.05);
  font-family: 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace;
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  tab-size: 2;
}

.source-only {
  color: rgb(var(--v-theme-on-surface));
}

.markdown-body {
  padding: 8px 4px 24px;
  line-height: 1.75;
  word-break: break-word;
}

.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3) {
  margin: 1.2em 0 0.6em;
}

.markdown-body :deep(pre) {
  overflow: auto;
  padding: 12px;
  border-radius: 8px;
  background: rgba(var(--v-theme-on-surface), 0.05);
}

.markdown-body :deep(code) {
  font-family: 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace;
}

.markdown-body :deep(img) {
  max-width: 100%;
}

.markdown-body :deep(table) {
  border-collapse: collapse;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  padding: 4px 10px;
}

/* Prism 语法配色（浅色/深色通用）。 */
.source-code :deep(.token.comment),
.source-code :deep(.token.prolog),
.source-code :deep(.token.doctype),
.source-code :deep(.token.cdata) {
  color: #6a737d;
}

.source-code :deep(.token.punctuation) {
  color: inherit;
}

.source-code :deep(.token.property),
.source-code :deep(.token.tag),
.source-code :deep(.token.constant),
.source-code :deep(.token.symbol),
.source-code :deep(.token.deleted) {
  color: #d73a49;
}

.source-code :deep(.token.boolean),
.source-code :deep(.token.number) {
  color: #005cc5;
}

.source-code :deep(.token.selector),
.source-code :deep(.token.attr-name),
.source-code :deep(.token.string),
.source-code :deep(.token.char),
.source-code :deep(.token.builtin),
.source-code :deep(.token.inserted) {
  color: #22863a;
}

.source-code :deep(.token.operator),
.source-code :deep(.token.entity),
.source-code :deep(.token.url),
.source-code :deep(.token.variable) {
  color: #e36209;
}

.source-code :deep(.token.atrule),
.source-code :deep(.token.attr-value),
.source-code :deep(.token.function),
.source-code :deep(.token.class-name) {
  color: #6f42c1;
}

.source-code :deep(.token.keyword) {
  color: #d73a49;
  font-weight: 600;
}
</style>
