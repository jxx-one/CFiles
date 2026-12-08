<script setup lang="ts">
import { computed } from 'vue'
import type { FileEntry } from '../../shared/types'

const props = defineProps<{
  entry: FileEntry
}>()

const label = computed(() => {
  if (props.entry.isPublic) {
    return '公开'
  }
  if (props.entry.inheritedPublic) {
    return '继承公开'
  }
  return ''
})

const tone = computed(() => (props.entry.isPublic ? 'tag--success' : 'tag--info'))
</script>

<template>
  <span v-if="label" class="tag" :class="tone" data-testid="public-badge">
    {{ label }}
  </span>
</template>
