<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SiteSettings } from '../../shared/types'
import { assignSettings, cloneSettings } from '../stores/settings'

const props = withDefaults(
  defineProps<{
    modelValue: SiteSettings
    saving?: boolean
  }>(),
  { saving: false },
)

const emit = defineEmits<{
  save: [draft: SiteSettings]
  reset: []
  preview: [draft: SiteSettings]
}>()

const draft = ref<SiteSettings>(cloneSettings(props.modelValue))

// 父组件在保存 / 恢复默认后替换草稿时同步到表单内部；这种同步不应该再触发
// 预览事件，否则会把刚清掉的预览又设置回来。
let syncingFromProps = false

watch(
  () => props.modelValue,
  (value) => {
    syncingFromProps = true
    assignSettings(draft.value, value)
    syncingFromProps = false
  },
  { deep: true, flush: 'sync' },
)

// 每次修改都通知外层做实时预览；校验不通过时先不推送，避免非法颜色等中间
// 状态进入 Vuetify 主题（也会产生控制台警告）。
watch(
  draft,
  (value) => {
    if (syncingFromProps) {
      return
    }
    const invalid = Object.values(validateSettings(value)).some((message) =>
      Boolean(message),
    )
    if (invalid) {
      return
    }
    emit('preview', cloneSettings(value))
  },
  { deep: true, flush: 'sync' },
)

interface SettingsErrors {
  title?: string
  footer?: string
  logoLight?: string
  logoDark?: string
  backgroundLight?: string
  backgroundDark?: string
  primaryLight?: string
  secondaryLight?: string
  primaryDark?: string
  secondaryDark?: string
  defaultTheme?: string
  pageSize?: string
  tokenTtlHours?: string
  uploadThresholdMiB?: string
  maxFileSizeGiB?: string
  zipMemoryLimitMiB?: string
  glassAppbar?: string
  glassFilelist?: string
  glassPreview?: string
}

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

function validateUrl(value: string): string {
  if (value === '') {
    return ''
  }
  if (value.length > 2048) {
    return '地址不能超过 2048 个字符'
  }
  if (value.startsWith('/')) {
    if (value.startsWith('//') || value.startsWith('/\\')) {
      return '地址不能以 // 开头的协议相对地址'
    }
    return ''
  }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return '地址不是合法的网址'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return '只允许 http:// 或 https:// 链接'
  }
  return ''
}

function validateColor(value: string, label: string): string {
  return COLOR_PATTERN.test(value) ? '' : `${label}必须是 #RRGGBB 格式的颜色`
}

function validateInteger(value: number, label: string, min: number, max: number): string {
  if (!Number.isInteger(value)) {
    return `${label}必须是 ${min}–${max} 的整数`
  }
  if (value < min || value > max) {
    return `${label}必须在 ${min}–${max} 之间`
  }
  return ''
}

function validateSettings(settings: SiteSettings): SettingsErrors {
  const errors: SettingsErrors = {}

  if (settings.title.length > 100) {
    errors.title = '站点标题不能超过 100 个字符'
  }
  if (settings.footer.length > 2000) {
    errors.footer = '页脚文字不能超过 2000 个字符'
  }

  const logoLight = validateUrl(settings.logo.light)
  if (logoLight) {
    errors.logoLight = `浅色 Logo ${logoLight}`
  }
  const logoDark = validateUrl(settings.logo.dark)
  if (logoDark) {
    errors.logoDark = `深色 Logo ${logoDark}`
  }
  const backgroundLight = validateUrl(settings.background.light)
  if (backgroundLight) {
    errors.backgroundLight = `浅色背景 ${backgroundLight}`
  }
  const backgroundDark = validateUrl(settings.background.dark)
  if (backgroundDark) {
    errors.backgroundDark = `深色背景 ${backgroundDark}`
  }

  const primaryLight = validateColor(settings.theme.light.primary, '浅色主题主色')
  if (primaryLight) {
    errors.primaryLight = primaryLight
  }
  const secondaryLight = validateColor(settings.theme.light.secondary, '浅色主题次色')
  if (secondaryLight) {
    errors.secondaryLight = secondaryLight
  }
  const primaryDark = validateColor(settings.theme.dark.primary, '深色主题主色')
  if (primaryDark) {
    errors.primaryDark = primaryDark
  }
  const secondaryDark = validateColor(settings.theme.dark.secondary, '深色主题次色')
  if (secondaryDark) {
    errors.secondaryDark = secondaryDark
  }

  if (!['system', 'light', 'dark'].includes(settings.defaultTheme)) {
    errors.defaultTheme = '默认主题必须是跟随系统、浅色或深色'
  }

  const pageSize = validateInteger(settings.pageSize, '每页数量', 10, 500)
  if (pageSize) {
    errors.pageSize = pageSize
  }
  const tokenTtlHours = validateInteger(settings.tokenTtlHours, '令牌有效期', 1, 720)
  if (tokenTtlHours) {
    errors.tokenTtlHours = tokenTtlHours
  }
  const uploadThreshold = validateInteger(
    settings.uploadThresholdMiB,
    '分片上传阈值',
    5,
    500,
  )
  if (uploadThreshold) {
    errors.uploadThresholdMiB = uploadThreshold
  }
  const maxFileSize = validateInteger(settings.maxFileSizeGiB, '单文件大小上限', 1, 10)
  if (maxFileSize) {
    errors.maxFileSizeGiB = maxFileSize
  }
  const zipMemory = validateInteger(settings.zipMemoryLimitMiB, '压缩内存上限', 50, 1000)
  if (zipMemory) {
    errors.zipMemoryLimitMiB = zipMemory
  }

  const glassAppbar = validateInteger(settings.glassmorphism.appbar, '顶栏毛玻璃', 0, 100)
  if (glassAppbar) {
    errors.glassAppbar = glassAppbar
  }
  const glassFilelist = validateInteger(
    settings.glassmorphism.filelist,
    '文件列表毛玻璃',
    0,
    100,
  )
  if (glassFilelist) {
    errors.glassFilelist = glassFilelist
  }
  const glassPreview = validateInteger(
    settings.glassmorphism.preview,
    '预览毛玻璃',
    0,
    100,
  )
  if (glassPreview) {
    errors.glassPreview = glassPreview
  }

  return errors
}

const errors = computed(() => validateSettings(draft.value))
const hasErrors = computed(() => Object.values(errors.value).some((message) => Boolean(message)))
const canSave = computed(() => !hasErrors.value && !props.saving)

const themeOptions = [
  { title: '跟随系统', value: 'system' },
  { title: '浅色', value: 'light' },
  { title: '深色', value: 'dark' },
]

type NumericField =
  | 'pageSize'
  | 'tokenTtlHours'
  | 'uploadThresholdMiB'
  | 'maxFileSizeGiB'
  | 'zipMemoryLimitMiB'

/** 数字输入框在清空时会传空字符串，这里统一转成 number/NaN 交给校验。 */
function setNumber(field: NumericField, value: string | number | null): void {
  const numeric = typeof value === 'number' ? value : Number(value)
  draft.value[field] = Number.isFinite(numeric) ? numeric : Number.NaN
}

function submit(): void {
  if (!canSave.value) {
    return
  }
  emit('save', cloneSettings(draft.value))
}
</script>

<template>
  <div>
    <v-card variant="flat" border class="mb-4">
      <v-card-title>基本信息</v-card-title>
      <v-card-text>
        <v-row>
          <v-col cols="12" md="6">
            <v-text-field
              v-model="draft.title"
              data-testid="title"
              label="站点标题"
              counter="100"
              maxlength="100"
              :error-messages="errors.title"
            />
          </v-col>
          <v-col cols="12">
            <v-textarea
              v-model="draft.footer"
              data-testid="footer"
              label="页脚文字"
              rows="3"
              counter="2000"
              maxlength="2000"
              :error-messages="errors.footer"
            />
          </v-col>
          <v-col cols="12" md="6">
            <v-text-field
              v-model="draft.logo.light"
              data-testid="logo-light"
              label="浅色 Logo 地址"
              placeholder="留空则不显示 Logo"
              :error-messages="errors.logoLight"
            />
          </v-col>
          <v-col cols="12" md="6">
            <v-text-field
              v-model="draft.logo.dark"
              data-testid="logo-dark"
              label="深色 Logo 地址"
              placeholder="留空则不显示 Logo"
              :error-messages="errors.logoDark"
            />
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>

    <v-card variant="flat" border class="mb-4">
      <v-card-title>外观</v-card-title>
      <v-card-text>
        <v-row>
          <v-col cols="12" sm="6">
            <v-text-field
              v-model="draft.theme.light.primary"
              data-testid="primary"
              label="浅色主题主色"
              placeholder="#4F46E5"
              :error-messages="errors.primaryLight"
            >
              <template #append-inner>
                <span
                  class="color-dot"
                  :style="{ backgroundColor: draft.theme.light.primary }"
                />
              </template>
            </v-text-field>
          </v-col>
          <v-col cols="12" sm="6">
            <v-text-field
              v-model="draft.theme.light.secondary"
              data-testid="secondary"
              label="浅色主题次色"
              placeholder="#7C3AED"
              :error-messages="errors.secondaryLight"
            >
              <template #append-inner>
                <span
                  class="color-dot"
                  :style="{ backgroundColor: draft.theme.light.secondary }"
                />
              </template>
            </v-text-field>
          </v-col>
          <v-col cols="12" sm="6">
            <v-text-field
              v-model="draft.theme.dark.primary"
              data-testid="primary-dark"
              label="深色主题主色"
              placeholder="#818CF8"
              :error-messages="errors.primaryDark"
            >
              <template #append-inner>
                <span
                  class="color-dot"
                  :style="{ backgroundColor: draft.theme.dark.primary }"
                />
              </template>
            </v-text-field>
          </v-col>
          <v-col cols="12" sm="6">
            <v-text-field
              v-model="draft.theme.dark.secondary"
              data-testid="secondary-dark"
              label="深色主题次色"
              placeholder="#A78BFA"
              :error-messages="errors.secondaryDark"
            >
              <template #append-inner>
                <span
                  class="color-dot"
                  :style="{ backgroundColor: draft.theme.dark.secondary }"
                />
              </template>
            </v-text-field>
          </v-col>

          <v-col cols="12" sm="6">
            <v-select
              v-model="draft.defaultTheme"
              data-testid="default-theme"
              :items="themeOptions"
              item-title="title"
              item-value="value"
              label="默认主题"
              :error-messages="errors.defaultTheme"
            />
          </v-col>

          <v-col cols="12" md="6">
            <v-text-field
              v-model="draft.background.light"
              data-testid="background-light"
              label="浅色背景图地址"
              placeholder="留空则使用默认背景"
              :error-messages="errors.backgroundLight"
            />
          </v-col>
          <v-col cols="12" md="6">
            <v-text-field
              v-model="draft.background.dark"
              data-testid="background-dark"
              label="深色背景图地址"
              placeholder="留空则使用默认背景"
              :error-messages="errors.backgroundDark"
            />
          </v-col>

          <v-col cols="12" md="4">
            <v-slider
              v-model="draft.glassmorphism.appbar"
              data-testid="glass-appbar"
              label="顶栏毛玻璃"
              :min="0"
              :max="100"
              :step="1"
              thumb-label
              :error-messages="errors.glassAppbar"
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-slider
              v-model="draft.glassmorphism.filelist"
              data-testid="glass-filelist"
              label="文件列表毛玻璃"
              :min="0"
              :max="100"
              :step="1"
              thumb-label
              :error-messages="errors.glassFilelist"
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-slider
              v-model="draft.glassmorphism.preview"
              data-testid="glass-preview"
              label="预览毛玻璃"
              :min="0"
              :max="100"
              :step="1"
              thumb-label
              :error-messages="errors.glassPreview"
            />
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>

    <v-card variant="flat" border class="mb-4">
      <v-card-title>功能</v-card-title>
      <v-card-text>
        <v-row>
          <v-col cols="12" md="4">
            <v-text-field
              :model-value="draft.pageSize"
              data-testid="pageSize"
              label="每页数量"
              type="number"
              min="10"
              max="500"
              step="1"
              :error-messages="errors.pageSize"
              @update:model-value="setNumber('pageSize', $event)"
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-text-field
              :model-value="draft.tokenTtlHours"
              data-testid="tokenTtlHours"
              label="令牌有效期（小时）"
              type="number"
              min="1"
              max="720"
              step="1"
              :error-messages="errors.tokenTtlHours"
              @update:model-value="setNumber('tokenTtlHours', $event)"
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-text-field
              :model-value="draft.uploadThresholdMiB"
              data-testid="uploadThresholdMiB"
              label="分片上传阈值（MiB）"
              type="number"
              min="5"
              max="500"
              step="1"
              :error-messages="errors.uploadThresholdMiB"
              @update:model-value="setNumber('uploadThresholdMiB', $event)"
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-text-field
              :model-value="draft.maxFileSizeGiB"
              data-testid="maxFileSizeGiB"
              label="单文件大小上限（GiB）"
              type="number"
              min="1"
              max="10"
              step="1"
              :error-messages="errors.maxFileSizeGiB"
              @update:model-value="setNumber('maxFileSizeGiB', $event)"
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-text-field
              :model-value="draft.zipMemoryLimitMiB"
              data-testid="zipMemoryLimitMiB"
              label="压缩内存上限（MiB）"
              type="number"
              min="50"
              max="1000"
              step="1"
              :error-messages="errors.zipMemoryLimitMiB"
              @update:model-value="setNumber('zipMemoryLimitMiB', $event)"
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-switch
              v-model="draft.preferPreview"
              data-testid="preferPreview"
              label="优先在线预览"
              color="primary"
              hide-details
            />
          </v-col>
          <v-col cols="12" md="4">
            <v-switch
              v-model="draft.externalViewer"
              data-testid="externalViewer"
              label="允许调用外部查看器"
              color="primary"
              hide-details
            />
          </v-col>
        </v-row>
      </v-card-text>
    </v-card>

    <div class="d-flex flex-wrap justify-end ga-3">
      <v-btn
        data-testid="reset"
        variant="text"
        color="error"
        :disabled="saving"
        @click="emit('reset')"
      >
        恢复默认
      </v-btn>
      <v-btn
        data-testid="save"
        color="primary"
        :disabled="!canSave"
        :loading="saving"
        @click="submit"
      >
        保存设置
      </v-btn>
    </div>
  </div>
</template>

<style scoped>
.color-dot {
  display: inline-block;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1px solid rgba(0, 0, 0, 0.2);
}
</style>
