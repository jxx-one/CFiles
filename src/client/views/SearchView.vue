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
  <v-container class="py-6">
    <div class="mb-4">
      <h1 class="text-h5 font-weight-bold">搜索</h1>
      <p class="text-body-2 text-medium-emphasis mt-1">
        按名称查找文件或文件夹，结果会显示所在路径。
      </p>
    </div>

    <v-form class="d-flex flex-wrap ga-2 mb-4" @submit.prevent="submitSearch">
      <v-text-field
        v-model="keyword"
        label="搜索文件或文件夹"
        prepend-inner-icon="mdi-magnify"
        density="compact"
        variant="outlined"
        hide-details
        clearable
        class="flex-grow-1"
        data-testid="search-input"
        @click:clear="submitSearch"
      />
      <v-btn type="submit" color="primary" height="40">搜索</v-btn>
    </v-form>

    <v-progress-linear
      v-if="loading"
      indeterminate
      color="primary"
      class="mb-3"
    />

    <v-alert
      v-if="error"
      type="error"
      variant="tonal"
      class="mb-3"
      data-testid="search-error"
    >
      <div class="d-flex flex-wrap align-center ga-3">
        <span class="flex-grow-1">{{ error }}</span>
        <v-btn variant="flat" color="error" size="small" @click="load">
          重试
        </v-btn>
      </div>
    </v-alert>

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
      <div class="text-caption text-medium-emphasis mb-2">
        找到 {{ total }} 项
      </div>

      <v-card variant="tonal">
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
            <FileIcon :entry="item" size="22" />
            <div class="search-name-text">
              <div class="text-body-2 text-truncate">{{ item.name }}</div>
              <div
                class="text-caption text-medium-emphasis text-truncate"
                data-testid="search-path"
              >
                {{ item.displayPath }}
              </div>
            </div>
          </div>

          <div class="text-caption text-medium-emphasis search-size">
            {{ item.kind === 'folder' ? '—' : formatBytes(item.size) }}
          </div>

          <div class="text-caption text-medium-emphasis search-date">
            {{ formatDate(item.updatedAt) }}
          </div>

          <div class="d-flex justify-end ga-1">
            <v-btn
              v-if="isPreviewable(item)"
              size="small"
              variant="text"
              data-testid="search-preview"
              @click.stop="openPreview(item)"
            >
              预览
            </v-btn>
            <v-btn
              v-if="item.kind === 'file'"
              size="small"
              variant="text"
              data-testid="search-download"
              @click.stop="download(item)"
            >
              下载
            </v-btn>
          </div>
        </div>
      </v-card>

      <div v-if="total > pageSize" class="d-flex justify-center mt-4">
        <v-pagination
          :model-value="page"
          :length="pageCount"
          :total-visible="7"
          aria-label="搜索结果分页"
          @update:model-value="goToPage"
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

    <v-snackbar v-model="snackbar.show" color="error" :timeout="3000">
      {{ snackbar.text }}
      <template #actions>
        <v-btn variant="text" @click="snackbar.show = false">关闭</v-btn>
      </template>
    </v-snackbar>
  </v-container>
</template>

<style scoped>
.search-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 100px 150px auto;
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
  border-bottom: 1px solid rgba(var(--v-border-color), 0.45);
}

.search-row:last-child {
  border-bottom: none;
}

.search-row:hover {
  background-color: rgba(var(--v-theme-on-surface), 0.04);
}

.search-name {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  cursor: pointer;
  border-radius: 8px;
  padding: 4px;
}

.search-name:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}

.search-name-text {
  min-width: 0;
  flex: 1;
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
