<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ApiError } from '../api/client'
import SettingsForm from '../components/SettingsForm.vue'
import Icon from '../components/ui/Icon.vue'
import { cloneSettings, useSettingsStore } from '../stores/settings'
import { applyCssVars } from '../theme'
import type { SiteSettings } from '../../shared/types'

const store = useSettingsStore()

const draft = ref<SiteSettings>(cloneSettings(store.settings))
const ready = ref(false)
const saving = ref(false)
const resetting = ref(false)
const resetDialog = ref(false)
const snackbar = reactive({
  show: false,
  text: '',
  color: 'success' as 'success' | 'error',
})

function notify(text: string, color: 'success' | 'error'): void {
  snackbar.text = text
  snackbar.color = color
  snackbar.show = true
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback
}

onMounted(async () => {
  try {
    await store.load()
  } catch (error) {
    notify(errorMessage(error, '加载站点设置失败'), 'error')
  } finally {
    draft.value = cloneSettings(store.settings)
    ready.value = true
  }
})

function handlePreview(next: SiteSettings): void {
  // 预览同时写入 store，让标题/Logo/页脚/背景等非主题字段也实时变化。
  store.setPreview(next)
  applyCssVars(next)
}

/** 丢弃预览并回到已保存的设置。 */
function restoreSavedSettings(): void {
  store.clearPreview()
  applyCssVars(store.settings)
}

async function handleSave(next: SiteSettings): Promise<void> {
  if (saving.value) {
    return
  }
  saving.value = true
  try {
    await store.save(next)
    draft.value = cloneSettings(store.settings)
    restoreSavedSettings()
    notify('设置已保存', 'success')
  } catch (error) {
    notify(errorMessage(error, '保存设置失败'), 'error')
  } finally {
    saving.value = false
  }
}

function askReset(): void {
  resetDialog.value = true
}

async function confirmReset(): Promise<void> {
  if (resetting.value) {
    return
  }
  resetting.value = true
  try {
    await store.reset()
    draft.value = cloneSettings(store.settings)
    restoreSavedSettings()
    notify('已恢复默认设置', 'success')
  } catch (error) {
    notify(errorMessage(error, '恢复默认设置失败'), 'error')
  } finally {
    resetting.value = false
    resetDialog.value = false
  }
}

onBeforeUnmount(() => {
  // 离开设置页时丢弃未保存的实时预览，回到已保存的设置。
  restoreSavedSettings()
})
</script>

<template>
  <div class="settings-page">
    <header class="page-head">
      <div>
        <h1>站点设置</h1>
        <p>修改会实时预览，点击“保存设置”后对所有访客生效。</p>
      </div>
    </header>

    <div v-if="!ready" class="loading-card">
      <el-skeleton :rows="6" animated />
    </div>

    <SettingsForm
      v-else
      :model-value="draft"
      :saving="saving"
      @save="handleSave"
      @reset="askReset"
      @preview="handlePreview"
    />

    <el-dialog v-model="resetDialog" title="恢复默认设置" width="440px" align-center>
      <p class="dialog-text">
        确定要把所有站点设置恢复为默认值吗？当前保存的自定义设置会丢失。
      </p>
      <template #footer>
        <el-button :disabled="resetting" @click="resetDialog = false">取消</el-button>
        <el-button type="danger" :loading="resetting" @click="confirmReset">
          确定恢复
        </el-button>
      </template>
    </el-dialog>

    <el-alert
      v-if="snackbar.show"
      class="page-toast"
      :type="snackbar.color === 'error' ? 'error' : 'success'"
      :title="snackbar.text"
      show-icon
      @close="snackbar.show = false"
    />
  </div>
</template>

<style scoped>
.settings-page {
  max-width: 1120px;
  margin: 0 auto;
}

.loading-card {
  padding: 20px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
}

.dialog-text {
  font-size: 14px;
  line-height: 1.7;
  color: var(--text-2);
}

/* 页面级提示固定在右下，不遮挡表单操作区。 */
.page-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2100;
  width: min(360px, calc(100vw - 48px));
  box-shadow: var(--shadow-2);
}
</style>
