<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type {
  BatchDeleteResult,
  BatchMoveResult,
  FileEntry,
  ReadmePosition,
  ResolvedReadmeNote,
} from '../../shared/types'
import { api, ApiError } from '../api/client'
import { fetchReadmeNotesForPath } from '../api/readmes'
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
  collectSelectionEntries,
  downloadFolderZip,
  downloadSelectionZip,
  prepareSelectionZipTarget,
  prepareZipTarget,
  type ZipTarget,
} from '../lib/zip'
import BatchMoveDialog from '../components/BatchMoveDialog.vue'
import Breadcrumb from '../components/Breadcrumb.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import EmptyState from '../components/EmptyState.vue'
import FileList from '../components/FileList.vue'
import Icon from '../components/ui/Icon.vue'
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
  total,
  page,
  pageSize,
  sort,
  order,
  loading,
  error,
  refresh,
} = useFiles(currentPath)

/**
 * 当前目录实际生效的目录说明（按位置：顶部 / 底部 / 弹窗，各最多一条）。
 * 说明内容存在数据库里，和文件列表是两套数据，所以单独请求。
 */
const readmeNotes = ref<ResolvedReadmeNote[]>([])
let noteRequestId = 0

/** 进入目录时弹窗说明自动打开；关掉后同一次访问不再重复弹。 */
const popupOpen = ref(false)

function readmeAt(position: ReadmePosition): ResolvedReadmeNote | null {
  return readmeNotes.value.find((note) => note.position === position) ?? null
}

const popupNote = computed(() => readmeAt('popup'))

async function loadReadmeNotes(path: string): Promise<void> {
  const current = ++noteRequestId
  try {
    const notes = await fetchReadmeNotesForPath(path)
    if (current === noteRequestId) {
      readmeNotes.value = notes
      popupOpen.value = notes.some((note) => note.position === 'popup')
    }
  } catch {
    if (current === noteRequestId) {
      readmeNotes.value = []
      popupOpen.value = false
    }
  }
}

watch(currentPath, (path) => void loadReadmeNotes(path), { immediate: true })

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
      if (entry.status === 'done' && previousStatus.get(entry.id) !== 'done') {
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

/** 把已下载字节换算成百分比；总量未知时退回“文件大小之和”。 */
function reportZipProgress(done: number, total: number, fallbackTotal: number): void {
  const basis = total > 0 ? total : fallbackTotal
  zipProgress.value = basis > 0 ? Math.min(100, (done / basis) * 100) : 0
}

/**
 * 统一的“打包下载”外壳：负责进度条、取消、错误提示与状态复位。
 * `work` 内部只需要完成取数与写入，出错时自己收尾后重新抛出即可。
 */
async function performZip(
  label: string,
  work: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const controller = new AbortController()
  zipController = controller
  zipping.value = true
  zipProgress.value = 0
  zipLabel.value = label

  try {
    await work(controller.signal)
    showSnackbar('打包下载已开始')
  } catch (caught) {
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

/**
 * 递归收集文件夹内容后交给浏览器端 zip：
 * 有“另存为”能力的浏览器边下载边写盘，其余浏览器受内存上限保护。
 */
async function zipEntry(entry: FileEntry): Promise<void> {
  if (entry.kind !== 'folder' || zipping.value) {
    return
  }

  await performZip(`正在打包「${entry.name}」…`, async (signal) => {
    let target: ZipTarget | null = null
    try {
      // 必须在收集目录之前打开保存选择器：大目录可能枚举很久，而浏览器
      // 只在用户手势的瞬间允许弹出“另存为”。取消选择器时保持安静。
      target = await prepareZipTarget(entry.path)

      const entries = await collectFolderEntries(entry.path, signal)
      const fallbackTotal = entries.reduce(
        (sum, item) =>
          item.kind === 'file' ? sum + Math.max(0, item.size) : sum,
        0,
      )

      await downloadFolderZip(
        entry.path,
        entries,
        (done, total) => reportZipProgress(done, total, fallbackTotal),
        signal,
        target,
      )
    } catch (caught) {
      await discardZipTarget(target)
      throw caught
    }
  })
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

/* -------------------------------------------------------------------------- */
/* 页面级提示                                                                  */
/* -------------------------------------------------------------------------- */

const snackbar = reactive({
  show: false,
  message: '',
  color: 'success' as 'success' | 'error' | 'info',
})
let snackbarTimer = 0

function showSnackbar(message: string, color = 'success'): void {
  snackbar.message = message
  snackbar.color = color as 'success' | 'error' | 'info'
  snackbar.show = true
  window.clearTimeout(snackbarTimer)
  snackbarTimer = window.setTimeout(() => {
    snackbar.show = false
  }, 2500)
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

// 加载失败时除了页面内保留重试提示，还按设计规范再提示一次。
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

/** 对话框把 API 错误交回页面，由同一个提示统一提示。 */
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

/* -------------------------------------------------------------------------- */
/* 批量操作：多选、批量下载、批量移动、批量删除                                */
/* -------------------------------------------------------------------------- */

/** 已选中的路径。跨页选择会被保留，切换目录或刷新后自动剔除失效项。 */
const selectedPaths = ref<string[]>([])

/** 当前页里仍存在的选中项，批量操作只对它们生效。 */
const selectedEntries = computed<FileEntry[]>(() => {
  const selected = new Set(selectedPaths.value)
  return items.value.filter((entry) => selected.has(entry.path))
})

const selectedCount = computed(() => selectedEntries.value.length)

function handleSelectionChange(paths: string[]): void {
  selectedPaths.value = paths
}

function clearSelection(): void {
  selectedPaths.value = []
}

// 列表内容变化（翻页、排序、刷新、他人改动）后，剔除已经不存在的选中项。
watch(
  () => items.value.map((entry) => entry.path).join('\n'),
  () => {
    if (selectedPaths.value.length === 0) {
      return
    }
    const visible = new Set(items.value.map((entry) => entry.path))
    const kept = selectedPaths.value.filter((path) => visible.has(path))
    if (kept.length !== selectedPaths.value.length) {
      selectedPaths.value = kept
    }
  },
)

// 换目录时清空选择：跨目录的批量操作没有意义，也容易误删。
watch(currentPath, () => clearSelection())

/* -------------------------------- 批量下载 -------------------------------- */

async function downloadSelected(): Promise<void> {
  const roots = selectedEntries.value
  if (roots.length === 0 || zipping.value) {
    return
  }

  const label =
    roots.length === 1 ? `正在打包「${roots[0]!.name}」…` : `正在打包 ${roots.length} 项…`
  await performZip(label, async (signal) => {
    let target: ZipTarget | null = null
    try {
      // 与单文件夹下载一致：必须在用户手势内先打开“另存为”。
      target = await prepareSelectionZipTarget(roots)
      const entries = await collectSelectionEntries(roots, signal)
      const fallbackTotal = entries.reduce(
        (sum, item) =>
          item.kind === 'file' ? sum + Math.max(0, item.size) : sum,
        0,
      )
      await downloadSelectionZip(
        roots,
        entries,
        (done, total) => reportZipProgress(done, total, fallbackTotal),
        signal,
        target,
      )
    } catch (caught) {
      await discardZipTarget(target)
      throw caught
    }
  })
}

/* -------------------------------- 批量移动 -------------------------------- */

const batchMoveOpen = ref(false)

const batchMoveLabel = computed(() =>
  selectedCount.value === 1
    ? `移动「${selectedEntries.value[0]?.name ?? ''}」`
    : `批量移动 ${selectedCount.value} 项`,
)

function openBatchMove(): void {
  if (selectedCount.value === 0) {
    return
  }
  batchMoveOpen.value = true
}

function handleBatchMoved(result: BatchMoveResult): void {
  clearSelection()
  if (result.failed.length === 0) {
    showSnackbar(`已移动 ${result.moved.length} 项`)
  } else {
    showSnackbar(
      `已移动 ${result.moved.length} 项，${result.failed.length} 项失败：${result.failed[0]?.message ?? ''}`,
      'error',
    )
  }
  void refresh()
}

/* -------------------------------- 批量删除 -------------------------------- */

const batchDeleteOpen = ref(false)
const batchDeleteLoading = ref(false)

const batchDeleteMessage = computed(() => {
  const names = selectedEntries.value.map((entry) => `“${entry.name}”`)
  const hasFolder = selectedEntries.value.some((entry) => entry.kind === 'folder')
  // 名称太多时只列前几个，避免确认框被撑开。
  const shown =
    names.length > 5 ? `${names.slice(0, 5).join('、')} 等 ${names.length} 项` : names.join('、')
  const suffix = hasFolder ? '文件夹内的所有内容都会一起删除。' : ''
  return `确定要删除 ${shown} 吗？${suffix}此操作不可撤销。`
})

function openBatchDelete(): void {
  if (selectedCount.value === 0) {
    return
  }
  batchDeleteOpen.value = true
}

async function confirmBatchDelete(): Promise<void> {
  if (batchDeleteLoading.value) {
    return
  }
  const paths = selectedEntries.value.map((entry) => entry.path)
  if (paths.length === 0) {
    return
  }

  batchDeleteLoading.value = true
  try {
    const result = await api.post<BatchDeleteResult>('/api/files/batch-delete', {
      paths,
    })
    batchDeleteOpen.value = false
    clearSelection()

    if (result.failed.length === 0) {
      showSnackbar(`已删除 ${result.deleted.length} 项`)
    } else {
      showSnackbar(
        `已删除 ${result.deleted.length} 项，${result.failed.length} 项失败：${result.failed[0]?.message ?? ''}`,
        'error',
      )
    }

    // 当前目录本身或它的祖先被删掉时，先退到最外层被删目录的父目录。
    const removedAncestor = result.deleted
      .filter((path) => pathIsUnder(currentPath.value, path))
      .sort((left, right) => left.length - right.length)[0]
    if (removedAncestor !== undefined) {
      await router.push(routeForPath(parentOf(removedAncestor)))
    }
    await refresh()
  } catch (caught) {
    showSnackbar(describeError(caught, '批量删除失败，请稍后重试'), 'error')
  } finally {
    batchDeleteLoading.value = false
  }
}

/* -------------------------------------------------------------------------- */
/* 顶部操作菜单                                                                */
/* -------------------------------------------------------------------------- */

function handleUploadCommand(command: string): void {
  if (command === 'files') {
    openFilePicker()
  } else if (command === 'folder') {
    openFolderPicker()
  }
}
</script>

<template>
  <div class="files-page">
    <!-- 页面标题与面包屑 -->
    <header class="files-head">
      <div class="head-main">
        <h1>文件</h1>
        <Breadcrumb :items="breadcrumb" class="head-crumbs" />
      </div>
      <div class="head-side">
        <div class="head-search">
          <Icon icon="mdi-magnify" :size="16" class="head-search-icon" />
          <input
            v-model="headSearch"
            type="search"
            placeholder="搜索全部文件"
            aria-label="搜索全部文件"
            data-testid="files-head-search"
            @keydown.enter="submitHeadSearch"
          />
        </div>
        <button
          type="button"
          class="icon-btn"
          aria-label="搜索"
          title="搜索"
          data-testid="files-head-search-button"
          @click="submitHeadSearch"
        >
          <Icon icon="mdi-magnify" :size="18" />
        </button>
      </div>
    </header>

    <!-- 工具栏 -->
    <div class="toolbar">
      <template v-if="auth.isAdmin">
        <input
          ref="fileInput"
          type="file"
          multiple
          class="hidden-input"
          data-testid="file-input"
          @change="handleFileSelection"
        />
        <input
          ref="folderInput"
          type="file"
          webkitdirectory
          multiple
          class="hidden-input"
          data-testid="folder-input"
          @change="handleFileSelection"
        />

        <el-dropdown trigger="click" @command="handleUploadCommand">
          <el-button type="primary" data-testid="upload-menu-button">
            <Icon icon="mdi-upload" :size="16" class="btn-icon" />
            上传
            <Icon icon="mdi-chevron-down" :size="14" class="btn-caret" />
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="files" data-testid="upload-files-option">
                <Icon icon="mdi-file-upload-outline" :size="16" class="mi" />
                上传文件
              </el-dropdown-item>
              <el-dropdown-item command="folder" data-testid="upload-folder-option">
                <Icon icon="mdi-folder-upload-outline" :size="16" class="mi" />
                上传文件夹
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <el-button @click="openNewFolder">
          <Icon icon="mdi-folder-plus-outline" :size="16" class="btn-icon" />
          新建文件夹
        </el-button>
        <el-button @click="openNewText">
          <Icon icon="mdi-file-plus-outline" :size="16" class="btn-icon" />
          新建文本
        </el-button>
      </template>

      <div class="spacer" />
      <span class="total-count num">
        共 {{ total }} 项
        <template v-if="pageCount > 1">· 第 {{ page }} / {{ pageCount }} 页</template>
      </span>
      <button
        type="button"
        class="icon-btn"
        aria-label="刷新列表"
        title="刷新"
        @click="refresh"
      >
        <Icon icon="mdi-refresh" :size="18" />
      </button>
    </div>

    <!-- 批量操作条：有选中项时出现，对当前页选中的条目生效 -->
    <div
      v-if="auth.isAdmin && selectedCount > 0"
      class="batch-bar"
      data-testid="batch-bar"
    >
      <Icon icon="mdi-checkbox-multiple-marked-outline" :size="18" class="batch-icon" />
      <span class="batch-count num">已选 {{ selectedCount }} 项</span>
      <div class="spacer" />
      <el-button
        size="small"
        data-testid="batch-download"
        :loading="zipping"
        @click="downloadSelected"
      >
        <Icon icon="mdi-download-multiple-outline" :size="16" class="btn-icon" />
        下载所选
      </el-button>
      <el-button
        size="small"
        data-testid="batch-move"
        @click="openBatchMove"
      >
        <Icon icon="mdi-folder-move-outline" :size="16" class="btn-icon" />
        移动到…
      </el-button>
      <el-button
        size="small"
        type="danger"
        plain
        data-testid="batch-delete"
        @click="openBatchDelete"
      >
        <Icon icon="mdi-trash-can-outline" :size="16" class="btn-icon" />
        删除所选
      </el-button>
      <button
        type="button"
        class="text-btn"
        data-testid="batch-clear"
        @click="clearSelection"
      >
        取消选择
      </button>
    </div>

    <!-- 顶部目录说明：显示在文件列表上方 -->
    <ReadmePanel v-if="readmeAt('top')" :note="readmeAt('top')!" />

    <div v-if="error" class="error-bar" data-testid="files-error">
      <Icon icon="mdi-alert-circle-outline" :size="18" />
      <span class="error-text">{{ error }}</span>
      <el-button size="small" @click="refresh">重试</el-button>
    </div>

    <LoadingSkeleton v-else-if="loading && items.length === 0" :rows="6" />

    <EmptyState
      v-else-if="items.length === 0"
      title="文件夹为空"
      description="还没有文件或文件夹。管理员可以拖拽文件到这里上传。"
      icon="mdi-folder-open-outline"
    >
      <el-button v-if="auth.isAdmin" type="primary" @click="openFilePicker">
        上传文件
      </el-button>
    </EmptyState>

    <FileList
      v-else
      :items="items"
      :is-admin="auth.isAdmin"
      :external-viewer="settingsStore.settings.externalViewer"
      :sort="sort"
      :order="order"
      :selectable="auth.isAdmin"
      :selected="selectedPaths"
      @update:selected="handleSelectionChange"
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

    <div v-if="total > pageSize" class="pager">
      <el-pagination
        v-model:current-page="page"
        background
        layout="prev, pager, next, total"
        :page-size="pageSize"
        :total="total"
        aria-label="分页"
      />
    </div>

    <!-- 底部目录说明：显示在文件列表下方 -->
    <ReadmePanel v-if="readmeAt('bottom')" :note="readmeAt('bottom')!" />

    <!-- 弹窗目录说明：进入目录时自动弹出，可关闭 -->
    <el-dialog
      v-model="popupOpen"
      title="目录说明"
      width="560px"
      align-center
      class="readme-popup-dialog"
      data-testid="readme-popup"
    >
      <ReadmePanel v-if="popupNote" :note="popupNote" variant="plain" />
      <template #footer>
        <el-button type="primary" @click="popupOpen = false">知道了</el-button>
      </template>
    </el-dialog>

    <!-- 对话框 -->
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

    <BatchMoveDialog
      v-model="batchMoveOpen"
      :entries="selectedEntries"
      @done="handleBatchMoved"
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

    <ConfirmDialog
      v-model="batchDeleteOpen"
      title="批量删除确认"
      :message="batchDeleteMessage"
      confirm-text="删除"
      confirm-color="error"
      :loading="batchDeleteLoading"
      @confirm="confirmBatchDelete"
    />

    <!-- 打包进度：固定在底部中间，可取消 -->
    <Teleport to="body">
      <div v-if="zipping" class="zip-toast" data-testid="zip-progress">
        <div class="zip-head">
          <span class="zip-label">{{ zipLabel }}</span>
          <button type="button" class="text-btn" data-testid="zip-cancel" @click="cancelZip">
            取消
          </button>
        </div>
        <div class="bar">
          <span class="bar-fill" :style="{ width: `${zipProgress}%` }" />
        </div>
      </div>
    </Teleport>

    <!-- 拖拽遮罩 -->
    <div v-if="auth.isAdmin && dragging" class="drop-overlay" data-testid="drop-overlay">
      <div class="drop-card">
        <Icon icon="mdi-cloud-upload-outline" :size="48" class="drop-icon" />
        <div class="drop-title">松开以上传到当前目录</div>
        <div class="drop-path">{{ currentPath }}</div>
      </div>
    </div>

    <!-- 上传面板 -->
    <div v-if="auth.isAdmin && panelVisible" class="upload-panel-float">
      <UploadPanel @close="uploadPanelOpen = false" @error="handleDialogError" />
    </div>
    <button
      v-else-if="auth.isAdmin && showUploadToggle"
      type="button"
      class="upload-toggle-float"
      data-testid="upload-toggle"
      @click="openUploadPanel"
    >
      <Icon
        :icon="uploadStore.resumable.length > 0 ? 'mdi-history' : 'mdi-cloud-upload-outline'"
        :size="16"
      />
      {{ uploadToggleLabel }}
    </button>

    <!-- 全局提示：挂到 body，避免被内容区的 overflow 裁掉 -->
    <Teleport to="body">
      <div
        v-if="snackbar.show"
        class="snackbar"
        :class="`snackbar--${snackbar.color}`"
        role="status"
        data-testid="snackbar"
      >
        {{ snackbar.message }}
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.files-page {
  max-width: 1200px;
  margin: 0 auto;
  padding-bottom: 56px;
}

/* 页面标题 */
.files-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.head-main h1 {
  font-size: 20px;
  font-weight: 600;
  color: var(--text-1);
}

.head-crumbs {
  margin-top: 6px;
}

.head-side {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.head-search {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  width: 240px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-card);
}

.head-search:focus-within {
  border-color: var(--primary);
}

.head-search-icon {
  color: var(--text-3);
}

.head-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  font-family: inherit;
  font-size: 13px;
  color: var(--text-1);
}

/* 工具栏 */
.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.btn-icon {
  margin-right: 4px;
}

.btn-caret {
  margin-left: 4px;
}

.mi {
  margin-right: 8px;
  color: var(--text-3);
}

.spacer {
  flex: 1;
}

.total-count {
  font-size: 12px;
  color: var(--text-3);
}

/* 批量操作条 */
.batch-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--primary);
  border-radius: var(--radius-md);
  background: var(--primary-weak);
}

.batch-icon {
  color: var(--primary);
}

.batch-count {
  font-size: 13px;
  font-weight: 600;
  color: var(--primary);
}

.hidden-input {
  display: none;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-2);
  cursor: pointer;
}

.icon-btn:hover {
  border-color: var(--primary);
  color: var(--primary);
}

.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

/* 错误条 */
.error-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 12px 16px;
  border-radius: var(--radius-md);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.error-text {
  flex: 1;
}

/* 打包进度 */
.zip-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 2200;
  width: min(360px, calc(100vw - 32px));
  padding: 12px 16px;
  transform: translateX(-50%);
  border-radius: var(--radius-md);
  background: var(--bg-card);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-3);
}

.zip-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}

.zip-label {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.text-btn {
  flex: none;
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-size: 12px;
  cursor: pointer;
}

.text-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.bar {
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-subtle);
  overflow: hidden;
}

.bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--grad-primary);
  transition: width 0.2s ease;
}

/* 拖拽遮罩 */
.drop-overlay {
  position: fixed;
  inset: 0;
  z-index: 2400;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in srgb, var(--text-1) 45%, transparent);
  backdrop-filter: blur(2px);
  pointer-events: none;
}

.drop-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: 420px;
  padding: 32px 40px;
  background: var(--bg-card);
  border: 2px dashed var(--primary);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-3);
}

.drop-icon {
  color: var(--primary);
}

.drop-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}

.drop-path {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-3);
}

/* 上传面板浮动 */
.upload-panel-float {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2200;
  width: min(420px, calc(100vw - 32px));
}

.upload-toggle-float {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2200;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 16px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--grad-primary);
  color: #fff;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  box-shadow: var(--shadow-2);
}

/* 提示条 */
.snackbar {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 2300;
  padding: 10px 18px;
  transform: translateX(-50%);
  border-radius: var(--radius-md);
  font-size: 13px;
  box-shadow: var(--shadow-2);
  background: var(--bg-card);
  border: 1px solid var(--border);
  color: var(--text-1);
}

.snackbar--success {
  border-color: var(--success);
  color: var(--success);
}

.snackbar--error {
  border-color: var(--danger);
  color: var(--danger);
}

.snackbar--info {
  border-color: var(--info);
  color: var(--info);
}

.snackbar--warning {
  border-color: var(--warning);
  color: var(--warning);
}

@media (max-width: 767px) {
  .files-head {
    flex-direction: column;
  }

  .head-side {
    width: 100%;
  }

  .head-search {
    flex: 1;
    width: auto;
  }
}
</style>
