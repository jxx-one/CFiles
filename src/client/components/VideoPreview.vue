<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'
import {
  subtitleCandidates,
  type SubtitleCandidate,
} from '../lib/preview'
// subsrt 没有自带类型声明；运行时是 CommonJS 模块，Vite 会处理互操作。
// @ts-expect-error 缺少类型声明
import subsrt from 'subsrt'

const props = defineProps<{
  entry: FileEntry
  items: FileEntry[]
}>()

interface SubtitleTrack {
  label: string
  lang: string | null
  src: string
}

const tracks = ref<SubtitleTrack[]>([])
const loadingSubtitles = ref(false)
const subtitleError = ref('')

const src = computed(() => entryPath(props.entry))

let objectUrls: string[] = []
let requestId = 0

function revokeObjectUrls(): void {
  for (const url of objectUrls) {
    URL.revokeObjectURL(url)
  }
  objectUrls = []
}

/** 把 srt/ass 转成 WebVTT，并生成浏览器可用的 Blob URL。 */
async function buildTrack(candidate: SubtitleCandidate): Promise<string | null> {
  const response = await fetch(entryPath(candidate.item), {
    credentials: 'same-origin',
  })
  if (!response.ok) {
    return null
  }
  const text = await response.text()
  const vtt =
    candidate.extension === 'vtt'
      ? text
      : (subsrt.convert(text, { format: 'vtt' }) as string)
  const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
  objectUrls.push(url)
  return url
}

async function loadSubtitles(): Promise<void> {
  const current = ++requestId
  revokeObjectUrls()
  tracks.value = []
  subtitleError.value = ''

  const candidates = subtitleCandidates(props.entry, props.items)
  if (candidates.length === 0) {
    return
  }

  loadingSubtitles.value = true
  try {
    for (const candidate of candidates) {
      const url = await buildTrack(candidate)
      if (current !== requestId) {
        return
      }
      if (url !== null) {
        tracks.value.push({
          label: candidate.label,
          lang: candidate.lang,
          src: url,
        })
      }
    }
  } catch {
    if (current === requestId) {
      subtitleError.value = '字幕加载失败，视频仍可正常播放。'
    }
  } finally {
    if (current === requestId) {
      loadingSubtitles.value = false
    }
  }
}

watch(
  [() => props.entry.path, () => props.items],
  () => {
    void loadSubtitles()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  requestId += 1
  revokeObjectUrls()
})
</script>

<template>
  <div class="video-preview" data-testid="video-preview">
    <video
      class="video-player"
      :src="src"
      controls
      playsinline
      preload="metadata"
    >
      <track
        v-for="(track, index) in tracks"
        :key="track.src"
        kind="subtitles"
        :src="track.src"
        :label="track.label"
        :srclang="track.lang ?? undefined"
        :default="index === 0"
      />
    </video>

    <div class="video-meta">
      <span v-if="loadingSubtitles">字幕加载中…</span>
      <span v-else-if="tracks.length > 0">已加载 {{ tracks.length }} 条字幕</span>
      <span v-else>未发现同目录字幕</span>
      <span v-if="subtitleError"> · {{ subtitleError }}</span>
    </div>
  </div>
</template>

<style scoped>
.video-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  height: 100%;
  min-height: 0;
}

.video-player {
  max-width: 100%;
  max-height: calc(100vh - 220px);
  width: 100%;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.video-meta {
  padding-bottom: 4px;
  font-size: 12px;
  color: var(--text-3);
}
</style>
