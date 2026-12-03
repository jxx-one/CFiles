<script setup lang="ts">
import { computed } from 'vue'
import type { StatsResponse } from '../../shared/types'
import { formatBytes } from '../lib/format'

const props = defineProps<{
  byType: StatsResponse['byType']
}>()

const BUCKETS = [
  { key: 'images', label: '图片', color: 'success' },
  { key: 'videos', label: '视频', color: 'primary' },
  { key: 'audio', label: '音频', color: 'warning' },
  { key: 'documents', label: '文档', color: 'info' },
  { key: 'other', label: '其他', color: 'secondary' },
] as const

const rows = computed(() => {
  const total = BUCKETS.reduce(
    (sum, bucket) => sum + Math.max(0, props.byType[bucket.key]),
    0,
  )
  return BUCKETS.map((bucket) => {
    const size = Math.max(0, props.byType[bucket.key])
    return {
      ...bucket,
      size,
      percent: total === 0 ? 0 : (size / total) * 100,
    }
  })
})

const total = computed(() =>
  rows.value.reduce((sum, row) => sum + row.size, 0),
)
</script>

<template>
  <v-card variant="tonal" data-testid="storage-breakdown">
    <v-card-title class="text-subtitle-1 font-weight-bold">类型占用</v-card-title>
    <v-card-subtitle>合计 {{ formatBytes(total) }}</v-card-subtitle>

    <v-card-text>
      <div v-for="row in rows" :key="row.key" class="mb-4">
        <div class="d-flex align-center mb-1">
          <span class="text-body-2">{{ row.label }}</span>
          <v-spacer />
          <span class="text-caption text-medium-emphasis">
            {{ formatBytes(row.size) }}
          </span>
        </div>
        <v-progress-linear
          :model-value="row.percent"
          :color="row.color"
          height="8"
          rounded
          bg-color="surface-variant"
        />
      </div>
    </v-card-text>
  </v-card>
</template>
