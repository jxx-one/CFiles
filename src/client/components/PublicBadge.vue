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
</script>

<template>
  <v-chip
    v-if="label"
    :color="entry.isPublic ? 'success' : 'info'"
    size="x-small"
    variant="tonal"
    label
    data-testid="public-badge"
  >
    {{ label }}
  </v-chip>
</template>
