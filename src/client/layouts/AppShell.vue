<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../components/ui/Icon.vue'
import { useAppStore } from '../stores/app'
import { useAuthStore } from '../stores/auth'
import { useSettingsStore } from '../stores/settings'
import { useTheme } from '../theme'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const settingsStore = useSettingsStore()
const app = useAppStore()
const { mode, cycle } = useTheme()

const siteTitle = computed(() => settingsStore.effective.title || '云窝窝')

/** 顶栏搜索：只提交非空关键词，条件放进路由便于分享和刷新。 */
const searchQuery = ref('')

function submitSearch(): void {
  const q = searchQuery.value.trim()
  if (q === '') {
    return
  }
  void router.push({ path: '/search', query: { q } })
  searchQuery.value = ''
}

/** 当前生效的明暗，决定用哪一张 Logo。 */
const isDark = computed(
  () => document.documentElement.dataset.theme === 'dark',
)

/**
 * 主题按钮：三态循环 light → dark → auto。
 * 图标与 tooltip 同步：tooltip 写下一步动作。
 */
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

const currentModeName = computed(() => {
  if (mode.value === 'light') return '浅色模式'
  if (mode.value === 'dark') return '深色模式'
  return '跟随系统'
})

const logoUrl = computed(() => {
  const logo = settingsStore.effective.logo
  return isDark.value ? logo.dark : logo.light
})

const menus = [
  {
    group: '导航',
    items: [
      { path: '/', title: '总览', icon: 'mdi-view-dashboard-outline' },
      { path: '/files', title: '文件', icon: 'mdi-folder-outline' },
      { path: '/search', title: '搜索', icon: 'mdi-magnify' },
    ],
  },
  {
    group: '管理',
    items: [
      { path: '/public', title: '公开目录', icon: 'mdi-earth' },
      { path: '/shares', title: '分享记录', icon: 'mdi-share-variant-outline' },
      { path: '/readmes', title: '目录说明', icon: 'mdi-book-open-variant' },
      { path: '/webdav', title: 'WebDAV', icon: 'mdi-server-network' },
      { path: '/system', title: '系统信息', icon: 'mdi-information-outline' },
      { path: '/settings', title: '站点设置', icon: 'mdi-cog-outline' },
    ],
  },
]

const breadcrumb = computed(() => {
  const title =
    typeof route.meta.title === 'string' ? route.meta.title : '总览'
  // 第一段跟随站点标题（默认「云窝窝」），管理员改了标题后面包屑一起变。
  return [siteTitle.value, title]
})

const isActive = (path: string): boolean => {
  if (path === '/') {
    return route.path === '/'
  }
  return route.path === path || route.path.startsWith(`${path}/`)
}

function handleCycleTheme(): void {
  cycle()
}

async function handleLogout(): Promise<void> {
  await auth.logout()
  await router.replace('/login')
}

/* --------------------------- 窄屏抽屉式导航 --------------------------- */

/**
 * 屏幕窄于 768px 时侧栏不常驻，改成从左侧滑出的抽屉。
 * 之前这里只是把侧栏 display:none，结果手机上没有任何页面入口，
 * 管理员登录后无法切换页面。
 */
const NARROW_QUERY = '(max-width: 767px)'

const isNarrow = ref(false)
const mobileNavOpen = ref(false)

let narrowMedia: MediaQueryList | null = null

function syncNarrow(matches: boolean): void {
  isNarrow.value = matches
  // 回到宽屏就收起抽屉，避免它和常驻侧栏同时出现。
  if (!matches) {
    mobileNavOpen.value = false
  }
}

/** 抽屉里始终显示文字，不受桌面端折叠偏好的影响。 */
const showLabels = computed(() => !app.collapsed || isNarrow.value)

/* --------------------------- 键盘：Ctrl K 搜索 --------------------------- */

function handleKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    void router.push('/search')
    return
  }

  // Esc 收起手机抽屉。
  if (event.key === 'Escape' && mobileNavOpen.value) {
    mobileNavOpen.value = false
  }
}

const handleNarrowChange = (event: MediaQueryListEvent): void => {
  syncNarrow(event.matches)
}

onMounted(() => {
  document.addEventListener('keydown', handleKeydown)

  if (typeof window.matchMedia === 'function') {
    narrowMedia = window.matchMedia(NARROW_QUERY)
    syncNarrow(narrowMedia.matches)
    narrowMedia.addEventListener('change', handleNarrowChange)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeydown)
  narrowMedia?.removeEventListener('change', handleNarrowChange)
  // 卸载时把抽屉可能加上的滚动锁解掉，避免退出登录后页面滚不动。
  document.body.style.overflow = ''
})

// 抽屉展开时锁住背景滚动，避免手指滑动带着页面一起跑。
watch(mobileNavOpen, (open) => {
  document.body.style.overflow = open ? 'hidden' : ''
})

// 路由变化时同步页签：同一路径不重复添加；顺手收起手机抽屉。
watch(
  () => route.fullPath,
  () => {
    app.syncRoute(route)
    mobileNavOpen.value = false
  },
  { immediate: true },
)

/** 关闭页签：若关闭的是当前页，跳到左邻。 */
function handleCloseTab(path: string): void {
  const next = app.closeTab(path)
  if (next !== null) {
    void router.push(next)
  }
}

/** 刷新 = 重挂载 router-view，不整页 reload。 */
function refresh(): void {
  const icon = document.querySelector('.refresh-icon')
  icon?.classList.add('is-spinning')
  window.setTimeout(() => icon?.classList.remove('is-spinning'), 600)
  app.reload()
}
</script>

<template>
  <div class="app-shell" :class="{ 'is-collapsed': app.collapsed }">
    <!-- 侧栏（窄屏时是滑出抽屉） -->
    <aside class="sidebar" :class="{ 'is-mobile-open': mobileNavOpen }">
      <div class="logo">
        <router-link to="/" class="logo-link">
          <img v-if="logoUrl" :src="logoUrl" alt="" class="logo-img" />
          <Icon v-else icon="mdi-cloud" :size="24" class="logo-mark" />
          <span v-show="showLabels" class="logo-text">{{ siteTitle }}</span>
        </router-link>
        <button
          v-if="isNarrow"
          type="button"
          class="icon-btn drawer-close"
          aria-label="关闭导航菜单"
          data-testid="nav-close"
          @click="mobileNavOpen = false"
        >
          <Icon icon="mdi-close" :size="18" />
        </button>
      </div>

      <nav class="menu">
        <div v-for="group in menus" :key="group.group" class="menu-group">
          <div v-show="showLabels" class="menu-group-title">
            {{ group.group }}
          </div>
          <router-link
            v-for="item in group.items"
            :key="item.path"
            :to="item.path"
            class="menu-item"
            :class="{ 'is-active': isActive(item.path) }"
            :title="showLabels ? undefined : item.title"
          >
            <Icon :icon="item.icon" :size="18" />
            <span v-show="showLabels" class="menu-text">{{ item.title }}</span>
          </router-link>
        </div>
      </nav>

      <div class="sidebar-foot">
        <button
          type="button"
          class="icon-btn collapse-toggle"
          :aria-label="app.collapsed ? '展开侧边栏' : '收起侧边栏'"
          :title="app.collapsed ? '展开侧边栏' : '收起侧边栏'"
          @click="app.toggleCollapsed()"
        >
          <Icon :icon="app.collapsed ? 'mdi-chevron-right' : 'mdi-chevron-left'" :size="18" />
        </button>
        <span v-show="showLabels" class="version">v1.0</span>
      </div>
    </aside>

    <!-- 抽屉展开时的遮罩，点一下收起 -->
    <div
      v-if="mobileNavOpen"
      class="nav-backdrop"
      data-testid="nav-backdrop"
      aria-hidden="true"
      @click="mobileNavOpen = false"
    />

    <!-- 主区域 -->
    <div class="main">
      <header class="topbar">
        <!-- 窄屏没有常驻侧栏，靠这个按钮打开抽屉导航 -->
        <button
          type="button"
          class="icon-btn nav-toggle"
          :aria-label="mobileNavOpen ? '关闭导航菜单' : '打开导航菜单'"
          :aria-expanded="mobileNavOpen"
          data-testid="nav-toggle"
          @click="mobileNavOpen = !mobileNavOpen"
        >
          <Icon :icon="mobileNavOpen ? 'mdi-close' : 'mdi-menu'" :size="20" />
        </button>

        <button
          type="button"
          class="icon-btn refresh-toggle"
          aria-label="刷新页面数据"
          title="刷新"
          @click="refresh"
        >
          <Icon icon="mdi-refresh" :size="18" class="refresh-icon" />
        </button>

        <nav class="breadcrumb" aria-label="面包屑">
          <span class="crumb">{{ breadcrumb[0] }}</span>
          <Icon icon="mdi-chevron-right" :size="14" class="crumb-sep" />
          <span class="crumb is-last">{{ breadcrumb[1] }}</span>
        </nav>

        <div class="spacer" />

        <div class="search-trigger" data-testid="admin-search">
          <Icon icon="mdi-magnify" :size="16" class="search-icon" />
          <input
            v-model="searchQuery"
            type="search"
            class="search-input"
            placeholder="搜索文件"
            aria-label="搜索文件"
            @keydown.enter="submitSearch"
          />
          <kbd>Ctrl K</kbd>
        </div>

        <button
          type="button"
          class="icon-btn"
          aria-label="搜索"
          title="搜索"
          data-testid="admin-search-icon"
          @click="submitSearch"
        >
          <Icon icon="mdi-magnify" :size="18" />
        </button>

        <button
          type="button"
          class="icon-btn"
          :aria-label="currentModeName"
          :title="themeLabel"
          data-testid="theme-toggle"
          @click="handleCycleTheme"
        >
          <Icon :icon="themeIcon" :size="18" />
        </button>

        <el-dropdown trigger="click" placement="bottom-end">
          <button type="button" class="user-chip" aria-label="用户菜单">
            <span class="avatar">A</span>
            <span class="user-name">管理员</span>
            <Icon icon="mdi-chevron-down" :size="14" />
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="router.push('/settings')">
                <Icon icon="mdi-cog-outline" :size="16" class="dd-icon" />
                站点设置
              </el-dropdown-item>
              <el-dropdown-item divided @click="handleLogout">
                <Icon icon="mdi-logout" :size="16" class="dd-icon" />
                退出登录
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </header>

      <!-- 页签栏 -->
      <div class="tabbar">
        <div
          v-for="tab in app.tabs"
          :key="tab.key"
          class="tab"
          :class="{ 'is-active': tab.key === app.activeKey }"
          @click="router.push(tab.path)"
        >
          <span class="tab-title">{{ tab.title }}</span>
          <button
            v-if="tab.closable"
            type="button"
            class="tab-close"
            aria-label="关闭页签"
            @click.stop="handleCloseTab(tab.path)"
          >
            ×
          </button>
        </div>
        <div class="spacer" />
        <el-dropdown trigger="click" placement="bottom-end">
          <button type="button" class="icon-btn" aria-label="页签操作" title="页签操作">
            <Icon icon="mdi-chevron-down" :size="16" />
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="app.closeOthers(route.path)">
                关闭其他
              </el-dropdown-item>
              <el-dropdown-item @click="router.push(app.closeAll())">
                关闭全部
              </el-dropdown-item>
              <el-dropdown-item divided @click="app.reload()">
                刷新当前
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>

      <main class="content">
        <div :key="app.viewKey" class="view-root"><slot /></div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  display: block;
  min-height: 100vh;
  background: var(--bg-page);
}

.app-shell.is-collapsed {
  --sidebar-w: var(--sidebar-w-collapsed);
}

/* -------------------------------- 侧栏 -------------------------------- */

.sidebar {
  position: fixed;
  inset: 0 auto 0 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  width: var(--sidebar-w);
  background: var(--bg-card);
  border-right: 1px solid var(--border);
  overflow: hidden;
  transition: width 0.2s ease;
}

.logo {
  display: flex;
  align-items: center;
  height: var(--topbar-h);
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
}

.logo-link {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  color: var(--text-1);
  text-decoration: none;
}

.logo-img {
  height: 24px;
  width: auto;
  flex: none;
}

.logo-mark {
  color: var(--primary);
}

.logo-text {
  font-size: 16px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.menu {
  flex: 1;
  padding: 12px 12px 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.menu-group + .menu-group {
  margin-top: 16px;
}

.menu-group-title {
  padding: 0 8px;
  margin-bottom: 6px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-3);
  white-space: nowrap;
}

.menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 12px;
  margin-bottom: 2px;
  border-radius: 8px;
  color: var(--text-2);
  font-size: 14px;
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.menu-item:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.menu-item.is-active {
  background: var(--primary-weak);
  color: var(--primary);
  font-weight: 600;
}

.menu-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.sidebar-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px;
  border-top: 1px solid var(--border);
}

.version {
  font-size: 12px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* -------------------------------- 主区 -------------------------------- */

.main {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  margin-left: var(--sidebar-w);
  transition: margin-left 0.2s ease;
}

.topbar {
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

.spacer {
  flex: 1;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.icon-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.refresh-icon.is-spinning {
  animation: spin 0.6s linear;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.breadcrumb {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: 4px;
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
}

.crumb.is-last {
  color: var(--text-1);
  font-weight: 500;
}

.crumb-sep {
  color: var(--text-3);
}

.search-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-subtle);
  color: var(--text-3);
  font-size: 13px;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.search-trigger:focus-within {
  background: var(--bg-card);
  border-color: var(--primary);
}

.search-icon {
  flex: none;
}

.search-input {
  width: 118px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text-1);
  font-family: inherit;
  font-size: 13px;
}

.search-input::placeholder {
  color: var(--text-3);
}

kbd {
  padding: 1px 5px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  background: var(--bg-card);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-3);
}

.user-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 6px 0 4px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.user-chip:hover {
  background: var(--bg-hover);
}

.avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--grad-primary);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
}

.user-name {
  font-size: 13px;
  color: var(--text-1);
}

.dd-icon {
  margin-right: 8px;
  color: var(--text-3);
}

/* ------------------------------- 页签栏 ------------------------------- */

.tabbar {
  position: sticky;
  top: var(--topbar-h);
  z-index: 19;
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--tabbar-h);
  padding: 0 14px;
  background: var(--bg-card);
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  scrollbar-width: none;
}

.tabbar::-webkit-scrollbar {
  display: none;
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--text-2);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.tab:hover {
  background: var(--bg-hover);
}

.tab.is-active {
  background: var(--bg-page);
  color: var(--text-1);
  font-weight: 500;
  box-shadow: var(--shadow-1);
}

.tab-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.tab-close:hover {
  background: var(--border);
  color: var(--text-1);
}

/* ------------------------------- 内容区 ------------------------------- */

.content {
  flex: 1;
  min-width: 0;
  padding: var(--content-pad);
}

.view-root {
  min-width: 0;
}

/* --------------------------- 窄屏抽屉导航 --------------------------- */

/* 宽屏不需要这两个：常驻侧栏本身就是导航入口 */
.nav-toggle,
.drawer-close {
  display: none;
}

.nav-backdrop {
  position: fixed;
  inset: 0;
  z-index: 29;
  background: color-mix(in srgb, var(--text-1) 45%, transparent);
}

@media (max-width: 1199px) {
  .app-shell {
    --sidebar-w: var(--sidebar-w-collapsed);
  }
}

@media (max-width: 767px) {
  /* 侧栏改为抽屉：默认滑出屏幕外，打开时滑入。
     这里绝不能再用 display:none —— 那会让手机上完全没有页面入口。 */
  .sidebar {
    width: 240px;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
  }

  .sidebar.is-mobile-open {
    transform: translateX(0);
    box-shadow: var(--shadow-3);
  }

  .nav-toggle {
    display: inline-flex;
  }

  .drawer-close {
    display: inline-flex;
    margin-left: auto;
  }

  /* 抽屉里不需要折叠开关，菜单文字始终显示 */
  .collapse-toggle {
    display: none;
  }

  .main {
    margin-left: 0;
  }

  .search-trigger,
  kbd,
  .user-name {
    display: none;
  }
}
</style>
