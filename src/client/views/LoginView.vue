<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '../api/client'
import Icon from '../components/ui/Icon.vue'
import { useSettingsStore } from '../stores/settings'
import { useAuthStore } from '../stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const settingsStore = useSettingsStore()

const username = ref('')
const password = ref('')
const showPassword = ref(false)
const error = ref('')
const submitting = ref(false)

const passwordType = computed(() => (showPassword.value ? 'text' : 'password'))
const siteTitle = computed(() => settingsStore.effective.title || 'CFiles')

async function submit() {
  if (submitting.value) {
    return
  }

  if (username.value.trim() === '') {
    error.value = '请输入账号'
    return
  }

  if (password.value === '') {
    error.value = '请输入密码'
    return
  }

  error.value = ''
  submitting.value = true
  try {
    await auth.login(username.value.trim(), password.value)
    const redirect = route.query.redirect
    const target =
      typeof redirect === 'string' && redirect.startsWith('/') ? redirect : '/'
    await router.replace(target)
  } catch (err) {
    error.value =
      err instanceof ApiError ? err.message : '登录失败，请稍后重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-card">
      <div class="login-brand">
        <span class="login-mark"><Icon icon="mdi-cloud" :size="24" /></span>
        <div class="login-titles">
          <h1>{{ siteTitle }}</h1>
          <p>管理员登录</p>
        </div>
      </div>

      <form class="login-form" @submit.prevent="submit">
        <div class="field">
          <label class="label" for="login-username">账号</label>
          <el-input
            id="login-username"
            v-model="username"
            data-testid="login-username"
            autocomplete="username"
            placeholder="输入管理员账号"
            :disabled="submitting"
            size="large"
          >
            <template #prefix>
              <Icon icon="mdi-account-outline" :size="16" />
            </template>
          </el-input>
        </div>

        <div class="field">
          <label class="label" for="login-password">密码</label>
          <el-input
            id="login-password"
            v-model="password"
            data-testid="login-password"
            :type="passwordType"
            autocomplete="current-password"
            placeholder="输入密码"
            :disabled="submitting"
            size="large"
          >
            <template #prefix>
              <Icon icon="mdi-lock-outline" :size="16" />
            </template>
            <template #suffix>
              <button
                type="button"
                class="eye-btn"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                @click="showPassword = !showPassword"
              >
                <Icon :icon="showPassword ? 'mdi-eye-off-outline' : 'mdi-eye-outline'" :size="16" />
              </button>
            </template>
          </el-input>
        </div>

        <div v-if="error" class="login-error" data-testid="login-error">
          <Icon icon="mdi-alert-circle-outline" :size="16" />
          <span>{{ error }}</span>
        </div>

        <el-button
          type="primary"
          size="large"
          native-type="submit"
          class="login-submit"
          :loading="submitting"
          :disabled="submitting"
        >
          登录
        </el-button>
      </form>

      <router-link to="/" class="login-back">
        <Icon icon="mdi-arrow-left" :size="14" />
        返回公开目录
      </router-link>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: calc(100vh - 140px);
  padding: 24px 16px;
}

.login-card {
  width: 100%;
  max-width: 380px;
  padding: 32px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-2);
}

.login-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
}

.login-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: var(--radius-md);
  background: var(--grad-primary);
  color: #fff;
}

.login-titles h1 {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-1);
}

.login-titles p {
  margin-top: 2px;
  font-size: 13px;
  color: var(--text-3);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  color: var(--text-2);
}

.eye-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.eye-btn:hover {
  color: var(--text-1);
}

.login-error {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.login-submit {
  width: 100%;
  margin-top: 4px;
}

.login-back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 20px;
  font-size: 12px;
  color: var(--text-3);
  text-decoration: none;
}

.login-back:hover {
  color: var(--primary);
}
</style>
