<script setup lang="ts">
import { computed } from 'vue'
import type { StatsResponse } from '../../shared/types'
import { formatBytes } from '../lib/format'

const props = defineProps<{
  byType: StatsResponse['byType']
}>()

const BUCKETS = [
  { key: 'documents', label: '文档', color: 'var(--info)' },
  { key: 'images', label: '图片', color: 'var(--success)' },
  { key: 'videos', label: '视频', color: 'var(--primary)' },
  { key: 'audio', label: '音频', color: 'var(--warning)' },
  { key: 'other', label: '其他', color: 'var(--text-3)' },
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
  <section class="card" data-testid="storage-breakdown">
    <div class="card-head">
      <h2>类型占用</h2>
      <span class="head-total num">{{ formatBytes(total) }}</span>
    </div>

    <div v-if="total === 0" class="empty-text">还没有可统计的文件</div>

    <div v-else class="breakdown">
      <div v-for="row in rows" :key="row.key" class="bucket">
        <div class="bucket-head">
          <span class="bucket-label">{{ row.label }}</span>
          <span class="bucket-size num">{{ formatBytes(row.size) }}</span>
          <span class="bucket-percent num">{{ row.percent.toFixed(0) }}%</span>
        </div>
        <div class="bar">
          <span
            class="bar-fill"
            :style="{ width: `${row.percent}%`, background: row.color }"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.head-total {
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

.breakdown {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.bucket-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
}

.bucket-label {
  font-size: 13px;
  color: var(--text-2);
}

.bucket-size {
  font-size: 12px;
  color: var(--text-3);
}

.bucket-percent {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-2);
}

.bar {
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  overflow: hidden;
}

.bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  transition: width 0.3s ease;
}
</style>
