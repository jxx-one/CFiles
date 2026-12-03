<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { FileEntry, StatsResponse } from '../../shared/types'
import { ApiError, api } from '../api/client'
import { formatBytes } from '../lib/format'
import { encodeEntryPath } from '../lib/path'
import LoadingSkeleton from '../components/LoadingSkeleton.vue'
import RecentFiles from '../components/RecentFiles.vue'
import StatCard from '../components/StatCard.vue'
import StorageBreakdown from '../components/StorageBreakdown.vue'

const router = useRouter()

const stats = ref<StatsResponse | null>(null)
const loading = ref(true)
const snackbar = reactive({
  show: false,
  text: '',
})

onMounted(async () => {
  try {
    stats.value = await api.get<StatsResponse>('/api/stats')
  } catch (error) {
    snackbar.text =
      error instanceof ApiError ? error.message : '加载仪表盘数据失败'
    snackbar.show = true
  } finally {
    loading.value = false
  }
})

/** Parent directory of an entry; root-level entries land on `/`. */
function parentPath(path: string): string {
  const segments = path.split('/').filter((segment) => segment !== '')
  segments.pop()
  return segments.length === 0 ? '/' : `/${segments.join('/')}`
}

function openRecent(entry: FileEntry): void {
  void router.push(`/files${encodeEntryPath(parentPath(entry.path))}`)
}

/** 管理端常用入口，避免每次都从侧边栏找。 */
const quickLinks = [
  { to: '/files', label: '文件管理', icon: 'mdi-folder-outline' },
  { to: '/public', label: '公开目录', icon: 'mdi-earth' },
  { to: '/settings', label: '站点设置', icon: 'mdi-cog-outline' },
  { to: '/webdav', label: 'WebDAV', icon: 'mdi-server-network' },
]
</script>

<template>
  <v-container class="py-6">
    <div class="mb-4">
      <h1 class="text-h5 font-weight-bold">仪表盘</h1>
      <p class="text-body-2 text-medium-emphasis mt-1">
        网盘的文件数量、空间占用和最近更新。
      </p>
    </div>

    <LoadingSkeleton v-if="loading" :rows="4" />

    <template v-else-if="stats">
      <v-row>
        <v-col cols="12" sm="6" lg="3">
          <StatCard
            icon="mdi-file-multiple"
            label="文件总数"
            :value="stats.fileCount"
            hint="所有目录中的文件"
          />
        </v-col>
        <v-col cols="12" sm="6" lg="3">
          <StatCard
            icon="mdi-folder-multiple"
            label="文件夹总数"
            :value="stats.folderCount"
            hint="包含各级子目录"
          />
        </v-col>
        <v-col cols="12" sm="6" lg="3">
          <StatCard
            icon="mdi-database"
            label="已用空间"
            :value="formatBytes(stats.totalSize)"
            hint="所有文件大小合计"
          />
        </v-col>
        <v-col cols="12" sm="6" lg="3">
          <StatCard
            icon="mdi-earth"
            label="公开目录"
            :value="stats.publicFolderCount"
            hint="访客可浏览的文件夹"
          />
        </v-col>
      </v-row>

      <v-card variant="tonal" class="mt-4" data-testid="quick-links">
        <v-card-title class="text-subtitle-1 font-weight-bold">
          快捷入口
        </v-card-title>
        <v-card-text class="d-flex flex-wrap ga-2">
          <v-btn
            v-for="link in quickLinks"
            :key="link.to"
            :to="link.to"
            :prepend-icon="link.icon"
            variant="flat"
            color="primary"
            data-testid="quick-link"
          >
            {{ link.label }}
          </v-btn>
        </v-card-text>
      </v-card>

      <v-row class="mt-2">
        <v-col cols="12" md="7">
          <RecentFiles :items="stats.recent" @open="openRecent" />
        </v-col>
        <v-col cols="12" md="5">
          <StorageBreakdown :by-type="stats.byType" />
        </v-col>
      </v-row>
    </template>

    <v-snackbar
      v-model="snackbar.show"
      color="error"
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
