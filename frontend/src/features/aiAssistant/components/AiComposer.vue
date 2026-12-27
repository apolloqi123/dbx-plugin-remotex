<script setup lang="ts">
// 输入区（主流 AI 产品卡片式布局）：圆角输入卡内上方多行输入，底部工具条
// 由面板把 Agent / 模型 / 权限选择器放进默认插槽，右侧发送/停止。
// 输入 `@` 打开工作台文件选择器，输入 `/` 弹出当前 Agent 的命令菜单。
import { computed, nextTick, ref } from "vue";
import { ArrowUp, Square, SquareTerminal } from "@lucide/vue";
import AiAttachmentChips from "./AiAttachmentChips.vue";
import type { AiAgentCommand, AiAttachment } from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  busy: boolean;
  awaiting: boolean;
  disabledReason: string | null;
  attachments: AiAttachment[];
  commands: AiAgentCommand[];
  commandsLoading: boolean;
  commandsError: string | null;
}>();

const emit = defineEmits<{
  (e: "send", text: string, attachments: AiAttachment[]): void;
  (e: "stop"): void;
  (e: "mention", query: string): void;
  (e: "command-open"): void;
  (e: "remove-attachment", attachment: AiAttachment): void;
}>();

const draft = ref("");
const input = ref<HTMLTextAreaElement | null>(null);
const commandOpen = ref(false);
const commandStart = ref(0);
const commandQuery = ref("");
const commandIndex = ref(0);

// 中文/日文等输入法（IME）组合态：event.isComposing 在部分浏览器（尤其
// Safari 的 compositionend 之后补发的确认回车）不可靠，必须自己用
// compositionstart/compositionend 追踪，并兼容 keyCode === 229 的合成键事件。
const composing = ref(false);
let compositionEndedAt = 0;
/** compositionend 后紧跟的确认回车在 Safari/Chrome 上可能变成普通 keydown
 *  （isComposing=false、keyCode=13）。短暂窗口内吞掉这一下，避免把“选词
 *  确认”误当发送或斜杠命令选择。 */
const COMPOSITION_ENTER_GRACE_MS = 100;

const localCommand = computed(() => {
  const text = draft.value.trim();
  return text === "/clear" || text === "/skills";
});

const canSend = computed(
  () =>
    !props.busy &&
    !props.awaiting &&
    (localCommand.value || !props.disabledReason) &&
    (draft.value.trim().length > 0 || props.attachments.length > 0),
);

const filteredCommands = computed(() => {
  // 面板本地命令永远可用；Agent 声明同名命令时以 Agent 的为准。
  const local: AiAgentCommand[] = [
    { name: "clear", description: props.t("aiComposer.commands.clear") },
    { name: "skills", description: props.t("aiComposer.commands.skills") },
  ].filter((command) => !props.commands.some((existing) => existing.name === command.name));
  const available = [...props.commands, ...local];
  const needle = commandQuery.value.trim().toLowerCase();
  const items = needle
    ? available.filter((command) => command.name.toLowerCase().startsWith(needle))
    : available;
  return items.slice(0, 40);
});

function resize() {
  const element = input.value;
  if (!element) return;
  element.style.height = "auto";
  element.style.height = `${Math.min(element.scrollHeight, 150)}px`;
}

function closeCommands() {
  commandOpen.value = false;
  commandQuery.value = "";
}

function submit() {
  if (!canSend.value) return;
  const text = draft.value;
  const attachments = props.attachments.slice();
  draft.value = "";
  closeCommands();
  emit("send", text, attachments);
  void nextTick(resize);
}

function selectCommand(command: AiAgentCommand) {
  const element = input.value;
  const cursor = element?.selectionStart ?? draft.value.length;
  const before = draft.value.slice(0, commandStart.value);
  const after = draft.value.slice(cursor);
  draft.value = `${before}/${command.name} ${after}`;
  closeCommands();
  void nextTick(() => {
    const position = before.length + command.name.length + 2;
    element?.setSelectionRange(position, position);
    element?.focus();
    resize();
  });
}

function updateMention(): boolean {
  const element = input.value;
  if (!element) return false;
  const cursor = element.selectionStart ?? 0;
  const before = draft.value.slice(0, cursor);
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return false;
  const query = match[2];
  const start = cursor - query.length - 1;
  draft.value = `${draft.value.slice(0, start)}${draft.value.slice(cursor)}`;
  emit("mention", query);
  void nextTick(() => {
    element.setSelectionRange(start, start);
    resize();
  });
  return true;
}

function updateCommands() {
  const element = input.value;
  if (!element) return;
  const cursor = element.selectionStart ?? 0;
  const before = draft.value.slice(0, cursor);
  const match = /(^|\s)\/([^\s/]*)$/.exec(before);
  if (!match) {
    closeCommands();
    return;
  }
  const query = match[2];
  const start = cursor - query.length - 1;
  const wasOpen = commandOpen.value;
  commandStart.value = start;
  commandQuery.value = query;
  commandOpen.value = true;
  const next = filteredCommands.value.length - 1;
  commandIndex.value = Math.max(0, Math.min(commandIndex.value, next));
  if (!wasOpen) emit("command-open");
}

function onInput() {
  if (updateMention()) {
    closeCommands();
    return;
  }
  updateCommands();
  resize();
}

function onCompositionStart() {
  composing.value = true;
  compositionEndedAt = 0;
}

function onCompositionEnd() {
  composing.value = false;
  compositionEndedAt = Date.now();
}

function onBlur() {
  // 某些浏览器在失焦时不会补发 compositionend，避免 composing 卡在 true
  // 导致之后所有回车都被吞。
  composing.value = false;
}

function onKeydown(event: KeyboardEvent) {
  // 输入法组合期间的按键（含回车选候选、keyCode === 229 的合成事件）不进入
  // 发送/命令选择逻辑；也不 preventDefault，避免打断候选上屏。
  if (composing.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter" && compositionEndedAt) {
    const elapsed = Date.now() - compositionEndedAt;
    compositionEndedAt = 0;
    if (elapsed >= 0 && elapsed <= COMPOSITION_ENTER_GRACE_MS) {
      // compositionend 后紧跟的确认回车：吞掉，要求用户再按一次 Enter。
      event.preventDefault();
      return;
    }
  } else if (event.key !== "Enter") {
    compositionEndedAt = 0;
  }
  if (commandOpen.value) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const count = filteredCommands.value.length;
      if (!count) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      commandIndex.value = (commandIndex.value + delta + count) % count;
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      const command = filteredCommands.value[commandIndex.value];
      if (command) {
        event.preventDefault();
        selectCommand(command);
        return;
      }
      closeCommands();
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeCommands();
      return;
    }
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    submit();
  }
}
</script>

<template>
  <div class="ai-composer">
    <div class="ai-composer-card" :class="{ 'is-disabled': !!disabledReason }">
      <AiAttachmentChips
        v-if="attachments.length"
        :t="t"
        :attachments="attachments"
        removable
        @remove="(attachment) => emit('remove-attachment', attachment)"
      />
      <textarea
        ref="input"
        v-model="draft"
        rows="1"
        spellcheck="false"
        :placeholder="t('aiPanel.placeholder')"
        :aria-label="t('aiPanel.placeholder')"
        :disabled="!!disabledReason"
        @input="onInput"
        @click="updateCommands"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
        @blur="onBlur"
        @keydown="onKeydown"
      />
      <div class="ai-composer-bar">
        <div class="ai-composer-tools">
          <slot />
        </div>
        <button
          v-if="busy"
          class="ai-send is-stop"
          :title="t('aiPanel.stop')"
          :aria-label="t('aiPanel.stop')"
          @click="emit('stop')"
        >
          <Square :size="11" />
        </button>
        <button
          v-else
          class="ai-send"
          :disabled="!canSend"
          :title="t('aiPanel.send')"
          :aria-label="t('aiPanel.send')"
          @click="submit"
        >
          <ArrowUp :size="15" />
        </button>
      </div>

      <div v-if="commandOpen" class="ai-command-menu" role="listbox" :aria-label="t('aiComposer.commands.title')">
        <p v-if="commandsLoading && !filteredCommands.length" class="ai-command-state">{{ t("aiComposer.commands.loading") }}</p>
        <p v-else-if="commandsError && !filteredCommands.length" class="ai-command-state is-error">{{ t("aiComposer.commands.failed") }}</p>
        <p v-else-if="!filteredCommands.length" class="ai-command-state">{{ t("aiComposer.commands.empty") }}</p>
        <template v-else>
          <button
            v-for="(command, index) in filteredCommands"
            :key="command.name"
            class="ai-command-row"
            :class="{ 'is-active': index === commandIndex }"
            role="option"
            :aria-selected="index === commandIndex"
            @mouseenter="commandIndex = index"
            @mousedown.prevent="selectCommand(command)"
          >
            <SquareTerminal :size="12" class="ai-command-icon" />
            <span class="ai-command-name">/{{ command.name }}</span>
            <span class="ai-command-desc">{{ command.description }}</span>
          </button>
        </template>
        <p class="ai-command-hint">{{ t("aiComposer.commands.hint") }}</p>
      </div>
    </div>
    <p v-if="awaiting" class="ai-composer-note">{{ t("aiPanel.awaitingApprovalHint") }}</p>
  </div>
</template>

<style scoped>
.ai-composer {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px 10px;
  /* 按输入区自身宽度（而非视口）切换窄面板工具条形态。 */
  container-type: inline-size;
}
.ai-composer-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  border: 1px solid color-mix(in srgb, var(--primary) 42%, var(--border));
  border-radius: 12px;
  background: color-mix(in srgb, var(--foreground) 3%, var(--background));
  padding: 11px 10px 8px 12px;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.ai-composer-card:hover {
  border-color: color-mix(in srgb, var(--primary) 56%, var(--border));
}
.ai-composer-card:focus-within {
  border-color: color-mix(in srgb, var(--primary) 74%, var(--border));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary) 18%, transparent);
}
.ai-composer-card.is-disabled {
  opacity: 0.72;
}
.ai-composer-card textarea {
  width: 100%;
  max-height: 150px;
  min-height: 34px;
  border: 0;
  background: transparent;
  color: var(--foreground);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.55;
  outline: none;
  resize: none;
}
.ai-composer-card textarea::placeholder {
  color: var(--muted-foreground);
}
.ai-composer-bar {
  display: flex;
  min-width: 0;
  align-items: flex-end;
  gap: 6px;
  justify-content: space-between;
}
.ai-composer-tools {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
}
.ai-composer-tools :deep(.ai-chip) {
  display: inline-flex;
  max-width: 100%;
  min-width: 0;
  flex: 0 1 auto;
  align-items: center;
  gap: 5px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-foreground);
  padding: 4px 6px;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}
.ai-composer-tools :deep(.ai-chip > svg) {
  flex: 0 0 auto;
}
/* 窄面板：次要选择器（技能 / Agent / 权限档）收成图标，title 仍带完整名称与说明；
   模型选择器保留可读宽度并优先占满剩余空间，绝不把标签挤成只剩一个字。 */
@container (max-width: 560px) {
  .ai-composer-tools :deep(.ai-chip-compact .ai-chip-label) {
    display: none;
  }
  .ai-composer-tools :deep(.ai-chip-compact) {
    padding-right: 4px;
    padding-left: 4px;
  }
  .ai-composer-tools :deep(.ai-model-trigger) {
    min-width: 88px;
  }
}
@container (max-width: 380px) {
  .ai-composer-tools :deep(.ai-model-trigger) {
    flex: 1 1 96px;
  }
}
/* 极窄面板：模型独占一行（排到图标之后），彻底避免模型名被截断。 */
@container (max-width: 360px) {
  .ai-composer-tools :deep(.ai-model-trigger) {
    flex: 1 1 100%;
    order: 10;
  }
}
.ai-composer-tools :deep(.ai-chip:hover:not(:disabled)) {
  background: color-mix(in srgb, var(--foreground) 8%, transparent);
  color: var(--foreground);
}
.ai-composer-tools :deep(.ai-chip:disabled) {
  opacity: 0.65;
}
.ai-composer-tools :deep(.ai-model-managed) {
  cursor: default;
  opacity: 0.75;
}
.ai-composer-tools :deep(.ai-model-managed:hover) {
  background: transparent;
  color: var(--muted-foreground);
}
.ai-composer-tools :deep(.ai-chip-label) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-composer-tools :deep(.ai-chip-chevron) {
  flex: 0 0 auto;
  opacity: 0.6;
}
.ai-send {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 27px;
  height: 27px;
  border: 0;
  border-radius: 8px;
  background: color-mix(in srgb, var(--primary) 88%, transparent);
  color: var(--primary-foreground, #fff);
}
.ai-send:hover:not(:disabled) {
  background: var(--primary);
}
.ai-send:disabled {
  background: color-mix(in srgb, var(--foreground) 10%, transparent);
  color: var(--muted-foreground);
  opacity: 0.75;
}
.ai-send.is-stop {
  background: color-mix(in srgb, var(--foreground) 14%, transparent);
  color: var(--foreground);
}
.ai-composer-note {
  margin: 0;
  padding: 0 2px;
  color: #c98a1e;
  font-size: 10px;
}
.ai-command-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% - 2px);
  left: 0;
  z-index: 40;
  max-height: 280px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--background);
  box-shadow: 0 14px 40px color-mix(in srgb, #000 38%, transparent);
  padding: 4px;
}
.ai-command-row {
  display: flex;
  width: 100%;
  min-width: 0;
  align-items: baseline;
  gap: 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--foreground);
  padding: 6px 7px;
  text-align: left;
}
.ai-command-row:hover,
.ai-command-row.is-active {
  background: color-mix(in srgb, var(--primary) 12%, transparent);
}
.ai-command-icon {
  flex: 0 0 auto;
  align-self: center;
  color: var(--muted-foreground);
}
.ai-command-name {
  flex: 0 0 auto;
  font-family: var(--mono-font, monospace);
  font-size: 11.5px;
  font-weight: 600;
}
.ai-command-desc {
  min-width: 0;
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-command-state {
  margin: 0;
  padding: 8px;
  color: var(--muted-foreground);
  font-size: 11px;
}
.ai-command-state.is-error {
  color: var(--destructive, #e5484d);
}
.ai-command-hint {
  margin: 0;
  border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  color: var(--muted-foreground);
  padding: 5px 7px 3px;
  font-size: 9.5px;
}
</style>
