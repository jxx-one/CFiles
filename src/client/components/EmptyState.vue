<script setup lang="ts">
import Icon from './ui/Icon.vue'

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
  <div class="empty-state" data-testid="empty-state">
    <span class="empty-icon"><Icon :icon="icon" :size="40" /></span>
    <div class="empty-title">{{ title }}</div>
    <p v-if="description" class="empty-desc">{{ description }}</p>
    <div v-if="$slots.default" class="empty-actions">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 48px 20px;
  text-align: center;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}

.empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  margin-bottom: 16px;
  border-radius: 50%;
  background: var(--bg-subtle);
  color: var(--text-3);
}

.empty-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}

.empty-desc {
  margin-top: 6px;
  max-width: 380px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-3);
  text-wrap: pretty;
}

.empty-actions {
  margin-top: 16px;
}
</style>
