<script setup lang="ts">
import type { LoginRecordItem } from '../../shared/types'
import { formatDate } from '../lib/format'
import Icon from './ui/Icon.vue'

withDefaults(
  defineProps<{
    items: LoginRecordItem[]
    loading?: boolean
    error?: string
  }>(),
  { loading: false, error: '' },
)

const emit = defineEmits<{
  retry: []
}>()
</script>

<template>
  <section class="card login-card" data-testid="login-records">
    <div class="card-head">
      <h2>最近登录记录</h2>
      <span class="head-note">
        {{ items.length > 0 ? `最近 ${items.length} 次` : '暂无记录' }}
      </span>
      <button
        type="button"
        class="link-btn"
        aria-label="刷新登录记录"
        @click="emit('retry')"
      >
        <Icon icon="mdi-refresh" :size="14" />
        刷新
      </button>
    </div>

    <div v-if="error" class="error-bar">
      <Icon icon="mdi-alert-circle-outline" :size="16" />
      <span class="error-text">{{ error }}</span>
      <button type="button" class="link-btn" @click="emit('retry')">重试</button>
    </div>

    <el-skeleton v-else-if="loading" :rows="4" animated />

    <div v-else-if="items.length === 0" class="empty-block">
      <Icon icon="mdi-account-clock-outline" :size="28" />
      <span>还没有登录记录</span>
      <small>管理员登录后，时间、IP 与设备会记录在这里。</small>
    </div>

    <div v-else class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th scope="col">时间</th>
            <th scope="col">登录 IP</th>
            <th scope="col">设备</th>
            <th scope="col" class="col-status">状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in items" :key="item.id" data-testid="login-row">
            <td class="num">{{ formatDate(item.at) }}</td>
            <td class="num ip-cell" :title="`${item.ip || '--'} · ${item.device}`">
              {{ item.ip || '--' }}
              <!-- 窄屏把设备并到 IP 后面，避免四列挤成一团 -->
              <span class="device-inline">{{ item.device }}</span>
            </td>
            <td class="device-cell" :title="item.device">{{ item.device }}</td>
            <td class="col-status">
              <span
                class="tag"
                :class="item.success ? 'tag--success' : 'tag--danger'"
              >
                <span class="dot" />
                {{ item.success ? '成功' : '失败' }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.head-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.link-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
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

.table-wrap {
  margin: 0 -8px;
  overflow-x: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.data-table th {
  padding: 0 8px 8px;
  text-align: left;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-3);
  white-space: nowrap;
  border-bottom: 1px solid var(--border);
}

.data-table td {
  height: 48px;
  padding: 0 8px;
  color: var(--text-1);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

.data-table tbody tr:last-child td {
  border-bottom: 0;
}

.data-table tbody tr:hover td {
  background: var(--bg-hover);
}

.ip-cell {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-2);
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 设备文字默认只出现在独立的设备列里，窄屏才并进 IP 单元格。 */
.device-inline {
  display: none;
}

.device-cell {
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-2);
}

.col-status {
  width: 76px;
  text-align: right;
}

.empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 32px 0;
  color: var(--text-3);
  font-size: 13px;
  text-align: center;
}

.empty-block small {
  font-size: 12px;
  color: var(--text-3);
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

/* 窄屏没有横排四列的宽度：表头隐藏，每行改成两行
   （第一行 时间 + 状态，第二行 IP · 设备），避免横向滚动。 */
@media (max-width: 767px) {
  .table-wrap {
    margin: 0;
  }

  .data-table thead {
    display: none;
  }

  .data-table,
  .data-table tbody {
    display: block;
  }

  .data-table tr {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
  }

  .data-table tbody tr:last-child {
    border-bottom: 0;
  }

  .data-table td {
    display: block;
    height: auto;
    padding: 0;
    border: 0;
    white-space: normal;
  }

  .data-table td:nth-child(1) {
    order: 1;
    flex: 1 1 auto;
    font-weight: 500;
  }

  .data-table td:nth-child(4) {
    order: 2;
    flex: 0 0 auto;
    width: auto;
  }

  .data-table td:nth-child(2) {
    order: 3;
    flex: 1 1 100%;
    max-width: 100%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 12px;
    color: var(--text-3);
  }

  /* 设备并进 IP 单元格后，独立的设备列不再需要 */
  .data-table td:nth-child(3) {
    display: none;
  }

  .device-inline {
    display: inline;
    color: var(--text-2);
  }

  .device-inline::before {
    content: ' · ';
    color: var(--text-3);
  }
}
</style>
