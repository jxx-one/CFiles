<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { api, ApiError } from '../api/client'

interface ContentResponse {
  content: string
  updatedAt: number
  etag: string
}

/** PUT 返回的是 EntryRecord，允许带上 etag。 */
interface SaveResponse {
  entry: FileEntry & { etag?: string | null }
}

const props = defineProps<{
  modelValue: boolean
  entry: FileEntry
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [entry: FileEntry]
  /** 非 409 的加载/保存错误，交由页面用 Snackbar 统一提示。 */
  error: [message: string]
}>()

const loading = ref(false)
const saving = ref(false)
const error = ref('')
const conflict = ref(false)
const conflictMessage = ref('')
const content = ref('')
const updatedAt = ref(0)
const etag = ref('')

const editorRef = ref<HTMLTextAreaElement | null>(null)
const lineNumbersRef = ref<HTMLElement | null>(null)

const lineCount = computed(() =>
  content.value === '' ? 1 : content.value.split('\n').length,
)

const lineNumbers = computed(() =>
  Array.from({ length: lineCount.value }, (_value, index) => index + 1).join(
    '\n',
  ),
)

/** 读取服务端内容；不修改本地编辑缓冲。 */
async function fetchContent(): Promise<ContentResponse> {
  return api.get<ContentResponse>(
    `/api/content?path=${encodeURIComponent(props.entry.path)}`,
  )
}

/** 读取内容并填入编辑框；返回是否成功。 */
async function loadContent(): Promise<ContentResponse | null> {
  loading.value = true
  error.value = ''
  try {
    const data = await fetchContent()
    content.value = data.content
    updatedAt.value = data.updatedAt
    etag.value = data.etag
    conflict.value = false
    conflictMessage.value = ''
    return data
  } catch (caught) {
    const message = describeError(caught, '文本加载失败')
    error.value = message
    emit('error', message)
    return null
  } finally {
    loading.value = false
  }
}

function describeError(caught: unknown, fallback: string): string {
  if (caught instanceof ApiError) {
    return caught.message || fallback
  }
  if (caught instanceof Error && caught.message !== '') {
    return caught.message
  }
  return fallback
}

/** 以指定的 `baseUpdatedAt` 提交内容；409 时进入冲突状态。 */
async function commit(baseUpdatedAt: number): Promise<void> {
  saving.value = true
  error.value = ''
  try {
    const result = await api.put<SaveResponse>('/api/content', {
      path: props.entry.path,
      content: content.value,
      baseUpdatedAt,
    })
    updatedAt.value = result.entry.updatedAt
    etag.value = result.entry.etag ?? etag.value
    conflict.value = false
    conflictMessage.value = ''
    emit('saved', result.entry)
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 409) {
      conflict.value = true
      conflictMessage.value = caught.message || '文件已被修改，请刷新后重试'
    } else {
      const message = describeError(caught, '保存失败，请稍后重试')
      error.value = message
      emit('error', message)
    }
  } finally {
    saving.value = false
  }
}

async function save(): Promise<void> {
  if (loading.value || saving.value) {
    return
  }
  await commit(updatedAt.value)
}

/** 覆盖保存：只取回服务端最新时间戳，保留用户当前编辑内容后再写入。 */
async function overwrite(): Promise<void> {
  if (saving.value) {
    return
  }
  saving.value = true
  error.value = ''
  try {
    const latest = await fetchContent()
    // 关键：不要用服务端内容覆盖 content.value；提交的仍是用户编辑后的文本。
    await commit(latest.updatedAt)
  } catch (caught) {
    const message = describeError(caught, '获取最新版本失败，请重试')
    error.value = message
    emit('error', message)
  } finally {
    saving.value = false
  }
}

async function reload(): Promise<void> {
  if (saving.value) {
    return
  }
  await loadContent()
  await nextTick()
  editorRef.value?.focus()
}

function close(): void {
  emit('update:modelValue', false)
}

function onDialogUpdate(value: boolean): void {
  emit('update:modelValue', value)
}

/** 行号与 textarea 同步滚动。 */
function onEditorScroll(event: Event): void {
  const target = event.target as HTMLTextAreaElement
  if (lineNumbersRef.value !== null) {
    lineNumbersRef.value.scrollTop = target.scrollTop
  }
}

watch(
  [() => props.modelValue, () => props.entry.path],
  ([open, path], previous) => {
    if (!open) {
      return
    }
    const wasOpen = previous?.[0] ?? false
    if (previous === undefined || !wasOpen || previous[1] !== path) {
      void loadContent()
    }
  },
  { immediate: true },
)
</script>

<template>
  <v-dialog
    :model-value="props.modelValue"
    max-width="960"
    scrollable
    @update:model-value="onDialogUpdate"
  >
    <v-card class="text-editor-card">
      <v-toolbar density="compact" color="transparent">
        <v-toolbar-title class="text-body-1">
          编辑文本 · {{ props.entry.name }}
        </v-toolbar-title>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" aria-label="关闭" @click="close" />
      </v-toolbar>

      <v-divider />

      <v-card-text class="text-editor-body">
        <v-progress-linear v-if="loading" indeterminate color="primary" />

        <v-alert
          v-if="conflict"
          type="warning"
          variant="tonal"
          class="mb-3"
          data-testid="conflict"
        >
          <div class="font-weight-medium">文件已被修改</div>
          <div class="text-body-2">
            {{ conflictMessage || '文件已被修改，请刷新后重试' }}
          </div>
          <div class="text-body-2 mt-1">
            请选择“重新加载”获取最新内容，或用“覆盖保存”强制写入当前内容。
          </div>
        </v-alert>

        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          class="mb-3"
          data-testid="editor-error"
        >
          {{ error }}
        </v-alert>

        <div class="editor-shell">
          <pre
            ref="lineNumbersRef"
            class="line-numbers"
            aria-hidden="true"
          >{{ lineNumbers }}</pre>
          <textarea
            ref="editorRef"
            v-model="content"
            data-testid="editor"
            class="editor-textarea"
            spellcheck="false"
            autocapitalize="off"
            autocomplete="off"
            wrap="off"
            :disabled="loading"
            @scroll="onEditorScroll"
          />
        </div>

        <div class="text-caption text-medium-emphasis mt-2">
          {{ lineCount }} 行 · 最多 2 MiB
        </div>
      </v-card-text>

      <v-divider />

      <v-card-actions>
        <v-btn data-testid="reload" variant="text" :disabled="saving" @click="reload">
          重新加载
        </v-btn>
        <v-btn
          v-if="conflict"
          data-testid="overwrite"
          color="warning"
          variant="flat"
          :loading="saving"
          @click="overwrite"
        >
          覆盖保存
        </v-btn>
        <v-spacer />
        <v-btn variant="text" :disabled="saving" @click="close">取消</v-btn>
        <v-btn
          data-testid="save"
          color="primary"
          variant="flat"
          :loading="saving"
          :disabled="loading"
          @click="save"
        >
          保存
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.text-editor-body {
  display: flex;
  flex-direction: column;
}

.editor-shell {
  display: flex;
  min-height: 320px;
  max-height: 62vh;
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 8px;
  overflow: hidden;
  background: rgba(var(--v-theme-on-surface), 0.04);
}

.line-numbers {
  margin: 0;
  padding: 12px 10px;
  min-width: 48px;
  overflow: hidden;
  text-align: right;
  user-select: none;
  color: rgba(var(--v-theme-on-surface), 0.45);
  font-family: 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace;
  font-size: 13px;
  line-height: 1.6;
  background: rgba(var(--v-theme-on-surface), 0.04);
}

.editor-textarea {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 12px 16px;
  border: none;
  outline: none;
  resize: none;
  overflow: auto;
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font-family: 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace;
  font-size: 13px;
  line-height: 1.6;
  tab-size: 2;
  white-space: pre;
}
</style>
