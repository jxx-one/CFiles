<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { api, ApiError } from '../api/client'
import { createShare } from '../api/dashboard'
import { encodeEntryPath } from '../lib/path'
import { formatDate } from '../lib/format'
import Icon from './ui/Icon.vue'

const props = defineProps<{
  modelValue: boolean
  entry: FileEntry
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  copied: [url: string]
  error: [message: string]
}>()

interface TokenResponse {
  url: string
  token: string
  expiresAt: number
}

const tokenUrl = ref('')
const expiresAt = ref<number | null>(null)
const generating = ref(false)
const message = ref('')
const messageType = ref<'success' | 'warning'>('success')

const naturalLink = computed(
  () => `${window.location.origin}${encodeEntryPath(props.entry.path)}`,
)

const publiclyReadable = computed(
  () => props.entry.isPublic || props.entry.inheritedPublic,
)

const isPrivateFolder = computed(
  () => props.entry.kind === 'folder' && !publiclyReadable.value,
)

const canGenerateToken = computed(
  () => props.entry.kind === 'file' && !publiclyReadable.value,
)

function update(value: boolean): void {
  emit('update:modelValue', value)
}

function reset(): void {
  tokenUrl.value = ''
  expiresAt.value = null
  generating.value = false
  message.value = ''
  messageType.value = 'success'
}

watch(
  [() => props.modelValue, () => props.entry.path],
  ([open]) => {
    if (open) {
      reset()
    }
  },
  { immediate: true },
)

async function copyText(text: string, warning = ''): Promise<void> {
  message.value = ''
  try {
    await navigator.clipboard.writeText(text)
    messageType.value = warning !== '' ? 'warning' : 'success'
    message.value = warning !== '' ? warning : '链接已复制'
    emit('copied', text)
  } catch {
    emit('error', '复制失败，请手动复制链接')
  }
}

/**
 * 复制公开链接时顺手记一次分享，总览页的“分享总数”才有数据。
 *
 * 复制用的是本地拼出来的自然路径（和以前一致，不等网络）；分享上报在后台
 * 进行，失败了也不影响复制和提示。
 */
function copyPublicLink(): void {
  void copyText(naturalLink.value)
  void recordPublicShare(props.entry.path)
}

async function recordPublicShare(path: string): Promise<void> {
  try {
    await createShare(path, 'public')
  } catch {
    // 统计上报失败不影响复制，也不该弹错误。
  }
}

async function generateToken(): Promise<void> {
  if (generating.value) {
    return
  }

  generating.value = true
  message.value = ''
  try {
    const response = await api.post<TokenResponse>('/api/token', {
      path: props.entry.path,
    })
    tokenUrl.value = response.url
    expiresAt.value = response.expiresAt
    await copyText(response.url)
  } catch (caught) {
    emit(
      'error',
      caught instanceof ApiError
        ? caught.message || '生成链接失败，请稍后重试'
        : '生成链接失败，请稍后重试',
    )
  } finally {
    generating.value = false
  }
}

function copyAdminFolderLink(): void {
  void copyText(
    naturalLink.value,
    '管理员链接已复制：该文件夹未公开，游客无法直接访问',
  )
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    :title="`分享 · ${props.entry.name}`"
    width="560px"
    :close-on-click-modal="!generating"
    align-center
    data-testid="share-dialog"
    @update:model-value="update"
  >
    <template v-if="publiclyReadable">
      <div class="field-label">公开链接</div>
      <div class="share-link-row">
        <code class="share-link" data-testid="natural-link">
          {{ naturalLink }}
        </code>
        <button
          type="button"
          class="copy-btn"
          aria-label="复制公开链接"
          data-testid="copy-natural"
          @click="copyPublicLink"
        >
          <Icon icon="mdi-content-copy" :size="16" />
        </button>
      </div>
    </template>

    <template v-else-if="isPrivateFolder">
      <div class="field-label is-warning">管理员链接（游客不可访问）</div>
      <div class="share-link-row">
        <code class="share-link" data-testid="natural-link">
          {{ naturalLink }}
        </code>
        <button
          type="button"
          class="copy-btn"
          aria-label="复制管理员链接"
          data-testid="copy-natural"
          @click="copyAdminFolderLink"
        >
          <Icon icon="mdi-content-copy" :size="16" />
        </button>
      </div>
      <p class="hint">
        文件夹无法生成临时 token；如需分享，请先将其设为公开。
      </p>
    </template>

    <template v-if="canGenerateToken">
      <div class="field-label">临时下载链接（带 token，可分享给访客）</div>

      <div v-if="tokenUrl" class="token-block">
        <div class="share-link-row">
          <code class="share-link" data-testid="token-link">
            {{ tokenUrl }}
          </code>
          <button
            type="button"
            class="copy-btn"
            aria-label="复制临时链接"
            data-testid="copy-token"
            @click="copyText(tokenUrl)"
          >
            <Icon icon="mdi-content-copy" :size="16" />
          </button>
        </div>
        <div
          v-if="expiresAt !== null"
          class="hint num"
          data-testid="token-expiry"
        >
          有效期至 {{ formatDate(expiresAt) }}
        </div>
      </div>

      <el-button
        type="primary"
        plain
        :loading="generating"
        data-testid="generate-token"
        @click="generateToken"
      >
        生成临时链接
      </el-button>
    </template>

    <div
      v-if="message"
      class="message"
      :class="messageType === 'warning' ? 'is-warning' : 'is-success'"
      data-testid="share-message"
    >
      {{ message }}
    </div>

    <template #footer>
      <el-button @click="update(false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.field-label {
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--text-2);
}

.field-label.is-warning {
  color: var(--warning);
}

.share-link-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.share-link {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-1);
}

.copy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex: none;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.copy-btn:hover {
  background: var(--bg-hover);
  color: var(--primary);
}

.hint {
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-3);
}

.token-block {
  margin-bottom: 12px;
}

.message {
  margin-top: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  font-size: 13px;
}

.message.is-success {
  background: var(--success-weak);
  color: var(--success);
}

.message.is-warning {
  background: var(--warning-weak);
  color: var(--warning);
}
</style>
