<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'

const props = defineProps<{
  entry: FileEntry
}>()

const SIZES = [14, 18, 24, 36, 48, 64] as const
const CHINESE_SAMPLE =
  '天地玄黄，宇宙洪荒。日月盈昃，辰宿列张。寒来暑往，秋收冬藏。'
const ENGLISH_SAMPLE = 'The quick brown fox jumps over the lazy dog.'
const DIGITS_SAMPLE = '0123456789 !@#$%^&*() []{} <> ?/'

const loaded = ref(false)
const loading = ref(false)
const error = ref('')

let loadedFace: FontFace | null = null

/** 用路径生成稳定的字体族名，避免多个预览互相覆盖。 */
const family = computed(() => {
  let hash = 0
  for (const char of props.entry.path) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  }
  return `cfiles-font-${hash.toString(36)}`
})

const fontStyle = computed(() =>
  loaded.value ? { fontFamily: `"${family.value}"` } : {},
)

const src = computed(() => entryPath(props.entry))

function removeFace(): void {
  if (loadedFace !== null && typeof document !== 'undefined' && document.fonts) {
    document.fonts.delete(loadedFace)
  }
  loadedFace = null
}

async function loadFont(): Promise<void> {
  removeFace()
  loaded.value = false
  error.value = ''

  if (typeof FontFace === 'undefined' || typeof document === 'undefined') {
    error.value = '当前浏览器不支持字体预览。'
    return
  }

  const fonts = (document as unknown as { fonts?: FontFaceSet }).fonts
  if (fonts === undefined) {
    error.value = '当前浏览器不支持 FontFace 字体预览。'
    return
  }

  loading.value = true
  try {
    const face = new FontFace(family.value, `url("${src.value}")`)
    await face.load()
    fonts.add(face)
    loadedFace = face
    loaded.value = true
  } catch {
    error.value = '字体加载失败，请确认文件未损坏后下载使用。'
  } finally {
    loading.value = false
  }
}

watch(() => props.entry.path, loadFont, { immediate: true })

onBeforeUnmount(removeFace)
</script>

<template>
  <div class="font-preview" data-testid="font-preview">
    <el-progress
      v-if="loading"
      class="font-preview-loading"
      :percentage="100"
      :indeterminate="true"
      :duration="3"
      :stroke-width="6"
      :show-text="false"
    />

    <div v-if="error" class="alert alert--danger">
      {{ error }}
    </div>

    <template v-else>
      <div class="font-preview-label">
        {{ props.entry.name }} · 字体样张
      </div>

      <div class="font-samples" :style="fontStyle">
        <div
          v-for="size in SIZES"
          :key="`cn-${size}`"
          class="font-sample"
          :style="{ fontSize: `${size}px` }"
        >
          {{ CHINESE_SAMPLE }}
        </div>
        <div class="divider divider--spaced" />
        <div
          v-for="size in SIZES"
          :key="`en-${size}`"
          class="font-sample"
          :style="{ fontSize: `${size}px` }"
        >
          {{ ENGLISH_SAMPLE }}
        </div>
        <div class="divider divider--spaced" />
        <div class="font-sample" :style="{ fontSize: '20px' }">
          {{ DIGITS_SAMPLE }}
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.font-preview {
  width: 100%;
  overflow: auto;
}

.font-preview-loading {
  margin-bottom: 8px;
}

.font-preview-label {
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-3);
}

.font-samples {
  padding: 8px 0 24px;
}

.font-sample {
  line-height: 1.6;
  word-break: break-word;
  color: var(--text-1);
}

.divider {
  height: 1px;
  border: none;
  background: var(--border);
}

.divider--spaced {
  margin: 12px 0;
}

.alert {
  padding: 12px 16px;
  border-radius: var(--radius-md);
  font-size: 13px;
  line-height: 1.6;
}

.alert--danger {
  background: var(--danger-weak);
  color: var(--danger);
}
</style>
