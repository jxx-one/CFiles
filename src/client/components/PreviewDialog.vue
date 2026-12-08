<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'
import {
  drawioViewerUrl,
  externalViewerFor,
  isPreviewable,
  officeViewerUrl,
  photopeaUrl,
  previewKind,
} from '../lib/preview'
import AudioPreview from './AudioPreview.vue'
import FontPreview from './FontPreview.vue'
import ImagePreview from './ImagePreview.vue'
import PdfPreview from './PdfPreview.vue'
import TextViewer from './TextViewer.vue'
import VideoPreview from './VideoPreview.vue'
import Icon from './ui/Icon.vue'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    entry: FileEntry
    /** 同目录的兄弟文件，用于左右切换。 */
    items: FileEntry[]
    /** 站点设置里的第三方在线预览开关。 */
    externalViewer?: boolean
    /**
     * 第三方预览使用的文件地址（可选）。私有文件由调用方传入带 token 的
     * 临时直链；不传则使用当前站点的自然路径。
     */
    externalUrl?: string
    /** 私有文件的临时 Token 正在生成。 */
    externalLoading?: boolean
    /** 私有文件的临时 Token 生成失败。 */
    externalError?: string
  }>(),
  { externalViewer: false, externalLoading: false, externalError: '' },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  navigate: [entry: FileEntry]
}>()

const kind = computed(() =>
  previewKind(props.entry.name, props.entry.contentType),
)

/** 只有能识别的文件参与左右切换（主动内容也算，Office 需外部预览）。 */
const siblings = computed(() =>
  props.items.filter((item) =>
    isPreviewable(item, props.externalViewer),
  ),
)

const currentIndex = computed(() =>
  siblings.value.findIndex((item) => item.path === props.entry.path),
)

const hasNavigation = computed(() => siblings.value.length > 1)

const externalKind = computed(() => externalViewerFor(props.entry.name))

const isPrivate = computed(
  () => !props.entry.isPublic && !props.entry.inheritedPublic,
)

const externalSrc = computed(() => {
  if (!props.externalViewer || externalKind.value === null) {
    return ''
  }
  // 安全：私有文件必须等待 token 直链，绝不把自然路径交给第三方服务。
  if (isPrivate.value && !props.externalUrl) {
    return ''
  }
  const fileUrl =
    props.externalUrl ??
    `${window.location.origin}${entryPath(props.entry)}`
  switch (externalKind.value) {
    case 'office':
      return officeViewerUrl(fileUrl)
    case 'drawio':
      return drawioViewerUrl(fileUrl)
    case 'photopea':
      return photopeaUrl(fileUrl)
    default:
      return ''
  }
})

/** Token 直链按规范不在界面上暴露，因此私有文件不显示“新标签打开”。 */
const canOpenExternalInNewTab = computed(
  () => externalSrc.value !== '' && !isPrivate.value,
)

function close(): void {
  emit('update:modelValue', false)
}

function onDialogUpdate(value: boolean): void {
  emit('update:modelValue', value)
}

function navigateBy(delta: number): void {
  const total = siblings.value.length
  if (total === 0) {
    return
  }
  const base = currentIndex.value === -1 ? 0 : currentIndex.value
  const target = siblings.value[(base + delta + total) % total]
  if (target !== undefined && target.path !== props.entry.path) {
    emit('navigate', target)
  }
}

function previous(): void {
  navigateBy(-1)
}

function next(): void {
  navigateBy(1)
}

function download(): void {
  const anchor = document.createElement('a')
  anchor.href = `${entryPath(props.entry)}?download=1`
  anchor.download = props.entry.name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.modelValue) {
    return
  }
  if (event.key === 'Escape') {
    close()
  } else if (event.key === 'ArrowLeft') {
    previous()
  } else if (event.key === 'ArrowRight') {
    next()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    width="min(1100px, 94vw)"
    :append-to-body="true"
    :show-close="false"
    align-center
    class="preview-dialog"
    data-testid="preview-dialog"
    @update:model-value="onDialogUpdate"
  >
    <template #header>
      <div class="preview-head">
        <span class="preview-title" :title="props.entry.name">
          {{ props.entry.name }}
        </span>
        <span v-if="hasNavigation" class="preview-count num">
          {{ currentIndex + 1 }} / {{ siblings.length }}
        </span>
        <span class="preview-head-spacer" />
        <a
          v-if="canOpenExternalInNewTab"
          class="icon-btn"
          :href="externalSrc"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="在新标签打开第三方预览"
          title="在新标签打开第三方预览"
        >
          <Icon icon="mdi-open-in-new" :size="18" />
        </a>
        <el-button
          text
          class="icon-btn"
          aria-label="下载"
          title="下载"
          data-testid="preview-download"
          @click="download"
        >
          <Icon icon="mdi-download" :size="18" />
        </el-button>
        <el-button
          text
          class="icon-btn"
          aria-label="关闭"
          title="关闭"
          data-testid="preview-close"
          @click="close"
        >
          <Icon icon="mdi-close" :size="18" />
        </el-button>
      </div>
    </template>

    <div class="preview-content">
      <ImagePreview
        v-if="kind === 'image'"
        :key="props.entry.path"
        :entry="props.entry"
      />

      <TextViewer
        v-else-if="kind === 'text' || kind === 'markdown'"
        :key="props.entry.path"
        :entry="props.entry"
      />

      <PdfPreview
        v-else-if="kind === 'pdf'"
        :key="props.entry.path"
        :entry="props.entry"
      />

      <VideoPreview
        v-else-if="kind === 'video'"
        :key="props.entry.path"
        :entry="props.entry"
        :items="props.items"
      />

      <AudioPreview
        v-else-if="kind === 'audio'"
        :key="props.entry.path"
        :entry="props.entry"
        :items="props.items"
      />

      <FontPreview
        v-else-if="kind === 'font'"
        :key="props.entry.path"
        :entry="props.entry"
      />

      <template v-else-if="kind === 'office'">
        <iframe
          v-if="props.externalViewer && externalSrc !== ''"
          :src="externalSrc"
          class="external-frame"
          :title="`第三方预览：${props.entry.name}`"
          referrerpolicy="no-referrer"
          allow="clipboard-read; clipboard-write"
        />
        <div
          v-else-if="props.externalViewer && isPrivate"
          class="alert"
          :class="props.externalLoading ? 'alert--info' : 'alert--danger'"
          :data-testid="
            props.externalLoading ? 'external-pending' : 'external-error'
          "
        >
          <template v-if="props.externalLoading">
            <div class="alert-title">正在生成临时预览链接…</div>
            <div class="alert-text">
              私有文件的地址不会直接发送给第三方服务。
            </div>
          </template>
          <template v-else>
            <div class="alert-title">临时预览链接生成失败</div>
            <div class="alert-text">
              {{ props.externalError || '请稍后重试，或下载后查看。' }}
            </div>
            <el-button type="primary" class="alert-action" @click="download">
              下载文件
            </el-button>
          </template>
        </div>
        <div v-else class="alert alert--info" data-testid="office-disabled">
          <div class="alert-title">第三方在线预览未开启</div>
          <div class="alert-text">
            这类 Office / draw.io / Photopea 文件需要管理员在站点设置中开启
            “外部预览”后，才能使用对应的在线查看器。
          </div>
          <el-button type="primary" class="alert-action" @click="download">
            下载文件
          </el-button>
        </div>
      </template>

      <div v-else class="alert alert--info" data-testid="unknown-preview">
        <div class="alert-title">暂不支持在线预览此文件</div>
        <div class="alert-text">请下载后用本地程序打开。</div>
        <el-button type="primary" class="alert-action" @click="download">
          下载文件
        </el-button>
      </div>

      <el-button
        v-if="hasNavigation"
        class="preview-nav preview-nav--prev"
        aria-label="上一个文件"
        title="上一个文件"
        @click="previous"
      >
        <Icon icon="mdi-chevron-left" :size="22" />
      </el-button>
      <el-button
        v-if="hasNavigation"
        class="preview-nav preview-nav--next"
        aria-label="下一个文件"
        title="下一个文件"
        @click="next"
      >
        <Icon icon="mdi-chevron-right" :size="22" />
      </el-button>
    </div>
  </el-dialog>
</template>

<style scoped>
.preview-dialog :deep(.el-dialog__header) {
  padding: 12px 16px;
  margin-right: 0;
  border-bottom: 1px solid var(--border);
}

.preview-dialog :deep(.el-dialog__body) {
  padding: 0;
}

.preview-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.preview-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
}

.preview-count {
  flex: none;
  font-size: 12px;
  color: var(--text-3);
}

.preview-head-spacer {
  flex: 1;
  min-width: 8px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  flex: none;
  border-radius: var(--radius-md);
  color: var(--text-2);
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--primary);
}

.preview-content {
  position: relative;
  min-height: 60vh;
  max-height: calc(100vh - 180px);
  overflow: auto;
  padding: 16px;
  background: var(--bg-card);
}

.external-frame {
  width: 100%;
  height: calc(100vh - 220px);
  border: none;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.alert {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 16px;
  border-radius: var(--radius-md);
  font-size: 13px;
}

.alert--info {
  background: var(--info-weak);
  color: var(--info);
}

.alert--danger {
  background: var(--danger-weak);
  color: var(--danger);
}

.alert-title {
  font-size: 14px;
  font-weight: 600;
}

.alert-text {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-2);
}

.alert-action {
  margin-top: 12px;
}

.preview-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  padding: 0;
  border-radius: var(--radius-pill);
  background: var(--bg-card);
  box-shadow: var(--shadow-2);
  color: var(--text-2);
  opacity: 0.85;
  z-index: 2;
}

.preview-nav:hover {
  opacity: 1;
  color: var(--primary);
  background: var(--bg-card);
}

.preview-nav--prev {
  left: 8px;
}

.preview-nav--next {
  right: 8px;
}
</style>
