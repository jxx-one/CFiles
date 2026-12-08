<script setup lang="ts">
withDefaults(
  defineProps<{
    rows?: number
    /** 骨架形状：列表行 / 卡片 / 表格行 */
    variant?: 'list' | 'card' | 'table'
  }>(),
  {
    rows: 5,
    variant: 'list',
  },
)
</script>

<template>
  <div
    class="skeleton"
    :class="`skeleton--${variant}`"
    data-testid="loading-skeleton"
    aria-busy="true"
    aria-label="加载中"
  >
    <div v-for="row in rows" :key="row" class="sk-row">
      <span v-if="variant !== 'card'" class="sk-avatar" />
      <div class="sk-lines">
        <span class="sk-line sk-line--wide" />
        <span class="sk-line sk-line--narrow" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.skeleton {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sk-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.skeleton--card .sk-row {
  flex-direction: column;
  align-items: stretch;
  min-height: 96px;
  justify-content: center;
  border-radius: var(--radius-lg);
}

.sk-avatar {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--bg-hover);
  flex: none;
  animation: pulse 1.4s ease-in-out infinite;
}

.sk-lines {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.sk-line {
  height: 10px;
  border-radius: 4px;
  background: var(--bg-hover);
  animation: pulse 1.4s ease-in-out infinite;
}

.sk-line--wide {
  width: 60%;
}

.sk-line--narrow {
  width: 32%;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sk-avatar,
  .sk-line {
    animation: none;
  }
}
</style>
