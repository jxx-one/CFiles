<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatBytes } from '../lib/format'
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

const STATUS_META: Record<UploadStatus, { label: string; color: string }> = {
  pending: { label: '等待上传', color: 'grey' },
  uploading: { label: '上传中', color: 'primary' },
  done: { label: '已完成', color: 'success' },
  error: { label: '上传失败', color: 'error' },
  canceled: { label: '已取消', color: 'warning' },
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
  <v-card
    variant="outlined"
    class="upload-panel"
    data-testid="upload-panel"
  >
    <v-card-title class="d-flex align-center ga-2">
      <v-icon icon="mdi-cloud-upload-outline" />
      <span class="text-subtitle-1">上传队列</span>
      <v-spacer />
      <span
        v-if="store.items.length > 0"
        class="text-caption text-medium-emphasis"
      >
        已完成 {{ doneCount }} / {{ store.items.length }}
        <template v-if="pendingCount > 0">· {{ pendingCount }} 个进行中</template>
      </span>
      <v-btn
        size="small"
        variant="text"
        prepend-icon="mdi-refresh"
        :loading="resumeLoading"
        @click="refreshResume"
      >
        刷新
      </v-btn>
      <v-btn
        icon="mdi-close"
        size="small"
        variant="text"
        aria-label="收起上传面板"
        data-testid="upload-panel-close"
        @click="emit('close')"
      />
    </v-card-title>

    <v-divider />

    <div v-if="activeItems.length === 0" class="pa-6 text-center">
      <v-icon
        icon="mdi-tray-arrow-up"
        size="40"
        class="text-medium-emphasis mb-2"
      />
      <div class="text-body-2 text-medium-emphasis">暂无上传任务</div>
    </div>

    <v-list v-else density="comfortable" data-testid="upload-list">
      <v-list-item
        v-for="item in activeItems"
        :key="item.id"
        data-testid="upload-row"
        :data-name="item.name"
      >
        <template #prepend>
          <v-icon icon="mdi-file-upload-outline" class="mr-2" />
        </template>

        <v-list-item-title class="text-body-2">
          {{ item.name }}
          <span class="text-caption text-medium-emphasis ml-2">
            {{ formatBytes(item.size) }}
          </span>
        </v-list-item-title>

        <v-list-item-subtitle>
          <div class="d-flex align-center ga-2 mt-1">
            <v-chip
              :color="statusMeta(item.status).color"
              size="x-small"
              variant="tonal"
              label
            >
              {{ statusMeta(item.status).label }}
            </v-chip>
            <span v-if="speedText(item)" class="text-caption">
              {{ speedText(item) }}
            </span>
            <span v-if="etaText(item)" class="text-caption">
              {{ etaText(item) }}
            </span>
            <span class="text-caption text-medium-emphasis">
              {{ percent(item) }}%
            </span>
          </div>
          <v-progress-linear
            class="mt-2"
            :model-value="percent(item)"
            :color="statusMeta(item.status).color"
            height="6"
            rounded
          />
          <div
            v-if="item.error"
            class="text-caption text-error mt-1"
            data-testid="upload-error"
          >
            {{ item.error }}
          </div>
        </v-list-item-subtitle>

        <template #append>
          <div class="d-flex align-center ga-1">
            <v-btn
              v-if="item.status === 'error'"
              size="small"
              variant="text"
              color="primary"
              prepend-icon="mdi-refresh"
              @click="store.retry(item.id)"
            >
              重试
            </v-btn>
            <v-btn
              v-if="
                item.status === 'pending' ||
                item.status === 'uploading' ||
                item.status === 'error'
              "
              size="small"
              variant="text"
              color="error"
              data-testid="upload-cancel"
              @click="store.cancel(item.id)"
            >
              取消
            </v-btn>
          </div>
        </template>
      </v-list-item>
    </v-list>

    <template v-if="store.resumable.length > 0 || resumeError">
      <v-divider />
      <v-card-title class="text-subtitle-1 d-flex align-center ga-2">
        <v-icon icon="mdi-history" size="small" />
        继续上传
      </v-card-title>
      <div v-if="resumeError" class="text-caption text-error px-4 pb-2">
        {{ resumeError }}
      </div>
      <v-list density="compact" data-testid="resume-list">
        <v-list-item
          v-for="session in store.resumable"
          :key="session.id"
          :data-name="session.name"
        >
          <v-list-item-title class="text-body-2">
            {{ session.name }}
            <span class="text-caption text-medium-emphasis ml-2">
              {{ formatBytes(session.size) }}
            </span>
          </v-list-item-title>
          <v-list-item-subtitle class="text-caption">
            已上传 {{ session.uploadedParts.length }} / {{ session.partCount }}
            片 · 重新选择同名文件即可从断点继续
          </v-list-item-subtitle>
          <template #append>
            <v-btn
              size="small"
              variant="text"
              color="error"
              @click="abortResumeSession(session.id)"
            >
              取消
            </v-btn>
          </template>
        </v-list-item>
      </v-list>
    </template>
  </v-card>
</template>
