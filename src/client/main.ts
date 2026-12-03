import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'
import 'vuetify/styles'
import '@mdi/font/css/materialdesignicons.css'
import App from './App.vue'
import { createAppRouter } from './router'
import { api } from './api/client'
import { useAuthStore } from './stores/auth'
import {
  assignSettings,
  cloneSettings,
  useSettingsStore,
} from './stores/settings'
import { applyCssVars, buildTheme, readThemePreference, resolveDefaultTheme } from './theme'
import { defaultSiteSettings } from '../shared/site-config'
import type { SiteSettings } from '../shared/types'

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
  // 先拿到站点设置，Vuetify 的初始主题和 CSS 变量都要用它。
  const initialSettings = await loadInitialSettings()

  const vuetify = createVuetify({
    components,
    directives,
    icons: {
      defaultSet: 'mdi',
    },
    theme: {
      defaultTheme:
        readThemePreference() ?? resolveDefaultTheme(initialSettings.defaultTheme),
      themes: buildTheme(initialSettings),
    },
  })

  const app = createApp(App)
  const pinia = createPinia()
  app.use(pinia)

  // store 的默认值来自 defaultSiteSettings；这里把运行时设置合并进去。
  const settingsStore = useSettingsStore(pinia)
  settingsStore.apply(initialSettings)
  applyCssVars(initialSettings)

  // 先恢复登录状态，再创建路由并启动，避免首屏守卫把已登录用户误判为游客。
  const auth = useAuthStore(pinia)
  await auth.refresh()

  const router = createAppRouter(pinia)
  app.use(router)
  app.use(vuetify)

  await router.isReady()
  app.mount('#app')
}

void bootstrap()
