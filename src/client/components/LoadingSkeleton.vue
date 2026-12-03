<script setup lang="ts">
withDefaults(
  defineProps<{
    rows?: number
  }>(),
  {
    rows: 5,
  },
)
</script>

<template>
  <div data-testid="loading-skeleton" aria-busy="true" aria-label="加载中">
    <v-skeleton-loader
      v-for="row in rows"
      :key="row"
      type="list-item-two-line"
      class="mb-1"
    />
  </div>
</template>
