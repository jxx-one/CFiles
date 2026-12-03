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
  <v-dialog
    :model-value="props.modelValue"
    max-width="480"
    :persistent="loading"
    @update:model-value="update"
  >
    <v-card data-testid="new-entry-dialog">
      <v-card-title class="text-body-1 font-weight-bold">
        {{ title }}
      </v-card-title>

      <v-card-text>
        <v-text-field
          v-model="name"
          data-testid="entry-name"
          label="名称"
          variant="outlined"
          density="comfortable"
          autofocus
          :disabled="loading"
          hide-details
          @keydown.enter.prevent="submit"
        />

        <v-textarea
          v-if="isText"
          v-model="content"
          data-testid="text-content"
          label="内容"
          variant="outlined"
          density="comfortable"
          rows="10"
          hide-details
          :disabled="loading"
        />

        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          density="compact"
          class="mt-3"
          data-testid="dialog-error"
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
          data-testid="new-submit"
          @click="submit"
        >
          创建
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
