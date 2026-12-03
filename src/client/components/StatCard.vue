<script setup lang="ts">
withDefaults(
  defineProps<{
    icon: string
    label: string
    value: string | number
    hint?: string
  }>(),
  {
    hint: '',
  },
)
</script>

<template>
  <v-card variant="tonal" class="pa-4 h-100" data-testid="stat-card">
    <div class="d-flex align-center ga-3">
      <v-icon :icon="icon" size="36" color="primary" />
      <div>
        <div class="text-caption text-medium-emphasis">{{ label }}</div>
        <div class="text-h6 font-weight-bold">{{ value }}</div>
      </div>
    </div>
    <div v-if="hint" class="text-caption text-medium-emphasis mt-2">
      {{ hint }}
    </div>
  </v-card>
</template>
