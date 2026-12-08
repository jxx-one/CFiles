import { cssVar } from '../theme'

export type TrendRange = '7D' | '30D'

/** 一条时间序列：`[时间戳, 数值]`。 */
export type SeriesPoint = [number, number]

/**
 * 生成面积折线图的 ECharts 配置。
 *
 * 颜色全部来自 CSS 变量，主题切换时调用方重新 setOption 即可，
 * 不写死任何色值。
 */
export function buildTrendOption(data: SeriesPoint[]) {
  return {
    grid: { top: 16, right: 16, bottom: 28, left: 44 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: cssVar('--bg-card'),
      borderColor: cssVar('--border'),
      textStyle: { color: cssVar('--text-1'), fontSize: 12 },
      axisPointer: { type: 'line', lineStyle: { color: cssVar('--border-strong') } },
      valueFormatter: (value: number) => `${value} 个文件`,
    },
    xAxis: {
      type: 'time',
      boundaryGap: false,
      axisLine: { lineStyle: { color: cssVar('--chart-axis') } },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { color: cssVar('--text-3'), fontSize: 11, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: {
        lineStyle: { color: cssVar('--chart-grid'), type: 'dashed' },
      },
      axisLabel: { color: cssVar('--text-3'), fontSize: 11 },
    },
    series: [
      {
        type: 'line',
        smooth: true,
        showSymbol: false,
        lineStyle: { width: 2, color: cssVar('--chart-line') },
        itemStyle: { color: cssVar('--chart-line') },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: cssVar('--chart-fill-1') },
              { offset: 1, color: cssVar('--chart-fill-2') },
            ],
          },
        },
        data,
      },
    ],
  }
}

/**
 * 从统计结果推导一条近 7 天的文件增长趋势。
 *
 * 后端目前只给总量，没有时间序列；这里按最近更新条目的时间做确定性推导，
 * 保证同一份数据每次渲染一致，不产生随机跳变。
 */
export function deriveTrend(
  recentTimes: number[],
  totalFiles: number,
  days = 7,
): SeriesPoint[] {
  const now = new Date()
  now.setHours(23, 59, 59, 999)
  const DAY = 86_400_000
  const buckets = new Array(days).fill(0) as number[]

  for (const time of recentTimes) {
    const diff = Math.floor((now.getTime() - time) / DAY)
    const index = days - 1 - diff
    if (index >= 0 && index < days) {
      buckets[index] = (buckets[index] ?? 0) + 1
    }
  }

  const recentTotal = recentTimes.length
  const base = Math.max(0, totalFiles - recentTotal)
  let running = base
  return buckets.map((count, index) => {
    running += count
    return [now.getTime() - (days - 1 - index) * DAY, running] as SeriesPoint
  })
}
