<script setup lang="ts">
// 输入框底部的 Agent 选择器：内置助手 / 本机 Agent 状态分组；模型由相邻的
// 模型选择器管理。「重新检测」与「AI 设置…」（本机 Agent 配置）。
import { computed, ref } from "vue";
import { Ban, Check, ChevronDown, RefreshCw, Settings, Sparkles, Terminal } from "@lucide/vue";
import { Popover, PopoverAnchor, PopoverContent } from "../../../shared/ui/popover/index";
import "./aiMenus.css";
import {
  AI_BUILTIN_AGENT_ID,
  canPlanWithLocalAgent,
  type AiAgentEntry,
} from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  agents: AiAgentEntry[];
  selectedAgentId: string;
  loading: boolean;
  error: string | null;
}>();

const emit = defineEmits<{
  (e: "select-agent", id: string): void;
  (e: "detect"): void;
  (e: "open-settings"): void;
}>();

const open = ref(false);

const selectedLocal = computed(() =>
  props.selectedAgentId === AI_BUILTIN_AGENT_ID
    ? null
    : props.agents.find((entry) => entry.id === props.selectedAgentId && entry.status === "ready") ?? null,
);

const triggerLabel = computed(() =>
  selectedLocal.value ? selectedLocal.value.label : props.t("aiPanel.agent.builtin"),
);

const triggerIcon = computed(() => (selectedLocal.value ? Terminal : Sparkles));

function chooseBuiltin() {
  emit("select-agent", AI_BUILTIN_AGENT_ID);
  open.value = false;
}

function chooseLocal(entry: AiAgentEntry) {
  if (canPlanWithLocalAgent(entry)) {
    emit("select-agent", entry.id);
    open.value = false;
    return;
  }
  // 缺少适配器/未安装，或尚不支持作为本机规划器：打开配置对话框。
  emit("open-settings");
  open.value = false;
}

function openSettings() {
  open.value = false;
  emit("open-settings");
}

function statusLabel(entry: AiAgentEntry): string {
  const key =
    entry.status === "ready"
      ? "ready"
      : entry.status === "missing-adapter"
        ? "missingAdapter"
        : "missing";
  return props.t(`aiAgent.status.${key}`);
}

function statusTooltip(entry: AiAgentEntry): string {
  if (entry.status === "ready" && !canPlanWithLocalAgent(entry)) {
    return props.t("aiAgent.plannerUnsupported");
  }
  return entry.installCommand ? entry.installCommand : props.t("aiAgent.agent.configure");
}
</script>

<template>
  <Popover :open="open" @update:open="(value: boolean) => (open = value)">
    <PopoverAnchor as-child>
      <button
        class="ai-chip ai-chip-compact ai-agent-trigger"
        data-guide="agent"
        :title="`${t('aiPanel.agent.menuTitle')} · ${triggerLabel}`"
        :aria-label="t('aiPanel.agent.menuTitle')"
        :aria-expanded="open"
        @pointerdown.stop
        @click.stop="open = !open"
      >
        <component :is="triggerIcon" :size="12" />
        <span class="ai-chip-label">{{ triggerLabel }}</span>
        <ChevronDown :size="11" class="ai-chip-chevron" />
      </button>
    </PopoverAnchor>
    <PopoverContent class="ai-agent-menu" side="top" align="start" :side-offset="6">
      <div class="ai-agent-scroll">
        <div class="ai-agent-group">
          <p class="ai-agent-group-head">{{ t("aiAgent.group.builtin") }}</p>
          <button
            class="ai-agent-row"
            :class="{ 'is-selected': selectedAgentId === AI_BUILTIN_AGENT_ID }"
            @click="chooseBuiltin"
          >
            <Sparkles :size="13" />
            <span class="ai-agent-row-main">
              <span class="ai-agent-row-label">{{ t("aiPanel.agent.builtin") }}</span>
              <span class="ai-agent-row-meta">{{ t("aiPanel.agent.builtinMeta") }}</span>
            </span>
            <Check v-if="selectedAgentId === AI_BUILTIN_AGENT_ID" :size="12" class="ai-agent-check" />
          </button>
        </div>

        <div class="ai-agent-group">
          <p class="ai-agent-group-head">{{ t("aiAgent.group.local") }}</p>
          <div
            v-for="entry in agents"
            :key="entry.id"
            class="ai-agent-local"
            :class="{ 'is-selected': selectedAgentId === entry.id }"
          >
            <button
              class="ai-agent-row ai-agent-local-main"
              :title="statusTooltip(entry)"
              @click="chooseLocal(entry)"
            >
              <Ban v-if="entry.status !== 'ready'" :size="13" class="ai-agent-dim" />
              <Terminal v-else :size="13" class="ai-agent-ready-icon" />
              <span class="ai-agent-row-main">
                <span class="ai-agent-row-label">{{ entry.label }}</span>
                <span class="ai-agent-row-meta">{{ entry.command }}</span>
              </span>
              <span class="ai-agent-status" :class="`is-${entry.status}`">
                <span class="ai-agent-dot" />
                <span>{{ statusLabel(entry) }}</span>
              </span>
              <Check v-if="selectedAgentId === entry.id" :size="12" class="ai-agent-check" />
            </button>
            <button
              class="ai-agent-gear"
              :title="t('aiAgent.agent.configure')"
              :aria-label="t('aiAgent.agent.configure')"
              @click.stop="openSettings"
            >
              <Settings :size="12" />
            </button>
          </div>
          <p v-if="error" class="ai-agent-error" role="alert">{{ t(`aiPanel.errors.${error}`) }}</p>
          <p v-else-if="!agents.length && !loading" class="ai-agent-empty">
            {{ t("aiPanel.agent.noneDetected") }}
          </p>
        </div>
      </div>
      <div class="ai-agent-footer">
        <button class="ai-agent-action" :disabled="loading" @click="emit('detect')">
          <RefreshCw :size="12" :class="{ spinning: loading }" />
          {{ t("aiPanel.agent.redetect") }}
        </button>
        <button class="ai-agent-action" @click="openSettings">
          <Settings :size="12" />
          {{ t("aiPanel.agent.openSettings") }}
        </button>
      </div>
    </PopoverContent>
  </Popover>
</template>
