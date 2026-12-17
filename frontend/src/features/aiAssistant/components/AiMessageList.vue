<script setup lang="ts">
// 消息列表：用户气泡 / 助手文本 / 工具卡 / 提示条；新内容自动贴底，
// 用户上翻阅读时不抢滚动位置。
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { Check, Copy, RotateCcw } from "@lucide/vue";
import AiAttachmentChips from "./AiAttachmentChips.vue";
import AiMarkdown from "./AiMarkdown.vue";
import AiToolCard from "./AiToolCard.vue";
import type { AiMessage } from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  messages: AiMessage[];
  busy: boolean;
  retryDisabled?: boolean;
}>();

const emit = defineEmits<{
  (e: "approve", payload: { id: string; command?: string; remember: boolean }): void;
  (e: "deny", id: string): void;
  (e: "retry", id: string): void;
}>();

const scroller = ref<HTMLElement | null>(null);
const hasRunningTool = computed(() => props.messages.some((message) => message.tool?.status === "running"));
const copiedId = ref<string | null>(null);
let copiedTimer: number | null = null;

function clearCopiedTimer() {
  if (copiedTimer != null && typeof window !== "undefined") {
    window.clearTimeout(copiedTimer);
    copiedTimer = null;
  }
}

async function copyMessage(message: AiMessage) {
  const text = message.text;
  if (!text) return;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else if (typeof document !== "undefined") {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    copiedId.value = message.id;
    clearCopiedTimer();
    copiedTimer = window.setTimeout(() => {
      if (copiedId.value === message.id) copiedId.value = null;
    }, 1500);
  } catch {
    // 剪贴板不可用时不打断对话。
  }
}

onBeforeUnmount(clearCopiedTimer);

function nearBottom(): boolean {
  const element = scroller.value;
  if (!element) return true;
  return element.scrollHeight - element.scrollTop - element.clientHeight < 80;
}

watch(
  () => props.messages,
  () => {
    const stick = nearBottom();
    void nextTick(() => {
      const element = scroller.value;
      if (element && stick) element.scrollTop = element.scrollHeight;
    });
  },
  { deep: true },
);
</script>

<template>
  <div ref="scroller" class="ai-messages" role="log" aria-live="polite">
    <template v-for="message in messages" :key="message.id">
      <p v-if="message.role === 'note'" class="ai-note">{{ t(message.text) }}</p>
      <div v-else-if="message.role === 'user'" class="ai-message is-user">
        <div class="ai-bubble is-user">
          <AiAttachmentChips
            v-if="message.attachments?.length"
            :t="t"
            :attachments="message.attachments"
            class="ai-bubble-attachments"
          />
          <p v-if="message.text" class="ai-bubble-text">{{ message.text }}</p>
        </div>
        <div class="ai-message-actions">
          <button
            class="ai-message-action"
            :title="t('aiPanel.message.retry')"
            :aria-label="t('aiPanel.message.retry')"
            :disabled="busy || retryDisabled"
            @click="emit('retry', message.id)"
          >
            <RotateCcw :size="11" />
          </button>
          <button
            class="ai-message-action"
            :title="t(copiedId === message.id ? 'aiPanel.message.copied' : 'aiPanel.message.copy')"
            :aria-label="t(copiedId === message.id ? 'aiPanel.message.copied' : 'aiPanel.message.copy')"
            @click="copyMessage(message)"
          >
            <Check v-if="copiedId === message.id" :size="11" />
            <Copy v-else :size="11" />
          </button>
        </div>
      </div>
      <AiToolCard
        v-else-if="message.tool"
        :t="t"
        :tool="message.tool"
        @approve="(payload) => emit('approve', { id: message.id, ...payload })"
        @deny="emit('deny', message.id)"
      />
      <div v-else class="ai-message is-assistant">
        <AiMarkdown class="ai-bubble is-assistant" :source="message.text" />
        <div class="ai-message-actions">
          <button
            class="ai-message-action"
            :title="t('aiPanel.message.retry')"
            :aria-label="t('aiPanel.message.retry')"
            :disabled="busy || retryDisabled"
            @click="emit('retry', message.id)"
          >
            <RotateCcw :size="11" />
          </button>
          <button
            class="ai-message-action"
            :title="t(copiedId === message.id ? 'aiPanel.message.copied' : 'aiPanel.message.copy')"
            :aria-label="t(copiedId === message.id ? 'aiPanel.message.copied' : 'aiPanel.message.copy')"
            @click="copyMessage(message)"
          >
            <Check v-if="copiedId === message.id" :size="11" />
            <Copy v-else :size="11" />
          </button>
        </div>
      </div>
    </template>
    <p v-if="busy" class="ai-thinking" role="status">
      <span class="ai-thinking-dot" />
      <span>{{ t(hasRunningTool ? "aiPanel.tool.running" : "aiPanel.thinking") }}</span>
    </p>
  </div>
</template>

<style scoped>
.ai-messages {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  padding: 10px 10px 12px;
}
.ai-bubble {
  max-width: 100%;
  margin: 0;
  border-radius: 8px;
  padding: 7px 9px;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
.ai-bubble.is-user {
  align-self: flex-end;
  max-width: 88%;
  background: color-mix(in srgb, var(--primary) 20%, transparent);
  color: var(--foreground);
}
.ai-bubble-attachments {
  margin-bottom: 5px;
}
.ai-bubble-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.ai-bubble.is-assistant {
  align-self: flex-start;
  background: color-mix(in srgb, var(--foreground) 5%, transparent);
  white-space: normal;
}
.ai-message {
  display: flex;
  max-width: 100%;
  flex-direction: column;
  gap: 2px;
}
.ai-message.is-user {
  align-self: flex-end;
  align-items: flex-end;
}
.ai-message.is-assistant {
  align-self: flex-start;
  align-items: flex-start;
}
.ai-message-actions {
  display: flex;
  gap: 2px;
  opacity: 0.78;
}
.ai-message:hover .ai-message-actions,
.ai-message-actions:focus-within {
  opacity: 1;
}
.ai-message-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}
.ai-message-action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--foreground) 8%, transparent);
  color: var(--foreground);
}
.ai-message-action:disabled {
  opacity: 0.4;
  cursor: default;
}
.ai-note {
  align-self: center;
  max-width: 100%;
  margin: 0;
  color: var(--muted-foreground);
  font-size: 10px;
  text-align: center;
}
.ai-thinking {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 2px 4px;
  color: var(--muted-foreground);
  font-size: 11px;
}
.ai-thinking-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--primary);
  animation: ai-thinking-pulse 1.1s ease-in-out infinite;
}
@keyframes ai-thinking-pulse {
  0%, 100% { opacity: 0.35; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}
</style>
