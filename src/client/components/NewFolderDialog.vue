<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { api, ApiError } from '../api/client'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    parentPath: string
    mode?: 'folder' | 'text'
  }>(),
  {
    mode: 'folder',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  done: [entry: FileEntry]
  error: [message: string]
}>()

const name = ref('')
const content = ref('')
const error = ref('')
const loading = ref(false)

const isText = computed(() => props.mode === 'text')
const title = computed(() => (isText.value ? '新建文本文件' : '新建文件夹'))

function update(value: boolean): void {
  emit('update:modelValue', value)
}

function reset(): void {
  name.value = ''
  content.value = ''
  error.value = ''
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      reset()
    }
  },
)

function validate(): string {
  const trimmed = name.value.trim()
  if (trimmed === '') {
    return '请输入名称'
  }
  if (trimmed.includes('/')) {
    return '名称不能包含斜杠 /'
  }
  return ''
}

function describeError(caught: unknown): string {
  if (caught instanceof ApiError) {
    return caught.message || '创建失败，请稍后重试'
  }
  return '创建失败，请稍后重试'
}

async function submit(): Promise<void> {
  if (loading.value) {
    return
  }

  const validationError = validate()
  if (validationError !== '') {
    error.value = validationError
    return
  }

  loading.value = true
  error.value = ''
  try {
    const payload = {
      parentPath: props.parentPath,
      name: name.value.trim(),
    }
    const response = isText.value
      ? await api.post<{ entry: FileEntry }>('/api/text-file', {
          ...payload,
          content: content.value,
        })
      : await api.post<{ entry: FileEntry }>('/api/folder', payload)

    emit('done', response.entry)
    update(false)
  } catch (caught) {
    emit('error', describeError(caught))
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    :title="title"
    width="480px"
    :close-on-click-modal="!loading"
    :close-on-press-escape="!loading"
    :show-close="!loading"
    align-center
    data-testid="new-entry-dialog"
    @update:model-value="update"
  >
    <div class="form-field">
      <label class="form-label" for="new-entry-name">名称</label>
      <el-input
        id="new-entry-name"
        v-model="name"
        data-testid="entry-name"
        placeholder="输入名称"
        :disabled="loading"
        @keydown.enter.prevent="submit"
      />
    </div>

    <div v-if="isText" class="form-field">
      <label class="form-label" for="new-entry-content">内容</label>
      <el-input
        id="new-entry-content"
        v-model="content"
        data-testid="text-content"
        type="textarea"
        :rows="10"
        :disabled="loading"
        placeholder="初始内容（可留空）"
      />
    </div>

    <div v-if="error" class="error-bar" data-testid="dialog-error">
      {{ error }}
    </div>

    <template #footer>
      <el-button :disabled="loading" @click="update(false)">取消</el-button>
      <el-button
        type="primary"
        :loading="loading"
        data-testid="new-submit"
        @click="submit"
      >
        创建
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.form-field + .form-field {
  margin-top: 16px;
}

.form-label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--text-2);
}

.error-bar {
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}
</style>
