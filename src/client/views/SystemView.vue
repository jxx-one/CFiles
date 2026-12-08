<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { SiteSettings } from '../../shared/types'
import { ApiError, api } from '../api/client'
import Icon from '../components/ui/Icon.vue'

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
const error = ref('')

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    config.value = await api.get<ConfigResponse>('/api/config')
  } catch (caught) {
    error.value =
      caught instanceof ApiError ? caught.message : '加载系统信息失败'
  } finally {
    loading.value = false
  }
}

onMounted(load)

const rows = computed(() => {
  const current = config.value
  if (current === null) {
    return []
  }

  const { settings, uploadMode, partSizeMiB, build } = current
  return [
    { label: '站点标题', value: settings.title || 'CFiles', icon: 'mdi-format-title' },
    {
      label: '上传模式',
      value: uploadMode === 'worker' ? 'Worker 中转' : '预签名直传',
      icon: 'mdi-cloud-upload-outline',
    },
    { label: '分片大小', value: `${partSizeMiB} MiB`, icon: 'mdi-content-cut' },
    { label: '单文件上限', value: `${settings.maxFileSizeGiB} GiB`, icon: 'mdi-file-limit' },
    { label: '登录有效期', value: `${settings.tokenTtlHours} 小时`, icon: 'mdi-clock-outline' },
    { label: '每页条数', value: `${settings.pageSize} 条`, icon: 'mdi-format-list-numbered' },
    { label: '构建版本', value: build.commit || '未知', icon: 'mdi-source-commit' },
    { label: '构建时间', value: build.time || '未知', icon: 'mdi-calendar-clock' },
  ]
})
</script>

<template>
  <div class="system-page">
    <header class="page-head">
      <div>
        <h1>系统信息</h1>
        <p>当前部署的配置摘要，修改配置请前往“站点设置”。</p>
      </div>
      <el-button @click="load">
        <Icon icon="mdi-refresh" :size="15" class="btn-icon" />
        刷新
      </el-button>
    </header>

    <div v-if="error" class="error-bar">
      <Icon icon="mdi-alert-circle-outline" :size="18" />
      <span class="error-text">{{ error }}</span>
      <el-button size="small" @click="load">重试</el-button>
    </div>

    <div v-if="loading" class="card">
      <el-skeleton :rows="6" animated />
    </div>

    <section v-else-if="config" class="info-grid">
      <div
        v-for="row in rows"
        :key="row.label"
        class="info-item"
        data-testid="config-row"
      >
        <span class="info-icon"><Icon :icon="row.icon" :size="16" /></span>
        <div class="info-copy">
          <span class="info-label">{{ row.label }}</span>
          <span class="info-value num">{{ row.value }}</span>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.system-page {
  max-width: 1120px;
  margin: 0 auto;
}

.btn-icon {
  margin-right: 4px;
}

.info-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.info-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-1);
}

.info-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 8px;
  background: var(--bg-subtle);
  color: var(--text-2);
}

.info-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.info-label {
  font-size: 12px;
  color: var(--text-3);
}

.info-value {
  font-size: 14px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.error-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: var(--radius-md);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.error-text {
  flex: 1;
}

@media (max-width: 767px) {
  .info-grid {
    grid-template-columns: 1fr;
  }
}
</style>
