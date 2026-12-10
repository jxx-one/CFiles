<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ReadmePosition, ResolvedReadmeNote } from '../../shared/types'
import { renderMarkdown } from '../lib/preview'
import Icon from './ui/Icon.vue'

/**
 * 目录说明面板。
 *
 * 说明内容来自数据库（后台按目录维护），所以这里不发起请求，只负责渲染：
 * 顶部显示“目录说明”、所在目录和展示位置，正文按 Markdown 渲染；子目录继承
 * 来的说明会额外标注来源目录。整块可以折叠。
 *
 * `variant="plain"` 用于弹窗位置：不渲染卡片和标题栏，只输出 Markdown 内容。
 */

const POSITION_LABELS: Record<ReadmePosition, string> = {
  top: '顶部',
  bottom: '底部',
  popup: '弹窗',
}

const props = withDefaults(
  defineProps<{
    note: ResolvedReadmeNote
    variant?: 'card' | 'plain'
  }>(),
  { variant: 'card' },
)

const expanded = ref(true)

/** 说明是否来自祖先目录（当前目录自己没有说明）。 */
const inherited = computed(() => props.note.sourcePath !== props.note.path)

const html = computed(() =>
  renderMarkdown(props.note.content, { baseDir: props.note.sourcePath }),
)
</script>

<template>
  <div v-if="props.variant === 'plain'" class="readme-content is-plain" data-testid="readme-content" v-html="html" />

  <section v-else class="readme-panel" data-testid="readme-panel">
    <header class="readme-head">
      <Icon icon="mdi-book-open-variant" :size="17" class="readme-icon" />
      <span class="readme-name">目录说明</span>
      <span class="readme-tag is-position">{{ POSITION_LABELS[note.position] }}</span>
      <span class="readme-tag">
        {{ inherited ? `继承自 ${note.sourcePath}` : note.path }}
      </span>
      <span v-if="note.recursive" class="readme-tag is-muted">含子目录</span>
      <button
        type="button"
        class="icon-btn"
        :aria-label="expanded ? '收起目录说明' : '展开目录说明'"
        :title="expanded ? '收起' : '展开'"
        data-testid="readme-toggle"
        @click="expanded = !expanded"
      >
        <Icon :icon="expanded ? 'mdi-chevron-up' : 'mdi-chevron-down'" :size="16" />
      </button>
    </header>

    <div v-if="expanded" class="readme-body">
      <!-- renderMarkdown 已用 DOMPurify/保守清洗器移除脚本和事件属性。 -->
      <div class="readme-content" data-testid="readme-content" v-html="html" />
    </div>
  </section>
</template>

<style scoped>
.readme-panel {
  margin-bottom: 16px;
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
  overflow: hidden;
}

.readme-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 8px 8px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
}

.readme-icon {
  color: var(--primary);
}

.readme-name {
  flex: none;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-1);
}

.readme-tag {
  min-width: 0;
  padding: 0 8px;
  height: 20px;
  line-height: 20px;
  border-radius: var(--radius-pill);
  background: var(--bg-card);
  border: 1px solid var(--border);
  color: var(--text-3);
  font-size: 11px;
  font-family: var(--font-mono);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.readme-tag.is-muted {
  font-family: var(--font-sans);
}

.readme-tag.is-position {
  font-family: var(--font-sans);
  color: var(--primary);
  background: var(--primary-weak);
  border-color: transparent;
}

.readme-content.is-plain {
  font-size: 14px;
  line-height: 1.75;
  color: var(--text-1);
  overflow-wrap: anywhere;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: none;
  margin-left: auto;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}

.icon-btn:hover {
  background: var(--bg-hover);
  color: var(--text-1);
}

.readme-body {
  padding: 12px 16px 16px;
}

.readme-content {
  font-size: 14px;
  line-height: 1.75;
  color: var(--text-1);
  overflow-wrap: anywhere;
}

.readme-content :deep(h1),
.readme-content :deep(h2),
.readme-content :deep(h3) {
  margin: 20px 0 10px;
  line-height: 1.35;
}

.readme-content :deep(h1:first-child),
.readme-content :deep(h2:first-child),
.readme-content :deep(h3:first-child) {
  margin-top: 0;
}

.readme-content :deep(h1) {
  font-size: 20px;
}

.readme-content :deep(h2) {
  font-size: 17px;
}

.readme-content :deep(h3) {
  font-size: 15px;
}

.readme-content :deep(p),
.readme-content :deep(ul),
.readme-content :deep(ol) {
  margin: 8px 0;
}

.readme-content :deep(a) {
  color: var(--primary);
}

.readme-content :deep(img) {
  max-width: 100%;
  height: auto;
  border-radius: var(--radius-sm);
}

.readme-content :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-subtle);
  font-family: var(--font-mono);
  font-size: 0.92em;
}

.readme-content :deep(pre) {
  margin: 12px 0;
  padding: 12px 14px;
  overflow-x: auto;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.readme-content :deep(pre code) {
  padding: 0;
  background: transparent;
  font-size: 12.5px;
  line-height: 1.6;
}

.readme-content :deep(table) {
  width: 100%;
  margin: 12px 0;
  border-collapse: collapse;
  font-size: 13px;
}

.readme-content :deep(th),
.readme-content :deep(td) {
  padding: 6px 10px;
  border: 1px solid var(--border);
  text-align: left;
}

.readme-content :deep(th) {
  background: var(--bg-subtle);
  font-weight: 600;
}

.readme-content :deep(blockquote) {
  margin: 12px 0;
  padding: 8px 12px;
  border-left: 3px solid var(--border-strong);
  background: var(--bg-subtle);
  color: var(--text-2);
}

@media (max-width: 767px) {
  .readme-tag.is-muted {
    display: none;
  }
}
</style>
