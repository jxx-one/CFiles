<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ReadmeNoteSummary, ReadmePosition } from '../../shared/types'
import { ApiError } from '../api/client'
import {
  createReadmeNote,
  deleteReadmeNote,
  fetchReadmeNoteDetail,
  fetchReadmeNotes,
  updateReadmeNote,
} from '../api/readmes'
import { formatDate } from '../lib/format'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import EmptyState from '../components/EmptyState.vue'
import FolderPicker from '../components/FolderPicker.vue'
import Icon from '../components/ui/Icon.vue'

/**
 * 目录说明管理页。
 *
 * 说明内容存在数据库里，按目录 + 位置挂载：同一目录最多三条，分别是文件列表
 * 上方（顶部）、下方（底部）、进入目录时弹窗（弹窗），每个位置最多一条。
 * 选择“子目录也显示”后，它下面的所有子目录都会看到这段说明（子目录自己有
 * 同位置说明时以自己的为准）。说明不会出现在文件列表里。
 */

const POSITIONS: { value: ReadmePosition; label: string; hint: string; icon: string }[] = [
  { value: 'top', label: '顶部', hint: '文件列表上方', icon: 'mdi-arrow-up-bold-box-outline' },
  { value: 'bottom', label: '底部', hint: '文件列表下方', icon: 'mdi-arrow-down-bold-box-outline' },
  { value: 'popup', label: '弹窗', hint: '进入目录时弹出', icon: 'mdi-message-badge-outline' },
]

function positionLabel(value: ReadmePosition): string {
  return POSITIONS.find((item) => item.value === value)?.label ?? '顶部'
}

const notes = ref<ReadmeNoteSummary[]>([])
const loading = ref(true)
const error = ref('')
const message = ref('')
let messageTimer = 0

const dialogOpen = ref(false)
const pickerOpen = ref(false)
const editingId = ref<string | null>(null)
const draftPath = ref('/')
const draftContent = ref('')
const draftPosition = ref<ReadmePosition>('top')
const draftRecursive = ref(false)
const saving = ref(false)
const formError = ref('')

const pendingDelete = ref<ReadmeNoteSummary | null>(null)
const deleting = ref(false)

const editing = computed(() => editingId.value !== null)

/** 正文字节数：与后端的 256KB 限制对齐。 */
const contentBytes = computed(() => new TextEncoder().encode(draftContent.value).byteLength)
const contentTooLarge = computed(() => contentBytes.value > 256 * 1024)

function messageOf(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback
}

function flash(text: string): void {
  message.value = text
  window.clearTimeout(messageTimer)
  messageTimer = window.setTimeout(() => {
    message.value = ''
  }, 2600)
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    notes.value = await fetchReadmeNotes()
  } catch (caught) {
    error.value = messageOf(caught, '加载目录说明失败')
  } finally {
    loading.value = false
  }
}

onMounted(load)

function openCreate(): void {
  editingId.value = null
  draftPath.value = '/'
  draftContent.value = ''
  draftPosition.value = 'top'
  draftRecursive.value = false
  formError.value = ''
  dialogOpen.value = true
}

async function openEdit(note: ReadmeNoteSummary): Promise<void> {
  editingId.value = note.id
  draftPath.value = note.path
  draftPosition.value = note.position
  draftRecursive.value = note.recursive
  draftContent.value = ''
  formError.value = ''
  dialogOpen.value = true
  try {
    const detail = await fetchReadmeNoteDetail(note.id)
    // 打开期间可能又被改过，按 id 校验一次再用返回值覆盖草稿。
    if (editingId.value === note.id) {
      draftPath.value = detail.path
      draftContent.value = detail.content
      draftPosition.value = detail.position
      draftRecursive.value = detail.recursive
    }
  } catch (caught) {
    formError.value = messageOf(caught, '加载说明内容失败')
  }
}

function pickFolder(path: string): void {
  draftPath.value = path
  pickerOpen.value = false
}

async function save(): Promise<void> {
  if (saving.value) {
    return
  }
  if (draftContent.value.trim() === '') {
    formError.value = '说明内容不能为空'
    return
  }
  if (contentTooLarge.value) {
    formError.value = '说明内容不能超过 256KB'
    return
  }

  saving.value = true
  formError.value = ''
  const input = {
    path: draftPath.value,
    content: draftContent.value,
    position: draftPosition.value,
    recursive: draftRecursive.value,
  }
  try {
    if (editingId.value === null) {
      await createReadmeNote(input)
      flash('已添加目录说明')
    } else {
      await updateReadmeNote(editingId.value, input)
      flash('已保存修改')
    }
    dialogOpen.value = false
    await load()
  } catch (caught) {
    formError.value = messageOf(caught, '保存失败，请稍后重试')
  } finally {
    saving.value = false
  }
}

function askDelete(note: ReadmeNoteSummary): void {
  pendingDelete.value = note
}

async function confirmDelete(): Promise<void> {
  const target = pendingDelete.value
  if (target === null || deleting.value) {
    return
  }
  deleting.value = true
  try {
    await deleteReadmeNote(target.id)
    pendingDelete.value = null
    flash('已删除')
    await load()
  } catch (caught) {
    flash(messageOf(caught, '删除失败，请稍后重试'))
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <div class="readmes-page">
    <header class="page-head">
      <div>
        <h1>目录说明</h1>
        <p>
          按目录写 Markdown 说明，可选择放在文件列表上方、下方，或进入目录时弹窗；
          一个目录每个位置最多一条。说明存在数据库里，不会出现在文件中。
        </p>
      </div>
      <div class="head-actions">
        <el-button data-testid="readme-refresh" @click="load">
          <Icon icon="mdi-refresh" :size="15" class="btn-icon" />
          刷新
        </el-button>
        <el-button type="primary" data-testid="readme-create" @click="openCreate">
          <Icon icon="mdi-plus" :size="15" class="btn-icon" />
          添加目录说明
        </el-button>
      </div>
    </header>

    <div v-if="message" class="toast" data-testid="readmes-toast">{{ message }}</div>

    <section class="card">
      <div class="card-head">
        <h2>已添加的目录说明</h2>
        <span class="head-count num">{{ notes.length }} 条</span>
      </div>

      <div v-if="error" class="error-bar">
        <Icon icon="mdi-alert-circle-outline" :size="16" />
        <span class="error-text">{{ error }}</span>
        <button type="button" class="link-btn" @click="load">重试</button>
      </div>

      <el-skeleton v-else-if="loading" :rows="5" animated />

      <EmptyState
        v-else-if="notes.length === 0"
        title="还没有目录说明"
        description="点右上角「添加目录说明」，选一个文件夹并写上说明内容。"
        icon="mdi-book-open-variant"
      >
        <el-button type="primary" @click="openCreate">添加第一条</el-button>
      </EmptyState>

      <div v-else class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">目录</th>
              <th scope="col">位置</th>
              <th scope="col">子目录继承</th>
              <th scope="col">内容摘要</th>
              <th scope="col">更新时间</th>
              <th scope="col" class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="note in notes" :key="note.id" data-testid="readme-row">
              <td class="path-cell">
                <span class="path-name" :title="note.path">{{ note.path }}</span>
                <span class="path-dir">{{ note.name }}</span>
              </td>
              <td>
                <span class="tag tag--info" data-testid="readme-position">
                  {{ positionLabel(note.position) }}
                </span>
              </td>
              <td>
                <span class="tag" :class="note.recursive ? 'tag--success' : 'tag--neutral'">
                  {{ note.recursive ? '是' : '否' }}
                </span>
              </td>
              <td class="excerpt-cell" :title="note.excerpt">{{ note.excerpt || '（空）' }}</td>
              <td class="num time-cell">{{ formatDate(note.updatedAt) }}</td>
              <td class="col-actions">
                <button
                  type="button"
                  class="link-btn"
                  data-testid="readme-edit"
                  @click="openEdit(note)"
                >
                  编辑
                </button>
                <button
                  type="button"
                  class="link-btn is-danger"
                  data-testid="readme-delete"
                  @click="askDelete(note)"
                >
                  删除
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 添加 / 编辑 -->
    <el-dialog
      v-model="dialogOpen"
      :title="editing ? '编辑目录说明' : '添加目录说明'"
      width="640px"
      align-center
      data-testid="readme-dialog"
      @closed="formError = ''"
    >
      <div class="form-row">
        <span class="form-label">目标目录</span>
        <div class="path-picker">
          <code class="path-value" data-testid="readme-path">{{ draftPath }}</code>
          <el-button size="small" data-testid="readme-pick" @click="pickerOpen = true">
            <Icon icon="mdi-folder-search-outline" :size="14" class="btn-icon" />
            选择文件夹
          </el-button>
        </div>
      </div>

      <div class="form-row">
        <span class="form-label">展示位置</span>
        <div class="position-options" data-testid="readme-position-options">
          <button
            v-for="option in POSITIONS"
            :key="option.value"
            type="button"
            class="position-option"
            :class="{ 'is-active': draftPosition === option.value }"
            :data-testid="`readme-position-${option.value}`"
            @click="draftPosition = option.value"
          >
            <Icon :icon="option.icon" :size="16" class="position-icon" />
            <span class="position-main">{{ option.label }}</span>
            <span class="position-hint">{{ option.hint }}</span>
          </button>
        </div>
        <div class="form-hint">同一个目录每个位置最多一条说明</div>
      </div>

      <div class="form-row">
        <span class="form-label">说明内容</span>
        <el-input
          v-model="draftContent"
          type="textarea"
          :rows="12"
          placeholder="支持 Markdown：标题、列表、表格、代码块、链接……"
          data-testid="readme-content"
        />
        <div class="form-hint" :class="{ 'is-error': contentTooLarge }">
          {{ (contentBytes / 1024).toFixed(1) }} KB / 256 KB
        </div>
      </div>

      <div class="form-row switch-row">
        <div class="switch-copy">
          <span class="form-label">在子目录中也显示</span>
          <span class="form-hint">子目录自己写了说明时，以子目录的为准</span>
        </div>
        <el-switch v-model="draftRecursive" data-testid="readme-recursive" />
      </div>

      <p v-if="formError" class="form-error" data-testid="readme-form-error">{{ formError }}</p>

      <template #footer>
        <el-button :disabled="saving" @click="dialogOpen = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="readme-save" @click="save">
          保存
        </el-button>
      </template>
    </el-dialog>

    <FolderPicker
      v-model="pickerOpen"
      :initial-path="draftPath"
      title="选择要添加说明的文件夹"
      @select="pickFolder"
    />

    <ConfirmDialog
      :model-value="pendingDelete !== null"
      title="删除目录说明"
      :message="`删除后「${pendingDelete?.path ?? ''}」的说明会立即消失，文件本身不受影响。`"
      confirm-text="删除"
      :loading="deleting"
      @update:model-value="pendingDelete = null"
      @confirm="confirmDelete"
    />
  </div>
</template>

<style scoped>
.readmes-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 1180px;
  margin: 0 auto;
}

.head-actions {
  display: flex;
  gap: 8px;
  flex: none;
}

.btn-icon {
  margin-right: 4px;
}

.toast {
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--success-weak);
  color: var(--success);
  font-size: 13px;
}

.head-count {
  font-size: 12px;
  color: var(--text-3);
}

.table-wrap {
  margin: 0 -8px;
  overflow-x: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.data-table th {
  padding: 0 8px 8px;
  text-align: left;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-3);
  white-space: nowrap;
  border-bottom: 1px solid var(--border);
}

.data-table td {
  height: 52px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
  color: var(--text-1);
  white-space: nowrap;
}

.data-table tbody tr:last-child td {
  border-bottom: 0;
}

.data-table tbody tr:hover td {
  background: var(--bg-hover);
}

.path-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.path-name {
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--text-1);
}

.path-dir {
  font-size: 12px;
  color: var(--text-3);
}

.excerpt-cell {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-2);
}

.time-cell {
  font-size: 12px;
  color: var(--text-2);
}

.col-actions {
  width: 110px;
  text-align: right;
}

.link-btn {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-1);
  font-size: 12px;
  cursor: pointer;
}

.link-btn:hover {
  background: var(--bg-hover);
  color: var(--primary);
}

.link-btn.is-danger:hover {
  background: var(--danger-weak);
  color: var(--danger);
}

.error-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.error-text {
  flex: 1;
}

/* -------------------------------- 对话框 -------------------------------- */

.form-row {
  margin-bottom: 16px;
}

.form-label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--text-2);
}

.form-hint {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-3);
}

.form-hint.is-error {
  color: var(--danger);
}

/* 展示位置：三张可点的卡片，比下拉更直观 */
.position-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.position-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.position-option:hover {
  border-color: var(--border-strong);
}

.position-option.is-active {
  border-color: var(--primary);
  background: var(--primary-weak);
}

.position-icon {
  color: var(--text-2);
}

.position-option.is-active .position-icon {
  color: var(--primary);
}

.position-main {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-1);
}

.position-hint {
  font-size: 12px;
  color: var(--text-3);
}

.path-picker {
  display: flex;
  align-items: center;
  gap: 8px;
}

.path-value {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-1);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.switch-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.switch-copy {
  flex: 1;
  min-width: 0;
}

.switch-copy .form-label {
  margin-bottom: 2px;
}

.switch-copy .form-hint {
  margin-top: 0;
}

.form-error {
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

@media (max-width: 767px) {
  .readmes-page .page-head {
    flex-direction: column;
    align-items: flex-start;
  }

  .table-wrap {
    margin: 0;
  }

  .data-table thead {
    display: none;
  }

  .data-table,
  .data-table tbody {
    display: block;
  }

  .data-table tr {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-areas:
      'path path'
      'position recursive'
      'excerpt excerpt'
      'time time'
      'actions actions';
    gap: 4px 8px;
    padding: 12px 0;
    border-bottom: 1px solid var(--border);
  }

  .data-table tbody tr:last-child {
    border-bottom: 0;
  }

  .data-table td {
    height: auto;
    padding: 0;
    border: 0;
    white-space: normal;
  }

  .data-table td:nth-child(1) {
    grid-area: path;
  }

  .data-table td:nth-child(2) {
    grid-area: position;
  }

  .data-table td:nth-child(3) {
    grid-area: recursive;
  }

  .data-table td:nth-child(4) {
    grid-area: excerpt;
    max-width: 100%;
  }

  .data-table td:nth-child(5) {
    grid-area: time;
    text-align: left;
  }

  .data-table td:nth-child(6) {
    grid-area: actions;
    width: auto;
    text-align: left;
    padding-top: 2px;
  }

  .position-options {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
