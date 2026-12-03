<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useTheme } from 'vuetify'
import { ApiError } from '../api/client'
import SettingsForm from '../components/SettingsForm.vue'
import { cloneSettings, useSettingsStore } from '../stores/settings'
import { applyCssVars, applyTheme } from '../theme'
import type { SiteSettings } from '../../shared/types'

const store = useSettingsStore()
const theme = useTheme()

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
  applyTheme(theme, next)
  applyCssVars(next)
}

/** 丢弃预览并回到已保存的设置。 */
function restoreSavedSettings(): void {
  store.clearPreview()
  applyTheme(theme, store.settings)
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
  <v-container class="py-6">
    <div class="mb-4">
      <h1 class="text-h5 font-weight-bold">站点设置</h1>
      <p class="text-body-2 text-medium-emphasis mt-1">
        修改会实时预览，点击“保存设置”后对所有访客生效。
      </p>
    </div>

    <v-progress-linear v-if="!ready" indeterminate color="primary" class="mb-4" />

    <SettingsForm
      v-if="ready"
      :model-value="draft"
      :saving="saving"
      @save="handleSave"
      @reset="askReset"
      @preview="handlePreview"
    />

    <v-dialog v-model="resetDialog" max-width="420">
      <v-card>
        <v-card-title>恢复默认设置</v-card-title>
        <v-card-text>
          确定要把所有站点设置恢复为默认值吗？当前保存的自定义设置会丢失。
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" :disabled="resetting" @click="resetDialog = false">
            取消
          </v-btn>
          <v-btn color="error" :loading="resetting" @click="confirmReset">
            确定恢复
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-snackbar
      v-model="snackbar.show"
      :color="snackbar.color"
      :timeout="3000"
      location="bottom"
    >
      {{ snackbar.text }}
      <template #actions>
        <v-btn variant="text" @click="snackbar.show = false">关闭</v-btn>
      </template>
    </v-snackbar>
  </v-container>
</template>
