<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'
import Icon from './ui/Icon.vue'

const props = defineProps<{
  entry: FileEntry
}>()

const MIN_SCALE = 0.1
const MAX_SCALE = 10
const STEP = 1.25

const scale = ref(1)
const failed = ref(false)

const src = computed(() => entryPath(props.entry))
const percent = computed(() => Math.round(scale.value * 100))

function clamp(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

function zoomIn(): void {
  scale.value = clamp(scale.value * STEP)
}

function zoomOut(): void {
  scale.value = clamp(scale.value / STEP)
}

function reset(): void {
  scale.value = 1
}

function onWheel(event: WheelEvent): void {
  event.preventDefault()
  if (event.deltaY < 0) {
    zoomIn()
  } else {
    zoomOut()
  }
}

watch(
  () => props.entry.path,
  () => {
    scale.value = 1
    failed.value = false
  },
)
</script>

<template>
  <div class="image-preview" data-testid="image-preview">
    <div class="image-toolbar">
      <el-button
        text
        class="tool-btn"
        aria-label="缩小"
        title="缩小"
        data-testid="image-zoom-out"
        @click="zoomOut"
      >
        <Icon icon="mdi-magnify-minus-outline" :size="18" />
      </el-button>
      <el-button
        text
        class="tool-btn tool-btn--label num"
        data-testid="image-zoom-reset"
        @click="reset"
      >
        {{ percent }}%
      </el-button>
      <el-button
        text
        class="tool-btn"
        aria-label="放大"
        title="放大"
        data-testid="image-zoom-in"
        @click="zoomIn"
      >
        <Icon icon="mdi-magnify-plus-outline" :size="18" />
      </el-button>
      <el-button
        text
        class="tool-btn tool-btn--label"
        data-testid="image-zoom-100"
        @click="reset"
      >
        1:1
      </el-button>
    </div>

    <div class="image-stage" @wheel="onWheel">
      <div v-if="failed" class="alert alert--danger">
        图片加载失败，请直接下载查看。
      </div>
      <img
        v-else
        :src="src"
        :alt="props.entry.name"
        class="image-target"
        :style="{ transform: `scale(${scale})` }"
        draggable="false"
        @error="failed = true"
      />
    </div>
  </div>
</template>

<style scoped>
.image-preview {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.image-toolbar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 4px;
  border-bottom: 1px solid var(--border);
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  min-width: 28px;
  padding: 0 8px;
  border-radius: var(--radius-md);
  color: var(--text-2);
}

.tool-btn:hover {
  background: var(--bg-hover);
  color: var(--primary);
}

.tool-btn--label {
  font-size: 13px;
}

.image-stage {
  flex: 1;
  min-height: 55vh;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 16px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.image-target {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  transform-origin: center center;
  transition: transform 0.12s ease-out;
  user-select: none;
  border-radius: var(--radius-sm);
}

.alert {
  padding: 12px 16px;
  border-radius: var(--radius-md);
  font-size: 13px;
}

.alert--danger {
  background: var(--danger-weak);
  color: var(--danger);
}
</style>
