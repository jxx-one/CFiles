import { createApp } from 'vue'
import { createPinia } from 'pinia'
import {
  ElAlert,
  ElButton,
  ElCheckbox,
  ElDialog,
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
  ElInput,
  ElInputNumber,
  ElOption,
  ElPagination,
  ElProgress,
  ElSelect,
  ElSkeleton,
  ElSlider,
  ElSwitch,
  provideGlobalConfig,
} from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import '@mdi/font/css/materialdesignicons.css'
import './styles/tokens.css'
import './styles/base.css'
import './styles/element-override.css'
import App from './App.vue'
import { createAppRouter } from './router'
import { api } from './api/client'
import { useAuthStore } from './stores/auth'
import {
  assignSettings,
  cloneSettings,
  useSettingsStore,
} from './stores/settings'
import {
  applyCssVars,
  fromSiteTheme,
  initTheme,
  writeThemeMode,
} from './theme'
import { defaultSiteSettings } from '../shared/site-config'
import type { SiteSettings } from '../shared/types'

/**
 * 按需注册 Element Plus 组件。
 *
 * 直接 `app.use(ElementPlus)` 会把全部一百多个组件打进首屏，构建产物里
 * 这一项就占了一多半体积。这里只注册模板里真正用到的那些，其余由
 * rollup 摇树掉。新增组件时记得在这里补一行。
 */
const components = [
  ElAlert,
  ElButton,
  ElCheckbox,
  ElDialog,
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
  ElInput,
  ElInputNumber,
  ElOption,
  ElPagination,
  ElProgress,
  ElSelect,
  ElSkeleton,
  ElSlider,
  ElSwitch,
]

type ConfigResponse = {
  settings?: SiteSettings
  uploadMode?: 'presigned' | 'worker'
  partSizeMiB?: number
  build?: { commit: string; time: string }
}

/**
 * 启动时读取公开的 `/api/config`，用其中的站点设置驱动首屏主题。
 *
 * 设置接口失败、返回空值或字段缺失时都退回编译期默认值：配置问题绝不能
 * 让整个应用起不来。
 */
async function loadInitialSettings(): Promise<SiteSettings> {
  const fallback = cloneSettings(defaultSiteSettings)

  try {
    const config = await api.get<ConfigResponse>('/api/config')
    const settings = config?.settings
    if (settings === null || typeof settings !== 'object') {
      return fallback
    }
    // 以默认值打底再合并，避免旧后端缺少新字段时把 undefined 带进界面。
    assignSettings(fallback, settings)
    return fallback
  } catch {
    return fallback
  }
}

async function bootstrap() {
  const initialSettings = await loadInitialSettings()

  // 没有用户手选时，用站点默认主题兜底（system → auto）。
  const stored = window.localStorage.getItem('ui-theme') === null
  if (stored) {
    writeThemeMode(fromSiteTheme(initialSettings.defaultTheme))
  }
  initTheme(fromSiteTheme(initialSettings.defaultTheme))

  const app = createApp(App)
  const pinia = createPinia()
  app.use(pinia)

  // 按需注册的组件同样需要中文语言包（分页、空态等内置文案）。
  provideGlobalConfig({ locale: zhCn }, app, true)
  for (const component of components) {
    app.use(component)
  }

  // store 的默认值来自 defaultSiteSettings；这里把运行时设置合并进去。
  const settingsStore = useSettingsStore(pinia)
  settingsStore.apply(initialSettings)
  applyCssVars(initialSettings)

  // 先恢复登录状态，再创建路由并启动，避免首屏守卫把已登录用户误判为游客。
  const auth = useAuthStore(pinia)
  await auth.refresh()

  const router = createAppRouter(pinia)
  app.use(router)

  await router.isReady()
  app.mount('#app')
}

void bootstrap()
