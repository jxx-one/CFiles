<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type {
  BatchMoveResult,
  FileEntry,
  ListResponse,
} from '../../shared/types'
import { api, ApiError } from '../api/client'
import FileIcon from './FileIcon.vue'
import Icon from './ui/Icon.vue'

const props = defineProps<{
  modelValue: boolean
  /** 选中的条目；它们自身及其子目录都不能作为目标。 */
  entries: FileEntry[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  done: [result: BatchMoveResult]
  error: [message: string]
}>()

interface TreeNode {
  entry: FileEntry
  depth: number
}

const ROOT_ENTRY: FileEntry = {
  name: '根目录',
  path: '/',
  kind: 'folder',
  size: 0,
  contentType: null,
  updatedAt: 0,
  isPublic: false,
  inheritedPublic: false,
  canPreview: false,
}

const expanded = reactive(new Set<string>())
const childrenByPath = ref<Record<string, FileEntry[]>>({})
const loadingPaths = reactive(new Set<string>())
const selectedPath = ref<string | null>(null)
const submitting = ref(false)

const count = computed(() => props.entries.length)

/** 与 Worker 端一致的路径边界判断：不会把 `/ab` 当成 `/a` 的子路径。 */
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

/** 目标不能是任何一个被移动的条目，也不能在它们下面。 */
function isDisabled(entry: FileEntry): boolean {
  return props.entries.some((moved) => pathIsUnder(entry.path, moved.path))
}

/** 用来在树里标出“这些项当前所在的位置”。 */
function isCurrentParent(entry: FileEntry): boolean {
  const parentPaths = new Set(
    props.entries.map((moved) => parentOf(moved.path)),
  )
  return parentPaths.has(normalizePath(entry.path))
}

function parentOf(path: string): string {
  const normalized = normalizePath(path)
  const index = normalized.lastIndexOf('/')
  return index <= 0 ? '/' : normalized.slice(0, index)
}

function isExpanded(path: string): boolean {
  return expanded.has(path)
}

const rows = computed<TreeNode[]>(() => {
  const result: TreeNode[] = []

  function walk(entry: FileEntry, depth: number): void {
    result.push({ entry, depth })
    if (!expanded.has(entry.path)) {
      return
    }
    for (const child of childrenByPath.value[entry.path] ?? []) {
      walk(child, depth + 1)
    }
  }

  walk(ROOT_ENTRY, 0)
  return result
})

function describeError(caught: unknown): string {
  if (caught instanceof ApiError) {
    return caught.message || '移动失败，请稍后重试'
  }
  return '移动失败，请稍后重试'
}

async function loadDirectory(path: string): Promise<void> {
  if (childrenByPath.value[path] !== undefined || loadingPaths.has(path)) {
    return
  }

  loadingPaths.add(path)
  try {
    const response = await api.get<ListResponse>(
      `/api/list?path=${encodeURIComponent(path)}&pageSize=500`,
    )
    childrenByPath.value = {
      ...childrenByPath.value,
      [path]: response.items.filter((item) => item.kind === 'folder'),
    }
  } catch (caught) {
    emit('error', describeError(caught))
  } finally {
    loadingPaths.delete(path)
  }
}

function reset(): void {
  expanded.clear()
  expanded.add('/')
  childrenByPath.value = {}
  loadingPaths.clear()
  selectedPath.value = null
  submitting.value = false
  void loadDirectory('/')
}

watch(
  [() => props.modelValue, () => props.entries.map((entry) => entry.path).join('\n')],
  ([open], previous) => {
    if (!open) {
      return
    }
    const wasOpen = previous?.[0] ?? false
    if (!wasOpen) {
      reset()
    }
  },
  { immediate: true },
)

async function toggle(entry: FileEntry): Promise<void> {
  if (expanded.has(entry.path)) {
    expanded.delete(entry.path)
    return
  }

  expanded.add(entry.path)
  await loadDirectory(entry.path)
}

function select(entry: FileEntry): void {
  if (isDisabled(entry)) {
    return
  }
  selectedPath.value = entry.path
}

function update(value: boolean): void {
  emit('update:modelValue', value)
}

async function submit(): Promise<void> {
  if (submitting.value || selectedPath.value === null || props.entries.length === 0) {
    return
  }

  submitting.value = true
  try {
    const result = await api.post<BatchMoveResult>('/api/files/batch-move', {
      paths: props.entries.map((entry) => entry.path),
      parentPath: selectedPath.value,
    })
    emit('done', result)
    update(false)
  } catch (caught) {
    emit('error', describeError(caught))
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    :title="`批量移动 · ${count} 项`"
    width="520px"
    :close-on-click-modal="!submitting"
    align-center
    data-testid="batch-move-dialog"
    @update:model-value="update"
  >
    <p class="move-hint">
      选择目标文件夹。已选中的 {{ count }} 项及其子目录不可选。
    </p>

    <div class="move-tree" data-testid="batch-move-tree">
      <div
        v-for="row in rows"
        :key="row.entry.path"
        class="move-row"
        data-testid="batch-move-node"
        :data-path="row.entry.path"
      >
        <button
          v-if="row.entry.kind === 'folder'"
          type="button"
          class="tree-toggle"
          data-testid="batch-move-expand"
          :data-path="row.entry.path"
          :aria-label="`展开 ${row.entry.name}`"
          @click="toggle(row.entry)"
        >
          <Icon
            :icon="isExpanded(row.entry.path) ? 'mdi-chevron-down' : 'mdi-chevron-right'"
            :size="16"
          />
        </button>
        <span v-else class="tree-toggle-spacer" />

        <button
          type="button"
          class="move-select"
          data-testid="batch-move-select"
          :data-path="row.entry.path"
          :disabled="isDisabled(row.entry)"
          :class="{ 'move-select--selected': selectedPath === row.entry.path }"
          :style="{ paddingLeft: `${8 + row.depth * 16}px` }"
          @click="select(row.entry)"
        >
          <FileIcon :entry="row.entry" :size="18" />
          <span class="move-name">{{ row.entry.name }}</span>
          <span v-if="isCurrentParent(row.entry)" class="move-current">
            当前所在
          </span>
        </button>
      </div>
    </div>

    <div v-if="loadingPaths.size > 0" class="move-loading">
      <span class="loading-bar" />
    </div>

    <template #footer>
      <el-button :disabled="submitting" @click="update(false)">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        :disabled="selectedPath === null"
        data-testid="batch-move-submit"
        @click="submit"
      >
        移动到此处
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.move-hint {
  margin-bottom: 10px;
  font-size: 13px;
  color: var(--text-3);
}

.move-tree {
  max-height: 46vh;
  overflow: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-card);
}

.move-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.tree-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.tree-toggle:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.tree-toggle-spacer {
  width: 26px;
  flex: none;
}

.move-select {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-1);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.move-select:hover:not(:disabled) {
  background: var(--bg-hover);
}

.move-select--selected {
  background: var(--primary-weak);
  color: var(--primary);
}

.move-select:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.move-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.move-current {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-3);
}

.move-loading {
  height: 2px;
  margin-top: 8px;
  overflow: hidden;
  border-radius: 2px;
  background: var(--bg-hover);
}

.loading-bar {
  display: block;
  width: 30%;
  height: 100%;
  background: var(--primary);
  animation: slide 1.1s ease-in-out infinite;
}

@keyframes slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(400%);
  }
}
</style>
