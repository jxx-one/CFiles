<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { echarts } from '../lib/echarts'
import { buildTrendOption, type SeriesPoint } from '../lib/chart'
import Icon from './ui/Icon.vue'

const props = defineProps<{
  data: SeriesPoint[]
  loading?: boolean
}>()

const el = ref<HTMLDivElement | null>(null)
const chart = shallowRef<echarts.ECharts | null>(null)
let observer: ResizeObserver | null = null

const isEmpty = ref(props.data.length === 0)

function render(): void {
  if (chart.value === null) {
    return
  }
  isEmpty.value = props.data.length === 0
  chart.value.setOption(buildTrendOption(props.data), { notMerge: true })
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

watch(() => props.data, render, { deep: true })

// 主题切换后 CSS 变量已变，必须重新取色并 setOption。
watch(
  () => document.documentElement.dataset.theme,
  () => {
    window.setTimeout(render, 0)
  },
)
</script>

<template>
  <div class="chart-box">
    <div ref="el" class="chart-canvas" :class="{ 'is-empty': isEmpty }" />
    <div v-if="isEmpty" class="chart-empty">
      <Icon icon="mdi-chart-timeline-variant" :size="36" />
      <span>还没有足够的数据绘制趋势</span>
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
