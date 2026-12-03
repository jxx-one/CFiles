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
  <v-dialog
    :model-value="props.modelValue"
    fullscreen
    scrollable
    @update:model-value="onDialogUpdate"
  >
    <v-card class="preview-card cfiles-glass-preview">
      <v-toolbar density="compact" color="transparent" class="preview-toolbar">
        <v-toolbar-title class="preview-title text-body-1">
          {{ props.entry.name }}
        </v-toolbar-title>
        <span
          v-if="hasNavigation"
          class="text-caption text-medium-emphasis mx-3"
        >
          {{ currentIndex + 1 }} / {{ siblings.length }}
        </span>
        <v-spacer />
        <v-btn
          v-if="canOpenExternalInNewTab"
          icon="mdi-open-in-new"
          variant="text"
          aria-label="在新标签打开第三方预览"
          title="在新标签打开第三方预览"
          :href="externalSrc"
          target="_blank"
          rel="noopener noreferrer"
        />
        <v-btn
          icon="mdi-download"
          variant="text"
          aria-label="下载"
          title="下载"
          data-testid="preview-download"
          @click="download"
        />
        <v-btn
          icon="mdi-close"
          variant="text"
          aria-label="关闭"
          title="关闭"
          data-testid="preview-close"
          @click="close"
        />
      </v-toolbar>

      <v-divider />

      <v-card-text class="preview-content">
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
          <v-alert
            v-else-if="props.externalViewer && isPrivate"
            :type="props.externalLoading ? 'info' : 'error'"
            variant="tonal"
            :data-testid="
              props.externalLoading ? 'external-pending' : 'external-error'
            "
          >
            <template v-if="props.externalLoading">
              <div class="font-weight-medium">正在生成临时预览链接…</div>
              <div class="text-body-2 mt-1">
                私有文件的地址不会直接发送给第三方服务。
              </div>
            </template>
            <template v-else>
              <div class="font-weight-medium">临时预览链接生成失败</div>
              <div class="text-body-2 mt-1">
                {{ props.externalError || '请稍后重试，或下载后查看。' }}
              </div>
              <v-btn
                class="mt-3"
                variant="flat"
                color="primary"
                @click="download"
              >
                下载文件
              </v-btn>
            </template>
          </v-alert>
          <v-alert
            v-else
            type="info"
            variant="tonal"
            data-testid="office-disabled"
          >
            <div class="font-weight-medium">第三方在线预览未开启</div>
            <div class="text-body-2 mt-1">
              这类 Office / draw.io / Photopea 文件需要管理员在站点设置中开启
              “外部预览”后，才能使用对应的在线查看器。
            </div>
            <v-btn class="mt-3" variant="flat" color="primary" @click="download">
              下载文件
            </v-btn>
          </v-alert>
        </template>

        <v-alert v-else type="info" variant="tonal" data-testid="unknown-preview">
          <div class="font-weight-medium">暂不支持在线预览此文件</div>
          <div class="text-body-2 mt-1">请下载后用本地程序打开。</div>
          <v-btn class="mt-3" variant="flat" color="primary" @click="download">
            下载文件
          </v-btn>
        </v-alert>
      </v-card-text>

      <v-btn
        v-if="hasNavigation"
        class="preview-nav preview-nav--prev"
        icon="mdi-chevron-left"
        variant="flat"
        color="surface"
        aria-label="上一个文件"
        title="上一个文件"
        @click="previous"
      />
      <v-btn
        v-if="hasNavigation"
        class="preview-nav preview-nav--next"
        icon="mdi-chevron-right"
        variant="flat"
        color="surface"
        aria-label="下一个文件"
        title="下一个文件"
        @click="next"
      />
    </v-card>
  </v-dialog>
</template>

<style scoped>
.preview-card {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: rgba(var(--v-theme-surface), var(--cfiles-glass-preview, 1));
}

.preview-toolbar {
  flex: none;
}

.preview-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-content {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px;
}

.external-frame {
  width: 100%;
  height: calc(100vh - 140px);
  border: none;
  border-radius: 8px;
}

.preview-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  opacity: 0.75;
  z-index: 2;
}

.preview-nav:hover {
  opacity: 1;
}

.preview-nav--prev {
  left: 12px;
}

.preview-nav--next {
  right: 12px;
}
</style>
