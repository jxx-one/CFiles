<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type {
  FileEntry,
  InsightSummary,
  LoginRecordItem,
  StatsResponse,
} from '../../shared/types'
import { ApiError, api } from '../api/client'
import { fetchInsightSummary, fetchLoginRecords } from '../api/dashboard'
import { deriveTrend } from '../lib/chart'
import { formatBytes } from '../lib/format'
import { encodeEntryPath } from '../lib/path'
import { useAuthStore } from '../stores/auth'
import { useSettingsStore } from '../stores/settings'
import DownloadStatsPanel from '../components/DownloadStatsPanel.vue'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/ui/Icon.vue'
import LoadingSkeleton from '../components/LoadingSkeleton.vue'
import LoginRecordsTable from '../components/LoginRecordsTable.vue'
import RecentFiles from '../components/RecentFiles.vue'
import StatCard from '../components/StatCard.vue'
import StorageBreakdown from '../components/StorageBreakdown.vue'
import TrendChart from '../components/TrendChart.vue'

const router = useRouter()
const auth = useAuthStore()
const settingsStore = useSettingsStore()

const stats = ref<StatsResponse | null>(null)
const loading = ref(true)
const error = ref('')

/** 顶部运营卡片：分享 / 数据库 / 今日登录。 */
const summary = ref<InsightSummary | null>(null)
const summaryLoading = ref(true)
const summaryError = ref('')

/** 最近登录记录。 */
const logins = ref<LoginRecordItem[]>([])
const loginsLoading = ref(true)
const loginsError = ref('')

/** 下载统计面板自带范围状态，刷新时通过 ref 调用它的 reload。 */
const downloadPanel = ref<InstanceType<typeof DownloadStatsPanel> | null>(null)

function messageOf(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback
}

/** 文件统计：失败只影响文件相关区块。 */
async function loadStats(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    stats.value = await api.get<StatsResponse>('/api/stats')
  } catch (caught) {
    error.value = messageOf(caught, '加载仪表盘数据失败')
  } finally {
    loading.value = false
  }
}

/** 运营卡片：和文件统计互不影响，任一失败都不清空另一块。 */
async function loadSummary(): Promise<void> {
  summaryLoading.value = true
  summaryError.value = ''
  try {
    summary.value = await fetchInsightSummary()
  } catch (caught) {
    summaryError.value = messageOf(caught, '加载分享与登录统计失败')
  } finally {
    summaryLoading.value = false
  }
}

async function loadLogins(): Promise<void> {
  loginsLoading.value = true
  loginsError.value = ''
  try {
    logins.value = await fetchLoginRecords(8)
  } catch (caught) {
    loginsError.value = messageOf(caught, '加载登录记录失败')
  } finally {
    loginsLoading.value = false
  }
}

/** 首次进入：下载面板自己会加载，这里只取其它三块，避免重复请求。 */
async function load(): Promise<void> {
  await Promise.all([loadStats(), loadSummary(), loadLogins()])
}

/** 顶栏“刷新数据”：连下载面板的当前范围一起重取。 */
async function refreshAll(): Promise<void> {
  await Promise.all([loadStats(), loadSummary(), loadLogins(), downloadPanel.value?.reload()])
}

onMounted(load)

/** Parent directory of an entry; root-level entries land on `/`. */
function parentPath(path: string): string {
  const segments = path.split('/').filter((segment) => segment !== '')
  segments.pop()
  return segments.length === 0 ? '/' : `/${segments.join('/')}`
}

function openRecent(entry: FileEntry): void {
  void router.push(`/files${encodeEntryPath(parentPath(entry.path))}`)
}

/** 管理端常用入口，避免每次都从侧边栏找。 */
const quickLinks = [
  { to: '/files', label: '文件管理', icon: 'mdi-folder-outline' },
  { to: '/public', label: '公开目录', icon: 'mdi-earth' },
  { to: '/settings', label: '站点设置', icon: 'mdi-cog-outline' },
  { to: '/webdav', label: 'WebDAV', icon: 'mdi-server-network' },
]

const siteTitle = computed(() => settingsStore.effective.title || 'CFiles')

const trend = computed(() => {
  const current = stats.value
  // 一个文件都没有时不要画一条贴地直线，交给图表的空态说明情况。
  if (current === null || current.fileCount === 0) {
    return []
  }
  return deriveTrend(
    current.recent.map((entry) => entry.updatedAt),
    current.fileCount,
  )
})

/** 最近 7 天更新的文件数，作为横幅里的一项事实。 */
const recentWeekCount = computed(() => {
  const current = stats.value
  if (current === null) {
    return 0
  }
  const cutoff = Date.now() - 7 * 86_400_000
  return current.recent.filter((entry) => entry.updatedAt >= cutoff).length
})

const factItems = computed(() => {
  const current = stats.value
  if (current === null) {
    return []
  }
  return [
    { label: '文件', value: `${current.fileCount}` },
    { label: '文件夹', value: `${current.folderCount}` },
    { label: '公开目录', value: `${current.publicFolderCount}` },
    { label: '近 7 天更新', value: `${recentWeekCount.value}` },
  ]
})
</script>

<template>
  <div class="grid-12 dashboard">
    <header class="span-12 page-head">
      <div>
        <h1>仪表盘</h1>
        <p>分享、登录与下载的运营数据，以及文件数量、空间占用与最近更新。</p>
      </div>
      <div class="head-actions">
        <router-link to="/shares" class="btn btn--ghost">
          <Icon icon="mdi-share-variant-outline" :size="16" />
          分享记录
        </router-link>
        <button type="button" class="btn btn--ghost" @click="refreshAll">
          <Icon icon="mdi-refresh" :size="16" />
          刷新数据
        </button>
      </div>
    </header>

    <!-- 欢迎横幅 -->
    <section class="span-8 welcome">
      <div class="welcome-main">
        <div class="welcome-avatar">{{ siteTitle.charAt(0) }}</div>
        <div class="welcome-copy">
          <div class="welcome-title-row">
            <h1 class="welcome-title">{{ siteTitle }}</h1>
            <span class="tag tag--info">管理员</span>
          </div>
          <p class="welcome-sub">
            {{ auth.isAdmin ? '已登录管理端，可以上传、整理与公开文件。' : '' }}
          </p>
          <dl class="facts">
            <div v-for="fact in factItems" :key="fact.label" class="fact">
              <dt>{{ fact.label }}</dt>
              <dd class="num">{{ fact.value }}</dd>
            </div>
          </dl>
        </div>
      </div>
      <div class="welcome-actions">
        <router-link to="/files" class="btn btn--primary">
          <Icon icon="mdi-folder-open-outline" :size="16" />
          打开文件
        </router-link>
        <router-link to="/settings" class="btn btn--ghost">
          <Icon icon="mdi-cog-outline" :size="16" />
          站点设置
        </router-link>
      </div>
      <div class="welcome-deco" aria-hidden="true" />
    </section>

    <!-- 快捷入口 -->
    <section class="span-4 card quick">
      <div class="card-head">
        <h2>快捷入口</h2>
      </div>
      <div class="quick-grid">
        <router-link
          v-for="link in quickLinks"
          :key="link.to"
          :to="link.to"
          class="quick-item"
          data-testid="quick-link"
        >
          <span class="quick-icon"><Icon :icon="link.icon" :size="18" /></span>
          <span class="quick-label">{{ link.label }}</span>
          <Icon icon="mdi-chevron-right" :size="16" class="quick-arrow" />
        </router-link>
      </div>
    </section>

    <div v-if="error" class="span-12 error-bar">
      <Icon icon="mdi-alert-circle-outline" :size="18" />
      <span class="error-text">{{ error }}</span>
      <el-button size="small" @click="load">重试</el-button>
    </div>

    <!-- 运营卡片：分享总数 / 有效分享 / 数据库类型 / 今日登录成功与失败 -->
    <section class="span-12 ops-section" data-testid="ops-section">
      <div v-if="summaryError" class="error-bar">
        <Icon icon="mdi-alert-circle-outline" :size="18" />
        <span class="error-text">{{ summaryError }}</span>
        <el-button size="small" @click="loadSummary">重试</el-button>
      </div>

      <div v-else-if="summaryLoading" class="ops-grid">
        <div v-for="index in 5" :key="index" class="card ops-skeleton">
          <el-skeleton :rows="2" animated />
        </div>
      </div>

      <div v-else-if="summary" class="ops-grid">
        <StatCard
          label="分享总数"
          :value="summary.shareTotal"
          icon="mdi-share-variant-outline"
          hint="含已撤销与已过期"
        />
        <StatCard
          label="当前有效分享"
          :value="summary.shareActive"
          icon="mdi-link-variant"
          hint="未撤销且未过期的链接"
          tone="info"
        />
        <StatCard
          label="数据库类型"
          :value="summary.databaseType"
          :unit="summary.databaseEngine"
          icon="mdi-database-outline"
          hint="Cloudflare 边缘数据库"
          compact
        />
        <StatCard
          label="今日成功登录"
          :value="summary.todayLoginSuccess"
          icon="mdi-login-variant"
          hint="按浏览器本地时区统计"
          tone="success"
        />
        <StatCard
          label="今日登录失败"
          :value="summary.todayLoginFailure"
          icon="mdi-shield-alert-outline"
          hint="连续失败需警惕撞库"
          tone="danger"
        />
      </div>
    </section>

    <!-- 最近登录记录 -->
    <div class="span-5">
      <LoginRecordsTable
        :items="logins"
        :loading="loginsLoading"
        :error="loginsError"
        @retry="loadLogins"
      />
    </div>

    <!-- 下载统计：范围筛选 + Top 10 -->
    <div class="span-7">
      <DownloadStatsPanel ref="downloadPanel" />
    </div>

    <template v-if="loading">
      <div class="span-12">
        <LoadingSkeleton :rows="4" variant="card" />
      </div>
    </template>

    <template v-else-if="stats">
      <!-- 统计卡 -->
      <div class="span-3">
        <StatCard
          icon="mdi-file-multiple-outline"
          label="文件总数"
          :value="stats.fileCount"
          hint="所有目录中的文件"
        />
      </div>
      <div class="span-3">
        <StatCard
          icon="mdi-folder-multiple-outline"
          label="文件夹总数"
          :value="stats.folderCount"
          hint="包含各级子目录"
        />
      </div>
      <div class="span-3">
        <StatCard
          icon="mdi-database-outline"
          label="已用空间"
          :value="formatBytes(stats.totalSize)"
          hint="所有文件大小合计"
        />
      </div>
      <div class="span-3">
        <StatCard
          icon="mdi-earth"
          label="公开目录"
          :value="stats.publicFolderCount"
          hint="访客可浏览的文件夹"
        />
      </div>

      <!-- 趋势图 -->
      <section class="span-7 card">
        <div class="card-head">
          <h2>文件累积趋势</h2>
          <span class="head-note">近 7 天</span>
        </div>
        <TrendChart :data="trend" />
      </section>

      <!-- 类型占用 -->
      <div class="span-5">
        <StorageBreakdown :by-type="stats.byType" />
      </div>

      <!-- 最近更新 -->
      <div class="span-12">
        <RecentFiles :items="stats.recent" @open="openRecent" />
      </div>
    </template>

    <div v-else class="span-12">
      <EmptyState
        title="还没有仪表盘数据"
        description="上传第一个文件后，这里会展示数量、空间占用与最近更新。"
        icon="mdi-chart-box-outline"
      >
        <router-link to="/files" class="btn btn--primary">去上传文件</router-link>
      </EmptyState>
    </div>
  </div>
</template>

<style scoped>
/* --------------------------- 运营卡片（5 列） --------------------------- */

.ops-section {
  min-width: 0;
}

.ops-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 16px;
}

.ops-skeleton {
  padding: 16px 20px;
}

/* ------------------------------- 欢迎横幅 ------------------------------- */

.welcome {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  overflow: hidden;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
}

.welcome-main {
  display: flex;
  gap: 16px;
  min-width: 0;
}

.welcome-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  flex: none;
  border-radius: var(--radius-lg);
  background: var(--grad-primary);
  color: #fff;
  font-size: 22px;
  font-weight: 600;
}

.welcome-copy {
  min-width: 0;
  flex: 1;
}

.welcome-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.welcome-title {
  font-size: 20px;
  font-weight: 600;
  color: var(--text-1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.welcome-sub {
  margin-top: 4px;
  font-size: 13px;
  color: var(--text-3);
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
  gap: 12px 16px;
  margin: 16px 0 0;
}

.fact {
  min-width: 0;
}

.fact dt {
  font-size: 12px;
  color: var(--text-3);
}

.fact dd {
  margin: 2px 0 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-1);
}

.welcome-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.welcome-deco {
  position: absolute;
  top: -40px;
  right: -40px;
  width: 220px;
  height: 220px;
  border-radius: 50%;
  background: radial-gradient(circle at 30% 30%, var(--deco-1), var(--deco-2));
  pointer-events: none;
}

/* -------------------------------- 快捷入口 -------------------------------- */

.quick-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 6px;
}

.quick-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 0 10px;
  border-radius: 8px;
  color: var(--text-2);
  font-size: 14px;
  text-decoration: none;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.quick-item:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.quick-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--bg-subtle);
  color: var(--primary);
}

.quick-label {
  flex: 1;
}

.quick-arrow {
  color: var(--text-3);
}

/* -------------------------------- 通用按钮 -------------------------------- */

.btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  transition: filter 0.15s ease, background-color 0.15s ease;
}

.btn--primary {
  background: var(--grad-primary);
  color: #fff;
}

.btn--primary:hover {
  filter: brightness(1.06);
}

.btn--ghost {
  background: var(--bg-subtle);
  border: 1px solid var(--border-strong);
  color: var(--text-1);
}

.btn--ghost:hover {
  background: var(--bg-hover);
}

/* -------------------------------- 错误提示 -------------------------------- */

.error-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-radius: var(--radius-md);
  background: var(--danger-weak);
  color: var(--danger);
  font-size: 13px;
}

.error-text {
  flex: 1;
}

.head-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--text-3);
}

.head-actions {
  display: flex;
  gap: 8px;
  flex: none;
}

@media (max-width: 1439px) {
  .ops-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 1199px) {
  .ops-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .welcome-main {
    flex-direction: column;
  }

  .ops-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
