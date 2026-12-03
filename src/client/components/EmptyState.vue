<script setup lang="ts">
withDefaults(
  defineProps<{
    title: string
    description?: string
    icon?: string
  }>(),
  {
    description: '',
    icon: 'mdi-folder-open-outline',
  },
)
</script>

<template>
  <v-card variant="tonal" class="pa-8 text-center" data-testid="empty-state">
    <v-icon :icon="icon" size="48" class="mb-3" />
    <div class="text-h6">{{ title }}</div>
    <p v-if="description" class="text-body-2 text-medium-emphasis mt-2">
      {{ description }}
    </p>
    <div v-if="$slots.default" class="mt-4">
      <slot />
    </div>
  </v-card>
</template>
