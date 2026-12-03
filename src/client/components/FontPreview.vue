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
    <v-progress-linear v-if="loading" indeterminate color="primary" />

    <v-alert v-if="error" type="error" variant="tonal">
      {{ error }}
    </v-alert>

    <template v-else>
      <div class="text-caption text-medium-emphasis mb-2">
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
        <v-divider class="my-3" />
        <div
          v-for="size in SIZES"
          :key="`en-${size}`"
          class="font-sample"
          :style="{ fontSize: `${size}px` }"
        >
          {{ ENGLISH_SAMPLE }}
        </div>
        <v-divider class="my-3" />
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

.font-samples {
  padding: 8px 4px 24px;
}

.font-sample {
  line-height: 1.6;
  word-break: break-word;
}
</style>
