<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'
import { previewKind } from '../lib/preview'
import Icon from './ui/Icon.vue'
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
        <Icon v-else icon="mdi-music-note" :size="64" />
      </div>

      <div class="audio-info">
        <div class="audio-title">
          {{ tags.title || current.name }}
        </div>
        <div class="audio-artist">
          {{ tags.artist || '未知艺术家' }}
          <template v-if="tags.album"> · {{ tags.album }}</template>
        </div>
        <div v-if="tagError" class="audio-hint">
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
      <el-button
        text
        class="ctrl-btn"
        aria-label="上一首"
        title="上一首"
        :disabled="!hasPlaylist"
        @click="previous"
      >
        <Icon icon="mdi-skip-previous" :size="20" />
      </el-button>
      <el-button
        text
        class="ctrl-btn"
        :class="{ 'is-active': shuffle }"
        aria-label="随机播放"
        title="随机播放"
        @click="shuffle = !shuffle"
      >
        <Icon :icon="shuffle ? 'mdi-shuffle' : 'mdi-shuffle-disabled'" :size="20" />
      </el-button>
      <el-button
        text
        class="ctrl-btn"
        :class="{ 'is-active': loop }"
        aria-label="循环播放"
        title="循环播放"
        @click="loop = !loop"
      >
        <Icon :icon="loop ? 'mdi-repeat' : 'mdi-repeat-off'" :size="20" />
      </el-button>
      <el-button
        text
        class="ctrl-btn"
        aria-label="下一首"
        title="下一首"
        :disabled="!hasPlaylist"
        @click="next"
      >
        <Icon icon="mdi-skip-next" :size="20" />
      </el-button>
    </div>

    <div v-if="hasPlaylist" class="audio-playlist" data-testid="audio-playlist">
      <div class="audio-playlist-label">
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
        <Icon
          :icon="index === currentIndex ? 'mdi-volume-high' : 'mdi-music-note-outline'"
          :size="18"
        />
        <span class="audio-playlist-name">{{ item.name }}</span>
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
  gap: 16px;
  padding: 16px;
  border-radius: var(--radius-lg);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.audio-cover {
  width: 96px;
  height: 96px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-hover);
  color: var(--text-3);
}

.audio-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.audio-info {
  min-width: 0;
}

.audio-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
}

.audio-artist {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--text-2);
}

.audio-hint {
  font-size: 12px;
  color: var(--text-3);
}

.audio-player {
  width: 100%;
}

.audio-controls {
  display: flex;
  justify-content: center;
  gap: 8px;
}

.ctrl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: var(--radius-pill);
  color: var(--text-2);
}

.ctrl-btn:hover {
  background: var(--bg-hover);
  color: var(--primary);
}

.ctrl-btn.is-active {
  color: var(--primary);
  background: var(--primary-weak);
}

.audio-playlist {
  border-top: 1px solid var(--border);
  padding-top: 12px;
  max-height: 260px;
  overflow: auto;
}

.audio-playlist-label {
  margin-bottom: 4px;
  font-size: 12px;
  color: var(--text-3);
}

.audio-playlist-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.audio-playlist-item:hover {
  background: var(--bg-hover);
}

.audio-playlist-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audio-playlist-item--active {
  background: var(--primary-weak);
  color: var(--primary);
}
</style>
