<script setup lang="ts">
/**
 * 线性图标统一入口：内部用 MDI 字体图标（项目原有图标名都是 mdi-*），
 * 只负责尺寸与颜色，不引入 emoji。
 */
withDefaults(
  defineProps<{
    icon?: string
    size?: number | string
  }>(),
  {
    icon: 'mdi-circle-outline',
    size: 18,
  },
)
</script>

<template>
  <i
    class="mdi icon"
    :class="[icon, `icon-${size}`]"
    :style="{ '--icon-size': `${size}px` }"
    aria-hidden="true"
  />
</template>

<style scoped>
.icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--icon-size);
  line-height: 1;
  flex: none;
  color: inherit;
}
</style>
