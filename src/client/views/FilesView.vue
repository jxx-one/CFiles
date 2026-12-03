<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FileEntry } from '../../shared/types'
import { api, ApiError } from '../api/client'
import { useAuthStore } from '../stores/auth'
import { useSettingsStore } from '../stores/settings'
import { useFiles, type FileSort } from '../composables/useFiles'
import { useUpload } from '../composables/useUpload'
import { encodeEntryPath, entryPath } from '../lib/path'
import {
  externalViewerFor,
  isPreviewable,
} from '../lib/preview'
import {
  collectFolderEntries,
  downloadFolderZip,
  prepareZipTarget,
  type ZipTarget,
} from '../lib/zip'
import Breadcrumb from '../components/Breadcrumb.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import EmptyState from '../components/EmptyState.vue'
import FileList from '../components/FileList.vue'
import LoadingSkeleton from '../components/LoadingSkeleton.vue'
import MoveDialog from '../components/MoveDialog.vue'
import NewFolderDialog from '../components/NewFolderDialog.vue'
import PreviewDialog from '../components/PreviewDialog.vue'
import ReadmePanel from '../components/ReadmePanel.vue'
import RenameDialog from '../components/RenameDialog.vue'
import ShareDialog from '../components/ShareDialog.vue'
import TextEditorDialog from '../components/TextEditorDialog.vue'
import UploadPanel from '../components/UploadPanel.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const settingsStore = useSettingsStore()

/** vue-router 已经解码参数；`(.*)` 也可能是数组，这里统一成绝对路径。 */
const currentPath = computed<string>(() => {
  const raw = route.params.path
  const joined = Array.isArray(raw) ? raw.join('/') : (raw ?? '')
  if (joined === '') {
    return '/'
  }
  return joined.startsWith('/') ? joined : `/${joined}`
})

const {
  items,
  breadcrumb,
  readme,
  total,
  page,
  pageSize,
  sort,
  order,
  loading,
  error,
  refresh,
} = useFiles(currentPath)

/** 内容区头部搜索：回车或点图标跳转到全站搜索页，关键词放进路由便于分享。 */
const headSearch = ref('')

function submitHeadSearch(): void {
  const q = headSearch.value.trim()
  if (q === '') {
    return
  }
  void router.push({ path: '/search', query: { q } })
}

/* -------------------------------------------------------------------------- */
/* 上传                                                                        */
/* -------------------------------------------------------------------------- */

const { store: uploadStore, addSelected, addDropped } = useUpload()

const fileInput = ref<HTMLInputElement | null>(null)
const folderInput = ref<HTMLInputElement | null>(null)
const uploadPanelOpen = ref(false)
const dragging = ref(false)
let dragDepth = 0

/** 队列有任务或存在可续传会话时，面板才值得占用屏幕空间。 */
const panelVisible = computed(
  () =>
    uploadPanelOpen.value &&
    (uploadStore.items.length > 0 || uploadStore.resumable.length > 0),
)
const showUploadToggle = computed(
  () =>
    !panelVisible.value &&
    (uploadStore.items.length > 0 || uploadStore.resumable.length > 0),
)
const uploadToggleLabel = computed(() =>
  uploadStore.resumable.length > 0
    ? `继续上传 (${uploadStore.resumable.length})`
    : '上传队列',
)

function openFilePicker(): void {
  fileInput.value?.click()
}

function openFolderPicker(): void {
  folderInput.value?.click()
}

/** 选择文件/文件夹后交给上传队列；重置 value 允许再次选择同一个文件。 */
function handleFileSelection(event: Event): void {
  const input = event.target as HTMLInputElement
  if (input.files !== null && input.files.length > 0) {
    addSelected(input.files, currentPath.value)
    uploadPanelOpen.value = true
  }
  input.value = ''
}

/* ----------------------------- 页面级拖拽上传 ----------------------------- */

function handleDocumentDragEnter(event: DragEvent): void {
  if (!auth.isAdmin) {
    return
  }
  event.preventDefault()
  dragDepth += 1
  dragging.value = true
}

function handleDocumentDragOver(event: DragEvent): void {
  if (!auth.isAdmin) {
    return
  }
  // 必须持续阻止默认行为，浏览器才会把 drop 事件交给页面。
  event.preventDefault()
  if (event.dataTransfer !== null) {
    event.dataTransfer.dropEffect = 'copy'
  }
  dragging.value = true
}

function handleDocumentDragLeave(event: DragEvent): void {
  if (!auth.isAdmin) {
    return
  }
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) {
    dragging.value = false
  }
}

function handleDocumentDrop(event: DragEvent): void {
  if (!auth.isAdmin) {
    return
  }
  event.preventDefault()
  dragDepth = 0
  dragging.value = false

  const dataTransfer = event.dataTransfer
  if (dataTransfer === null) {
    return
  }
  uploadPanelOpen.value = true
  void addDropped(dataTransfer, currentPath.value).catch((caught) => {
    showSnackbar(describeError(caught, '上传失败，请稍后重试'), 'error')
  })
}

let dragListenersAttached = false

function attachDragListeners(): void {
  if (dragListenersAttached || !auth.isAdmin) {
    return
  }
  document.addEventListener('dragenter', handleDocumentDragEnter)
  document.addEventListener('dragover', handleDocumentDragOver)
  document.addEventListener('dragleave', handleDocumentDragLeave)
  document.addEventListener('drop', handleDocumentDrop)
  dragListenersAttached = true
}

function detachDragListeners(): void {
  if (!dragListenersAttached) {
    return
  }
  document.removeEventListener('dragenter', handleDocumentDragEnter)
  document.removeEventListener('dragover', handleDocumentDragOver)
  document.removeEventListener('dragleave', handleDocumentDragLeave)
  document.removeEventListener('drop', handleDocumentDrop)
  dragListenersAttached = false
  dragging.value = false
  dragDepth = 0
}

onMounted(attachDragListeners)
onBeforeUnmount(detachDragListeners)
watch(
  () => auth.isAdmin,
  (isAdmin) => {
    if (isAdmin) {
      attachDragListeners()
      return
    }
    detachDragListeners()
    // 退出登录后立即释放队列里的 File 引用并收起上传界面。
    uploadPanelOpen.value = false
    uploadStore.clear()
  },
)

/* ----------------------------- 续传与刷新 ----------------------------- */

/** 读取当前目录的断点续传会话；游客或未登录时静默跳过。 */
async function loadResumableSessions(): Promise<void> {
  if (!auth.isAdmin) {
    return
  }
  try {
    await uploadStore.resume(currentPath.value)
  } catch {
    showSnackbar('读取续传任务失败，请稍后重试', 'error')
  }
}

watch(
  [currentPath, () => auth.isAdmin],
  () => {
    void loadResumableSessions()
  },
  { immediate: true },
)

/** 每有一个队列项第一次变成 done，就刷新一次当前目录。 */
watch(
  () => uploadStore.items.map((item) => ({ id: item.id, status: item.status })),
  (next, previous) => {
    if (previous === undefined) {
      return
    }
    const previousStatus = new Map(
      previous.map((entry) => [entry.id, entry.status]),
    )
    for (const entry of next) {
      if (
        entry.status === 'done' &&
        previousStatus.get(entry.id) !== 'done'
      ) {
        void refresh()
      }
    }
  },
)

function openUploadPanel(): void {
  uploadPanelOpen.value = true
}

const pageCount = computed(() =>
  Math.max(1, Math.ceil(total.value / Math.max(1, pageSize.value))),
)

function resetPage(): void {
  page.value = 1
}

/**
 * 表头排序：点当前列翻转方向，点其他列切到该列并回到升序；
 * 两种情况都把页码重置到第 1 页，排序仍交给 useFiles 请求服务端。
 */
function handleSortChange(column: FileSort): void {
  if (sort.value === column) {
    order.value = order.value === 'asc' ? 'desc' : 'asc'
  } else {
    sort.value = column
    order.value = 'asc'
  }
  resetPage()
}

function navigateToFolder(entry: FileEntry): void {
  void router.push(`/files${encodeEntryPath(entry.path)}`)
}

function downloadEntry(entry: FileEntry): void {
  if (entry.kind !== 'file') {
    return
  }
  const anchor = document.createElement('a')
  anchor.href = `${entryPath(entry)}?download=1`
  anchor.download = entry.name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

/**
 * 行点击是否按预览打开：使用客户端统一判断（主动内容可安全预览，
 * Office 等需要开启外部预览）。显式“预览”菜单项不经过这里。
 */
function openEntry(entry: FileEntry): void {
  if (entry.kind === 'folder') {
    navigateToFolder(entry)
    return
  }

  if (
    settingsStore.settings.preferPreview &&
    isPreviewable(entry, settingsStore.settings.externalViewer)
  ) {
    openPreview(entry)
    return
  }

  downloadEntry(entry)
}

/* -------------------------------------------------------------------------- */
/* 文件夹打包下载                                                              */
/* -------------------------------------------------------------------------- */

const zipping = ref(false)
const zipProgress = ref(0)
const zipLabel = ref('')
let zipController: AbortController | null = null

function isAbortError(caught: unknown): boolean {
  return (
    typeof caught === 'object' &&
    caught !== null &&
    (caught as { name?: unknown }).name === 'AbortError'
  )
}

/** 取消正在进行的打包下载：文件枚举和文件传输都会随 signal 中断。 */
function cancelZip(): void {
  zipController?.abort()
}

/** 中断已经打开但还没写入的“另存为”目标，避免留下半截文件。 */
async function discardZipTarget(target: ZipTarget | null): Promise<void> {
  if (target === null) {
    return
  }
  try {
    await target.writable.abort()
  } catch {
    // 已经关闭或中断时无需再处理。
  }
}

function resetZipState(): void {
  zipping.value = false
  zipProgress.value = 0
  zipLabel.value = ''
  zipController = null
}

onBeforeUnmount(() => {
  zipController?.abort()
  resetZipState()
})

/**
 * 递归收集文件夹内容后交给浏览器端 zip：
 * 有“另存为”能力的浏览器边下载边写盘，其余浏览器受内存上限保护。
 */
async function zipEntry(entry: FileEntry): Promise<void> {
  if (entry.kind !== 'folder' || zipping.value) {
    return
  }

  const controller = new AbortController()
  zipController = controller
  zipping.value = true
  zipProgress.value = 0
  zipLabel.value = `正在打包「${entry.name}」…`
  let target: ZipTarget | null = null

  try {
    // 必须在收集目录之前打开保存选择器：大目录可能枚举很久，而浏览器
    // 只在用户手势的瞬间允许弹出“另存为”。取消选择器时保持安静。
    target = await prepareZipTarget(entry.path)

    const entries = await collectFolderEntries(entry.path, controller.signal)
    const fallbackTotal = entries.reduce(
      (sum, item) =>
        item.kind === 'file' ? sum + Math.max(0, item.size) : sum,
      0,
    )

    await downloadFolderZip(
      entry.path,
      entries,
      (done, total) => {
        const basis = total > 0 ? total : fallbackTotal
        zipProgress.value =
          basis > 0 ? Math.min(100, (done / basis) * 100) : 0
      },
      controller.signal,
      target,
    )
    showSnackbar('打包下载已开始')
  } catch (caught) {
    await discardZipTarget(target)
    if (isAbortError(caught)) {
      // 用户取消“另存为”对话框时不打扰；主动点“取消”按钮才提示。
      if (controller.signal.aborted) {
        showSnackbar('已取消打包下载', 'info')
      }
      return
    }
    showSnackbar(describeError(caught, '打包下载失败，请稍后重试'), 'error')
  } finally {
    resetZipState()
  }
}

/* -------------------------------------------------------------------------- */
/* 预览                                                                        */
/* -------------------------------------------------------------------------- */

const previewOpen = ref(false)
const previewEntry = ref<FileEntry | null>(null)
/** 私有文件开启外部预览时，由后端生成的临时 Token 直链。 */
const externalPreviewUrl = ref('')
const externalPreviewLoading = ref(false)
const externalPreviewError = ref('')

/**
 * 私有文件需要带 token 的临时直链才能被第三方预览服务读取；公开/继承公开
 * 文件直接用自然路径，不调用 token 接口。生成过程不阻塞对话框显示。
 *
 * 安全：在 token 返回前或失败后，PreviewDialog 不会退回自然路径，避免把私有
 * 文件地址泄露给 Office/draw.io/Photopea。
 */
async function refreshExternalPreviewUrl(entry: FileEntry): Promise<void> {
  externalPreviewUrl.value = ''
  externalPreviewLoading.value = false
  externalPreviewError.value = ''
  if (!settingsStore.settings.externalViewer) {
    return
  }
  // 只有真正会用第三方查看器的类型才需要临时 Token。
  if (externalViewerFor(entry.name) === null) {
    return
  }
  if (entry.isPublic || entry.inheritedPublic) {
    return
  }

  externalPreviewLoading.value = true
  try {
    const response = await api.post<{ url: string }>('/api/token', {
      path: entry.path,
    })
    // 用户可能在请求返回前已经切换到别的文件。
    if (previewEntry.value?.path === entry.path) {
      externalPreviewUrl.value = response.url
    }
  } catch (caught) {
    const message = describeError(caught, '临时预览链接生成失败，请下载后查看')
    if (previewEntry.value?.path === entry.path) {
      externalPreviewError.value = message
    }
  } finally {
    if (previewEntry.value?.path === entry.path) {
      externalPreviewLoading.value = false
    }
  }
}

/** 显式“预览”：不看 preferPreview，直接打开对话框（非文件则忽略）。 */
function openPreview(entry: FileEntry): void {
  if (entry.kind !== 'file') {
    return
  }
  previewEntry.value = entry
  previewOpen.value = true
  void refreshExternalPreviewUrl(entry)
}

function handlePreviewNavigate(entry: FileEntry): void {
  previewEntry.value = entry
  void refreshExternalPreviewUrl(entry)
}

/* -------------------------------------------------------------------------- */
/* 文本编辑                                                                    */
/* -------------------------------------------------------------------------- */

const editorOpen = ref(false)
const editorEntry = ref<FileEntry | null>(null)

function openTextEditor(entry: FileEntry): void {
  if (!auth.isAdmin || entry.kind !== 'file') {
    return
  }
  editorEntry.value = entry
  editorOpen.value = true
}

function handleEditorSaved(): void {
  editorOpen.value = false
  showSnackbar('保存成功')
  void refresh()
}

const snackbar = ref(false)
const snackbarMessage = ref('')
const snackbarColor = ref('success')

function showSnackbar(message: string, color = 'success'): void {
  snackbarMessage.value = message
  snackbarColor.value = color
  snackbar.value = true
}

function describeError(caught: unknown, fallback: string): string {
  if (caught instanceof ApiError) {
    return caught.message || fallback
  }
  return fallback
}

/** 本地路径边界判断：`/ab` 不会被误判为 `/a` 的子路径。 */
function normalizePath(path: string): string {
  if (path === '' || path === '/') {
    return '/'
  }
  return path.startsWith('/') ? path : `/${path}`
}

function pathIsUnder(child: string, parent: string): boolean {
  const normalizedChild = normalizePath(child)
  const normalizedParent = normalizePath(parent)
  if (normalizedChild === normalizedParent) {
    return true
  }
  if (normalizedParent === '/') {
    return true
  }
  return normalizedChild.startsWith(`${normalizedParent}/`)
}

function routeForPath(path: string): string {
  return path === '/' ? '/files' : `/files${encodeEntryPath(path)}`
}

// 加载失败时除了页面内保留重试提示，还按设计规范用 Snackbar 再提示一次。
watch(error, (message) => {
  if (message) {
    showSnackbar(message, 'error')
  }
})

async function copyLink(entry: FileEntry): Promise<void> {
  try {
    let url = `${window.location.origin}${entryPath(entry)}`
    let message = '链接已复制'
    let color = 'success'

    if (!entry.isPublic && !entry.inheritedPublic) {
      if (entry.kind === 'file') {
        // 私有文件必须走临时 token，自然路径对游客不可读。
        const response = await api.post<{ url: string }>('/api/token', {
          path: entry.path,
        })
        url = response.url
      } else {
        message = '管理员链接已复制：该文件夹未公开，游客无法访问'
        color = 'warning'
      }
    }

    await navigator.clipboard.writeText(url)
    showSnackbar(message, color)
  } catch (caught) {
    showSnackbar(
      caught instanceof ApiError ? caught.message : '复制失败，请手动复制链接',
      'error',
    )
  }
}

/** 对话框把 API 错误交回页面，由同一个 Snackbar 统一提示。 */
function handleDialogError(message: string): void {
  showSnackbar(message, 'error')
}

/* -------------------------------------------------------------------------- */
/* 新建文件夹 / 新建文本文件                                                   */
/* -------------------------------------------------------------------------- */

const newEntryOpen = ref(false)
const newEntryMode = ref<'folder' | 'text'>('folder')

function openNewFolder(): void {
  newEntryMode.value = 'folder'
  newEntryOpen.value = true
}

function openNewText(): void {
  newEntryMode.value = 'text'
  newEntryOpen.value = true
}

function handleCreated(entry: FileEntry): void {
  showSnackbar(entry.kind === 'folder' ? '文件夹已创建' : '文本文件已创建')
  void refresh()
}

/* -------------------------------------------------------------------------- */
/* 重命名                                                                      */
/* -------------------------------------------------------------------------- */

const renameOpen = ref(false)
const renameTarget = ref<FileEntry | null>(null)

function openRename(entry: FileEntry): void {
  renameTarget.value = entry
  renameOpen.value = true
}

function handleRenamed(): void {
  showSnackbar('重命名成功')
  void refresh()
}

/* -------------------------------------------------------------------------- */
/* 移动                                                                        */
/* -------------------------------------------------------------------------- */

const moveOpen = ref(false)
const moveTarget = ref<FileEntry | null>(null)

function openMove(entry: FileEntry): void {
  moveTarget.value = entry
  moveOpen.value = true
}

function handleMoved(): void {
  showSnackbar('移动成功')
  void refresh()
}

/* -------------------------------------------------------------------------- */
/* 公开设置                                                                    */
/* -------------------------------------------------------------------------- */

async function togglePublic(entry: FileEntry): Promise<void> {
  if (entry.kind !== 'folder' || entry.inheritedPublic) {
    return
  }

  const nextPublic = !entry.isPublic
  try {
    await api.patch<{ entry: FileEntry }>('/api/file', {
      path: entry.path,
      isPublic: nextPublic,
    })
    showSnackbar(nextPublic ? '已设为公开' : '已取消公开')
    await refresh()
  } catch (caught) {
    showSnackbar(describeError(caught, '操作失败，请稍后重试'), 'error')
  }
}

/* -------------------------------------------------------------------------- */
/* 分享                                                                        */
/* -------------------------------------------------------------------------- */

const shareOpen = ref(false)
const shareTarget = ref<FileEntry | null>(null)

function openShare(entry: FileEntry): void {
  shareTarget.value = entry
  shareOpen.value = true
}

/* -------------------------------------------------------------------------- */
/* 删除（必须先确认）                                                          */
/* -------------------------------------------------------------------------- */

const deleteOpen = ref(false)
const deleteTarget = ref<FileEntry | null>(null)
const deleteLoading = ref(false)

const deleteMessage = computed(() => {
  const entry = deleteTarget.value
  if (entry === null) {
    return ''
  }
  const suffix = entry.kind === 'folder' ? '文件夹内的所有内容都会一起删除。' : ''
  return `确定要删除“${entry.name}”吗？${suffix}此操作不可撤销。`
})

function openDelete(entry: FileEntry): void {
  deleteTarget.value = entry
  deleteOpen.value = true
}

async function confirmDelete(): Promise<void> {
  const entry = deleteTarget.value
  if (entry === null || deleteLoading.value) {
    return
  }

  deleteLoading.value = true
  try {
    await api.del(`/api/file?path=${encodeURIComponent(entry.path)}`)
    deleteOpen.value = false
    deleteTarget.value = null
    showSnackbar('已删除')

    // 防御性处理：只有当前目录本身或其后代被删除时才需要离开当前目录。
    if (pathIsUnder(currentPath.value, entry.path)) {
      await router.push(routeForPath(parentOf(entry.path)))
    }
    await refresh()
  } catch (caught) {
    showSnackbar(describeError(caught, '删除失败，请稍后重试'), 'error')
  } finally {
    deleteLoading.value = false
  }
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index <= 0 ? '/' : path.slice(0, index)
}
</script>

<template>
  <v-container class="py-6 files-page" fluid>
    <div
      v-if="auth.isAdmin && dragging"
      class="drop-overlay"
      data-testid="drop-overlay"
    >
      <v-card class="pa-8 text-center" elevation="12" max-width="420">
        <v-icon
          icon="mdi-cloud-upload-outline"
          size="56"
          color="primary"
          class="mb-3"
        />
        <div class="text-h6">松开以上传到当前目录</div>
        <div class="text-caption text-medium-emphasis mt-1">
          {{ currentPath }}
        </div>
      </v-card>
    </div>

    <div class="files-toolbar d-flex flex-wrap align-center ga-3 mb-3">
      <Breadcrumb :items="breadcrumb" class="files-toolbar-crumbs" />
      <v-spacer />
      <div class="d-flex align-center ga-1">
        <v-text-field
          v-model="headSearch"
          density="compact"
          variant="outlined"
          hide-details
          placeholder="搜索"
          append-inner-icon="mdi-magnify"
          class="files-head-search"
          data-testid="files-head-search"
          @keydown.enter="submitHeadSearch"
        />
        <v-btn
          icon="mdi-magnify"
          variant="text"
          size="small"
          aria-label="搜索"
          title="搜索"
          data-testid="files-head-search-button"
          @click="submitHeadSearch"
        />
      </div>
    </div>

    <div class="d-flex flex-wrap align-center ga-2 mb-3">
      <template v-if="auth.isAdmin">
        <input
          ref="fileInput"
          type="file"
          multiple
          class="d-none"
          data-testid="file-input"
          @change="handleFileSelection"
        />
        <input
          ref="folderInput"
          type="file"
          webkitdirectory
          multiple
          class="d-none"
          data-testid="folder-input"
          @change="handleFileSelection"
        />
        <v-menu>
          <template #activator="{ props: menuProps }">
            <v-btn
              v-bind="menuProps"
              prepend-icon="mdi-upload"
              color="primary"
              data-testid="upload-menu-button"
            >
              上传
            </v-btn>
          </template>
          <v-list density="compact">
            <v-list-item
              prepend-icon="mdi-file-upload-outline"
              data-testid="upload-files-option"
              @click="openFilePicker"
            >
              上传文件
            </v-list-item>
            <v-list-item
              prepend-icon="mdi-folder-upload-outline"
              data-testid="upload-folder-option"
              @click="openFolderPicker"
            >
              上传文件夹
            </v-list-item>
          </v-list>
        </v-menu>
        <v-btn
          prepend-icon="mdi-folder-plus-outline"
          variant="tonal"
          @click="openNewFolder"
        >
          新建文件夹
        </v-btn>
        <v-btn
          prepend-icon="mdi-file-plus-outline"
          variant="tonal"
          @click="openNewText"
        >
          新建文本文件
        </v-btn>
      </template>
      <v-spacer />
      <span class="text-caption text-medium-emphasis">
        共 {{ total }} 项
      </span>
    </div>

    <ReadmePanel v-if="readme !== null" :readme="readme" />

    <v-progress-linear
      v-if="loading"
      indeterminate
      color="primary"
      class="mb-3"
      aria-label="加载中"
    />

    <v-alert
      v-if="error"
      type="error"
      variant="tonal"
      class="mb-3"
      data-testid="files-error"
    >
      <div class="d-flex flex-wrap align-center ga-3">
        <span class="flex-grow-1">{{ error }}</span>
        <v-btn variant="flat" color="error" size="small" @click="refresh">
          重试
        </v-btn>
      </div>
    </v-alert>

    <LoadingSkeleton v-else-if="loading && items.length === 0" :rows="6" />

    <EmptyState
      v-else-if="items.length === 0"
      title="文件夹为空"
      description="这里还没有文件或文件夹。"
      icon="mdi-folder-open-outline"
    />

    <FileList
      v-else
      :items="items"
      :is-admin="auth.isAdmin"
      :external-viewer="settingsStore.settings.externalViewer"
      :sort="sort"
      :order="order"
      @sort-change="handleSortChange"
      @open="openEntry"
      @preview="openPreview"
      @download="downloadEntry"
      @zip="zipEntry"
      @copy-link="copyLink"
      @rename="openRename"
      @move="openMove"
      @toggle-public="togglePublic"
      @share="openShare"
      @delete="openDelete"
      @edit-text="openTextEditor"
    />

    <div v-if="total > pageSize" class="d-flex justify-center mt-4">
      <v-pagination
        v-model="page"
        :length="pageCount"
        :total-visible="7"
        aria-label="分页"
      />
    </div>

    <NewFolderDialog
      v-model="newEntryOpen"
      :parent-path="currentPath"
      :mode="newEntryMode"
      @done="handleCreated"
      @error="handleDialogError"
    />

    <RenameDialog
      v-if="renameTarget !== null"
      v-model="renameOpen"
      :entry="renameTarget"
      @done="handleRenamed"
      @error="handleDialogError"
    />

    <MoveDialog
      v-if="moveTarget !== null"
      v-model="moveOpen"
      :entry="moveTarget"
      @done="handleMoved"
      @error="handleDialogError"
    />

    <ShareDialog
      v-if="shareTarget !== null"
      v-model="shareOpen"
      :entry="shareTarget"
      @error="handleDialogError"
    />

    <PreviewDialog
      v-if="previewEntry !== null"
      v-model="previewOpen"
      :entry="previewEntry"
      :items="items"
      :external-viewer="settingsStore.settings.externalViewer"
      :external-url="externalPreviewUrl || undefined"
      :external-loading="externalPreviewLoading"
      :external-error="externalPreviewError"
      @navigate="handlePreviewNavigate"
    />

    <TextEditorDialog
      v-if="editorEntry !== null"
      v-model="editorOpen"
      :entry="editorEntry"
      @saved="handleEditorSaved"
      @error="handleDialogError"
    />

    <ConfirmDialog
      v-model="deleteOpen"
      title="删除确认"
      :message="deleteMessage"
      confirm-text="删除"
      confirm-color="error"
      :loading="deleteLoading"
      @confirm="confirmDelete"
    />

    <v-snackbar
      :model-value="zipping"
      :timeout="-1"
      location="bottom"
      color="primary"
      data-testid="zip-progress"
    >
      <div style="min-width: 260px">
        <div class="d-flex align-center ga-2">
          <span class="text-body-2 flex-grow-1">{{ zipLabel }}</span>
          <v-btn
            variant="text"
            size="small"
            color="white"
            data-testid="zip-cancel"
            @click="cancelZip"
          >
            取消
          </v-btn>
        </div>
        <v-progress-linear
          :model-value="zipProgress"
          height="6"
          color="white"
          rounded
          class="mt-2"
        />
      </div>
    </v-snackbar>

    <v-snackbar v-model="snackbar" :color="snackbarColor" :timeout="2500">
      {{ snackbarMessage }}
    </v-snackbar>

    <div v-if="auth.isAdmin && panelVisible" class="upload-panel-float">
      <UploadPanel
        @close="uploadPanelOpen = false"
        @error="handleDialogError"
      />
    </div>
    <v-btn
      v-else-if="auth.isAdmin && showUploadToggle"
      class="upload-toggle-float"
      color="primary"
      elevation="6"
      data-testid="upload-toggle"
      @click="openUploadPanel"
    >
      <v-icon start>
        {{
          uploadStore.resumable.length > 0
            ? 'mdi-history'
            : 'mdi-cloud-upload-outline'
        }}
      </v-icon>
      {{ uploadToggleLabel }}
    </v-btn>
  </v-container>
</template>

<style scoped>
/* 内容区居中，保留 v-container 的纵向间距。 */
.files-page {
  max-width: 1120px;
  margin-inline: auto;
}

.files-toolbar-crumbs {
  min-width: 0;
}

.files-head-search {
  width: 240px;
}

@media (max-width: 599px) {
  .files-toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .files-head-search {
    width: 100%;
  }
}

.drop-overlay {
  position: fixed;
  inset: 0;
  z-index: 2400;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.45);
  pointer-events: none;
}

.upload-panel-float {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2200;
  width: min(440px, calc(100vw - 32px));
  max-height: 70vh;
  overflow-y: auto;
}

.upload-toggle-float {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2200;
}
</style>
