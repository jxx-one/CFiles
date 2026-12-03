<script setup lang="ts">
import type { FileEntry } from '../../shared/types'
import { formatBytes, formatDate } from '../lib/format'
import FileIcon from './FileIcon.vue'

defineProps<{
  items: FileEntry[]
}>()

const emit = defineEmits<{
  open: [entry: FileEntry]
}>()
</script>

<template>
  <v-card variant="tonal" data-testid="recent-files">
    <v-card-title class="text-subtitle-1 font-weight-bold">最近更新</v-card-title>

    <v-card-text v-if="items.length === 0" class="text-medium-emphasis">
      暂无最近更新的文件
    </v-card-text>

    <v-list v-else lines="two" density="comfortable">
      <v-list-item
        v-for="entry in items"
        :key="entry.path"
        data-testid="recent-row"
        @click="emit('open', entry)"
      >
        <template #prepend>
          <FileIcon :entry="entry" size="22" class="me-3" />
        </template>
        <v-list-item-title class="text-truncate">
          {{ entry.name }}
        </v-list-item-title>
        <v-list-item-subtitle>
          {{ entry.kind === 'folder' ? '文件夹' : formatBytes(entry.size) }}
          ·
          {{ formatDate(entry.updatedAt) }}
        </v-list-item-subtitle>
      </v-list-item>
    </v-list>
  </v-card>
</template>
