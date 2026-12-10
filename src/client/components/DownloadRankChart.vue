<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { DownloadRankItem } from '../../shared/types'
import { echarts } from '../lib/echarts'
import { buildDownloadRankOption } from '../lib/chart'
import Icon from './ui/Icon.vue'

const props = defineProps<{
  items: DownloadRankItem[]
  loading?: boolean
}>()

const el = ref<HTMLDivElement | null>(null)
const chart = shallowRef<echarts.ECharts | null>(null)
let observer: ResizeObserver | null = null

const isEmpty = ref(props.items.length === 0)

/** 条数少时不要留一大片空白：每条 36px，夹在 180–360 之间。 */
const chartHeight = computed(() => {
  const rows = Math.max(1, props.items.length)
  return `${Math.min(360, Math.max(180, rows * 36 + 32))}px`
})

function render(): void {
  if (chart.value === null) {
    return
  }
  isEmpty.value = props.items.length === 0
  chart.value.setOption(buildDownloadRankOption(props.items), { notMerge: true })
}

onMounted(() => {
  if (el.value === null) {
    return
  }
  chart.value = echarts.init(el.value)
  render()
  observer = new ResizeObserver(() => chart.value?.resize())
  observer.observe(el.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  chart.value?.dispose()
  chart.value = null
})

watch(() => props.items, render, { deep: true })

// 主题切换后 CSS 变量已变，必须重新取色再 setOption。
watch(
  () => document.documentElement.dataset.theme,
  () => {
    window.setTimeout(render, 0)
  },
)
</script>

<template>
  <div class="chart-box" :style="{ height: chartHeight }">
    <div ref="el" class="chart-canvas" :class="{ 'is-empty': isEmpty }" />
    <div v-if="isEmpty" class="chart-empty">
      <Icon icon="mdi-chart-bar" :size="34" />
      <span>所选范围内还没有下载记录</span>
    </div>
  </div>
</template>

<style scoped>
.chart-box {
  position: relative;
  height: 320px;
  min-width: 0;
}

.chart-canvas {
  width: 100%;
  height: 100%;
}

.chart-canvas.is-empty {
  visibility: hidden;
}

.chart-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--text-3);
  font-size: 13px;
}
</style>
