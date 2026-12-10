<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { DownloadRange, DownloadStatsResponse } from '../../shared/types'
import { ApiError } from '../api/client'
import { fetchDownloadStats } from '../api/dashboard'
import { formatBytes, formatDate } from '../lib/format'
import DownloadRankChart from './DownloadRankChart.vue'
import Icon from './ui/Icon.vue'

const RANGE_OPTIONS: { value: DownloadRange; label: string }[] = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
  { value: 'custom', label: '自定义时间' },
]

const range = ref<DownloadRange>('7d')
const customFrom = ref('')
const customTo = ref('')
const customHint = ref('')

const data = ref<DownloadStatsResponse | null>(null)
const loading = ref(true)
const error = ref('')

/** 把 `YYYY-MM-DD` 换成当天 00:00 / 23:59 的本地时间戳。 */
function dayStart(value: string): number | null {
  const parts = value.split('-').map((part) => Number(part))
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) {
    return null
  }
  const [year, month, day] = parts as [number, number, number]
  return new Date(year, month - 1, day, 0, 0, 0, 0).getTime()
}

function dayEnd(value: string): number | null {
  const start = dayStart(value)
  return start === null ? null : start + 86_400_000 - 1
}

/** 当前范围实际生效的起止时间（自定义时取输入框里的日期）。 */
const activeWindow = computed<{ from?: number; to?: number }>(() => {
  if (range.value !== 'custom') {
    return {}
  }
  const from = customFrom.value !== '' ? dayStart(customFrom.value) : null
  const to = customTo.value !== '' ? dayEnd(customTo.value) : null
  return {
    from: from ?? undefined,
    to: to ?? undefined,
  }
})

async function load(): Promise<void> {
  // 自定义范围至少要有一个日期，否则等用户填完再请求，避免打一轮空查询。
  if (range.value === 'custom' && activeWindow.value.from === undefined && activeWindow.value.to === undefined) {
    loading.value = false
    return
  }

  loading.value = true
  error.value = ''
  try {
    data.value = await fetchDownloadStats({ range: range.value, ...activeWindow.value })
  } catch (caught) {
    error.value =
      caught instanceof ApiError ? caught.message : '加载下载统计失败'
  } finally {
    loading.value = false
  }
}

function applyCustom(): void {
  if (customFrom.value === '' || customTo.value === '') {
    customHint.value = '请选择开始和结束日期'
    return
  }
  const from = dayStart(customFrom.value)
  const to = dayEnd(customTo.value)
  if (from === null || to === null) {
    customHint.value = '日期格式不正确'
    return
  }
  if (from > to) {
    customHint.value = '开始日期不能晚于结束日期'
    return
  }
  customHint.value = ''
  void load()
}

watch(range, () => {
  customHint.value = ''
  if (range.value === 'custom') {
    // 切到自定义时先给一个默认区间：最近 7 天，减少一次手填。
    const now = new Date()
    customTo.value = toDateInput(now)
    customFrom.value = toDateInput(new Date(now.getTime() - 6 * 86_400_000))
    return
  }
  void load()
})

function toDateInput(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

const rangeLabel = computed(() => {
  const current = data.value
  if (current === null) {
    return ''
  }
  if (current.range === 'all') {
    return `统计区间：截至 ${formatDate(current.to)}`
  }
  return `统计区间：${formatDate(current.from)} 至 ${formatDate(current.to)}`
})

onMounted(load)

// 供总览页刷新按钮调用，避免把区间状态提到父组件。
defineExpose({ reload: load })
</script>

<template>
  <section class="card download-card" data-testid="download-stats">
    <div class="card-head">
      <h2>下载统计</h2>
      <div class="head-tools">
        <el-select
          v-model="range"
          size="small"
          class="range-select"
          aria-label="下载统计范围"
          data-testid="range-select"
        >
          <el-option
            v-for="option in RANGE_OPTIONS"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </el-select>
      </div>
    </div>

    <div v-if="range === 'custom'" class="custom-range">
      <label class="date-field">
        <span>开始</span>
        <input
          v-model="customFrom"
          type="date"
          class="date-input"
          aria-label="开始日期"
        />
      </label>
      <label class="date-field">
        <span>结束</span>
        <input
          v-model="customTo"
          type="date"
          class="date-input"
          aria-label="结束日期"
        />
      </label>
      <el-button size="small" type="primary" @click="applyCustom">应用</el-button>
      <span v-if="customHint" class="custom-hint">{{ customHint }}</span>
    </div>

    <div v-if="error" class="error-bar">
      <Icon icon="mdi-alert-circle-outline" :size="16" />
      <span class="error-text">{{ error }}</span>
      <button type="button" class="link-btn" @click="load">重试</button>
    </div>

    <template v-else-if="loading">
      <el-skeleton :rows="6" animated />
    </template>

    <template v-else-if="data">
      <div class="summary-row">
        <div class="summary-item">
          <span class="summary-label">下载次数</span>
          <strong class="summary-value num">{{ data.totalCount }}</strong>
        </div>
        <div class="summary-item">
          <span class="summary-label">下载流量</span>
          <strong class="summary-value num">{{ formatBytes(data.totalSize) }}</strong>
        </div>
        <div class="summary-item">
          <span class="summary-label">涉及文件</span>
          <strong class="summary-value num">{{ data.uniqueFiles }}</strong>
        </div>
        <span class="range-note num">{{ rangeLabel }}</span>
      </div>

      <div class="source-row" data-testid="source-row">
        <span class="source-item">
          <span class="source-label">网页端</span>
          <span class="source-value num">{{ data.bySource.web }}</span>
        </span>
        <span class="source-item">
          <span class="source-label">WebDAV</span>
          <span class="source-value num">{{ data.bySource.webdav }}</span>
        </span>
        <span class="source-item">
          <span class="source-label">token 直链</span>
          <span class="source-value num">{{ data.bySource.token }}</span>
        </span>
      </div>

      <div v-if="data.top.length === 0" class="empty-block">
        <Icon icon="mdi-chart-bar" :size="30" />
        <span>所选范围内还没有下载记录</span>
        <small>换个范围，或等文件被下载后这里会出现 Top 10 排行。</small>
      </div>

      <div v-else class="download-body">
        <div class="chart-col">
          <DownloadRankChart :items="data.top" />
        </div>

        <ol class="rank-list" data-testid="rank-list">
          <li
            v-for="(item, index) in data.top"
            :key="item.path"
            class="rank-row"
            data-testid="rank-row"
          >
            <span class="rank-index num">{{ index + 1 }}</span>
            <span class="rank-name" :title="item.path">{{ item.name }}</span>
            <span class="rank-count num">{{ item.count }} 次</span>
            <span class="rank-size num">{{ formatBytes(item.size) }}</span>
          </li>
        </ol>
      </div>

      <p class="foot-note">
        只统计以附件形式下载的请求（网页端下载、WebDAV 取文件、token 直链），在线预览不计入；流量按实际传输字节累加，断点续传的多个分片会合并成一次下载。
      </p>
    </template>
  </section>
</template>

<style scoped>
.download-card {
  /* 与左侧登录记录同处一行：撑满行高，底部的说明贴在卡片底边。 */
  display: flex;
  flex-direction: column;
  height: 100%;
}

.head-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.range-select {
  width: 128px;
}

.custom-range {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.date-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
}

.date-input {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-1);
  font-family: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.date-input:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.custom-hint {
  font-size: 12px;
  color: var(--danger);
}

.summary-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 24px;
  margin: 0 0 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}

.summary-item .summary-label {
  display: block;
  font-size: 12px;
  color: var(--text-3);
}

.summary-item .summary-value {
  display: block;
  margin-top: 2px;
  font-size: 20px;
  font-weight: 600;
  color: var(--text-1);
}

.range-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-3);
}

/* 渠道分布：三个小标签，不抢主数字的注意力。 */
.source-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 10px 0 0;
}

.source-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-2);
}

.source-value {
  color: var(--text-1);
  font-weight: 500;
}

.download-body {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: 16px;
  align-items: start;
  margin-top: 12px;
}

.chart-col {
  min-width: 0;
}

.rank-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.rank-row {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  height: 32px;
  font-size: 12px;
  color: var(--text-2);
  border-bottom: 1px dashed var(--border);
}

.rank-row:last-child {
  border-bottom: 0;
}

.rank-index {
  color: var(--text-3);
  text-align: right;
}

.rank-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--text-1);
}

.rank-count {
  color: var(--text-1);
}

.rank-size {
  min-width: 56px;
  text-align: right;
  color: var(--text-3);
}

.empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 36px 0 28px;
  color: var(--text-3);
  font-size: 13px;
  text-align: center;
}

.empty-block small {
  font-size: 12px;
  color: var(--text-3);
}

.foot-note {
  margin-top: auto;
  padding-top: 12px;
  font-size: 12px;
  color: var(--text-3);
}

.link-btn {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}

.link-btn:hover {
  background: var(--bg-hover);
  color: var(--primary);
}

.error-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.error-text {
  flex: 1;
}

@media (max-width: 1199px) {
  .download-body {
    grid-template-columns: minmax(0, 1fr);
  }

  .range-note {
    margin-left: 0;
    width: 100%;
  }
}
</style>
