<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useTheme } from 'vuetify'
import { useAuthStore } from '../stores/auth'
import { useSettingsStore } from '../stores/settings'
import { toggleTheme } from '../theme'

const auth = useAuthStore()
const settingsStore = useSettingsStore()
const theme = useTheme()
const router = useRouter()

const searchQuery = ref('')

/** 顶栏搜索：只提交非空关键词，条件放进路由便于分享和刷新。 */
function submitSearch(): void {
  const q = searchQuery.value.trim()
  if (q === '') {
    return
  }
  void router.push({ path: '/search', query: { q } })
}

const siteTitle = computed(() => settingsStore.effective.title || 'CFiles')

const isDark = computed(() => theme.global.name.value === 'dark')

const logoUrl = computed(() => {
  const logo = settingsStore.effective.logo
  return isDark.value ? logo.dark : logo.light
})

const footer = computed(() => settingsStore.effective.footer)

/** 手动切换明暗主题并写入 localStorage。 */
function handleToggleTheme(): void {
  toggleTheme(theme)
}
</script>

<template>
  <v-app-bar flat border class="cfiles-glass-appbar">
    <v-app-bar-title>
      <router-link
        to="/"
        class="d-inline-flex align-center ga-2 text-decoration-none text-high-emphasis"
      >
        <img
          v-if="logoUrl"
          :src="logoUrl"
          alt="站点 Logo"
          height="24"
          class="flex-shrink-0"
        />
        <v-icon v-else icon="mdi-cloud" color="primary" size="24" />
        <span>{{ siteTitle }}</span>
      </router-link>
    </v-app-bar-title>

    <v-spacer />

    <div class="d-none d-sm-flex align-center ga-2 me-2">
      <v-text-field
        v-model="searchQuery"
        density="compact"
        variant="solo-inverted"
        flat
        hide-details
        placeholder="搜索"
        prepend-inner-icon="mdi-magnify"
        style="max-width: 240px"
        data-testid="guest-search"
        @keydown.enter="submitSearch"
      />
      <v-btn
        icon="mdi-magnify"
        variant="text"
        aria-label="搜索"
        title="搜索"
        data-testid="guest-search-button"
        @click="submitSearch"
      />
    </div>
    <v-btn
      class="d-sm-none"
      icon="mdi-magnify"
      variant="text"
      aria-label="搜索"
      title="搜索"
      to="/search"
      data-testid="guest-search-icon"
    />

    <v-btn
      icon
      variant="text"
      :aria-label="isDark ? '切换到浅色模式' : '切换到深色模式'"
      :title="isDark ? '切换到浅色模式' : '切换到深色模式'"
      data-testid="theme-toggle"
      @click="handleToggleTheme"
    >
      <v-icon :icon="isDark ? 'mdi-weather-sunny' : 'mdi-weather-night'" />
    </v-btn>

    <v-btn
      v-if="auth.isAdmin"
      to="/"
      variant="text"
      prepend-icon="mdi-view-dashboard"
    >
      进入后台
    </v-btn>
    <v-btn
      v-else
      to="/login"
      variant="text"
      prepend-icon="mdi-login"
    >
      管理员登录
    </v-btn>
  </v-app-bar>

  <v-main>
    <slot />
  </v-main>

  <v-footer v-if="footer" app class="text-caption text-medium-emphasis">
    <span style="white-space: pre-wrap">{{ footer }}</span>
  </v-footer>
</template>
