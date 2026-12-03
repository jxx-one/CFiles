<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { api, ApiError } from '../api/client'
import { encodeEntryPath } from '../lib/path'
import { formatDate } from '../lib/format'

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
  <v-dialog
    :model-value="props.modelValue"
    max-width="560"
    :persistent="generating"
    @update:model-value="update"
  >
    <v-card data-testid="share-dialog">
      <v-card-title class="text-body-1 font-weight-bold">
        分享 · {{ props.entry.name }}
      </v-card-title>

      <v-card-text>
        <template v-if="publiclyReadable">
          <div class="text-caption text-medium-emphasis mb-1">公开链接</div>
          <div class="share-link-row">
            <code class="share-link" data-testid="natural-link">
              {{ naturalLink }}
            </code>
            <v-btn
              icon="mdi-content-copy"
              variant="text"
              density="compact"
              aria-label="复制公开链接"
              data-testid="copy-natural"
              @click="copyText(naturalLink)"
            />
          </div>
        </template>

        <template v-else-if="isPrivateFolder">
          <div class="text-caption text-warning mb-1">
            管理员链接（游客不可访问）
          </div>
          <div class="share-link-row">
            <code class="share-link" data-testid="natural-link">
              {{ naturalLink }}
            </code>
            <v-btn
              icon="mdi-content-copy"
              variant="text"
              density="compact"
              aria-label="复制管理员链接"
              data-testid="copy-natural"
              @click="copyAdminFolderLink"
            />
          </div>
          <div class="text-caption text-medium-emphasis mt-2">
            文件夹无法生成临时 token；如需分享，请先将其设为公开。
          </div>
        </template>

        <template v-if="canGenerateToken">
          <div class="text-caption text-medium-emphasis mb-1">
            临时下载链接（带 token，可分享给访客）
          </div>

          <div v-if="tokenUrl" class="mb-2">
            <div class="share-link-row">
              <code class="share-link" data-testid="token-link">
                {{ tokenUrl }}
              </code>
              <v-btn
                icon="mdi-content-copy"
                variant="text"
                density="compact"
                aria-label="复制临时链接"
                data-testid="copy-token"
                @click="copyText(tokenUrl)"
              />
            </div>
            <div
              v-if="expiresAt !== null"
              class="text-caption text-medium-emphasis mt-1"
              data-testid="token-expiry"
            >
              有效期至 {{ formatDate(expiresAt) }}
            </div>
          </div>

          <v-btn
            color="primary"
            variant="tonal"
            prepend-icon="mdi-link-variant"
            :loading="generating"
            data-testid="generate-token"
            @click="generateToken"
          >
            生成临时链接
          </v-btn>
        </template>

        <v-alert
          v-if="message"
          :type="messageType"
          variant="tonal"
          density="compact"
          class="mt-3"
          data-testid="share-message"
        >
          {{ message }}
        </v-alert>
      </v-card-text>

      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="update(false)">关闭</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.share-link-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(var(--v-theme-on-surface), 0.05);
}

.share-link {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 0.85rem;
}
</style>
