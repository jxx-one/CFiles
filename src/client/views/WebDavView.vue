<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from '../components/ui/Icon.vue'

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

const guides = [
  {
    os: 'Windows',
    icon: 'mdi-microsoft-windows',
    steps: [
      '打开“此电脑”，点击顶部菜单的“映射网络驱动器”。',
      '驱动器号任选，文件夹一栏填写上面的挂载地址。',
      '勾选“使用其他凭据连接”，用户名填写管理员账号。',
      '密码填写管理员密码，点击“完成”即可。',
    ],
  },
  {
    os: 'macOS',
    icon: 'mdi-apple',
    steps: [
      '在 Finder 菜单栏选择“前往 → 连接到服务器”。',
      '服务器地址填写上面的挂载地址，点击“连接”。',
      '选择“注册用户”，用户名填写管理员账号。',
      '密码填写管理员密码，完成后会出现在 Finder 侧边栏。',
    ],
  },
]
</script>

<template>
  <div class="webdav-page">
    <header class="page-head">
      <div>
        <h1>WebDAV</h1>
        <p>用系统自带的文件管理器把网盘挂载成网络驱动器，像本地文件夹一样使用。</p>
      </div>
    </header>

    <section class="card mount-card" data-testid="webdav-address">
      <div class="mount-label">挂载地址</div>
      <div class="mount-row">
        <code class="mount-address">{{ address }}</code>
        <el-button
          size="small"
          :type="copied ? 'success' : 'primary'"
          plain
          @click="copyAddress"
        >
          <Icon icon="mdi-content-copy" :size="15" class="btn-icon" />
          {{ copied ? '已复制' : '复制地址' }}
        </el-button>
      </div>
    </section>

    <div class="guide-grid">
      <section v-for="guide in guides" :key="guide.os" class="card">
        <div class="card-head">
          <span class="os-icon"><Icon :icon="guide.icon" :size="18" /></span>
          <h2>{{ guide.os }}</h2>
        </div>
        <ol class="steps">
          <li v-for="(step, index) in guide.steps" :key="index">{{ step }}</li>
        </ol>
      </section>
    </div>

    <div class="notice notice--info">
      <Icon icon="mdi-information-outline" :size="18" class="notice-icon" />
      <span>
        认证使用 HTTP Basic Auth：用户名填写管理员账号，密码填写管理员密码，两者需与网页登录一致。
      </span>
    </div>

    <div class="notice notice--warning">
      <Icon icon="mdi-alert-outline" :size="18" class="notice-icon" />
      <span>
        WebDAV 单次请求的上传上限为 100MB；更大的文件请在网页端上传，网页端会自动分片。
      </span>
    </div>
  </div>
</template>

<style scoped>
.webdav-page {
  max-width: 1120px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.page-head {
  margin-bottom: 0;
}

.mount-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.mount-label {
  font-size: 13px;
  color: var(--text-3);
}

.mount-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.mount-address {
  flex: 1;
  min-width: 0;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--text-1);
  overflow-wrap: anywhere;
}

.btn-icon {
  margin-right: 4px;
}

.guide-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.os-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--bg-subtle);
  color: var(--text-2);
}

.steps {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2);
}

.notice {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 16px;
  border-radius: var(--radius-md);
  font-size: 13px;
  line-height: 1.6;
}

.notice--info {
  background: var(--info-weak);
  color: var(--info);
}

.notice--warning {
  background: var(--warning-weak);
  color: var(--warning);
}

.notice-icon {
  flex: none;
  margin-top: 1px;
}

@media (max-width: 767px) {
  .guide-grid {
    grid-template-columns: 1fr;
  }
}
</style>
