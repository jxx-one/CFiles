<script setup lang="ts">
import { computed } from 'vue'
import type { BreadcrumbItem } from '../../shared/types'
import { encodeEntryPath } from '../lib/path'

const props = defineProps<{
  items: BreadcrumbItem[]
}>()

interface CrumbItem {
  title: string
  icon?: string
  to?: string
}

/**
 * 根目录固定在第一位；每个 API 面包屑都映射成 `/files/<编码后的路径>`。
 * 最后一项是当前目录，不用链接（点击也不会重复加载）。
 */
const crumbs = computed<CrumbItem[]>(() => {
  const result: CrumbItem[] = [
    {
      title: '根目录',
      icon: 'mdi-home',
      to: props.items.length > 0 ? '/files' : undefined,
    },
  ]

  props.items.forEach((item, index) => {
    const isLast = index === props.items.length - 1
    result.push({
      title: item.name,
      to: isLast ? undefined : `/files${encodeEntryPath(item.path)}`,
    })
  })

  return result
})

/** 插槽 item 是 Vuetify 内部类型，自定义图标字段经这里取，规避类型不兼容。 */
function iconOf(item: unknown): string | undefined {
  return (item as CrumbItem).icon
}
</script>

<template>
  <v-breadcrumbs
    :items="crumbs"
    density="compact"
    class="px-0"
    aria-label="当前路径"
  >
    <template #divider>
      <v-icon icon="mdi-chevron-right" size="16" />
    </template>
    <template #item="{ item }">
      <router-link
        v-if="item.to"
        :to="item.to"
        class="text-decoration-none d-inline-flex align-center ga-1"
      >
        <v-icon v-if="iconOf(item)" :icon="iconOf(item)" size="18" />
        <span v-else>{{ item.title }}</span>
      </router-link>
      <span
        v-else
        class="text-medium-emphasis d-inline-flex align-center ga-1"
      >
        <v-icon v-if="iconOf(item)" :icon="iconOf(item)" size="18" />
        <span v-else>{{ item.title }}</span>
      </span>
    </template>
  </v-breadcrumbs>
</template>
