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
    <el-progress
      v-if="loading"
      class="text-viewer-loading"
      :percentage="100"
      :indeterminate="true"
      :duration="3"
      :stroke-width="6"
      :show-text="false"
    />

    <div v-else-if="tooLarge" class="alert alert--warning" data-testid="text-too-large">
      文件过大（超过 2 MiB），无法在线预览，请直接下载。
    </div>

    <div v-else-if="error" class="alert alert--danger">
      {{ error }}
    </div>

    <div v-else class="text-viewer-content">
      <div class="text-viewer-meta num">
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

.text-viewer-loading {
  margin-bottom: 8px;
}

.text-viewer-content {
  flex: 1;
  min-height: 0;
  max-height: 70vh;
  overflow: auto;
}

.text-viewer-meta {
  padding: 4px 0 8px;
  font-size: 12px;
  color: var(--text-3);
}

.source-code {
  margin: 0;
  padding: 16px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  tab-size: 2;
}

.source-only {
  color: var(--text-1);
}

.markdown-body {
  padding: 8px 0 24px;
  font-size: 14px;
  line-height: 1.75;
  color: var(--text-1);
  word-break: break-word;
}

.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3) {
  margin: 1.2em 0 0.6em;
  color: var(--text-1);
}

.markdown-body :deep(p) {
  margin: 0.6em 0;
}

.markdown-body :deep(a) {
  color: var(--primary);
}

.markdown-body :deep(pre) {
  overflow: auto;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.markdown-body :deep(code) {
  font-family: var(--font-mono);
  font-size: 13px;
}

.markdown-body :deep(img) {
  max-width: 100%;
}

.markdown-body :deep(table) {
  border-collapse: collapse;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  border: 1px solid var(--border);
  padding: 4px 12px;
}

.markdown-body :deep(blockquote) {
  margin: 0.6em 0;
  padding-left: 12px;
  border-left: 2px solid var(--border-strong);
  color: var(--text-2);
}

/* Prism 语法配色：统一走代码 token。 */
.source-code :deep(.token.comment),
.source-code :deep(.token.prolog),
.source-code :deep(.token.doctype),
.source-code :deep(.token.cdata) {
  color: var(--text-3);
}

.source-code :deep(.token.punctuation) {
  color: inherit;
}

.source-code :deep(.token.property),
.source-code :deep(.token.tag),
.source-code :deep(.token.constant),
.source-code :deep(.token.symbol),
.source-code :deep(.token.deleted) {
  color: var(--danger);
}

.source-code :deep(.token.boolean),
.source-code :deep(.token.number) {
  color: var(--info);
}

.source-code :deep(.token.selector),
.source-code :deep(.token.attr-name),
.source-code :deep(.token.string),
.source-code :deep(.token.char),
.source-code :deep(.token.builtin),
.source-code :deep(.token.inserted) {
  color: var(--success);
}

.source-code :deep(.token.operator),
.source-code :deep(.token.entity),
.source-code :deep(.token.url),
.source-code :deep(.token.variable) {
  color: var(--warning);
}

.source-code :deep(.token.atrule),
.source-code :deep(.token.attr-value),
.source-code :deep(.token.function),
.source-code :deep(.token.class-name) {
  color: var(--primary);
}

.source-code :deep(.token.keyword) {
  color: var(--secondary);
  font-weight: 600;
}

.alert {
  padding: 12px 16px;
  border-radius: var(--radius-md);
  font-size: 13px;
  line-height: 1.6;
}

.alert--warning {
  background: var(--warning-weak);
  color: var(--warning);
}

.alert--danger {
  background: var(--danger-weak);
  color: var(--danger);
}
</style>
