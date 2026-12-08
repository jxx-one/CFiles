<script setup lang="ts">
import { computed } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryPath } from '../lib/path'

const props = defineProps<{
  entry: FileEntry
}>()

const src = computed(() => entryPath(props.entry))
</script>

<template>
  <div class="pdf-preview" data-testid="pdf-preview">
    <iframe
      :src="src"
      :title="`PDF 预览：${props.entry.name}`"
      class="pdf-frame"
    />
  </div>
</template>

<style scoped>
.pdf-preview {
  height: 100%;
  min-height: 60vh;
}

.pdf-frame {
  width: 100%;
  height: calc(70vh - 32px);
  min-height: 60vh;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}
</style>
