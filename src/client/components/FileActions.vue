<script setup lang="ts">
import { computed } from 'vue'
import type { FileEntry } from '../../shared/types'
import { isPreviewable, previewKind } from '../lib/preview'
import Icon from './ui/Icon.vue'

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

function onCommand(command: string): void {
  switch (command) {
    case 'preview':
      emit('preview')
      break
    case 'download':
      emit('download')
      break
    case 'zip':
      emit('zip')
      break
    case 'copy-link':
      emit('copy-link')
      break
    case 'rename':
      emit('rename')
      break
    case 'move':
      emit('move')
      break
    case 'toggle-public':
      emit('toggle-public')
      break
    case 'share':
      emit('share')
      break
    case 'delete':
      emit('delete')
      break
    case 'edit-text':
      emit('edit-text')
      break
  }
}
</script>

<template>
  <el-dropdown
    trigger="click"
    placement="bottom-end"
    @command="onCommand"
  >
    <button
      type="button"
      class="icon-btn file-actions-trigger"
      :aria-label="`操作：${props.entry.name}`"
      title="更多操作"
    >
      <Icon icon="mdi-dots-vertical" :size="18" />
    </button>
    <template #dropdown>
      <el-dropdown-menu class="file-menu">
        <el-dropdown-item v-if="canPreview" command="preview">
          <Icon icon="mdi-eye-outline" :size="16" class="mi" />预览
        </el-dropdown-item>
        <el-dropdown-item v-if="props.entry.kind === 'file'" command="download">
          <Icon icon="mdi-download" :size="16" class="mi" />下载
        </el-dropdown-item>
        <el-dropdown-item v-if="isFolder" command="zip">
          <Icon icon="mdi-folder-zip-outline" :size="16" class="mi" />打包下载
        </el-dropdown-item>
        <el-dropdown-item command="copy-link">
          <Icon icon="mdi-link-variant" :size="16" class="mi" />复制链接
        </el-dropdown-item>

        <template v-if="props.isAdmin">
          <el-dropdown-item divided command="rename">
            <Icon icon="mdi-pencil-outline" :size="16" class="mi" />重命名
          </el-dropdown-item>
          <el-dropdown-item command="move">
            <Icon icon="mdi-folder-move-outline" :size="16" class="mi" />移动
          </el-dropdown-item>
          <el-dropdown-item v-if="isText" command="edit-text">
            <Icon icon="mdi-text-box-edit-outline" :size="16" class="mi" />编辑文本
          </el-dropdown-item>
          <el-dropdown-item
            v-if="isFolder"
            command="toggle-public"
            :disabled="publicDisabled"
          >
            <Icon
              :icon="props.entry.isPublic ? 'mdi-lock-outline' : 'mdi-earth'"
              :size="16"
              class="mi"
            />
            {{ publicLabel }}
          </el-dropdown-item>
          <el-dropdown-item command="share">
            <Icon icon="mdi-share-variant-outline" :size="16" class="mi" />分享
          </el-dropdown-item>
          <el-dropdown-item divided command="delete" class="is-danger">
            <Icon icon="mdi-delete-outline" :size="16" class="mi" />删除
          </el-dropdown-item>
        </template>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<style scoped>
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.icon-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.mi {
  margin-right: 8px;
  color: var(--text-3);
}

:deep(.is-danger) {
  color: var(--danger);
}

:deep(.is-danger .mi) {
  color: var(--danger);
}
</style>
