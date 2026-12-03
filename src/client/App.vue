<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useTheme } from 'vuetify'
import AdminLayout from './layouts/AdminLayout.vue'
import GuestLayout from './layouts/GuestLayout.vue'
import { useAuthStore } from './stores/auth'
import { useSettingsStore } from './stores/settings'
import { applyCssVars, applyTheme, cssUrl, readThemePreference } from './theme'

const route = useRoute()
const auth = useAuthStore()
const settingsStore = useSettingsStore()
const theme = useTheme()

const layout = computed(() =>
  auth.isAdmin && route.path !== '/login' ? AdminLayout : GuestLayout,
)

// 站点设置一变化（启动初始化、保存、恢复默认）就同步主题和 CSS 变量。
watch(
  () => settingsStore.settings,
  (settings) => {
    applyTheme(theme, settings)
    applyCssVars(settings)
  },
  { deep: true, immediate: true },
)

// 没有手选主题且站点设置为“跟随系统”时，系统明暗变化要实时生效；
// 一旦用户手动切换过，就不再被系统设置覆盖。
let systemThemeQuery: MediaQueryList | null = null

function handleSystemThemeChange(event: MediaQueryListEvent): void {
  if (readThemePreference() !== null) {
    return
  }
  if (settingsStore.settings.defaultTheme !== 'system') {
    return
  }
  theme.change(event.matches ? 'dark' : 'light')
}

onMounted(() => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return
  }
  systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
  systemThemeQuery.addEventListener('change', handleSystemThemeChange)
})

onUnmounted(() => {
  systemThemeQuery?.removeEventListener('change', handleSystemThemeChange)
  systemThemeQuery = null
})

// 背景图跟随当前实际生效的浅色/深色主题。
const appStyle = computed<Record<string, string>>(() => {
  const settings = settingsStore.effective
  const background =
    theme.global.name.value === 'dark'
      ? settings.background.dark
      : settings.background.light

  if (background === '') {
    return {}
  }
  const style: Record<string, string> = {
    backgroundImage: cssUrl(background),
    backgroundSize: 'cover',
    backgroundAttachment: 'fixed',
  }
  return style
})
</script>

<template>
  <v-app :style="appStyle">
    <component :is="layout">
      <router-view />
    </component>
  </v-app>
</template>

<style>
/*
 * 毛玻璃效果统一放在这里，Task 14/17 的文件列表和预览可直接复用：
 * 变量是 0–1 的小数，0 表示完全不透明，1 表示完全透明 + 背景模糊。
 */
.cfiles-glass-appbar {
  background-color: rgba(
    var(--v-theme-surface),
    calc(1 - var(--cfiles-glass-appbar, 0))
  ) !important;
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
}

.cfiles-glass-filelist {
  background-color: rgba(
    var(--v-theme-surface),
    calc(1 - var(--cfiles-glass-filelist, 0))
  ) !important;
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
}

.cfiles-glass-preview {
  background-color: rgba(
    var(--v-theme-surface),
    calc(1 - var(--cfiles-glass-preview, 0))
  ) !important;
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
}
</style>
