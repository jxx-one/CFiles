<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FileEntry, ListResponse } from '../../shared/types'
import { api, ApiError } from '../api/client'
import Icon from './ui/Icon.vue'

/**
 * 目录选择器：从根目录逐层进入，选一个文件夹。
 *
 * 只列文件夹（文件在这里没有意义），用面包屑回退；确认时把当前路径抛给父组件。
 */

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    initialPath?: string
    title?: string
  }>(),
  { initialPath: '/', title: '选择文件夹' },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  select: [path: string, name: string]
}>()

const currentPath = ref('/')
const folders = ref<FileEntry[]>([])
const loading = ref(false)
const error = ref('')

const crumbs = computed(() => {
  const segments = currentPath.value.split('/').filter((segment) => segment !== '')
  const items = [{ name: '根目录', path: '/' }]
  let accumulated = ''
  for (const segment of segments) {
    accumulated += `/${segment}`
    items.push({ name: segment, path: accumulated })
  }
  return items
})

const currentName = computed(() => {
  const parts = currentPath.value.split('/').filter((segment) => segment !== '')
  return parts.length === 0 ? '/' : (parts.at(-1) ?? '/')
})

async function loadDirectory(path: string): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const params = new URLSearchParams({
      path,
      pageSize: '500',
      sort: 'name',
      order: 'asc',
    })
    const response = await api.get<ListResponse>(`/api/list?${params.toString()}`)
    currentPath.value = response.path === '' ? '/' : response.path
    folders.value = response.items.filter((item) => item.kind === 'folder')
  } catch (caught) {
    error.value = caught instanceof ApiError ? caught.message : '加载目录失败'
    folders.value = []
  } finally {
    loading.value = false
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      void loadDirectory(props.initialPath === '' ? '/' : props.initialPath)
    }
  },
  { immediate: true },
)

function close(): void {
  emit('update:modelValue', false)
}

function choose(): void {
  emit('select', currentPath.value, currentName.value)
  close()
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    :title="props.title"
    width="560px"
    align-center
    data-testid="folder-picker"
    @update:model-value="close"
  >
    <nav class="crumbs" aria-label="目录路径">
      <button
        v-for="(crumb, index) in crumbs"
        :key="crumb.path"
        type="button"
        class="crumb"
        :class="{ 'is-last': index === crumbs.length - 1 }"
        @click="loadDirectory(crumb.path)"
      >
        {{ crumb.name }}
      </button>
    </nav>

    <div v-if="error" class="error-bar">
      <Icon icon="mdi-alert-circle-outline" :size="16" />
      <span class="error-text">{{ error }}</span>
      <el-button size="small" @click="loadDirectory(currentPath)">重试</el-button>
    </div>

    <div v-else-if="loading" class="loading">加载中…</div>

    <ul v-else-if="folders.length > 0" class="folder-list" data-testid="folder-list">
      <li
        v-for="folder in folders"
        :key="folder.path"
        class="folder-row"
        data-testid="folder-row"
        tabindex="0"
        @click="loadDirectory(folder.path)"
        @keydown.enter.prevent="loadDirectory(folder.path)"
      >
        <span class="folder-icon"><Icon icon="mdi-folder-outline" :size="18" /></span>
        <span class="folder-name">{{ folder.name }}</span>
        <Icon icon="mdi-chevron-right" :size="16" class="folder-go" />
      </li>
    </ul>

    <p v-else class="empty">这个目录下没有子文件夹，可以就选它。</p>

    <template #footer>
      <span class="current num">{{ currentPath }}</span>
      <el-button @click="close">取消</el-button>
      <el-button type="primary" data-testid="folder-confirm" @click="choose">
        选择这个目录
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.crumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-bottom: 10px;
}

.crumb {
  padding: 2px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}

.crumb::after {
  content: '/';
  margin-left: 4px;
  color: var(--text-3);
}

.crumb.is-last {
  color: var(--text-1);
  font-weight: 500;
}

.crumb.is-last::after {
  content: '';
}

.crumb:hover {
  background: var(--bg-hover);
}

.folder-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 320px;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.folder-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 42px;
  padding: 0 10px;
  border-radius: 8px;
  cursor: pointer;
}

.folder-row:hover {
  background: var(--bg-hover);
}

.folder-row:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}

.folder-icon {
  color: var(--primary);
}

.folder-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.folder-go {
  color: var(--text-3);
}

.empty {
  padding: 20px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-3);
}

.loading {
  padding: 20px 0;
  text-align: center;
  font-size: 13px;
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

.current {
  float: left;
  line-height: 32px;
  font-size: 12px;
  color: var(--text-3);
  font-family: var(--font-mono);
}
</style>
