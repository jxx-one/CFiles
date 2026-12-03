<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDisplay, useTheme } from 'vuetify'
import { useAuthStore } from '../stores/auth'
import { useSettingsStore } from '../stores/settings'
import { toggleTheme } from '../theme'

const RAIL_STORAGE_KEY = 'cfiles.admin.rail'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const settingsStore = useSettingsStore()
const display = useDisplay()
const theme = useTheme()

function readRailPreference(): boolean {
  try {
    return window.localStorage.getItem(RAIL_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

const rail = ref(readRailPreference())
const drawer = ref(display.mdAndUp.value)
const searchQuery = ref('')

/** 顶栏搜索：只提交非空关键词，条件放进路由便于分享和刷新。 */
function submitSearch(): void {
  const q = searchQuery.value.trim()
  if (q === '') {
    return
  }
  void router.push({ path: '/search', query: { q } })
}

watch(rail, (collapsed) => {
  try {
    window.localStorage.setItem(RAIL_STORAGE_KEY, collapsed ? '1' : '0')
  } catch {
    // 隐私模式等无法写入时忽略，折叠功能本身仍然可用。
  }
})

function toggleNavigation() {
  if (display.mdAndUp.value) {
    rail.value = !rail.value
  } else {
    drawer.value = !drawer.value
  }
}

const title = computed(() =>
  typeof route.meta.title === 'string' ? route.meta.title : 'CFiles',
)

const siteTitle = computed(() => settingsStore.effective.title || 'CFiles')

const isDark = computed(() => theme.global.name.value === 'dark')

const logoUrl = computed(() => {
  const logo = settingsStore.effective.logo
  return isDark.value ? logo.dark : logo.light
})

const navItems = [
  { to: '/', label: '概览', icon: 'mdi-view-dashboard-outline' },
  { to: '/files', label: '文件', icon: 'mdi-folder-outline' },
  { to: '/public', label: '公开目录', icon: 'mdi-earth' },
  { to: '/settings', label: '站点设置', icon: 'mdi-cog-outline' },
  { to: '/webdav', label: 'WebDAV', icon: 'mdi-server-network' },
  { to: '/system', label: '系统信息', icon: 'mdi-information-outline' },
]

async function handleLogout() {
  await auth.logout()
  await router.replace('/login')
}

/** 手动切换明暗主题并写入 localStorage。 */
function handleToggleTheme(): void {
  toggleTheme(theme)
}
</script>

<template>
  <v-navigation-drawer
    v-model="drawer"
    v-model:rail="rail"
    class="cfiles-glass-appbar"
    :permanent="display.mdAndUp.value"
    :width="240"
    :rail-width="64"
  >
    <div class="d-flex align-center ga-3 px-4" style="height: 64px">
      <img
        v-if="logoUrl"
        :src="logoUrl"
        alt="站点 Logo"
        height="28"
        class="flex-shrink-0"
      />
      <v-icon v-else icon="mdi-cloud" color="primary" size="28" />
      <span v-if="!rail" class="text-h6 font-weight-bold text-truncate">
        {{ siteTitle }}
      </span>
    </div>

    <v-divider />

    <v-list nav density="comfortable">
      <v-list-item
        v-for="item in navItems"
        :key="item.to"
        :to="item.to"
        :prepend-icon="item.icon"
        :title="item.label"
        exact
      />
    </v-list>
  </v-navigation-drawer>

  <v-app-bar flat border class="cfiles-glass-appbar">
    <v-app-bar-nav-icon
      :aria-label="rail ? '展开侧边栏' : '收起侧边栏'"
      @click="toggleNavigation"
    />
    <v-app-bar-title>{{ title }}</v-app-bar-title>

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
        data-testid="admin-search"
        @keydown.enter="submitSearch"
      />
      <v-btn
        icon="mdi-magnify"
        variant="text"
        aria-label="搜索"
        title="搜索"
        data-testid="admin-search-button"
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
      data-testid="admin-search-icon"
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

    <v-menu location="bottom end">
      <template #activator="{ props }">
        <v-btn
          v-bind="props"
          icon="mdi-account-circle"
          variant="text"
          aria-label="用户菜单"
        />
      </template>
      <v-list>
        <v-list-item
          prepend-icon="mdi-logout"
          title="退出登录"
          @click="handleLogout"
        />
      </v-list>
    </v-menu>
  </v-app-bar>

  <v-main>
    <slot />
  </v-main>
</template>
