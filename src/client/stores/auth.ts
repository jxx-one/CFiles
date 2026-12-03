import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api } from '../api/client'

type SessionResponse = {
  authenticated: boolean
  isAdmin: boolean
}

/**
 * 登录状态集中放在这里：启动时 `refresh()` 询问后端是否已登录，登录/退出只改
 * 这一个来源，路由守卫和布局都读它。
 */
export const useAuthStore = defineStore('auth', () => {
  const isAdmin = ref(false)
  const loading = ref(false)

  async function refresh(): Promise<boolean> {
    loading.value = true
    try {
      const session = await api.get<SessionResponse>('/api/auth/session')
      isAdmin.value = session.isAdmin === true
    } catch {
      // 网络失败按未登录处理，启动流程不能因此中断。
      isAdmin.value = false
    } finally {
      loading.value = false
    }
    return isAdmin.value
  }

  async function login(username: string, password: string): Promise<boolean> {
    loading.value = true
    try {
      await api.post<{ ok: boolean }>('/api/auth/login', { username, password })
      isAdmin.value = true
      return true
    } finally {
      loading.value = false
    }
  }

  async function logout(): Promise<boolean> {
    loading.value = true
    try {
      await api.post<{ ok: boolean }>('/api/auth/logout')
    } catch {
      // 退出接口失败也要清掉本地状态，避免界面一直显示已登录。
    } finally {
      isAdmin.value = false
      loading.value = false
    }
    return false
  }

  return { isAdmin, loading, refresh, login, logout }
})
