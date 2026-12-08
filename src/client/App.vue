<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppShell from './layouts/AppShell.vue'
import GuestLayout from './layouts/GuestLayout.vue'
import { useAuthStore } from './stores/auth'
import { useSettingsStore } from './stores/settings'
import { applyCssVars, useTheme } from './theme'

const route = useRoute()
const auth = useAuthStore()
const settingsStore = useSettingsStore()
const theme = useTheme()

const layout = computed(() =>
  auth.isAdmin && route.path !== '/login' ? AppShell : GuestLayout,
)

// 站点设置一变化（启动初始化、保存、恢复默认）就同步 CSS 变量与背景。
watch(
  () => settingsStore.settings,
  (settings) => {
    applyCssVars(settings)
  },
  { deep: true, immediate: true },
)

// 主题切换时品牌色与背景图也要跟着换成对应主题那一组。
watch(
  () => theme.resolved.value,
  () => {
    applyCssVars(settingsStore.effective)
  },
)

// 背景图跟随当前实际生效的浅色/深色主题。
const appStyle = computed(() => {
  const settings = settingsStore.effective
  const background =
    theme.isDark.value ? settings.background.dark : settings.background.light
  const style: Record<string, string> = {}
  if (background !== '') {
    style['--cfiles-page-bg'] = `url(${JSON.stringify(background)})`
  }
  return style
})

// 系统明暗变化由 theme.ts 统一监听，这里不需要重复处理。
onMounted(() => {
  applyCssVars(settingsStore.effective)
})

onUnmounted(() => {
  // 无需清理：监听器由 theme.ts 持有。
})
</script>

<template>
  <div class="app-root" :style="appStyle">
    <div class="app-bg" aria-hidden="true" />
    <component :is="layout">
      <router-view />
    </component>
  </div>
</template>

<style scoped>
.app-root {
  position: relative;
  min-height: 100vh;
}

/* 背景图单独一层，避免覆盖内容和拦截点击。 */
.app-bg {
  position: fixed;
  inset: 0;
  z-index: 0;
  background-image: var(--cfiles-page-bg, none);
  background-size: cover;
  background-position: center;
  pointer-events: none;
}
</style>
