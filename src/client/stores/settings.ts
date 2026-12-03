import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '../api/client'
import { defaultSiteSettings } from '../../shared/site-config'
import type { SiteSettings } from '../../shared/types'

type SettingsResponse = {
  settings: SiteSettings
}

type SettingsWithDefaultsResponse = {
  settings: SiteSettings
  defaults: SiteSettings
}

/** 深拷贝设置对象，避免表单草稿和 store 互相影响。 */
export function cloneSettings(settings: SiteSettings): SiteSettings {
  return JSON.parse(JSON.stringify(settings)) as SiteSettings
}

type MutableRecord = Record<string, unknown>

function isPlainObject(value: unknown): value is MutableRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 把 `source` 深合并进 `target`，保留 target 原有的对象引用。
 *
 * 这样 Pinia 里 `settings` 的引用不变，页面上依赖它的 deep watcher 仍会被
 * 触发；同时接口返回的对象只会被读取，不会被反过来修改。
 */
function assignObject(target: MutableRecord, source: MutableRecord): void {
  for (const [key, value] of Object.entries(source)) {
    const current = target[key]
    if (isPlainObject(current) && isPlainObject(value)) {
      assignObject(current, value)
    } else {
      target[key] = value
    }
  }
}

export function assignSettings(target: SiteSettings, source: SiteSettings): void {
  assignObject(
    target as unknown as MutableRecord,
    source as unknown as MutableRecord,
  )
}

/**
 * 站点设置集中放在这里：启动时由 `main.ts` 用 `/api/config` 的结果初始化，
 * 设置页通过 `load/save/reset` 读写管理端接口。
 */
export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<SiteSettings>(cloneSettings(defaultSiteSettings))
  const defaults = ref<SiteSettings>(cloneSettings(defaultSiteSettings))
  const loaded = ref(false)

  /**
   * 设置页尚未保存的草稿。布局和背景图读 `effective`，这样预览时标题、
   * Logo、页脚和背景都能实时变化；清空后立即回到已保存的设置。
   */
  const preview = ref<SiteSettings | null>(null)
  const effective = computed<SiteSettings>(() => preview.value ?? settings.value)

  /** 把一份设置深合并进当前状态，不替换 ref，也不修改传入对象。 */
  function apply(next: SiteSettings): void {
    // 已保存设置更新后，旧预览自动失效。
    preview.value = null
    assignSettings(settings.value, next)
  }

  /** 设置页实时预览：复制一份草稿，避免后续表单修改反向影响已生效的预览。 */
  function setPreview(next: SiteSettings): void {
    preview.value = cloneSettings(next)
  }

  /** 丢弃未保存的预览，回到已保存的设置。 */
  function clearPreview(): void {
    preview.value = null
  }

  /** 读取管理端设置（同时返回编译期默认值，供“恢复默认”参考）。 */
  async function load(): Promise<void> {
    const response = await api.get<SettingsWithDefaultsResponse>('/api/settings')
    apply(response.settings)
    assignSettings(defaults.value, response.defaults)
    loaded.value = true
  }

  /** 保存整份设置，并以服务端合并后的结果为准刷新本地状态。 */
  async function save(next: SiteSettings): Promise<void> {
    const response = await api.put<SettingsResponse>('/api/settings', next)
    apply(response.settings)
  }

  /** 删除自定义设置，恢复编译期默认值。 */
  async function reset(): Promise<void> {
    const response = await api.post<SettingsResponse>('/api/settings/reset')
    apply(response.settings)
  }

  return {
    settings,
    defaults,
    loaded,
    preview,
    effective,
    apply,
    setPreview,
    clearPreview,
    load,
    save,
    reset,
  }
})
