<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import type { SiteSettings } from '../../shared/types'
import { ApiError, api } from '../api/client'
import LoadingSkeleton from '../components/LoadingSkeleton.vue'

type ConfigResponse = {
  settings: SiteSettings
  uploadMode: 'presigned' | 'worker'
  partSizeMiB: number
  build: {
    commit: string
    time: string
  }
}

const config = ref<ConfigResponse | null>(null)
const loading = ref(true)
const snackbar = reactive({
  show: false,
  text: '',
})

onMounted(async () => {
  try {
    config.value = await api.get<ConfigResponse>('/api/config')
  } catch (error) {
    snackbar.text =
      error instanceof ApiError ? error.message : '加载系统信息失败'
    snackbar.show = true
  } finally {
    loading.value = false
  }
})

const rows = computed(() => {
  const current = config.value
  if (current === null) {
    return []
  }

  const { settings, uploadMode, partSizeMiB, build } = current
  return [
    { label: '站点标题', value: settings.title || 'CFiles' },
    {
      label: '上传模式',
      value: uploadMode === 'worker' ? 'Worker 中转' : '预签名直传',
    },
    { label: '分片大小', value: `${partSizeMiB} MiB` },
    { label: '单文件上限', value: `${settings.maxFileSizeGiB} GiB` },
    { label: '登录有效期', value: `${settings.tokenTtlHours} 小时` },
    { label: '每页条数', value: `${settings.pageSize} 条` },
    { label: '构建版本', value: build.commit || '未知' },
    { label: '构建时间', value: build.time || '未知' },
  ]
})
</script>

<template>
  <v-container class="py-6">
    <div class="mb-4">
      <h1 class="text-h5 font-weight-bold">系统信息</h1>
      <p class="text-body-2 text-medium-emphasis mt-1">
        当前部署的配置摘要，修改配置请前往“站点设置”。
      </p>
    </div>

    <LoadingSkeleton v-if="loading" :rows="5" />

    <v-card v-else-if="config" variant="tonal">
      <v-list lines="two">
        <v-list-item
          v-for="row in rows"
          :key="row.label"
          data-testid="config-row"
        >
          <v-list-item-title>{{ row.label }}</v-list-item-title>
          <v-list-item-subtitle>{{ row.value }}</v-list-item-subtitle>
        </v-list-item>
      </v-list>
    </v-card>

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
