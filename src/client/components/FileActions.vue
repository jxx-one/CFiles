<script setup lang="ts">
import { computed } from 'vue'
import type { FileEntry } from '../../shared/types'
import { isPreviewable, previewKind } from '../lib/preview'

const props = withDefaults(
  defineProps<{
    entry: FileEntry
    isAdmin: boolean
    /** 站点设置里的第三方在线预览开关。 */
    externalViewer?: boolean
  }>(),
  { externalViewer: false },
)

const emit = defineEmits<{
  preview: []
  download: []
  zip: []
  'copy-link': []
  rename: []
  move: []
  'toggle-public': []
  share: []
  delete: []
  'edit-text': []
}>()

const isFolder = computed(() => props.entry.kind === 'folder')

/**
 * 可预览：客户端统一判断（含主动内容的源码预览，以及开启外部预览后的
 * Office/draw.io/Photopea）。
 */
const canPreview = computed(() =>
  isPreviewable(props.entry, props.externalViewer),
)

/** 只有纯文本类文件才能用内置文本编辑器；其他文件不显示该入口。 */
const isText = computed(() => {
  if (props.entry.kind !== 'file') {
    return false
  }
  const kind = previewKind(props.entry.name, props.entry.contentType)
  return kind === 'text' || kind === 'markdown'
})

const publicLabel = computed(() => {
  // 有公开祖先时，无论自身是否公开，开关都由上级目录决定。
  if (props.entry.inheritedPublic) {
    return '继承公开（由上级目录决定）'
  }
  return props.entry.isPublic ? '取消公开' : '设为公开'
})

const publicDisabled = computed(() => props.entry.inheritedPublic)
</script>

<template>
  <v-menu location="bottom end">
    <template #activator="{ props: activatorProps }">
      <v-btn
        v-bind="activatorProps"
        icon="mdi-dots-vertical"
        variant="text"
        density="compact"
        class="file-actions-trigger"
        :aria-label="`操作：${props.entry.name}`"
        title="更多操作"
      />
    </template>

    <v-list density="compact" min-width="180">
      <v-list-item
        v-if="canPreview"
        prepend-icon="mdi-eye-outline"
        title="预览"
        @click="emit('preview')"
      />
      <v-list-item
        v-if="props.entry.kind === 'file'"
        prepend-icon="mdi-download"
        title="下载"
        @click="emit('download')"
      />
      <v-list-item
        v-if="isFolder"
        prepend-icon="mdi-folder-zip-outline"
        title="打包下载"
        @click="emit('zip')"
      />
      <v-list-item
        prepend-icon="mdi-link-variant"
        title="复制链接"
        @click="emit('copy-link')"
      />

      <template v-if="props.isAdmin">
        <v-divider />
        <v-list-item
          prepend-icon="mdi-pencil-outline"
          title="重命名"
          @click="emit('rename')"
        />
        <v-list-item
          prepend-icon="mdi-folder-move-outline"
          title="移动"
          @click="emit('move')"
        />
        <v-list-item
          v-if="isText"
          prepend-icon="mdi-text-box-edit-outline"
          title="编辑文本"
          @click="emit('edit-text')"
        />
        <v-list-item
          v-if="isFolder"
          :prepend-icon="props.entry.isPublic ? 'mdi-lock-outline' : 'mdi-earth'"
          :title="publicLabel"
          :disabled="publicDisabled"
          @click="emit('toggle-public')"
        />
        <v-list-item
          prepend-icon="mdi-share-variant-outline"
          title="分享"
          @click="emit('share')"
        />
        <v-list-item
          prepend-icon="mdi-delete-outline"
          title="删除"
          base-color="error"
          @click="emit('delete')"
        />
      </template>
    </v-list>
  </v-menu>
</template>
