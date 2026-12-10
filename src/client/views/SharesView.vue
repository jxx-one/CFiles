<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ShareItem } from '../../shared/types'
import { ApiError } from '../api/client'
import { fetchShares, revokeShare } from '../api/shares'
import { formatDate } from '../lib/format'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/ui/Icon.vue'

/**
 * 分享记录页：把 `shares` 表里生成的链接集中列出来，可以复制公开链接、
 * 撤销仍然有效的分享。token 分享的签名链接不落库，所以只提供撤销。
 */

type StatusFilter = 'all' | 'active' | 'inactive'

const shares = ref<ShareItem[]>([])
const loading = ref(true)
const error = ref('')
const statusFilter = ref<StatusFilter>('all')
const message = ref('')
let messageTimer = 0

const pendingRevoke = ref<ShareItem | null>(null)
const revoking = ref(false)

const statusOptions: { label: string; value: StatusFilter }[] = [
  { label: '全部状态', value: 'all' },
  { label: '有效', value: 'active' },
  { label: '已失效', value: 'inactive' },
]

function messageOf(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback
}

function flash(text: string): void {
  message.value = text
  window.clearTimeout(messageTimer)
  messageTimer = window.setTimeout(() => {
    message.value = ''
  }, 2400)
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    shares.value = await fetchShares(100)
  } catch (caught) {
    error.value = messageOf(caught, '加载分享记录失败')
  } finally {
    loading.value = false
  }
}

onMounted(load)

/** 有效：未撤销且未过期；其余（含已过期、已撤销）都算失效。 */
function isActive(share: ShareItem): boolean {
  if (share.revoked) {
    return false
  }
  if (share.expiresAt !== null && share.expiresAt <= Date.now()) {
    return false
  }
  return true
}

function statusOf(share: ShareItem): { label: string; tone: string } {
  if (share.revoked) {
    return { label: '已撤销', tone: 'tag--neutral' }
  }
  if (share.expiresAt !== null && share.expiresAt <= Date.now()) {
    return { label: '已过期', tone: 'tag--warning' }
  }
  return { label: '有效', tone: 'tag--success' }
}

const counts = computed(() => {
  const active = shares.value.filter((share) => isActive(share)).length
  return {
    total: shares.value.length,
    active,
    inactive: shares.value.length - active,
  }
})

const visibleShares = computed(() => {
  if (statusFilter.value === 'all') {
    return shares.value
  }
  return shares.value.filter((share) =>
    statusFilter.value === 'active' ? isActive(share) : !isActive(share),
  )
})

async function copyLink(share: ShareItem): Promise<void> {
  if (share.url === null) {
    flash('临时链接不可回显，如需再次分享请重新生成')
    return
  }
  try {
    await navigator.clipboard.writeText(share.url)
    flash('链接已复制')
  } catch {
    flash('复制失败，请手动复制')
  }
}

function askRevoke(share: ShareItem): void {
  if (!isActive(share)) {
    return
  }
  pendingRevoke.value = share
}

async function confirmRevoke(): Promise<void> {
  const target = pendingRevoke.value
  if (target === null || revoking.value) {
    return
  }
  revoking.value = true
  try {
    await revokeShare(target.id)
    pendingRevoke.value = null
    flash('已撤销，该链接立即失效')
    await load()
  } catch (caught) {
    flash(messageOf(caught, '撤销失败，请稍后重试'))
  } finally {
    revoking.value = false
  }
}
</script>

<template>
  <div class="shares-page">
    <header class="page-head">
      <div>
        <h1>分享记录</h1>
        <p>生成过的分享链接、有效期与状态；撤销后访客立即无法通过该链接打开。</p>
      </div>
      <el-button data-testid="shares-refresh" @click="load">
        <Icon icon="mdi-refresh" :size="15" class="btn-icon" />
        刷新
      </el-button>
    </header>

    <div class="summary-grid">
      <div class="summary-card">
        <span class="summary-label">分享总数</span>
        <strong class="summary-value num">{{ counts.total }}</strong>
      </div>
      <div class="summary-card">
        <span class="summary-label">当前有效</span>
        <strong class="summary-value num is-success">{{ counts.active }}</strong>
      </div>
      <div class="summary-card">
        <span class="summary-label">已失效</span>
        <strong class="summary-value num">{{ counts.inactive }}</strong>
      </div>
    </div>

    <section class="card">
      <div class="card-head">
        <h2>分享列表</h2>
        <span class="head-count num">{{ visibleShares.length }} 条</span>
        <div class="head-tools">
          <el-select v-model="statusFilter" size="small" class="status-select" aria-label="按状态筛选">
            <el-option
              v-for="option in statusOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </div>
      </div>

      <div v-if="message" class="toast" data-testid="share-toast">{{ message }}</div>

      <div v-if="error" class="error-bar">
        <Icon icon="mdi-alert-circle-outline" :size="16" />
        <span class="error-text">{{ error }}</span>
        <button type="button" class="link-btn" @click="load">重试</button>
      </div>

      <el-skeleton v-else-if="loading" :rows="6" animated />

      <EmptyState
        v-else-if="visibleShares.length === 0"
        :title="shares.length === 0 ? '还没有分享记录' : '没有符合条件的分享'"
        :description="
          shares.length === 0
            ? '在文件页对某个文件选择“分享”，生成的链接会记录在这里。'
            : '换个状态筛选再看看。'
        "
        icon="mdi-share-variant-outline"
      />

      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">名称</th>
              <th scope="col">类型</th>
              <th scope="col">状态</th>
              <th scope="col">创建时间</th>
              <th scope="col">过期时间</th>
              <th scope="col" class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="share in visibleShares" :key="share.id" data-testid="share-row">
              <td class="name-cell">
                <span class="share-name" :title="share.path">{{ share.name }}</span>
                <span class="share-path" :title="share.path">{{ share.path }}</span>
              </td>
              <td>
                <span class="tag tag--neutral">
                  {{ share.kind === 'token' ? '临时链接' : '公开链接' }}
                </span>
              </td>
              <td>
                <span class="tag" :class="statusOf(share).tone">
                  <span class="dot" />{{ statusOf(share).label }}
                </span>
              </td>
              <td class="num time-cell">{{ formatDate(share.createdAt) }}</td>
              <td class="num time-cell">
                {{ share.expiresAt === null ? '长期有效' : formatDate(share.expiresAt) }}
              </td>
              <td class="col-actions">
                <button
                  type="button"
                  class="link-btn"
                  :disabled="share.url === null"
                  :title="
                    share.url === null
                      ? '临时链接不回显，如需再次分享请重新生成'
                      : '复制公开链接'
                  "
                  data-testid="share-copy"
                  @click="copyLink(share)"
                >
                  复制
                </button>
                <button
                  type="button"
                  class="link-btn is-danger"
                  :disabled="!isActive(share)"
                  :title="isActive(share) ? '撤销这条分享' : '该分享已失效'"
                  data-testid="share-revoke"
                  @click="askRevoke(share)"
                >
                  撤销
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <ConfirmDialog
      :model-value="pendingRevoke !== null"
      title="撤销分享"
      :message="`撤销后「${pendingRevoke?.name ?? ''}」的分享链接会立即失效，已复制出去的链接也无法再打开。`"
      confirm-text="撤销"
      :loading="revoking"
      @update:model-value="pendingRevoke = null"
      @confirm="confirmRevoke"
    />
  </div>
</template>

<style scoped>
.shares-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 1180px;
  margin: 0 auto;
}

.btn-icon {
  margin-right: 4px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.summary-card {
  padding: 16px 20px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
}

.summary-label {
  display: block;
  font-size: 13px;
  color: var(--text-2);
}

.summary-value {
  display: block;
  margin-top: 6px;
  font-size: 24px;
  font-weight: 600;
  color: var(--text-1);
}

.summary-value.is-success {
  color: var(--success);
}

.head-count {
  font-size: 12px;
  color: var(--text-3);
}

.head-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-select {
  width: 120px;
}

.toast {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--success-weak);
  color: var(--success);
  font-size: 13px;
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
  height: 52px;
  padding: 6px 8px;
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

.name-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 220px;
}

.share-name {
  font-size: 13px;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-path {
  font-size: 12px;
  color: var(--text-3);
  font-family: var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}

.time-cell {
  font-size: 12px;
  color: var(--text-2);
}

.col-actions {
  width: 120px;
  text-align: right;
  white-space: nowrap;
}

.link-btn {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-1);
  font-size: 12px;
  cursor: pointer;
}

.link-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--primary);
}

.link-btn:disabled {
  color: var(--text-3);
  cursor: not-allowed;
  opacity: 0.5;
}

.link-btn.is-danger:hover:not(:disabled) {
  background: var(--danger-weak);
  color: var(--danger);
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

@media (max-width: 767px) {
  .summary-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .shares-page .page-head {
    flex-direction: column;
    align-items: flex-start;
  }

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
    display: grid;
    grid-template-columns: auto auto minmax(0, 1fr);
    grid-template-areas:
      'name name name'
      'type status status'
      'created created expires'
      'actions actions actions';
    align-items: center;
    gap: 4px 8px;
    padding: 12px 0;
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
    grid-area: name;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .data-table td:nth-child(2) {
    grid-area: type;
  }

  .data-table td:nth-child(3) {
    grid-area: status;
    text-align: left;
  }

  .data-table td:nth-child(4) {
    grid-area: created;
  }

  .data-table td:nth-child(5) {
    grid-area: expires;
    text-align: right;
  }

  .data-table td:nth-child(4)::before {
    content: '创建 ';
    color: var(--text-3);
  }

  .data-table td:nth-child(5)::before {
    content: '过期 ';
    color: var(--text-3);
  }

  .data-table td:nth-child(6) {
    grid-area: actions;
    width: auto;
    padding-top: 2px;
    text-align: left;
  }

  .share-path {
    max-width: 100%;
  }
}
</style>
