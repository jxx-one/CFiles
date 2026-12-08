<script setup lang="ts">
import { ref, watch } from 'vue'
import type { BreadcrumbItem } from '../../shared/types'
import { encodeEntryPath } from '../lib/path'
import { renderMarkdown } from '../lib/preview'
import Icon from './ui/Icon.vue'

/** README 最大展示体积：超过后只提示，不把大文件塞进页面。 */
const README_MAX_BYTES = 1024 * 1024

const props = defineProps<{
  readme: BreadcrumbItem | null
}>()

const expanded = ref(true)
const loading = ref(false)
const error = ref('')
const html = ref('')

let requestId = 0

async function load(): Promise<void> {
  const current = ++requestId
  const readme = props.readme
  html.value = ''
  error.value = ''

  if (readme === null) {
    loading.value = false
    return
  }

  loading.value = true
  try {
    const response = await fetch(encodeEntryPath(readme.path), {
      credentials: 'same-origin',
    })
    if (!response.ok) {
      throw new Error(`加载 README 失败（HTTP ${response.status}）`)
    }
    const buffer = await response.arrayBuffer()
    if (current !== requestId) {
      return
    }
    if (buffer.byteLength > README_MAX_BYTES) {
      throw new Error('README 文件超过 1MB，无法在页面中显示')
    }
    html.value = renderMarkdown(new TextDecoder().decode(buffer), {
      basePath: readme.path,
    })
  } catch (caught) {
    if (current !== requestId) {
      return
    }
    error.value =
      caught instanceof Error ? caught.message : 'README 加载失败，请稍后重试'
  } finally {
    if (current === requestId) {
      loading.value = false
    }
  }
}

watch(() => props.readme?.path, load, { immediate: true })
</script>

<template>
  <section
    v-if="props.readme !== null"
    class="readme-panel"
    data-testid="readme-panel"
  >
    <header class="readme-head">
      <Icon icon="mdi-book-open-variant" :size="17" class="readme-icon" />
      <span class="readme-name">{{ props.readme.name }}</span>
      <button
        type="button"
        class="icon-btn"
        :aria-label="expanded ? '收起 README' : '展开 README'"
        :title="expanded ? '收起' : '展开'"
        data-testid="readme-toggle"
        @click="expanded = !expanded"
      >
        <Icon :icon="expanded ? 'mdi-chevron-up' : 'mdi-chevron-down'" :size="16" />
      </button>
    </header>

    <div v-if="expanded" class="readme-body">
      <div v-if="loading" class="readme-loading">
        <span class="loading-bar" />
      </div>

      <div v-else-if="error" class="readme-error" data-testid="readme-error">
        <Icon icon="mdi-alert-circle-outline" :size="16" />
        <span>{{ error }}</span>
      </div>

      <!-- renderMarkdown 已用 DOMPurify/保守清洗器移除脚本和事件属性。 -->
      <div
        v-else
        class="readme-content"
        data-testid="readme-content"
        v-html="html"
      />
    </div>
  </section>
</template>

<style scoped>
.readme-panel {
  margin-bottom: 16px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

.readme-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 8px 8px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
}

.readme-icon {
  color: var(--primary);
}

.readme-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.readme-body {
  padding: 12px 16px 16px;
}

.readme-loading {
  height: 2px;
  overflow: hidden;
  border-radius: 2px;
  background: var(--bg-hover);
}

.loading-bar {
  display: block;
  width: 30%;
  height: 100%;
  background: var(--primary);
  animation: slide 1.1s ease-in-out infinite;
}

@keyframes slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(400%);
  }
}

.readme-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.readme-content {
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2);
  overflow-wrap: anywhere;
}

.readme-content :deep(h1),
.readme-content :deep(h2),
.readme-content :deep(h3) {
  margin: 16px 0 8px;
  color: var(--text-1);
}

.readme-content :deep(h1) {
  font-size: 18px;
}

.readme-content :deep(h2) {
  font-size: 16px;
}

.readme-content :deep(h3) {
  font-size: 14px;
}

.readme-content :deep(p),
.readme-content :deep(ul),
.readme-content :deep(ol) {
  margin: 8px 0;
}

.readme-content :deep(a) {
  color: var(--primary);
}

.readme-content :deep(img) {
  max-width: 100%;
  height: auto;
}

.readme-content :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-subtle);
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--code-text);
}

.readme-content :deep(pre) {
  overflow: auto;
  padding: 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.readme-content :deep(pre code) {
  padding: 0;
  background: none;
}

.readme-content :deep(table) {
  border-collapse: collapse;
  width: 100%;
}

.readme-content :deep(th),
.readme-content :deep(td) {
  padding: 6px 10px;
  border: 1px solid var(--border);
  text-align: left;
}

.readme-content :deep(th) {
  background: var(--bg-subtle);
  color: var(--text-2);
  font-weight: 500;
}

.readme-content :deep(blockquote) {
  margin: 8px 0;
  padding-left: 12px;
  border-left: 3px solid var(--border-strong);
  color: var(--text-3);
}
</style>
