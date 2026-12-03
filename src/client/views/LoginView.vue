<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ApiError } from '../api/client'
import { useAuthStore } from '../stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const username = ref('')
const password = ref('')
const showPassword = ref(false)
const error = ref('')
const submitting = ref(false)

const passwordType = computed(() => (showPassword.value ? 'text' : 'password'))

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
  <v-container class="fill-height align-center justify-center">
    <v-card
      class="pa-6"
      max-width="400"
      width="100%"
      elevation="4"
      rounded="lg"
    >
      <v-card-title class="text-h5 text-center">CFiles</v-card-title>
      <v-card-subtitle class="text-center mb-4">管理员登录</v-card-subtitle>

      <v-form @submit.prevent="submit">
        <v-text-field
          v-model="username"
          label="账号"
          autocomplete="username"
          prepend-inner-icon="mdi-account"
          :disabled="submitting"
          autofocus
          data-testid="login-username"
        />

        <v-text-field
          v-model="password"
          :type="passwordType"
          label="密码"
          autocomplete="current-password"
          prepend-inner-icon="mdi-lock"
          :append-inner-icon="showPassword ? 'mdi-eye-off' : 'mdi-eye'"
          :disabled="submitting"
          @click:append-inner="showPassword = !showPassword"
        />

        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          density="compact"
          class="mb-4"
        >
          {{ error }}
        </v-alert>

        <v-btn
          type="submit"
          color="primary"
          block
          :loading="submitting"
          :disabled="submitting"
        >
          登录
        </v-btn>
      </v-form>
    </v-card>
  </v-container>
</template>
