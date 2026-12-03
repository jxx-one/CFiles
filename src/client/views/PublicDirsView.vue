<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FileEntry } from '../../shared/types'
import { ApiError, api } from '../api/client'
import { useAuthStore } from '../stores/auth'
import { formatDate } from '../lib/format'
import { encodeEntryPath } from '../lib/path'
import EmptyState from '../components/EmptyState.vue'
import LoadingSkeleton from '../components/LoadingSkeleton.vue'

const router = useRouter()
const auth = useAuthStore()

const items = ref<FileEntry[]>([])
const loading = ref(true)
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
  try {
    const response = await api.get<{ items: FileEntry[] }>('/api/public-roots')
    items.value = response.items
  } catch (error) {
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
  <v-container class="py-6">
    <div class="mb-4">
      <h1 class="text-h5 font-weight-bold">公开目录</h1>
      <p class="text-body-2 text-medium-emphasis mt-1">
        <template v-if="auth.isAdmin">
          这些文件夹对访客开放，可以随时取消公开。
        </template>
        <template v-else>
          这些文件夹对所有访客开放，点击即可浏览。
        </template>
      </p>
    </div>

    <LoadingSkeleton v-if="loading" :rows="4" />

    <template v-else-if="items.length > 0">
      <v-card variant="tonal">
        <v-table>
          <thead>
            <tr>
              <th class="text-left">名称</th>
              <th class="text-left">路径</th>
              <th class="text-left">更新时间</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="entry in items"
              :key="entry.path"
              data-testid="public-row"
            >
              <td>{{ entry.name }}</td>
              <td class="text-medium-emphasis">{{ entry.path }}</td>
              <td class="text-medium-emphasis">
                {{ formatDate(entry.updatedAt) }}
              </td>
              <td class="text-right">
                <v-btn variant="text" size="small" @click="open(entry)">
                  打开
                </v-btn>
                <v-btn
                  v-if="auth.isAdmin"
                  variant="text"
                  size="small"
                  color="error"
                  data-testid="unpublish"
                  @click="askUnpublish(entry)"
                >
                  取消公开
                </v-btn>
              </td>
            </tr>
          </tbody>
        </v-table>
      </v-card>
    </template>

    <EmptyState
      v-else
      title="还没有公开目录"
      description="在文件页把文件夹设为公开后，这里会列出它们。"
      icon="mdi-earth-off"
    />

    <v-alert
      v-if="auth.isAdmin && pending"
      type="warning"
      variant="tonal"
      class="mt-4"
      data-testid="unpublish-confirm"
    >
      <div class="d-flex flex-wrap align-center ga-2">
        <span>
          确定要取消「{{ pending.name }}」的公开状态吗？取消后访客将无法再访问该目录。
        </span>
        <v-spacer />
        <v-btn variant="text" :disabled="busy" @click="pending = null">
          取消
        </v-btn>
        <v-btn
          color="error"
          data-testid="confirm-unpublish"
          :loading="busy"
          @click="confirmUnpublish"
        >
          确认取消公开
        </v-btn>
      </div>
    </v-alert>

    <v-snackbar
      v-model="snackbar.show"
      :color="snackbar.color"
      :timeout="3000"
      location="bottom"
    >
      {{ snackbar.text }}
      <template #actions>
        <v-btn variant="text" @click="snackbar.show = false">关闭</v-btn>
      </template>
    </v-snackbar>
  </v-container>
</template>
