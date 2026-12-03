<script setup lang="ts">
import { computed, ref } from 'vue'

const origin = window.location.origin
const address = computed(() => `${origin}/`)
const copied = ref(false)

async function copyAddress(): Promise<void> {
  try {
    await navigator.clipboard.writeText(address.value)
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, 2000)
  } catch {
    copied.value = false
  }
}
</script>

<template>
  <v-container class="py-6">
    <div class="mb-4">
      <h1 class="text-h5 font-weight-bold">WebDAV</h1>
      <p class="text-body-2 text-medium-emphasis mt-1">
        用系统自带的文件管理器把网盘挂载成网络驱动器，像本地文件夹一样使用。
      </p>
    </div>

    <v-card variant="tonal" class="pa-4 mb-4" data-testid="webdav-address">
      <div class="text-caption text-medium-emphasis">挂载地址</div>
      <div class="d-flex align-center flex-wrap ga-2 mt-1">
        <code class="text-body-1">{{ address }}</code>
        <v-btn
          size="small"
          variant="tonal"
          prepend-icon="mdi-content-copy"
          @click="copyAddress"
        >
          复制地址
        </v-btn>
      </div>
      <div v-if="copied" class="text-caption text-success mt-2">已复制</div>
    </v-card>

    <v-card class="pa-4 mb-4">
      <v-card-title class="text-subtitle-1 font-weight-bold">
        Windows
      </v-card-title>
      <v-card-text>
        <ol class="ps-4">
          <li>打开“此电脑”，点击顶部菜单的“映射网络驱动器”。</li>
          <li>驱动器号任选，文件夹一栏填写上面的挂载地址。</li>
          <li>勾选“使用其他凭据连接”，用户名填写管理员账号。</li>
          <li>密码填写管理员密码，点击“完成”即可。</li>
        </ol>
      </v-card-text>
    </v-card>

    <v-card class="pa-4 mb-4">
      <v-card-title class="text-subtitle-1 font-weight-bold">
        macOS
      </v-card-title>
      <v-card-text>
        <ol class="ps-4">
          <li>在 Finder 菜单栏选择“前往 → 连接到服务器”。</li>
          <li>服务器地址填写上面的挂载地址，点击“连接”。</li>
          <li>选择“注册用户”，用户名填写管理员账号。</li>
          <li>密码填写管理员密码，完成后会出现在 Finder 侧边栏。</li>
        </ol>
      </v-card-text>
    </v-card>

    <v-alert type="info" variant="tonal" class="mb-4">
      认证使用 HTTP Basic Auth：用户名填写管理员账号，密码填写管理员密码，两者需与网页登录一致。
    </v-alert>

    <v-alert type="warning" variant="tonal">
      WebDAV 单次请求的上传上限为 100MB；更大的文件请在网页端上传，网页端会自动分片。
    </v-alert>
  </v-container>
</template>
