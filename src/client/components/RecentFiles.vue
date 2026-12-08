<script setup lang="ts">
import { computed } from 'vue'
import type { FileEntry } from '../../shared/types'
import { formatBytes, formatDate } from '../lib/format'
import FileIcon from './FileIcon.vue'

const props = defineProps<{
  items: FileEntry[]
}>()

const emit = defineEmits<{
  open: [entry: FileEntry]
}>()

const hasItems = computed(() => props.items.length > 0)
</script>

<template>
  <section class="card" data-testid="recent-files">
    <div class="card-head">
      <h2>最近更新</h2>
      <span class="head-count num">{{ props.items.length }} 项</span>
    </div>

    <p v-if="!hasItems" class="empty-text">暂无最近更新的文件</p>

    <ul v-else class="recent-list">
      <li
        v-for="entry in props.items"
        :key="entry.path"
        class="recent-row"
        data-testid="recent-row"
        tabindex="0"
        @click="emit('open', entry)"
        @keydown.enter.prevent="emit('open', entry)"
      >
        <FileIcon :entry="entry" :size="20" />
        <div class="recent-main">
          <span class="recent-name">{{ entry.name }}</span>
          <span class="recent-meta num">
            {{ entry.kind === 'folder' ? '文件夹' : formatBytes(entry.size) }}
            <span class="meta-sep">·</span>
            {{ formatDate(entry.updatedAt) }}
          </span>
        </div>
        <span class="recent-go">打开</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.head-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-3);
}

.empty-text {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-3);
}

.recent-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.recent-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 8px 8px;
  margin: 0 -8px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.recent-row:hover {
  background: var(--bg-hover);
}

.recent-row:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}

.recent-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.recent-name {
  font-size: 14px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.recent-meta {
  font-size: 12px;
  color: var(--text-3);
}

.meta-sep {
  margin: 0 2px;
}

.recent-go {
  font-size: 12px;
  color: var(--text-3);
  opacity: 0;
  transition: opacity 0.15s ease;
}

.recent-row:hover .recent-go {
  opacity: 1;
  color: var(--primary);
}
</style>
