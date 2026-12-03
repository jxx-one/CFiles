import type { Pinia } from 'pinia'
import {
  createRouter,
  createWebHashHistory,
  type RouteRecordRaw,
  type RouterHistory,
} from 'vue-router'
import { useAuthStore } from './stores/auth'
import FilesView from './views/FilesView.vue'
import HomeView from './views/HomeView.vue'
import LoginView from './views/LoginView.vue'
import PublicDirsView from './views/PublicDirsView.vue'
import SearchView from './views/SearchView.vue'
import SettingsView from './views/SettingsView.vue'
import SystemView from './views/SystemView.vue'
import WebDavView from './views/WebDavView.vue'

declare module 'vue-router' {
  interface RouteMeta {
    admin?: boolean
    title?: string
  }
}

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: LoginView,
  },
  {
    path: '/',
    name: 'overview',
    component: HomeView,
    meta: { title: '概览' },
  },
  {
    path: '/files',
    name: 'files',
    component: FilesView,
    meta: { title: '文件' },
  },
  {
    path: '/files/:path(.*)',
    name: 'files-path',
    component: FilesView,
    meta: { title: '文件' },
  },
  {
    path: '/search',
    name: 'search',
    component: SearchView,
    meta: { title: '搜索' },
  },
  {
    path: '/public',
    name: 'public',
    component: PublicDirsView,
    meta: { admin: true, title: '公开目录' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: SettingsView,
    meta: { admin: true, title: '站点设置' },
  },
  {
    path: '/webdav',
    name: 'webdav',
    component: WebDavView,
    meta: { admin: true, title: 'WebDAV' },
  },
  {
    path: '/system',
    name: 'system',
    component: SystemView,
    meta: { admin: true, title: '系统信息' },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/',
  },
]

export function createAppRouter(
  pinia: Pinia,
  history: RouterHistory = createWebHashHistory(),
) {
  const router = createRouter({ history, routes })

  router.beforeEach((to) => {
    const auth = useAuthStore(pinia)

    // 访客首页保留在 `/`，由 HomeView 渲染公开目录；管理端页面才要求登录。
    if (to.meta.admin && !auth.isAdmin) {
      return { path: '/login', query: { redirect: to.fullPath } }
    }
    if (to.path === '/login' && auth.isAdmin) {
      return '/'
    }
    return true
  })

  return router
}
