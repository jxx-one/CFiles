<script setup lang="ts">
import type { FileEntry } from '../../shared/types'
import type { FileSort, SortOrder } from '../composables/useFiles'
import { formatBytes, formatDate } from '../lib/format'
import { isPreviewable } from '../lib/preview'
import FileActions from './FileActions.vue'
import FileIcon from './FileIcon.vue'
import Icon from './ui/Icon.vue'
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
  <div class="file-list" data-testid="file-list">
    <div class="file-list-header" role="row">
      <div
        v-for="column in [
          { key: 'name', label: '名称' },
          { key: 'updatedAt', label: '修改日期' },
          { key: 'size', label: '大小' },
        ]"
        :key="column.key"
        class="file-list-header-cell"
        role="columnheader"
        :data-column="column.key"
        :aria-sort="ariaSort(column.key as FileSort)"
      >
        <button
          type="button"
          class="sort-button"
          @click="emit('sort-change', column.key as FileSort)"
        >
          {{ column.label }}
          <Icon
            :icon="sortIcon(column.key as FileSort)"
            :size="14"
            :class="props.sort === column.key ? 'sort-icon-active' : 'sort-icon'"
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
        <FileIcon :entry="entry" :size="22" />
        <div class="file-name-text">
          <div class="file-name-line">
            <span class="file-name-label">{{ entry.name }}</span>
            <PublicBadge :entry="entry" />
          </div>
          <div class="file-mobile-meta num">
            <template v-if="entry.kind === 'file'">
              {{ formatBytes(entry.size) }} ·
            </template>
            {{ formatDate(entry.updatedAt) }}
          </div>
        </div>
      </div>

      <div class="file-date num">{{ formatDate(entry.updatedAt) }}</div>

      <div class="file-size num">
        {{ entry.kind === 'folder' ? '—' : formatBytes(entry.size) }}
      </div>

      <div class="file-actions" @click.stop>
        <button
          v-if="entry.kind === 'file' && canPreview(entry)"
          type="button"
          class="quick-action"
          data-testid="quick-preview"
          :aria-label="`预览 ${entry.name}`"
          :title="`预览 ${entry.name}`"
          @click="emit('preview', entry)"
        >
          <Icon icon="mdi-eye-outline" :size="17" />
        </button>
        <button
          v-if="entry.kind === 'file'"
          type="button"
          class="quick-action"
          data-testid="quick-download"
          :aria-label="`下载 ${entry.name}`"
          :title="`下载 ${entry.name}`"
          @click="emit('download', entry)"
        >
          <Icon icon="mdi-download" :size="17" />
        </button>
        <button
          v-if="entry.kind === 'folder'"
          type="button"
          class="quick-action"
          data-testid="quick-zip"
          :aria-label="`打包下载 ${entry.name}`"
          :title="`打包下载 ${entry.name}`"
          @click="emit('zip', entry)"
        >
          <Icon icon="mdi-folder-zip-outline" :size="17" />
        </button>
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
  overflow: hidden;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
}

.file-list-header,
.file-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 170px 100px 110px;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
}

.file-list-header {
  height: 40px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
  font-size: 13px;
  color: var(--text-2);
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
  padding: 2px 4px;
  margin-left: -4px;
  border: 0;
  border-radius: 4px;
  background: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.sort-button:hover {
  color: var(--primary);
}

.sort-button:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.sort-icon {
  opacity: 0.45;
}

.sort-icon-active {
  opacity: 1;
  color: var(--primary);
}

.file-row {
  min-height: 48px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.file-row:last-child {
  border-bottom: none;
}

.file-row:hover {
  background: var(--bg-hover);
}

.file-name {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 4px 0;
  border-radius: 6px;
}

.file-name:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

.file-name-text {
  min-width: 0;
  flex: 1;
}

.file-name-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.file-name-label {
  font-size: 14px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.file-date,
.file-size {
  font-size: 13px;
  color: var(--text-3);
  white-space: nowrap;
}

.file-size {
  text-align: right;
}

.file-mobile-meta {
  display: none;
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-3);
}

.file-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 2px;
}

.quick-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.quick-action:hover {
  background: var(--bg-subtle);
  color: var(--primary);
}

.quick-action:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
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
  .quick-action {
    display: none;
  }
}
</style>
