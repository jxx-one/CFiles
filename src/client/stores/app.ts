import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

/** 页签模型：固定首页签不可关闭。 */
export type AppTab = {
  key: string
  title: string
  path: string
  closable: boolean
  fixed?: boolean
}

const SIDEBAR_KEY = 'cfiles.sidebar.collapsed'

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 壳层状态：侧栏折叠、页签集合。
 *
 * 页签与路由联动：进入新路由时若没有对应页签就追加；关闭页签时
 * 由布局决定跳转到哪一个。
 */
export const useAppStore = defineStore('app', () => {
  const collapsed = ref(readCollapsed())
  const tabs = ref<AppTab[]>([
    { key: '/', title: '总览', path: '/', closable: false, fixed: true },
  ])
  const activeKey = ref('/')
  /** 刷新用的临时 key：改变它会让 router-view 重新挂载。 */
  const viewKey = ref(0)

  function setCollapsed(next: boolean): void {
    collapsed.value = next
    try {
      window.localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0')
    } catch {
      // 隐私模式等无法写入时忽略，折叠功能本身仍然可用。
    }
  }

  function toggleCollapsed(): void {
    setCollapsed(!collapsed.value)
  }

  /** 路由变更时同步页签：同 path 复用，不同 path 追加或在已有列表里选中。 */
  function syncRoute(route: RouteLocationNormalizedLoaded): void {
    const path = route.path
    activeKey.value = path
    if (tabs.value.some((tab) => tab.path === path)) {
      return
    }
    const title =
      typeof route.meta.title === 'string' ? route.meta.title : path
    tabs.value.push({ key: path, title, path, closable: true })
  }

  /** 关闭页签，返回需要跳转的目标路径（关闭当前页时取左邻）。 */
  function closeTab(path: string): string | null {
    const index = tabs.value.findIndex((tab) => tab.path === path)
    const target = tabs.value[index]
    if (target === undefined || target.fixed === true) {
      return null
    }
    tabs.value.splice(index, 1)
    if (activeKey.value !== path) {
      return null
    }
    const previous = tabs.value[index] ?? tabs.value[index - 1] ?? tabs.value[0]
    return previous?.path ?? '/'
  }

  function closeOthers(path: string): void {
    tabs.value = tabs.value.filter(
      (tab) => tab.fixed === true || tab.path === path,
    )
  }

  function closeAll(): string {
    tabs.value = tabs.value.filter((tab) => tab.fixed === true)
    return tabs.value[0]?.path ?? '/'
  }

  function reload(): void {
    viewKey.value += 1
  }

  return {
    collapsed,
    tabs,
    activeKey,
    viewKey,
    setCollapsed,
    toggleCollapsed,
    syncRoute,
    closeTab,
    closeOthers,
    closeAll,
    reload,
  }
})
