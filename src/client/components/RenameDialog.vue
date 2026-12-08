<script setup lang="ts">
import { ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { api, ApiError } from '../api/client'

const props = defineProps<{
  modelValue: boolean
  entry: FileEntry
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  done: [entry: FileEntry]
  error: [message: string]
}>()

const name = ref('')
const error = ref('')
const loading = ref(false)

function update(value: boolean): void {
  emit('update:modelValue', value)
}

watch(
  [() => props.modelValue, () => props.entry.path],
  ([open]) => {
    if (open) {
      name.value = props.entry.name
      error.value = ''
    }
  },
  { immediate: true },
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
    if (caught.status === 409) {
      return '同名文件已存在'
    }
    return caught.message || '重命名失败，请稍后重试'
  }
  return '重命名失败，请稍后重试'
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
    const response = await api.patch<{ entry: FileEntry }>('/api/file', {
      path: props.entry.path,
      name: name.value.trim(),
    })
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
    title="重命名"
    width="440px"
    :close-on-click-modal="!loading"
    :close-on-press-escape="!loading"
    :show-close="!loading"
    align-center
    data-testid="rename-dialog"
    @update:model-value="update"
  >
    <div class="form-field">
      <label class="form-label" for="rename-name">名称</label>
      <el-input
        id="rename-name"
        v-model="name"
        data-testid="rename-name"
        :disabled="loading"
        @keydown.enter.prevent="submit"
      />
    </div>

    <div v-if="error" class="error-bar" data-testid="rename-error">
      {{ error }}
    </div>

    <template #footer>
      <el-button :disabled="loading" @click="update(false)">取消</el-button>
      <el-button
        type="primary"
        :loading="loading"
        data-testid="rename-submit"
        @click="submit"
      >
        保存
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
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
