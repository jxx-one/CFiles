import { computed, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { api, ApiError } from '../api/client'
import { useSettingsStore } from '../stores/settings'
import type { BreadcrumbItem, FileEntry, ListResponse } from '../../shared/types'

export type FileSort = 'name' | 'size' | 'updatedAt'
export type SortOrder = 'asc' | 'desc'

const NOT_FOUND_MESSAGE = '文件或文件夹不存在，或没有访问权限'
const GENERIC_ERROR_MESSAGE = '加载失败，请稍后重试'

/** Turns any thrown value into a message suitable for the page. */
function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) {
      return NOT_FOUND_MESSAGE
    }
    return error.message || GENERIC_ERROR_MESSAGE
  }
  return GENERIC_ERROR_MESSAGE
}

/** Normalizes an empty or relative route path to an absolute filesystem path. */
function normalizePath(path: string): string {
  if (path === '' || path === '/') {
    return '/'
  }
  return path.startsWith('/') ? path : `/${path}`
}

/**
 * Loads one directory and exposes the listing state used by the file browser.
 *
 * `path` may be a plain string or a reactive getter/ref (the route view passes
 * a computed path). Changing the path, page, sort or order automatically
 * triggers a reload. A monotonically increasing request id makes sure an older
 * response can never overwrite a newer one.
 */
export function useFiles(path: MaybeRefOrGetter<string>) {
  const settingsStore = useSettingsStore()

  const items = ref<FileEntry[]>([])
  const breadcrumb = ref<BreadcrumbItem[]>([])
  const publicRoot = ref<string | null>(null)
  /** 当前目录里的 README（由后端判定），供页面在列表上方展示。 */
  const readme = ref<BreadcrumbItem | null>(null)
  const total = ref(0)
  const page = ref(1)
  const sort = ref<FileSort>('name')
  const order = ref<SortOrder>('asc')
  const loading = ref(false)
  const error = ref('')

  // 每页数量始终取已保存的设置；设置页保存后无需重新挂载即可生效。
  const pageSize = computed(() => settingsStore.settings.pageSize)

  let lastRequestId = 0
  let trackedPath = normalizePath(toValue(path))

  function buildUrl(): string {
    const params = new URLSearchParams({
      path: normalizePath(toValue(path)),
      page: String(page.value),
      pageSize: String(pageSize.value),
      sort: sort.value,
      order: order.value,
    })
    return `/api/list?${params.toString()}`
  }

  async function load(): Promise<void> {
    const requestId = ++lastRequestId
    loading.value = true
    error.value = ''

    try {
      const response = await api.get<ListResponse>(buildUrl())
      if (requestId !== lastRequestId) {
        return
      }

      items.value = response.items
      breadcrumb.value = response.breadcrumb
      publicRoot.value = response.publicRoot
      readme.value = response.readme
      total.value = response.total
      page.value = response.page
    } catch (caught) {
      if (requestId !== lastRequestId) {
        return
      }
      items.value = []
      breadcrumb.value = []
      readme.value = null
      total.value = 0
      error.value = errorMessage(caught)
    } finally {
      if (requestId === lastRequestId) {
        loading.value = false
      }
    }
  }

  /** Re-fetches the current page without changing any parameters. */
  function refresh(): Promise<void> {
    return load()
  }

  watch(
    () => normalizePath(toValue(path)),
    (nextPath) => {
      // 切换目录时回到第一页：复用旧页码可能直接落到空页。
      if (nextPath !== trackedPath) {
        trackedPath = nextPath
        if (page.value !== 1) {
          page.value = 1
          // page 的 watcher 会用新路径重新加载，这里不再重复请求。
          return
        }
      }
      void load()
    },
    { immediate: true },
  )

  watch([page, sort, order], () => {
    void load()
  })

  return {
    items,
    breadcrumb,
    publicRoot,
    readme,
    total,
    page,
    pageSize,
    sort,
    order,
    loading,
    error,
    load,
    refresh,
  }
}

export type UseFilesResult = ReturnType<typeof useFiles>
