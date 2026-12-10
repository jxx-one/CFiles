<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SiteSettings } from '../../shared/types'
import { assignSettings, cloneSettings } from '../stores/settings'
import Icon from './ui/Icon.vue'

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
// 状态进入主题。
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
  analyticsRetentionDays?: string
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
  const retention = validateInteger(
    settings.analyticsRetentionDays,
    '运营数据保留天数',
    1,
    365,
  )
  if (retention) {
    errors.analyticsRetentionDays = retention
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
  { label: '跟随系统', value: 'system' },
  { label: '浅色', value: 'light' },
  { label: '深色', value: 'dark' },
]

type NumericField =
  | 'pageSize'
  | 'tokenTtlHours'
  | 'uploadThresholdMiB'
  | 'maxFileSizeGiB'
  | 'zipMemoryLimitMiB'
  | 'analyticsRetentionDays'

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
  <div class="settings-form">
    <!-- 基本信息 -->
    <section class="card">
      <div class="card-head">
        <h2>基本信息</h2>
      </div>
      <div class="form-grid">
        <div class="field span-6">
          <label class="label" for="set-title">站点标题</label>
          <el-input
            id="set-title"
            v-model="draft.title"
            data-testid="title"
            maxlength="100"
            show-word-limit
          />
          <p v-if="errors.title" class="field-error">{{ errors.title }}</p>
        </div>

        <div class="field span-6">
          <label class="label" for="set-footer">页脚文字</label>
          <el-input
            id="set-footer"
            v-model="draft.footer"
            data-testid="footer"
            type="textarea"
            :rows="3"
            maxlength="2000"
            show-word-limit
          />
          <p class="field-hint">
            支持简单 HTML，例如 &lt;p align="center"&gt;✨ 云窝窝 · Made with ❤️ &amp; ☕ ✨&lt;/p&gt;；
            脚本与样式会被自动清除
          </p>
          <p v-if="errors.footer" class="field-error">{{ errors.footer }}</p>
        </div>

        <div class="field span-6">
          <label class="label" for="set-logo-light">浅色 Logo 地址</label>
          <el-input
            id="set-logo-light"
            v-model="draft.logo.light"
            data-testid="logo-light"
            placeholder="留空则不显示 Logo"
          />
          <p v-if="errors.logoLight" class="field-error">{{ errors.logoLight }}</p>
        </div>

        <div class="field span-6">
          <label class="label" for="set-logo-dark">深色 Logo 地址</label>
          <el-input
            id="set-logo-dark"
            v-model="draft.logo.dark"
            data-testid="logo-dark"
            placeholder="留空则不显示 Logo"
          />
          <p v-if="errors.logoDark" class="field-error">{{ errors.logoDark }}</p>
        </div>
      </div>
    </section>

    <!-- 外观 -->
    <section class="card">
      <div class="card-head">
        <h2>外观</h2>
      </div>
      <div class="form-grid">
        <div class="field span-3">
          <label class="label" for="set-primary">浅色主题主色</label>
          <div class="color-input">
            <span class="color-dot" :style="{ background: draft.theme.light.primary }" />
            <el-input id="set-primary" v-model="draft.theme.light.primary" data-testid="primary" placeholder="#4F46E5" />
          </div>
          <p v-if="errors.primaryLight" class="field-error">{{ errors.primaryLight }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-secondary">浅色主题次色</label>
          <div class="color-input">
            <span class="color-dot" :style="{ background: draft.theme.light.secondary }" />
            <el-input id="set-secondary" v-model="draft.theme.light.secondary" data-testid="secondary" placeholder="#7C3AED" />
          </div>
          <p v-if="errors.secondaryLight" class="field-error">{{ errors.secondaryLight }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-primary-dark">深色主题主色</label>
          <div class="color-input">
            <span class="color-dot" :style="{ background: draft.theme.dark.primary }" />
            <el-input id="set-primary-dark" v-model="draft.theme.dark.primary" data-testid="primary-dark" placeholder="#818CF8" />
          </div>
          <p v-if="errors.primaryDark" class="field-error">{{ errors.primaryDark }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-secondary-dark">深色主题次色</label>
          <div class="color-input">
            <span class="color-dot" :style="{ background: draft.theme.dark.secondary }" />
            <el-input id="set-secondary-dark" v-model="draft.theme.dark.secondary" data-testid="secondary-dark" placeholder="#A78BFA" />
          </div>
          <p v-if="errors.secondaryDark" class="field-error">{{ errors.secondaryDark }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-theme">默认主题</label>
          <el-select id="set-theme" v-model="draft.defaultTheme" data-testid="default-theme" style="width: 100%">
            <el-option v-for="opt in themeOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
          </el-select>
          <p v-if="errors.defaultTheme" class="field-error">{{ errors.defaultTheme }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-bg-light">浅色背景图地址</label>
          <el-input id="set-bg-light" v-model="draft.background.light" data-testid="background-light" placeholder="留空则使用默认背景" />
          <p v-if="errors.backgroundLight" class="field-error">{{ errors.backgroundLight }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-bg-dark">深色背景图地址</label>
          <el-input id="set-bg-dark" v-model="draft.background.dark" data-testid="background-dark" placeholder="留空则使用默认背景" />
          <p v-if="errors.backgroundDark" class="field-error">{{ errors.backgroundDark }}</p>
        </div>

        <div class="field span-3">
          <label class="label">顶栏毛玻璃</label>
          <div class="slider-row">
            <el-slider v-model="draft.glassmorphism.appbar" data-testid="glass-appbar" :min="0" :max="100" :step="1" :show-tooltip="true" />
            <span class="slider-value num">{{ draft.glassmorphism.appbar }}</span>
          </div>
          <p v-if="errors.glassAppbar" class="field-error">{{ errors.glassAppbar }}</p>
        </div>

        <div class="field span-3">
          <label class="label">文件列表毛玻璃</label>
          <div class="slider-row">
            <el-slider v-model="draft.glassmorphism.filelist" data-testid="glass-filelist" :min="0" :max="100" :step="1" />
            <span class="slider-value num">{{ draft.glassmorphism.filelist }}</span>
          </div>
          <p v-if="errors.glassFilelist" class="field-error">{{ errors.glassFilelist }}</p>
        </div>

        <div class="field span-3">
          <label class="label">预览毛玻璃</label>
          <div class="slider-row">
            <el-slider v-model="draft.glassmorphism.preview" data-testid="glass-preview" :min="0" :max="100" :step="1" />
            <span class="slider-value num">{{ draft.glassmorphism.preview }}</span>
          </div>
          <p v-if="errors.glassPreview" class="field-error">{{ errors.glassPreview }}</p>
        </div>
      </div>
    </section>

    <!-- 功能 -->
    <section class="card">
      <div class="card-head">
        <h2>功能与限制</h2>
      </div>
      <div class="form-grid">
        <div class="field span-3">
          <label class="label" for="set-page-size">每页数量</label>
          <el-input-number
            id="set-page-size"
            :model-value="draft.pageSize"
            data-testid="pageSize"
            :min="10"
            :max="500"
            :step="1"
            controls-position="right"
            style="width: 100%"
            @update:model-value="setNumber('pageSize', $event)"
          />
          <p v-if="errors.pageSize" class="field-error">{{ errors.pageSize }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-ttl">令牌有效期（小时）</label>
          <el-input-number
            id="set-ttl"
            :model-value="draft.tokenTtlHours"
            data-testid="tokenTtlHours"
            :min="1"
            :max="720"
            :step="1"
            controls-position="right"
            style="width: 100%"
            @update:model-value="setNumber('tokenTtlHours', $event)"
          />
          <p v-if="errors.tokenTtlHours" class="field-error">{{ errors.tokenTtlHours }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-threshold">分片上传阈值（MiB）</label>
          <el-input-number
            id="set-threshold"
            :model-value="draft.uploadThresholdMiB"
            data-testid="uploadThresholdMiB"
            :min="5"
            :max="500"
            :step="1"
            controls-position="right"
            style="width: 100%"
            @update:model-value="setNumber('uploadThresholdMiB', $event)"
          />
          <p v-if="errors.uploadThresholdMiB" class="field-error">{{ errors.uploadThresholdMiB }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-max-file">单文件大小上限（GiB）</label>
          <el-input-number
            id="set-max-file"
            :model-value="draft.maxFileSizeGiB"
            data-testid="maxFileSizeGiB"
            :min="1"
            :max="10"
            :step="1"
            controls-position="right"
            style="width: 100%"
            @update:model-value="setNumber('maxFileSizeGiB', $event)"
          />
          <p v-if="errors.maxFileSizeGiB" class="field-error">{{ errors.maxFileSizeGiB }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-zip-mem">压缩内存上限（MiB）</label>
          <el-input-number
            id="set-zip-mem"
            :model-value="draft.zipMemoryLimitMiB"
            data-testid="zipMemoryLimitMiB"
            :min="50"
            :max="1000"
            :step="1"
            controls-position="right"
            style="width: 100%"
            @update:model-value="setNumber('zipMemoryLimitMiB', $event)"
          />
          <p v-if="errors.zipMemoryLimitMiB" class="field-error">{{ errors.zipMemoryLimitMiB }}</p>
        </div>

        <div class="field span-3">
          <label class="label" for="set-retention">运营数据保留天数</label>
          <el-input-number
            id="set-retention"
            :model-value="draft.analyticsRetentionDays"
            data-testid="analyticsRetentionDays"
            :min="1"
            :max="365"
            :step="1"
            controls-position="right"
            style="width: 100%"
            @update:model-value="setNumber('analyticsRetentionDays', $event)"
          />
          <p class="field-hint">登录记录与下载记录超过该天数会被自动清理（1–365 天）</p>
          <p v-if="errors.analyticsRetentionDays" class="field-error">
            {{ errors.analyticsRetentionDays }}
          </p>
        </div>

        <div class="field span-3 switch-field">
          <div class="switch-copy">
            <span class="label">优先在线预览</span>
            <span class="switch-hint">点击文件时直接打开预览而不是下载</span>
          </div>
          <el-switch v-model="draft.preferPreview" data-testid="preferPreview" />
        </div>

        <div class="field span-6 switch-field">
          <div class="switch-copy">
            <span class="label">允许调用外部查看器</span>
            <span class="switch-hint">Office、draw.io、Photopea 等第三方预览</span>
          </div>
          <el-switch v-model="draft.externalViewer" data-testid="externalViewer" />
        </div>
      </div>
    </section>

    <!-- 目录说明 -->
    <section class="card">
      <div class="card-head">
        <h2>目录说明</h2>
        <span class="head-note">浏览目录时渲染在文件列表下方</span>
      </div>

      <div class="form-grid">
        <div class="field span-6 switch-field">
          <div class="switch-copy">
            <span class="label">渲染目录说明</span>
            <span class="switch-hint">在目录页的文件列表下方按 Markdown 展示后台维护的说明</span>
          </div>
          <el-switch v-model="draft.readme.enabled" data-testid="readmeEnabled" />
        </div>

        <div class="field span-6 readme-link-field">
          <div class="switch-copy">
            <span class="label">说明内容在哪维护</span>
            <span class="switch-hint">按目录添加，支持子目录继承；说明不占用文件列表</span>
          </div>
          <router-link to="/readmes" class="readme-link" data-testid="manage-readmes">
            <Icon icon="mdi-open-in-new" :size="14" />
            管理目录说明
          </router-link>
        </div>
      </div>
    </section>

    <!-- 底部操作 -->
    <div class="form-actions">
      <div v-if="hasErrors" class="actions-hint">
        <Icon icon="mdi-alert-circle-outline" :size="16" />
        有 {{ Object.values(errors).filter(Boolean).length }} 处需要修正后才能保存
      </div>
      <div class="spacer" />
      <el-button data-testid="reset" :disabled="saving" @click="emit('reset')">
        恢复默认
      </el-button>
      <el-button
        type="primary"
        data-testid="save"
        :disabled="!canSave"
        :loading="saving"
        @click="submit"
      >
        保存设置
      </el-button>
    </div>
  </div>
</template>

<style scoped>
.settings-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 16px;
}

.form-grid > .span-3 {
  grid-column: span 3;
}

.form-grid > .span-6 {
  grid-column: span 6;
}

@media (max-width: 1199px) {
  .form-grid > .span-3 {
    grid-column: span 6;
  }
}

@media (max-width: 767px) {
  .form-grid > .span-3,
  .form-grid > .span-6 {
    grid-column: span 12;
  }
}

.field {
  min-width: 0;
}

.label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--text-2);
}

.field-error {
  margin-top: 4px;
  font-size: 12px;
  color: var(--danger);
}

.field-hint {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-3);
}

.color-input {
  display: flex;
  align-items: center;
  gap: 8px;
}

.color-dot {
  width: 18px;
  height: 18px;
  flex: none;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
}

.slider-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.slider-row :deep(.el-slider) {
  flex: 1;
}

.slider-value {
  width: 32px;
  text-align: right;
  font-size: 13px;
  color: var(--text-2);
}

.switch-field {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.switch-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}

.switch-copy .label {
  margin: 0;
}

.switch-hint {
  font-size: 12px;
  color: var(--text-3);
}

/* ------------------------------- 目录说明 ------------------------------- */

.head-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-3);
}

.readme-link-field {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}

.readme-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong);
  background: var(--bg-card);
  color: var(--text-1);
  font-size: 12px;
  text-decoration: none;
}

.readme-link:hover {
  border-color: var(--primary);
  color: var(--primary);
}


.form-actions {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-2);
}

.actions-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--warning);
}

.spacer {
  flex: 1;
}
</style>