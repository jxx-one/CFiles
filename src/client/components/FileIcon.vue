<script setup lang="ts">
import { computed } from 'vue'
import type { FileEntry } from '../../shared/types'
import { entryColor, entryIcon } from '../lib/format'

const props = defineProps<{
  entry: FileEntry
  size?: number | string
}>()

const icon = computed(() => entryIcon(props.entry))
const color = computed(() => entryColor(props.entry))
</script>

<template>
  <v-icon
    :icon="icon"
    :size="size ?? 24"
    :color="color"
    data-testid="file-icon"
  />
</template>
