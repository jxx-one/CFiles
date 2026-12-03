<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FileEntry } from '../../shared/types'
import { api } from '../api/client'
import { useAuthStore } from '../stores/auth'
import { encodeEntryPath } from '../lib/path'
import DashboardView from './DashboardView.vue'
import PublicDirsView from './PublicDirsView.vue'
import EmptyState from '../components/EmptyState.vue'
import LoadingSkeleton from '../components/LoadingSkeleton.vue'

/**
 * 首页按角色分流：管理员看到仪表盘；访客不再先看公开目录列表，
 * 唯一公开目录会直接跳进其文件内容，多个公开目录时才保留入口选择。
 */
const auth = useAuthStore()
const router = useRouter()

const roots = ref<FileEntry[]>([])
const loading = ref(true)
const loadFailed = ref(false)

onMounted(async () => {
  if (auth.isAdmin) {
    loading.value = false
    return
  }

  try {
    const response = await api.get<{ items: FileEntry[] }>('/api/public-roots')
    roots.value = response.items

    // 只有一个公开目录时，访客打开首页即进入该目录内容，跳过中间列表页。
    const target = response.items[0]
    if (response.items.length === 1 && target) {
      await router.replace(`/files${encodeEntryPath(target.path)}`)
    }
  } catch {
    loadFailed.value = true
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <DashboardView v-if="auth.isAdmin" />

  <LoadingSkeleton v-else-if="loading" :rows="4" />

  <EmptyState
    v-else-if="loadFailed || roots.length === 0"
    title="还没有公开内容"
    description="管理员把文件夹设为公开后，这里会直接展示其中的文件。"
    icon="mdi-folder-open-outline"
  />

  <!-- 多个公开目录时才保留入口列表，便于访客选择；唯一目录已在上面直接进入。 -->
  <PublicDirsView v-else-if="roots.length > 1" />
</template>
