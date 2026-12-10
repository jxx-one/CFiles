<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import Icon from '../components/ui/Icon.vue'
import { renderFooter } from '../lib/preview'
import { useAuthStore } from '../stores/auth'
import { useSettingsStore } from '../stores/settings'
import { useTheme } from '../theme'

const auth = useAuthStore()
const settingsStore = useSettingsStore()
const router = useRouter()
const { mode, cycle, isDark } = useTheme()

const siteTitle = computed(() => settingsStore.effective.title || '云窝窝')
const footer = computed(() => settingsStore.effective.footer)
/** 页脚允许写简单 HTML（居中段落等），渲染前做白名单清洗。 */
const footerHtml = computed(() => renderFooter(footer.value))

const logoUrl = computed(() => {
  const logo = settingsStore.effective.logo
  return isDark.value ? logo.dark : logo.light
})

const themeIcon = computed(() => {
  if (mode.value === 'light') return 'mdi-weather-sunny'
  if (mode.value === 'dark') return 'mdi-weather-night'
  return 'mdi-monitor'
})

const themeLabel = computed(() => {
  if (mode.value === 'light') return '浅色模式（点击切深色）'
  if (mode.value === 'dark') return '深色模式（点击切自动）'
  return '跟随系统（点击切浅色）'
})

const searchQuery = ref('')

function submitSearch(): void {
  const q = searchQuery.value.trim()
  if (q === '') {
    return
  }
  void router.push({ path: '/search', query: { q } })
}
</script>

<template>
  <div class="guest-shell">
    <header class="guest-topbar">
      <router-link to="/" class="brand">
        <img v-if="logoUrl" :src="logoUrl" alt="" class="brand-img" />
        <Icon v-else icon="mdi-cloud" :size="24" class="brand-mark" />
        <span class="brand-text">{{ siteTitle }}</span>
      </router-link>

      <div class="spacer" />

      <div class="guest-search">
        <Icon icon="mdi-magnify" :size="16" class="guest-search-icon" />
        <input
          v-model="searchQuery"
          type="search"
          placeholder="搜索文件"
          aria-label="搜索文件"
          data-testid="guest-search"
          @keydown.enter="submitSearch"
        />
        <button
          type="button"
          class="search-btn"
          aria-label="搜索"
          title="搜索"
          data-testid="guest-search-button"
          @click="submitSearch"
        >
          <Icon icon="mdi-magnify" :size="15" />
        </button>
      </div>

      <button
        type="button"
        class="icon-btn"
        :aria-label="themeLabel"
        :title="themeLabel"
        data-testid="theme-toggle"
        @click="cycle()"
      >
        <Icon :icon="themeIcon" :size="18" />
      </button>

      <router-link v-if="auth.isAdmin" to="/" class="ghost-btn">
        进入后台
      </router-link>
      <router-link v-else to="/login" class="ghost-btn">
        管理员登录
      </router-link>
    </header>

    <main class="guest-main">
      <slot />
    </main>

    <footer v-if="footer" class="guest-footer">
      <!-- 页脚允许写居中段落这类简单 HTML；renderFooter 已做白名单清洗。 -->
      <div class="footer-text" data-testid="site-footer" v-html="footerHtml" />
    </footer>
  </div>
</template>

<style scoped>
.guest-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: var(--bg-page);
}

.guest-topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--topbar-h);
  padding: 0 20px;
  background: color-mix(in srgb, var(--bg-card) 92%, transparent);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--border);
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--text-1);
  text-decoration: none;
  min-width: 0;
}

.brand-img {
  height: 22px;
  width: auto;
}

.brand-mark {
  color: var(--primary);
}

.brand-text {
  font-size: 16px;
  font-weight: 600;
  white-space: nowrap;
}

.spacer {
  flex: 1;
}

.guest-search {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-subtle);
}

.guest-search:focus-within {
  border-color: var(--primary);
  background: var(--bg-card);
}

.guest-search-icon {
  color: var(--text-3);
}

.guest-search input {
  width: 160px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text-1);
  font-family: inherit;
  font-size: 13px;
}

.search-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.search-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.ghost-btn {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-1);
  font-size: 13px;
  text-decoration: none;
  white-space: nowrap;
}

.ghost-btn:hover {
  border-color: var(--primary);
  color: var(--primary);
}

.guest-main {
  flex: 1;
  min-width: 0;
  padding: 20px;
}

.guest-footer {
  padding: 16px 20px;
  border-top: 1px solid var(--border);
  background: var(--bg-card);
  color: var(--text-3);
  font-size: 12px;
  text-align: center;
}

.footer-text {
  overflow-wrap: anywhere;
}

/* 页脚允许简单 HTML：抹掉段落默认外边距，链接跟随主题色。 */
.footer-text :deep(p) {
  margin: 0;
}

.footer-text :deep(a) {
  color: var(--primary);
  text-decoration: none;
}

.footer-text :deep(a:hover) {
  text-decoration: underline;
}

.footer-text :deep(img) {
  max-height: 20px;
  vertical-align: -4px;
}

@media (max-width: 599px) {
  .guest-search {
    display: none;
  }
}
</style>
