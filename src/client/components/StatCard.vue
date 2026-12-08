<script setup lang="ts">
import Icon from './ui/Icon.vue'

withDefaults(
  defineProps<{
    /** 大数字或主值 */
    value?: string | number
    /** 说明文字 */
    hint?: string
    /** 标题 */
    label: string
    icon?: string
    /** 单位（次要色，跟数字基线对齐） */
    unit?: string
  }>(),
  {
    icon: 'mdi-chart-box-outline',
    hint: '',
    unit: '',
    value: '--',
  },
)
</script>

<template>
  <div class="stat-card" data-testid="stat-card">
    <div class="stat-head">
      <span class="stat-label">{{ label }}</span>
      <span class="stat-icon"><Icon :icon="icon" :size="16" /></span>
    </div>
    <div class="stat-value num">
      {{ value }}<span v-if="unit" class="stat-unit">{{ unit }}</span>
    </div>
    <div v-if="hint" class="stat-hint">{{ hint }}</div>
    <div v-if="$slots.default" class="stat-extra"><slot /></div>
  </div>
</template>

<style scoped>
.stat-card {
  min-width: 0;
  padding: 16px 20px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
}

.stat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.stat-label {
  font-size: 13px;
  color: var(--text-2);
}

.stat-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: var(--primary-weak);
  color: var(--primary);
}

.stat-value {
  margin-top: 10px;
  font-size: 28px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--text-1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stat-unit {
  margin-left: 4px;
  font-size: 13px;
  font-weight: 400;
  color: var(--text-3);
}

.stat-hint {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-3);
}

.stat-extra {
  margin-top: 12px;
}
</style>
