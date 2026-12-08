<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FileEntry } from '../../shared/types'
import { ApiError, api } from '../api/client'
import { useAuthStore } from '../stores/auth'
import { formatDate } from '../lib/format'
import { encodeEntryPath } from '../lib/path'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/ui/Icon.vue'

const router = useRouter()
const auth = useAuthStore()

const items = ref<FileEntry[]>([])
const loading = ref(true)
const loadFailed = ref(false)
const pending = ref<FileEntry | null>(null)
const busy = ref(false)
const snackbar = reactive({
  show: false,
  text: '',
  color: 'success' as 'success' | 'error',
})

function notify(text: string, color: 'success' | 'error'): void {
  snackbar.text = text
  snackbar.color = color
  snackbar.show = true
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback
}

async function load(): Promise<void> {
  loading.value = true
  loadFailed.value = false
  try {
    const response = await api.get<{ items: FileEntry[] }>('/api/public-roots')
    items.value = response.items
  } catch (error) {
    loadFailed.value = true
    notify(errorMessage(error, '加载公开目录失败'), 'error')
  } finally {
    loading.value = false
  }
}

onMounted(load)

function open(entry: FileEntry): void {
  void router.push(`/files${encodeEntryPath(entry.path)}`)
}

function askUnpublish(entry: FileEntry): void {
  pending.value = entry
}

async function confirmUnpublish(): Promise<void> {
  const entry = pending.value
  if (entry === null || busy.value) {
    return
  }

  busy.value = true
  try {
    await api.patch('/api/file', { path: entry.path, isPublic: false })
    pending.value = null
    notify(`已取消「${entry.name}」的公开状态`, 'success')
    await load()
  } catch (error) {
    notify(errorMessage(error, '取消公开失败'), 'error')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="public-page">
    <header class="page-head">
      <div>
        <h1>公开目录</h1>
        <p v-if="auth.isAdmin">这些文件夹对访客开放，可以随时取消公开。</p>
        <p v-else>这些文件夹对所有访客开放，点击即可浏览。</p>
      </div>
    </header>

    <div v-if="loading" class="table-card">
      <el-skeleton :rows="5" animated />
    </div>

    <div v-else-if="loadFailed" class="error-bar">
      <Icon icon="mdi-alert-circle-outline" :size="18" />
      <span class="error-text">公开目录加载失败</span>
      <el-button size="small" @click="load">重试</el-button>
    </div>

    <EmptyState
      v-else-if="items.length === 0"
      title="还没有公开目录"
      description="在文件页把文件夹设为公开后，这里会列出它们。"
      icon="mdi-earth-off"
    />

    <div v-else class="table-card">
      <table class="data-table" data-testid="public-table">
        <thead>
          <tr>
            <th class="col-name">名称</th>
            <th class="col-path">路径</th>
            <th class="col-date">更新时间</th>
            <th class="col-actions">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in items" :key="entry.path" data-testid="public-row">
            <td class="col-name">
              <span class="name-cell">
                <Icon icon="mdi-folder-outline" :size="18" class="name-icon" />
                {{ entry.name }}
              </span>
            </td>
            <td class="col-path"><span class="path-text">{{ entry.path }}</span></td>
            <td class="col-date num">{{ formatDate(entry.updatedAt) }}</td>
            <td class="col-actions">
              <el-button size="small" text @click="open(entry)">打开</el-button>
              <el-button
                v-if="auth.isAdmin"
                size="small"
                text
                type="danger"
                data-testid="unpublish"
                @click="askUnpublish(entry)"
              >
                取消公开
              </el-button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div
      v-if="auth.isAdmin && pending"
      class="confirm-bar"
      data-testid="unpublish-confirm"
    >
      <Icon icon="mdi-alert-outline" :size="18" class="confirm-icon" />
      <span class="confirm-text">
        确定要取消「{{ pending.name }}」的公开状态吗？取消后访客将无法再访问该目录。
      </span>
      <el-button size="small" :disabled="busy" @click="pending = null">取消</el-button>
      <el-button
        size="small"
        type="danger"
        data-testid="confirm-unpublish"
        :loading="busy"
        @click="confirmUnpublish"
      >
        确认取消公开
      </el-button>
    </div>

    <el-alert
      v-if="snackbar.show"
      class="page-toast"
      :type="snackbar.color === 'error' ? 'error' : 'success'"
      :title="snackbar.text"
      show-icon
      @close="snackbar.show = false"
    />
  </div>
</template>

<style scoped>
.public-page {
  max-width: 1120px;
  margin: 0 auto;
}

.table-card {
  padding: 8px 20px 4px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.data-table th {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text-2);
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
}

.data-table td {
  height: 48px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  color: var(--text-1);
}

.data-table tr:last-child td {
  border-bottom: none;
}

.data-table tbody tr:hover {
  background: var(--bg-hover);
}

.col-actions {
  text-align: right;
  white-space: nowrap;
}

.name-cell {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.name-icon {
  color: var(--primary);
}

.path-text {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-2);
}

.col-date {
  color: var(--text-3);
  white-space: nowrap;
}

.error-bar,
.confirm-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  margin-top: 16px;
  border-radius: var(--radius-md);
  font-size: 13px;
}

.error-bar {
  background: var(--danger-weak);
  color: var(--danger);
}

.confirm-bar {
  background: var(--warning-weak);
  color: var(--warning);
}

.confirm-icon {
  flex: none;
}

.error-text,
.confirm-text {
  flex: 1;
}

.page-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2100;
  width: min(360px, calc(100vw - 48px));
  box-shadow: var(--shadow-2);
}

@media (max-width: 767px) {
  .col-path,
  .col-date {
    display: none;
  }
}
</style>
