<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatBytes } from '../lib/format'
import Icon from './ui/Icon.vue'
import {
  useUploadStore,
  type UploadItem,
  type UploadStatus,
} from '../stores/uploads'

/**
 * Store-driven upload queue panel.
 *
 * It takes no props: the store already holds the queue, the resumable sessions
 * and every action, so the file view can mount it anywhere. Resumable sessions
 * are refreshed on demand for the folder last passed to `addFiles`/`resume`.
 */

const store = useUploadStore()

const emit = defineEmits<{
  close: []
  error: [message: string]
}>()

const resumeLoading = ref(false)
const resumeError = ref('')

const activeItems = computed(() => store.items)
const pendingCount = computed(
  () =>
    store.items.filter(
      (item) => item.status === 'pending' || item.status === 'uploading',
    ).length,
)
const doneCount = computed(
  () => store.items.filter((item) => item.status === 'done').length,
)

const STATUS_META: Record<
  UploadStatus,
  { label: string; tone: string; bar: string }
> = {
  pending: { label: '等待上传', tone: 'tag--neutral', bar: 'var(--text-3)' },
  uploading: { label: '上传中', tone: 'tag--info', bar: 'var(--primary)' },
  done: { label: '已完成', tone: 'tag--success', bar: 'var(--success)' },
  error: { label: '上传失败', tone: 'tag--danger', bar: 'var(--danger)' },
  canceled: { label: '已取消', tone: 'tag--warning', bar: 'var(--warning)' },
}

function statusMeta(status: UploadStatus) {
  return STATUS_META[status]
}

function percent(item: UploadItem): number {
  return Math.min(100, Math.round(item.progress * 100))
}

function speedText(item: UploadItem): string {
  if (item.status !== 'uploading' || item.speed <= 0) {
    return ''
  }
  return `${formatBytes(item.speed)}/s`
}

function formatDuration(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds))
  if (total < 60) {
    return `${total} 秒`
  }
  const minutes = Math.floor(total / 60)
  const restSeconds = total % 60
  if (minutes < 60) {
    return `${minutes} 分 ${restSeconds} 秒`
  }
  const hours = Math.floor(minutes / 60)
  return `${hours} 小时 ${minutes % 60} 分`
}

function etaText(item: UploadItem): string {
  if (item.status !== 'uploading' || item.speed <= 0) {
    return ''
  }
  const remaining = item.size - item.uploadedBytes
  if (remaining <= 0) {
    return ''
  }
  return `剩余 ${formatDuration(remaining / item.speed)}`
}

/** Asks the server which sessions under the current folder can be resumed. */
async function refreshResume(): Promise<void> {
  resumeLoading.value = true
  resumeError.value = ''
  try {
    await store.resume(store.currentParentPath)
  } catch {
    const message = '读取续传任务失败，请稍后重试'
    resumeError.value = message
    emit('error', message)
  } finally {
    resumeLoading.value = false
  }
}

/** 取消一个服务端续传会话；失败交给页面统一提示。 */
async function abortResumeSession(id: string): Promise<void> {
  try {
    await store.abortResumable(id)
  } catch {
    emit('error', '取消续传任务失败，请稍后重试')
  }
}
</script>

<template>
  <section class="upload-panel" data-testid="upload-panel">
    <header class="panel-head">
      <Icon icon="mdi-cloud-upload-outline" :size="18" class="panel-icon" />
      <span class="panel-title">上传队列</span>
      <span
        v-if="store.items.length > 0"
        class="panel-count num"
      >
        {{ doneCount }} / {{ store.items.length }}
        <template v-if="pendingCount > 0">· {{ pendingCount }} 进行中</template>
      </span>
      <div class="spacer" />
      <button
        type="button"
        class="icon-btn"
        aria-label="刷新续传任务"
        title="刷新"
        :disabled="resumeLoading"
        @click="refreshResume"
      >
        <Icon icon="mdi-refresh" :size="16" />
      </button>
      <button
        type="button"
        class="icon-btn"
        aria-label="收起上传面板"
        title="收起"
        data-testid="upload-panel-close"
        @click="emit('close')"
      >
        <Icon icon="mdi-close" :size="16" />
      </button>
    </header>

    <div v-if="activeItems.length === 0" class="panel-empty">
      <Icon icon="mdi-tray-arrow-up" :size="32" />
      <span>暂无上传任务</span>
    </div>

    <ul v-else class="upload-list" data-testid="upload-list">
      <li
        v-for="item in activeItems"
        :key="item.id"
        class="upload-row"
        data-testid="upload-row"
        :data-name="item.name"
      >
        <div class="upload-main">
          <div class="upload-title-row">
            <Icon icon="mdi-file-upload-outline" :size="16" class="upload-icon" />
            <span class="upload-name">{{ item.name }}</span>
            <span class="upload-size num">{{ formatBytes(item.size) }}</span>
          </div>

          <div class="upload-meta">
            <span class="tag" :class="statusMeta(item.status).tone">
              {{ statusMeta(item.status).label }}
            </span>
            <span v-if="speedText(item)" class="meta-text num">{{ speedText(item) }}</span>
            <span v-if="etaText(item)" class="meta-text">{{ etaText(item) }}</span>
            <span class="meta-text num">{{ percent(item) }}%</span>
          </div>

          <div class="bar">
            <span
              class="bar-fill"
              :style="{
                width: `${percent(item)}%`,
                background: statusMeta(item.status).bar,
              }"
            />
          </div>

          <div v-if="item.error" class="upload-error" data-testid="upload-error">
            {{ item.error }}
          </div>
        </div>

        <div class="upload-actions">
          <button
            v-if="item.status === 'error'"
            type="button"
            class="text-btn"
            @click="store.retry(item.id)"
          >
            重试
          </button>
          <button
            v-if="
              item.status === 'pending' ||
              item.status === 'uploading' ||
              item.status === 'error'
            "
            type="button"
            class="text-btn is-danger"
            data-testid="upload-cancel"
            @click="store.cancel(item.id)"
          >
            取消
          </button>
        </div>
      </li>
    </ul>

    <template v-if="store.resumable.length > 0 || resumeError">
      <div class="resume-head">
        <Icon icon="mdi-history" :size="15" />
        继续上传
      </div>
      <div v-if="resumeError" class="resume-error">{{ resumeError }}</div>
      <ul class="upload-list" data-testid="resume-list">
        <li
          v-for="session in store.resumable"
          :key="session.id"
          class="resume-row"
          :data-name="session.name"
        >
          <div class="resume-main">
            <span class="upload-name">{{ session.name }}</span>
            <span class="upload-size num">{{ formatBytes(session.size) }}</span>
            <span class="meta-text">
              已上传 {{ session.uploadedParts.length }} / {{ session.partCount }} 片 ·
              重新选择同名文件即可从断点继续
            </span>
          </div>
          <button
            type="button"
            class="text-btn is-danger"
            @click="abortResumeSession(session.id)"
          >
            取消
          </button>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.upload-panel {
  display: flex;
  flex-direction: column;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-2);
  overflow: hidden;
}

.panel-head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 48px;
  padding: 0 12px 0 16px;
  border-bottom: 1px solid var(--border);
}

.panel-icon {
  color: var(--primary);
}

.panel-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
}

.panel-count {
  font-size: 12px;
  color: var(--text-3);
}

.spacer {
  flex: 1;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-1);
}

.icon-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.panel-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 32px 16px;
  color: var(--text-3);
  font-size: 13px;
}

.upload-list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 44vh;
  overflow-y: auto;
}

.upload-row,
.resume-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}

.upload-row:last-child,
.resume-row:last-child {
  border-bottom: none;
}

.upload-main,
.resume-main {
  flex: 1;
  min-width: 0;
}

.resume-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.upload-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.upload-icon {
  color: var(--text-3);
  flex: none;
}

.upload-name {
  font-size: 13px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.upload-size {
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
}

.upload-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}

.meta-text {
  font-size: 12px;
  color: var(--text-3);
}

.bar {
  height: 6px;
  margin-top: 8px;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  overflow: hidden;
}

.bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  transition: width 0.2s ease;
}

.upload-error {
  margin-top: 6px;
  font-size: 12px;
  color: var(--danger);
}

.upload-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: none;
}

.text-btn {
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--primary);
  font-size: 12px;
  cursor: pointer;
}

.text-btn:hover {
  background: var(--primary-weak);
}

.text-btn.is-danger {
  color: var(--danger);
}

.text-btn.is-danger:hover {
  background: var(--danger-weak);
}

.resume-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 16px 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  border-top: 1px solid var(--border);
}

.resume-error {
  padding: 4px 16px 8px;
  font-size: 12px;
  color: var(--danger);
}
</style>
