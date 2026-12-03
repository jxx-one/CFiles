<script setup lang="ts">
import type { FileEntry } from '../../shared/types'
import type { FileSort, SortOrder } from '../composables/useFiles'
import { formatBytes, formatDate } from '../lib/format'
import { isPreviewable } from '../lib/preview'
import FileActions from './FileActions.vue'
import FileIcon from './FileIcon.vue'
import PublicBadge from './PublicBadge.vue'

const props = defineProps<{
  items: FileEntry[]
  isAdmin: boolean
  /** 站点设置里的第三方在线预览开关，传给每行操作菜单。 */
  externalViewer?: boolean
  /** 当前排序字段（与 useFiles 的服务端排序保持一致）。 */
  sort: FileSort
  /** 当前排序方向。 */
  order: SortOrder
}>()

const emit = defineEmits<{
  open: [entry: FileEntry]
  /** 显式“预览”操作，不受 preferPreview 影响。 */
  preview: [entry: FileEntry]
  download: [entry: FileEntry]
  /** 文件夹打包下载。 */
  zip: [entry: FileEntry]
  'copy-link': [entry: FileEntry]
  rename: [entry: FileEntry]
  move: [entry: FileEntry]
  'toggle-public': [entry: FileEntry]
  share: [entry: FileEntry]
  delete: [entry: FileEntry]
  'edit-text': [entry: FileEntry]
  /** 点击表头请求切换排序；由页面决定翻转方向并重置页码。 */
  'sort-change': [column: FileSort]
}>()

function open(entry: FileEntry): void {
  emit('open', entry)
}

/** 当前排序列显示方向箭头，其余可排序列显示弱化的双向箭头。 */
function sortIcon(column: FileSort): string {
  if (props.sort !== column) {
    return 'mdi-unfold-more-horizontal'
  }
  return props.order === 'asc' ? 'mdi-arrow-up' : 'mdi-arrow-down'
}

function ariaSort(column: FileSort): 'ascending' | 'descending' | 'none' {
  if (props.sort !== column) {
    return 'none'
  }
  return props.order === 'asc' ? 'ascending' : 'descending'
}

/** 快捷“预览”图标的可见性与 FileActions 菜单完全一致。 */
function canPreview(entry: FileEntry): boolean {
  return isPreviewable(entry, props.externalViewer ?? false)
}
</script>

<template>
  <div class="file-list cfiles-glass-filelist" data-testid="file-list">
    <div class="file-list-header" role="row">
      <div
        class="file-list-header-cell"
        role="columnheader"
        data-column="name"
        :aria-sort="ariaSort('name')"
      >
        <button
          type="button"
          class="sort-button"
          @click="emit('sort-change', 'name')"
        >
          名称
          <v-icon
            :icon="sortIcon('name')"
            size="14"
            :class="props.sort === 'name' ? 'sort-icon-active' : 'sort-icon'"
            aria-hidden="true"
          />
        </button>
      </div>

      <div
        class="file-list-header-cell"
        role="columnheader"
        data-column="updatedAt"
        :aria-sort="ariaSort('updatedAt')"
      >
        <button
          type="button"
          class="sort-button"
          @click="emit('sort-change', 'updatedAt')"
        >
          修改日期
          <v-icon
            :icon="sortIcon('updatedAt')"
            size="14"
            :class="props.sort === 'updatedAt' ? 'sort-icon-active' : 'sort-icon'"
            aria-hidden="true"
          />
        </button>
      </div>

      <div
        class="file-list-header-cell"
        role="columnheader"
        data-column="size"
        :aria-sort="ariaSort('size')"
      >
        <button
          type="button"
          class="sort-button"
          @click="emit('sort-change', 'size')"
        >
          大小
          <v-icon
            :icon="sortIcon('size')"
            size="14"
            :class="props.sort === 'size' ? 'sort-icon-active' : 'sort-icon'"
            aria-hidden="true"
          />
        </button>
      </div>

      <div
        class="file-list-header-cell file-list-header-actions"
        role="columnheader"
        data-column="actions"
      >
        操作
      </div>
    </div>

    <div
      v-for="entry in props.items"
      :key="entry.path"
      class="file-row"
      data-testid="file-row"
      :data-name="entry.name"
      :data-kind="entry.kind"
      @click="open(entry)"
    >
      <div
        class="file-name"
        role="button"
        tabindex="0"
        @keydown.enter.prevent="open(entry)"
        @keydown.space.prevent="open(entry)"
      >
        <FileIcon :entry="entry" size="22" />
        <div class="file-name-text">
          <div class="d-flex align-center ga-2">
            <span class="text-body-2 text-truncate">{{ entry.name }}</span>
            <PublicBadge :entry="entry" />
          </div>
          <div class="file-mobile-meta text-caption text-medium-emphasis">
            <template v-if="entry.kind === 'file'">
              {{ formatBytes(entry.size) }} ·
            </template>
            {{ formatDate(entry.updatedAt) }}
          </div>
        </div>
      </div>

      <div class="file-date text-caption text-medium-emphasis">
        {{ formatDate(entry.updatedAt) }}
      </div>

      <div class="file-size text-caption text-medium-emphasis">
        {{ entry.kind === 'folder' ? '—' : formatBytes(entry.size) }}
      </div>

      <div class="file-actions" @click.stop>
        <v-btn
          v-if="entry.kind === 'file' && canPreview(entry)"
          icon="mdi-eye-outline"
          variant="text"
          density="compact"
          class="file-quick-action"
          data-testid="quick-preview"
          :aria-label="`预览 ${entry.name}`"
          :title="`预览 ${entry.name}`"
          @click="emit('preview', entry)"
        />
        <v-btn
          v-if="entry.kind === 'file'"
          icon="mdi-download"
          variant="text"
          density="compact"
          class="file-quick-action"
          data-testid="quick-download"
          :aria-label="`下载 ${entry.name}`"
          :title="`下载 ${entry.name}`"
          @click="emit('download', entry)"
        />
        <v-btn
          v-if="entry.kind === 'folder'"
          icon="mdi-folder-zip-outline"
          variant="text"
          density="compact"
          class="file-quick-action"
          data-testid="quick-zip"
          :aria-label="`打包下载 ${entry.name}`"
          :title="`打包下载 ${entry.name}`"
          @click="emit('zip', entry)"
        />
        <FileActions
          :entry="entry"
          :is-admin="props.isAdmin"
          :external-viewer="props.externalViewer ?? false"
          @preview="emit('preview', entry)"
          @download="emit('download', entry)"
          @zip="emit('zip', entry)"
          @copy-link="emit('copy-link', entry)"
          @rename="emit('rename', entry)"
          @move="emit('move', entry)"
          @toggle-public="emit('toggle-public', entry)"
          @share="emit('share', entry)"
          @delete="emit('delete', entry)"
          @edit-text="emit('edit-text', entry)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.file-list {
  border-radius: 12px;
  overflow: hidden;
}

.file-list-header,
.file-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 170px 100px 110px;
  align-items: center;
  gap: 12px;
  padding: 6px 16px;
}

.file-list-header {
  border-bottom: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}

.file-list-header-cell {
  display: flex;
  align-items: center;
  min-width: 0;
}

.file-list-header-actions {
  justify-content: flex-end;
}

.sort-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  color: inherit;
  cursor: pointer;
  border-radius: 4px;
}

.sort-button:hover {
  color: rgb(var(--v-theme-primary));
}

.sort-button:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}

.sort-icon {
  opacity: 0.45;
}

.sort-icon-active {
  opacity: 1;
}

.file-row {
  border-bottom: 1px solid rgba(var(--v-border-color), 0.45);
  cursor: pointer;
}

.file-row:last-child {
  border-bottom: none;
}

.file-row:hover {
  background-color: rgba(var(--v-theme-on-surface), 0.04);
}

.file-name {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  cursor: pointer;
  border-radius: 8px;
  padding: 6px 4px;
}

.file-name:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}

.file-name-text {
  min-width: 0;
  flex: 1;
}

.file-mobile-meta {
  display: none;
}

.file-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 2px;
}

/* 移动端单列：隐藏表头和独立的大小/日期列，把元信息放到名称下方。 */
@media (max-width: 959px) {
  .file-list-header {
    display: none;
  }

  .file-row {
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 8px 12px;
  }

  .file-size,
  .file-date {
    display: none;
  }

  .file-mobile-meta {
    display: block;
  }

  /* 窄屏操作列只保留 ⋮ 菜单，避免图标挤占文件名。 */
  .file-quick-action {
    display: none;
  }
}
</style>
