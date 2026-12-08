<script setup lang="ts">
import { computed } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryColor, entryIcon } from '../lib/format'
import Icon from './ui/Icon.vue'

const props = defineProps<{
  entry: FileEntry
  size?: number | string
}>()

const icon = computed(() => entryIcon(props.entry))

/**
 * 文件图标着色：图标库给的是语义色名，这里统一映射到设计 token。
 * 文件夹用主色，压缩包橙、代码蓝、安装包绿，其余跟随次要文字色。
 */
const COLOR_MAP: Record<string, string> = {
  primary: 'var(--primary)',
  orange: 'var(--warning)',
  blue: 'var(--info)',
  green: 'var(--success)',
}

const color = computed(() => {
  const key = entryColor(props.entry)
  return key === undefined ? 'var(--text-3)' : (COLOR_MAP[key] ?? 'var(--text-3)')
})
</script>

<template>
  <Icon
    :icon="icon"
    :size="size ?? 22"
    :style="{ color }"
    data-testid="file-icon"
  />
</template>
