<script setup lang="ts">
import { computed } from 'vue'
import type { BreadcrumbItem } from '../../shared/types'
import { encodeEntryPath } from '../lib/path'
import Icon from './ui/Icon.vue'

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
</script>

<template>
  <nav class="crumbs" aria-label="当前路径">
    <template v-for="(crumb, index) in crumbs" :key="index">
      <Icon v-if="index > 0" icon="mdi-chevron-right" :size="14" class="crumb-sep" />
      <router-link v-if="crumb.to" :to="crumb.to" class="crumb">
        <Icon v-if="crumb.icon" :icon="crumb.icon" :size="15" />
        <span>{{ crumb.title }}</span>
      </router-link>
      <span v-else class="crumb is-last">
        <Icon v-if="crumb.icon" :icon="crumb.icon" :size="15" />
        <span>{{ crumb.title }}</span>
      </span>
    </template>
  </nav>
</template>

<style scoped>
.crumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
  font-size: 13px;
}

.crumb {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 2px 4px;
  border-radius: 4px;
  color: var(--text-2);
  text-decoration: none;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

a.crumb:hover {
  background: var(--bg-hover);
  color: var(--primary);
}

.crumb.is-last {
  color: var(--text-1);
  font-weight: 500;
}

.crumb-sep {
  color: var(--text-3);
  flex: none;
}
</style>
