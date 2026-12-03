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
  <v-dialog
    :model-value="props.modelValue"
    max-width="440"
    :persistent="loading"
    @update:model-value="update"
  >
    <v-card data-testid="rename-dialog">
      <v-card-title class="text-body-1 font-weight-bold">
        重命名
      </v-card-title>

      <v-card-text>
        <v-text-field
          v-model="name"
          data-testid="rename-name"
          label="名称"
          variant="outlined"
          density="comfortable"
          autofocus
          :disabled="loading"
          hide-details
          @keydown.enter.prevent="submit"
        />
        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          density="compact"
          class="mt-2"
          data-testid="rename-error"
        >
          {{ error }}
        </v-alert>
      </v-card-text>

      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="loading" @click="update(false)">
          取消
        </v-btn>
        <v-btn
          color="primary"
          variant="flat"
          :loading="loading"
          data-testid="rename-submit"
          @click="submit"
        >
          保存
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
