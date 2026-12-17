<script setup lang="ts">
// 历史会话列表视图：按当前服务器作用域展示（后端按 serverKey 隔离），
// 点击加载旧会话、可删除或新建；时间按当前 locale 格式化。
import { History, MessageSquare, SquarePen, Trash2 } from "@lucide/vue";
import type { AiHistoryError, AiHistoryMeta } from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  locale: string;
  sessions: AiHistoryMeta[];
  activeSessionId: string | null;
  loading: boolean;
  error: AiHistoryError | null;
}>();

const emit = defineEmits<{
  (e: "select", session: AiHistoryMeta): void;
  (e: "delete", session: AiHistoryMeta): void;
  (e: "new-chat"): void;
}>();

function formatTime(timestamp: number): string {
  if (!timestamp) return "";
  try {
    return new Intl.DateTimeFormat(props.locale || undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}
</script>

<template>
  <div class="ai-history-view">
    <div class="ai-history-bar">
      <span class="ai-history-heading">
        <History :size="13" />
        <span>{{ t("aiHistory.title") }}</span>
      </span>
      <button class="ai-history-new" @click="emit('new-chat')">
        <SquarePen :size="12" />
        <span>{{ t("aiHistory.newChat") }}</span>
      </button>
    </div>

    <p v-if="error" class="ai-history-error" role="alert">
      {{ t(`aiHistory.errors.${error}`) }}
    </p>

    <div v-if="loading && !sessions.length" class="ai-history-empty">
      <p>{{ t("aiHistory.loading") }}</p>
    </div>
    <div v-else-if="!sessions.length" class="ai-history-empty">
      <span class="ai-history-emblem"><MessageSquare :size="18" /></span>
      <p>{{ t("aiHistory.empty") }}</p>
      <span>{{ t("aiHistory.emptyHint") }}</span>
    </div>
    <div v-else class="ai-history-list" role="list">
      <div
        v-for="session in sessions"
        :key="session.id"
        class="ai-history-row"
        :class="{ 'is-active': session.id === activeSessionId }"
        role="listitem"
      >
        <button class="ai-history-item" @click="emit('select', session)">
          <span class="ai-history-item-title">{{ session.title || t("aiHistory.untitled") }}</span>
          <span class="ai-history-item-preview">
            {{ session.preview || t("aiHistory.previewEmpty") }}
          </span>
          <span class="ai-history-item-meta">
            {{ formatTime(session.updatedAt) }} ·
            {{ t("aiHistory.messagesCount", { count: session.messageCount }) }}
          </span>
        </button>
        <button
          class="ai-history-delete"
          :title="t('aiHistory.delete')"
          :aria-label="t('aiHistory.delete')"
          @click.stop="emit('delete', session)"
        >
          <Trash2 :size="13" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ai-history-view {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}
.ai-history-bar {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  padding: 7px 10px;
}
.ai-history-heading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--foreground);
  font-size: 12px;
  font-weight: 600;
}
.ai-history-new {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--foreground);
  padding: 4px 8px;
  font-size: 11px;
}
.ai-history-new:hover {
  background: color-mix(in srgb, var(--foreground) 8%, transparent);
}
.ai-history-error {
  margin: 8px 12px 0;
  color: var(--destructive, #e5484d);
  font-size: 11px;
}
.ai-history-empty {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 20px;
  color: var(--muted-foreground);
  font-size: 11.5px;
  text-align: center;
}
.ai-history-empty p {
  margin: 0;
  color: var(--foreground);
  font-size: 12.5px;
}
.ai-history-empty > span:last-child {
  max-width: 240px;
  line-height: 1.5;
}
.ai-history-emblem {
  display: inline-flex;
  width: 36px;
  height: 36px;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--foreground) 3%, transparent);
}
.ai-history-list {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  padding: 8px 8px 10px;
}
.ai-history-row {
  display: flex;
  min-width: 0;
  align-items: stretch;
  gap: 2px;
  border-radius: 8px;
}
.ai-history-row + .ai-history-row {
  margin-top: 2px;
}
.ai-history-row:hover {
  background: color-mix(in srgb, var(--foreground) 5%, transparent);
}
.ai-history-row.is-active {
  background: color-mix(in srgb, var(--primary) 13%, transparent);
}
.ai-history-item {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 3px;
  border: 0;
  background: transparent;
  color: var(--foreground);
  padding: 8px 9px;
  text-align: left;
}
.ai-history-item-title {
  overflow: hidden;
  font-size: 12px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-history-item-preview {
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-history-item-meta {
  color: var(--muted-foreground);
  font-size: 9.5px;
}
.ai-history-delete {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  margin: 4px 4px 4px 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground);
  opacity: 0.55;
}
.ai-history-row:hover .ai-history-delete,
.ai-history-delete:focus-visible {
  opacity: 1;
}
.ai-history-delete:hover {
  background: color-mix(in srgb, var(--destructive, #e5484d) 14%, transparent);
  color: var(--destructive, #e5484d);
}
</style>
