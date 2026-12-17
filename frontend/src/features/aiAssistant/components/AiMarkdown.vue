<script setup lang="ts">
// 助手消息的 Markdown 渲染容器（安全子集，见 lib/markdown.ts）。
import { computed } from "vue";
import { renderMarkdown } from "../lib/markdown";

const props = defineProps<{ source: string }>();
const html = computed(() => renderMarkdown(props.source));
</script>

<template>
  <div class="ai-markdown" v-html="html" />
</template>

<style scoped>
.ai-markdown {
  font-size: 12px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.ai-markdown :deep(p) {
  margin: 0 0 6px;
}
.ai-markdown :deep(p:last-child) {
  margin-bottom: 0;
}
.ai-markdown :deep(h1),
.ai-markdown :deep(h2),
.ai-markdown :deep(h3),
.ai-markdown :deep(h4) {
  margin: 8px 0 4px;
  font-weight: 600;
  line-height: 1.35;
}
.ai-markdown :deep(h1) {
  font-size: 15px;
}
.ai-markdown :deep(h2) {
  font-size: 14px;
}
.ai-markdown :deep(h3) {
  font-size: 13px;
}
.ai-markdown :deep(h4) {
  font-size: 12.5px;
}
.ai-markdown :deep(ul),
.ai-markdown :deep(ol) {
  margin: 4px 0 6px;
  padding-left: 18px;
}
.ai-markdown :deep(li) {
  margin: 2px 0;
}
.ai-markdown :deep(a) {
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.ai-markdown :deep(code) {
  border-radius: 4px;
  background: color-mix(in srgb, var(--foreground) 8%, transparent);
  padding: 1px 4px;
  font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
}
.ai-markdown :deep(.md-code) {
  margin: 6px 0;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, #000 22%, var(--background));
}
.ai-markdown :deep(.md-code-head) {
  border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  padding: 3px 8px;
  color: var(--muted-foreground);
  font-size: 9.5px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.ai-markdown :deep(.md-code pre) {
  margin: 0;
  overflow-x: auto;
  padding: 7px 9px;
}
.ai-markdown :deep(.md-code code) {
  display: block;
  background: transparent;
  padding: 0;
  font-size: 11px;
  line-height: 1.5;
  white-space: pre;
}
.ai-markdown :deep(.md-table) {
  margin: 6px 0;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.ai-markdown :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}
.ai-markdown :deep(th),
.ai-markdown :deep(td) {
  border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  padding: 4px 7px;
  text-align: left;
  white-space: nowrap;
}
.ai-markdown :deep(th) {
  background: color-mix(in srgb, var(--foreground) 5%, transparent);
  font-weight: 600;
}
.ai-markdown :deep(tr:last-child td) {
  border-bottom: 0;
}
.ai-markdown :deep(blockquote) {
  margin: 6px 0;
  border-left: 2px solid color-mix(in srgb, var(--primary) 50%, var(--border));
  padding: 2px 0 2px 8px;
  color: var(--muted-foreground);
}
.ai-markdown :deep(blockquote p) {
  margin: 2px 0;
}
.ai-markdown :deep(hr) {
  margin: 8px 0;
  border: 0;
  border-top: 1px solid var(--border);
}
.ai-markdown :deep(.md-task) {
  color: var(--muted-foreground);
}
</style>
