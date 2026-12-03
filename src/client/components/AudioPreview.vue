<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'
import { previewKind } from '../lib/preview'
// jsmediatags 没有自带类型声明；浏览器构建会在运行时读取音频标签。
// @ts-expect-error 缺少类型声明
import jsmediatags from 'jsmediatags'

const props = defineProps<{
  entry: FileEntry
  items: FileEntry[]
}>()

interface Picture {
  format?: string
  data?: number[] | Uint8Array
}

interface MediaTags {
  title?: string
  artist?: string
  album?: string
  picture?: Picture
}

interface MediaTagsResult {
  tags: MediaTags
}

const audioRef = ref<HTMLAudioElement | null>(null)
const currentIndex = ref(0)
const loop = ref(false)
const shuffle = ref(false)
const tags = ref<MediaTags>({})
const coverUrl = ref('')
const tagError = ref('')
const pendingAutoplay = ref(false)

let coverObjectUrl = ''

const playlist = computed<FileEntry[]>(() => {
  const files = props.items.filter(
    (item) =>
      item.kind === 'file' && previewKind(item.name, item.contentType) === 'audio',
  )
  if (!files.some((item) => item.path === props.entry.path)) {
    files.unshift(props.entry)
  }
  return files
})

const current = computed<FileEntry>(
  () => playlist.value[currentIndex.value] ?? props.entry,
)

const src = computed(() => entryPath(current.value))
const hasPlaylist = computed(() => playlist.value.length > 1)

function syncIndex(): void {
  const index = playlist.value.findIndex(
    (item) => item.path === props.entry.path,
  )
  if (index >= 0) {
    currentIndex.value = index
  }
}

function revokeCover(): void {
  if (coverObjectUrl !== '') {
    URL.revokeObjectURL(coverObjectUrl)
    coverObjectUrl = ''
  }
}

function resetTags(): void {
  tags.value = {}
  tagError.value = ''
  revokeCover()
  coverUrl.value = ''
}

/** 用 jsmediatags 读取标题/艺术家/专辑/封面；失败时只显示文件名。 */
function loadTags(): void {
  resetTags()
  try {
    jsmediatags.read(
      src.value,
      {
        onSuccess: (result: MediaTagsResult) => {
          tags.value = result.tags ?? {}
          const picture = result.tags?.picture
          if (picture?.data !== undefined) {
            const bytes =
              picture.data instanceof Uint8Array
                ? picture.data
                : new Uint8Array(picture.data)
            // 复制到全新的 ArrayBuffer，避免 SharedArrayBuffer 视图与 BlobPart 类型不兼容。
            const copy = new Uint8Array(bytes.byteLength)
            copy.set(bytes)
            coverObjectUrl = URL.createObjectURL(
              new Blob([copy.buffer], { type: picture.format ?? 'image/jpeg' }),
            )
            coverUrl.value = coverObjectUrl
          }
        },
        onError: () => {
          tagError.value = '无法读取音频标签'
        },
      },
    )
  } catch {
    tagError.value = '无法读取音频标签'
  }
}

function playCurrent(): void {
  const audio = audioRef.value
  if (audio === null) {
    return
  }
  void audio.play().catch(() => {
    // 浏览器可能因自动播放策略阻止；保留控件让用户手动播放。
  })
}

function goTo(index: number): void {
  const length = playlist.value.length
  if (length === 0) {
    return
  }
  currentIndex.value = ((index % length) + length) % length
}

function next(): void {
  if (!hasPlaylist.value) {
    return
  }
  goTo(currentIndex.value + 1)
}

function previous(): void {
  if (!hasPlaylist.value) {
    return
  }
  goTo(currentIndex.value - 1)
}

function randomNext(): void {
  const length = playlist.value.length
  if (length < 2) {
    return
  }
  let index = currentIndex.value
  while (index === currentIndex.value) {
    index = Math.floor(Math.random() * length)
  }
  currentIndex.value = index
}

function onEnded(): void {
  if (loop.value) {
    const audio = audioRef.value
    if (audio !== null) {
      audio.currentTime = 0
      playCurrent()
    }
    return
  }
  if (shuffle.value) {
    pendingAutoplay.value = true
    randomNext()
    return
  }
  if (hasPlaylist.value) {
    pendingAutoplay.value = true
    next()
  }
}

watch(
  [() => props.entry.path, () => props.items],
  () => {
    syncIndex()
  },
  { immediate: true },
)

watch(src, () => {
  loadTags()
  if (pendingAutoplay.value) {
    pendingAutoplay.value = false
    void nextTick().then(playCurrent)
  }
}, { immediate: true })

onBeforeUnmount(() => {
  revokeCover()
})
</script>

<template>
  <div class="audio-preview" data-testid="audio-preview">
    <div class="audio-now-playing">
      <div class="audio-cover">
        <img v-if="coverUrl" :src="coverUrl" :alt="`${current.name} 封面`" />
        <v-icon v-else size="64" icon="mdi-music-note" />
      </div>

      <div class="audio-info">
        <div class="text-h6 text-truncate">
          {{ tags.title || current.name }}
        </div>
        <div class="text-body-2 text-medium-emphasis text-truncate">
          {{ tags.artist || '未知艺术家' }}
          <template v-if="tags.album"> · {{ tags.album }}</template>
        </div>
        <div v-if="tagError" class="text-caption text-medium-emphasis">
          {{ tagError }}
        </div>
      </div>
    </div>

    <audio
      ref="audioRef"
      class="audio-player"
      :src="src"
      controls
      preload="metadata"
      data-testid="audio-player"
      @ended="onEnded"
    />

    <div class="audio-controls">
      <v-btn
        icon="mdi-skip-previous"
        variant="text"
        aria-label="上一首"
        title="上一首"
        :disabled="!hasPlaylist"
        @click="previous"
      />
      <v-btn
        :icon="shuffle ? 'mdi-shuffle' : 'mdi-shuffle-disabled'"
        variant="text"
        :color="shuffle ? 'primary' : undefined"
        aria-label="随机播放"
        title="随机播放"
        @click="shuffle = !shuffle"
      />
      <v-btn
        :icon="loop ? 'mdi-repeat' : 'mdi-repeat-off'"
        variant="text"
        :color="loop ? 'primary' : undefined"
        aria-label="循环播放"
        title="循环播放"
        @click="loop = !loop"
      />
      <v-btn
        icon="mdi-skip-next"
        variant="text"
        aria-label="下一首"
        title="下一首"
        :disabled="!hasPlaylist"
        @click="next"
      />
    </div>

    <div v-if="hasPlaylist" class="audio-playlist" data-testid="audio-playlist">
      <div class="text-caption text-medium-emphasis mb-1">
        同目录音频（{{ playlist.length }}）
      </div>
      <button
        v-for="(item, index) in playlist"
        :key="item.path"
        type="button"
        class="audio-playlist-item"
        :class="{ 'audio-playlist-item--active': index === currentIndex }"
        @click="goTo(index)"
      >
        <v-icon
          :icon="index === currentIndex ? 'mdi-volume-high' : 'mdi-music-note-outline'"
          size="18"
        />
        <span class="text-truncate">{{ item.name }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.audio-preview {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 640px;
  margin: 0 auto;
  width: 100%;
}

.audio-now-playing {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 16px;
  border-radius: 12px;
  background: rgba(var(--v-theme-on-surface), 0.04);
}

.audio-cover {
  width: 96px;
  height: 96px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  overflow: hidden;
  background: rgba(var(--v-theme-on-surface), 0.08);
}

.audio-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.audio-info {
  min-width: 0;
}

.audio-player {
  width: 100%;
}

.audio-controls {
  display: flex;
  justify-content: center;
  gap: 8px;
}

.audio-playlist {
  border-top: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  padding-top: 10px;
  max-height: 260px;
  overflow: auto;
}

.audio-playlist-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.audio-playlist-item:hover {
  background: rgba(var(--v-theme-on-surface), 0.06);
}

.audio-playlist-item--active {
  background: rgba(var(--v-theme-primary), 0.12);
  color: rgb(var(--v-theme-primary));
}
</style>
