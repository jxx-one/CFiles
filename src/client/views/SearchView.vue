<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FileEntry, SearchItem, SearchResponse } from '../../shared/types'
import { ApiError, api } from '../api/client'
import { useSettingsStore } from '../stores/settings'
import { formatBytes, formatDate } from '../lib/format'
import { encodeEntryPath, entryPath } from '../lib/path'
import { externalViewerFor, previewKind } from '../lib/preview'
import EmptyState from '../components/EmptyState.vue'
import FileIcon from '../components/FileIcon.vue'
import Icon from '../components/ui/Icon.vue'
import LoadingSkeleton from '../components/LoadingSkeleton.vue'
import PreviewDialog from '../components/PreviewDialog.vue'

const route = useRoute()
const router = useRouter()
const settingsStore = useSettingsStore()

/** 搜索词和页码都放在地址栏里，刷新/分享链接都能复现结果。 */
const q = computed(() =>
  typeof route.query.q === 'string' ? route.query.q : '',
)
const page = computed(() => {
  const raw = Number(route.query.page ?? '1')
  return Number.isInteger(raw) && raw > 0 ? raw : 1
})
const pageSize = computed(() => settingsStore.settings.pageSize)

const keyword = ref(q.value)
const items = ref<SearchItem[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
const snackbar = reactive({ show: false, text: '' })

let lastRequestId = 0

const pageCount = computed(() =>
  Math.max(1, Math.ceil(total.value / Math.max(1, pageSize.value))),
)

function describeError(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message || fallback : fallback
}

async function load(): Promise<void> {
  const term = q.value.trim()
  error.value = ''

  if (term === '') {
    items.value = []
    total.value = 0
    loading.value = false
    return
  }

  const requestId = ++lastRequestId
  loading.value = true
  try {
    const params = new URLSearchParams({
      q: term,
      page: String(page.value),
      pageSize: String(pageSize.value),
    })
    const response = await api.get<SearchResponse>(
      `/api/search?${params.toString()}`,
    )
    // 快速输入时只接受最后一次请求的结果。
    if (requestId !== lastRequestId) {
      return
    }
    items.value = response.items
    total.value = response.total
  } catch (caught) {
    if (requestId !== lastRequestId) {
      return
    }
    items.value = []
    total.value = 0
    error.value = describeError(caught, '搜索失败，请稍后重试')
    snackbar.text = error.value
    snackbar.show = true
  } finally {
    if (requestId === lastRequestId) {
      loading.value = false
    }
  }
}

watch(
  [q, page],
  () => {
    keyword.value = q.value
    void load()
  },
  { immediate: true },
)

function submitSearch(): void {
  const term = keyword.value.trim()
  void router.push({
    path: '/search',
    query: term === '' ? {} : { q: term },
  })
}

function goToPage(value: number): void {
  void router.push({
    path: '/search',
    query: { ...route.query, page: String(value) },
  })
}

/* -------------------------------------------------------------------------- */
/* 结果操作                                                                    */
/* -------------------------------------------------------------------------- */

function download(entry: FileEntry): void {
  if (entry.kind !== 'file') {
    return
  }
  const anchor = document.createElement('a')
  anchor.href = `${entryPath(entry)}?download=1`
  anchor.download = entry.name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

function isPreviewable(entry: FileEntry): boolean {
  if (entry.kind !== 'file') {
    return false
  }
  if (entry.canPreview) {
    return true
  }
  return (
    settingsStore.settings.externalViewer &&
    externalViewerFor(entry.name) !== null
  )
}

function openItem(entry: SearchItem): void {
  if (entry.kind === 'folder') {
    void router.push(`/files${encodeEntryPath(entry.path)}`)
    return
  }
  if (settingsStore.settings.preferPreview && isPreviewable(entry)) {
    openPreview(entry)
    return
  }
  download(entry)
}

/* -------------------------------------------------------------------------- */
/* 预览                                                                        */
/* -------------------------------------------------------------------------- */

const previewOpen = ref(false)
const previewEntry = ref<FileEntry | null>(null)
const externalPreviewUrl = ref('')

const previewItems = computed(() =>
  items.value.filter(
    (entry) =>
      entry.kind === 'file' &&
      previewKind(entry.name, entry.contentType) !== 'unknown',
  ),
)

async function refreshExternalPreviewUrl(entry: FileEntry): Promise<void> {
  externalPreviewUrl.value = ''
  if (!settingsStore.settings.externalViewer) {
    return
  }
  if (externalViewerFor(entry.name) === null) {
    return
  }
  if (entry.isPublic || entry.inheritedPublic) {
    return
  }

  try {
    const response = await api.post<{ url: string }>('/api/token', {
      path: entry.path,
    })
    if (previewEntry.value?.path === entry.path) {
      externalPreviewUrl.value = response.url
    }
  } catch (caught) {
    snackbar.text = describeError(caught, '生成临时预览链接失败')
    snackbar.show = true
  }
}

function openPreview(entry: FileEntry): void {
  if (entry.kind !== 'file') {
    return
  }
  previewEntry.value = entry
  previewOpen.value = true
  void refreshExternalPreviewUrl(entry)
}

function handlePreviewNavigate(entry: FileEntry): void {
  previewEntry.value = entry
  void refreshExternalPreviewUrl(entry)
}
</script>

<template>
  <div class="search-page">
    <header class="page-head">
      <div>
        <h1>搜索</h1>
        <p>按名称查找文件或文件夹，结果会显示所在路径。</p>
      </div>
    </header>

    <form class="search-form" @submit.prevent="submitSearch">
      <el-input
        v-model="keyword"
        data-testid="search-input"
        placeholder="搜索文件或文件夹"
        clearable
        size="large"
        class="search-input"
        @keydown.enter.prevent="submitSearch"
        @clear="submitSearch"
      >
        <template #prefix>
          <Icon icon="mdi-magnify" :size="17" />
        </template>
      </el-input>
      <el-button type="primary" size="large" native-type="submit">搜索</el-button>
    </form>

    <div v-if="loading" class="loading-line" role="status" aria-label="搜索中">
      <span class="loading-bar" />
    </div>

    <div v-if="error" class="error-bar" data-testid="search-error">
      <Icon icon="mdi-alert-circle-outline" :size="18" />
      <span class="error-text">{{ error }}</span>
      <el-button size="small" @click="load">重试</el-button>
    </div>

    <EmptyState
      v-else-if="q.trim() === ''"
      title="搜索网盘"
      description="输入关键词后按回车或点击搜索。"
      icon="mdi-magnify"
    />

    <LoadingSkeleton v-else-if="loading && items.length === 0" :rows="5" />

    <EmptyState
      v-else-if="items.length === 0"
      title="没有找到匹配的文件"
      :description="`没有名称包含“${q}”的文件或文件夹。`"
      icon="mdi-file-search-outline"
    />

    <template v-else>
      <div class="result-count num">找到 {{ total }} 项</div>

      <div class="result-card">
        <div
          v-for="item in items"
          :key="item.path"
          class="search-row"
          data-testid="search-row"
          :data-name="item.name"
        >
          <div
            class="search-name"
            role="button"
            tabindex="0"
            @click="openItem(item)"
            @keydown.enter.prevent="openItem(item)"
            @keydown.space.prevent="openItem(item)"
          >
            <FileIcon :entry="item" :size="22" />
            <div class="search-name-text">
              <div class="search-title">{{ item.name }}</div>
              <div class="search-path" data-testid="search-path">
                {{ item.displayPath }}
              </div>
            </div>
          </div>

          <div class="search-size num">
            {{ item.kind === 'folder' ? '—' : formatBytes(item.size) }}
          </div>

          <div class="search-date num">{{ formatDate(item.updatedAt) }}</div>

          <div class="search-actions">
            <el-button
              v-if="isPreviewable(item)"
              size="small"
              text
              data-testid="search-preview"
              @click.stop="openPreview(item)"
            >
              预览
            </el-button>
            <el-button
              v-if="item.kind === 'file'"
              size="small"
              text
              data-testid="search-download"
              @click.stop="download(item)"
            >
              下载
            </el-button>
          </div>
        </div>
      </div>

      <div v-if="total > pageSize" class="pager">
        <el-pagination
          background
          layout="prev, pager, next"
          :current-page="page"
          :page-size="pageSize"
          :total="total"
          aria-label="搜索结果分页"
          @current-change="goToPage"
        />
      </div>
    </template>

    <PreviewDialog
      v-if="previewEntry !== null"
      v-model="previewOpen"
      :entry="previewEntry"
      :items="previewItems"
      :external-viewer="settingsStore.settings.externalViewer"
      :external-url="externalPreviewUrl || undefined"
      @navigate="handlePreviewNavigate"
    />

    <el-alert
      v-if="snackbar.show"
      class="page-toast"
      type="error"
      :title="snackbar.text"
      show-icon
      @close="snackbar.show = false"
    />
  </div>
</template>

<style scoped>
.search-page {
  max-width: 1120px;
  margin: 0 auto;
}

.search-form {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}

.search-input {
  flex: 1;
  min-width: 0;
}

.loading-line {
  height: 2px;
  margin-bottom: 12px;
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

.result-count {
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-3);
}

.result-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

.search-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 100px 150px auto;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--border);
}

.search-row:last-child {
  border-bottom: none;
}

.search-row:hover {
  background: var(--bg-hover);
}

.search-name {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 4px;
  border-radius: 6px;
  cursor: pointer;
}

.search-name:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.search-name-text {
  min-width: 0;
  flex: 1;
}

.search-title {
  font-size: 14px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.search-path {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-3);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.search-size,
.search-date {
  font-size: 13px;
  color: var(--text-3);
  white-space: nowrap;
}

.search-actions {
  display: flex;
  justify-content: flex-end;
  gap: 4px;
}

.pager {
  display: flex;
  justify-content: center;
  margin-top: 16px;
}

.error-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: var(--radius-md);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.error-text {
  flex: 1;
}

.page-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2100;
  width: min(360px, calc(100vw - 48px));
  box-shadow: var(--shadow-2);
}

@media (max-width: 959px) {
  .search-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .search-size,
  .search-date {
    display: none;
  }
}
</style>
