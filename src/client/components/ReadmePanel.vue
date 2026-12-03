<script setup lang="ts">
import { ref, watch } from 'vue'
import type { BreadcrumbItem } from '../../shared/types'
import { encodeEntryPath } from '../lib/path'
import { renderMarkdown } from '../lib/preview'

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
  <v-card
    v-if="props.readme !== null"
    variant="tonal"
    class="mb-4"
    data-testid="readme-panel"
  >
    <div class="d-flex align-center ga-2 px-4 pt-2">
      <v-icon icon="mdi-book-open-variant" size="20" color="primary" />
      <span class="text-body-2 font-weight-medium text-truncate">
        {{ props.readme.name }}
      </span>
      <v-spacer />
      <v-btn
        :icon="expanded ? 'mdi-chevron-up' : 'mdi-chevron-down'"
        variant="text"
        density="compact"
        size="small"
        :aria-label="expanded ? '收起 README' : '展开 README'"
        data-testid="readme-toggle"
        @click="expanded = !expanded"
      />
    </div>

    <v-card-text v-if="expanded" class="pt-2">
      <v-progress-linear v-if="loading" indeterminate color="primary" />

      <v-alert
        v-else-if="error"
        type="error"
        variant="tonal"
        density="compact"
        data-testid="readme-error"
      >
        {{ error }}
      </v-alert>

      <!-- renderMarkdown 已用 DOMPurify/保守清洗器移除脚本和事件属性。 -->
      <div
        v-else
        class="readme-content"
        data-testid="readme-content"
        v-html="html"
      />
    </v-card-text>
  </v-card>
</template>

<style scoped>
.readme-content {
  font-size: 0.875rem;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.readme-content :deep(img) {
  max-width: 100%;
  height: auto;
}

.readme-content :deep(pre) {
  overflow: auto;
  padding: 12px;
  border-radius: 8px;
  background: rgba(var(--v-border-color), 0.12);
}

.readme-content :deep(table) {
  border-collapse: collapse;
}

.readme-content :deep(th),
.readme-content :deep(td) {
  border: 1px solid rgba(var(--v-border-color), 0.6);
  padding: 4px 8px;
}
</style>
