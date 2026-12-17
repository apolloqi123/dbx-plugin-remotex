<script setup lang="ts">
// AI 助手侧栏面板：顶部标题/历史/新会话 + 对话区 + 底部输入卡（Agent/模型/
// 权限选择器内嵌输入卡底部）。历史会话按服务器（connectionId / "local"）
// 独立保存与展示，自动保存并支持查看、切换、删除旧会话。
import { computed, onMounted, ref, watch } from "vue";
import { Bot, History, Info, ShieldAlert, Sparkles, SquarePen, X } from "@lucide/vue";
import AiAgentConfigDialog from "./AiAgentConfigDialog.vue";
import AiAgentMenu from "./AiAgentMenu.vue";
import AiAgentModelMenu from "./AiAgentModelMenu.vue";
import AiComposer from "./AiComposer.vue";
import AiFilePicker from "./AiFilePicker.vue";
import AiGuide from "./AiGuide.vue";
import AiHistoryList from "./AiHistoryList.vue";
import AiMessageList from "./AiMessageList.vue";
import AiModeMenu from "./AiModeMenu.vue";
import AiModelMenu from "./AiModelMenu.vue";
import AiSkillPicker from "./AiSkillPicker.vue";
import { useAiAgentOptions } from "../composables/useAiAgentOptions";
import { useAiAssistantPanel } from "../composables/useAiAssistantPanel";
import { useAiComposerContext } from "../composables/useAiComposerContext";
import { useAiPanelHistory } from "../composables/useAiPanelHistory";
import { aiEntryIntroDone } from "../lib/onboarding";
import { markAiGuideSeen, shouldShowAiGuide } from "../lib/panelStore";
import { AI_BUILTIN_AGENT_ID, type AiAttachment, type AiIncomingPrompt, type AiPanelTarget } from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  locale: string;
  target: AiPanelTarget | null;
  incomingPrompt?: AiIncomingPrompt | null;
  /** 面板当前是否可见（v-show 隐藏时卸载指引，避免后台消费 Esc）。 */
  active?: boolean;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "incoming-prompt-consumed", id: number): void;
}>();

const {
  permissionMode,
  setPermissionMode,
  modelKey,
  setModel,
  setManualModel,
  models,
  providers,
  modelsLoading,
  modelsError,
  ensureModels,
  selectedModel,
  agents,
  agentsLoading,
  agentsError,
  detectAgents,
  selectedAgentId,
  setAgentId,
  selectedAgent,
  agentModels,
  agentModelsLoading,
  agentModelsError,
  selectedAgentModelId,
  ensureAgentModels,
  setAgentModel,
  verifyAgent,
  saveCustomAgent,
  deleteCustomAgent,
  aiAvailable,
} = useAiAgentOptions({
  getTargetContext: () =>
    props.target?.sessionId
      ? { target: props.target.target, sessionId: props.target.sessionId }
      : null,
});

// `ai/session/open` 的只读位（连接本身只读时后端强制降级为只读档）；查询失败
// 不阻断面板——每次 exec 仍会在后端重查。
const serverReadOnly = ref<boolean | null>(null);
const targetKey = computed(() =>
  props.target ? `${props.target.target}:${props.target.sessionId}` : "",
);
const effectiveTarget = computed<AiPanelTarget | null>(() => {
  if (!props.target) return null;
  return { ...props.target, readOnly: props.target.readOnly || serverReadOnly.value === true };
});

/** 历史会话的服务器作用域：SSH 用连接 id（重连稳定），本地用 "local"。 */
const serverKey = computed(() => {
  const target = props.target;
  if (!target) return "";
  if (target.target === "local") return "local";
  return target.connectionId || target.sessionId || "";
});

const panel = useAiAssistantPanel({
  getTarget: () => effectiveTarget.value,
  getAcpEngine: () =>
    selectedAgent.value?.status === "ready"
      ? {
          agentId: selectedAgent.value.id,
          label: selectedAgent.value.label,
          ...(selectedAgentModelId.value ? { model: selectedAgentModelId.value } : {}),
        }
      : null,
  getServerKey: () => serverKey.value,
  getMode: () => permissionMode.value,
  getModel: () => {
    const model = selectedModel.value;
    return model ? { configId: model.configId, model: model.model } : null;
  },
  getEnvironment: () => {
    const platform = typeof navigator !== "undefined" ? navigator.platform.toLowerCase() : "";
    if (props.target?.target === "local") {
      return {
        os: platform.includes("mac") ? "macos" : platform.includes("win") ? "windows" : "linux",
        hostLabel: props.t("aiPanel.target.local"),
        locale: props.locale,
      };
    }
    return { os: "remote", hostLabel: props.t("aiPanel.target.ssh"), locale: props.locale };
  },
});

const configOpen = ref(false);
const guideOpen = ref(shouldShowAiGuide());
const guideStandalone = ref(false);
const guideOffset = computed(() => (aiEntryIntroDone.value && !guideStandalone.value ? 1 : 0));

const {
  history,
  historyOpen,
  activeSessionId,
  toggleHistory,
  selectSession,
  deleteSession,
  newChat,
} = useAiPanelHistory({ serverKey, panel });

function openGuide() {
  historyOpen.value = false;
  guideStandalone.value = true;
  guideOpen.value = true;
}

function closeGuide() {
  markAiGuideSeen();
  guideOpen.value = false;
}

// 输入区上下文：`@` 文件附件、本地 skill 与 `/` 命令列表都走 sidecar。
const context = useAiComposerContext({
  getTarget: () => effectiveTarget.value,
  getAgentId: () => selectedAgent.value?.id ?? "",
});

watch(
  () => selectedAgent.value?.id ?? "",
  (agentId) => {
    context.resetCommands();
    if (agentId) void ensureAgentModels();
  },
);

/** 菜单里 Agent 同名命令优先：先于本地 `/clear`、`/skills` 判定。 */
function isAgentCommand(trimmed: string): boolean {
  if (!trimmed.startsWith("/")) return false;
  const name = trimmed.slice(1);
  return context.agentCommands.value.some((command) => command.name === name);
}

/** `/clear`、`/skills` 是面板本地命令，不进规划器提示词。 */
async function handleSend(text: string, attachments: AiAttachment[]) {
  const trimmed = text.trim();
  // `/` commands: wait for the current agent's list so a same-name Agent
  // command wins even if the menu was never opened.
  if (trimmed.startsWith("/")) await context.ensureCommands();
  if (!isAgentCommand(trimmed)) {
    if (trimmed === "/clear") {
      panel.clear();
      context.clearAttachments();
      return;
    }
    if (trimmed === "/skills") {
      void context.openSkills();
      return;
    }
  }
  if (await panel.send(trimmed, attachments)) context.clearAttachments();
}

function removeAttachment(attachment: AiAttachment) {
  context.removeAttachment(attachment);
}

const disabledReason = computed<string | null>(() => {
  if (!props.target?.sessionId) return "no-session";
  // 已就绪的本机 Agent 走 ACP，不依赖宿主 AI 模型配置。
  if (selectedAgent.value?.status === "ready") return null;
  if (!aiAvailable.value) return "no-capability";
  if (modelsError.value) return modelsError.value;
  if (!selectedModel.value) return modelsLoading.value ? null : "no-model";
  return null;
});

const targetLabel = computed(() => {
  if (!props.target?.sessionId) return "";
  return props.target.target === "local"
    ? props.t("aiPanel.target.local")
    : props.t("aiPanel.target.ssh");
});

const agentScopeLabel = computed(() => props.t("aiAgent.scope.local"));

const suggestions = computed(() => [
  { id: "disk", text: props.t("aiPanel.suggestion.disk") },
  { id: "services", text: props.t("aiPanel.suggestion.services") },
  { id: "ports", text: props.t("aiPanel.suggestion.ports") },
]);

function sendSuggestion(text: string) {
  void panel.send(text);
}

function pickModel(key: string) {
  setAgentId(AI_BUILTIN_AGENT_ID);
  setModel(key);
}

function handleManualModel(payload: { configId: string; model: string }) {
  setManualModel(payload.configId, payload.model);
}

function onAgentSelect(id: string) {
  setAgentId(id);
}

function openConfig() {
  configOpen.value = true;
  void detectAgents();
}

watch(
  targetKey,
  async (key) => {
    serverReadOnly.value = null;
    const target = props.target;
    if (!target?.sessionId) return;
    try {
      const resolved = await window.dbxPlugin.invoke<{ readOnly?: boolean }>("ai/session/open", {
        sessionId: target.sessionId,
        target: target.target,
      });
      if (targetKey.value === key) serverReadOnly.value = resolved?.readOnly === true;
    } catch {
      // 会话可能已断开：保留本地推断，真正执行时由后端给出原因。
    }
  },
  { immediate: true },
);

watch(
  () => (props.target?.sessionId ? `${props.target.target}:${props.target.sessionId}` : ""),
  (key) => {
    if (key) void detectAgents(true);
  },
  { immediate: true },
);

// 终端失败命令 AI 排查等外部请求：面板/模型/Agent 就绪且空闲时自动发送，
// 发送后消费该请求（按 id），避免切换视图或重挂载时重复发送。
const queuedIncomingPrompt = ref<AiIncomingPrompt | null>(null);
let lastIncomingPromptId = 0;
let flushingIncomingPrompt = false;

watch(
  () => props.incomingPrompt,
  (next) => {
    if (!next) {
      queuedIncomingPrompt.value = null;
      return;
    }
    if (next.id === lastIncomingPromptId) return;
    lastIncomingPromptId = next.id;
    queuedIncomingPrompt.value = next;
  },
  { immediate: true },
);

async function flushIncomingPrompt() {
  const pending = queuedIncomingPrompt.value;
  if (!pending || flushingIncomingPrompt) return;
  if (pending.targetKey && pending.targetKey !== targetKey.value) {
    queuedIncomingPrompt.value = null;
    emit("incoming-prompt-consumed", pending.id);
    return;
  }
  if (panel.busy.value || panel.awaitingApproval.value) return;
  if (modelsLoading.value || agentsLoading.value) return;
  queuedIncomingPrompt.value = null;
  emit("incoming-prompt-consumed", pending.id);
  if (disabledReason.value) return;
  flushingIncomingPrompt = true;
  try {
    if (historyOpen.value) historyOpen.value = false;
    await handleSend(pending.text, []);
  } finally {
    flushingIncomingPrompt = false;
    if (queuedIncomingPrompt.value) void flushIncomingPrompt();
  }
}

watch(
  [
    () => props.incomingPrompt?.id,
    queuedIncomingPrompt,
    targetKey,
    modelsLoading,
    agentsLoading,
    selectedModel,
    selectedAgent,
    aiAvailable,
    () => panel.busy.value,
    () => panel.awaitingApproval.value,
    disabledReason,
  ],
  () => {
    void flushIncomingPrompt();
  },
  { flush: "post", immediate: true },
);

onMounted(() => {
  void ensureModels();
});

</script>

<template>
  <div class="ai-panel">
    <header class="side-panel-head ai-panel-head">
      <h2>
        <Bot :size="13" />
        <span>{{ t("aiPanel.title") }}</span>
        <span v-if="targetLabel" class="ai-panel-target" :title="t('aiPanel.targetHint')">
          {{ targetLabel }}
        </span>
      </h2>
      <span class="side-panel-head-actions">
        <button
          class="icon-button compact"
          :class="{ 'is-active': historyOpen }"
          :title="t('aiHistory.title')"
          :aria-label="t('aiHistory.title')"
          :aria-pressed="historyOpen"
          :disabled="panel.busy.value"
          @click="toggleHistory"
        >
          <History :size="14" />
        </button>
        <button
          class="icon-button compact"
          :title="t('aiHistory.newChat')"
          :aria-label="t('aiHistory.newChat')"
          :disabled="panel.busy.value"
          @click="newChat"
        >
          <SquarePen :size="14" />
        </button>
        <button
          class="icon-button compact"
          :title="t('aiPanel.guide.open')"
          :aria-label="t('aiPanel.guide.open')"
          @click="openGuide"
        >
          <Info :size="14" />
        </button>
        <button class="icon-button compact" :title="t('close')" :aria-label="t('close')" @click="emit('close')">
          <X />
        </button>
      </span>
    </header>

    <AiHistoryList
      v-if="historyOpen"
      :t="t"
      :locale="locale"
      :sessions="history.sessions.value"
      :active-session-id="activeSessionId"
      :loading="history.loading.value"
      :error="history.error.value"
      @select="selectSession"
      @delete="deleteSession"
      @new-chat="newChat"
    />

    <template v-else>
      <AiMessageList
        v-if="panel.hasMessages.value"
        :t="t"
        :messages="panel.messages.value"
        :busy="panel.busy.value"
        :retry-disabled="!!panel.awaitingApproval.value"
        @approve="(payload) => panel.approve(payload.command, payload.remember)"
        @deny="() => panel.deny()"
        @retry="(id) => panel.retry(id)"
      />

      <div v-else class="ai-empty">
        <span class="ai-empty-emblem"><Bot :size="18" /></span>
        <p class="ai-empty-lead">{{ t("aiPanel.emptyTitle") }}</p>
        <p class="ai-empty-sub">{{ t("aiPanel.emptyBody") }}</p>
        <div class="ai-suggestions">
          <button
            v-for="suggestion in suggestions"
            :key="suggestion.id"
            class="ai-suggestion"
            :disabled="!!disabledReason || panel.busy.value"
            @click="sendSuggestion(suggestion.text)"
          >
            <Sparkles :size="11" />
            <span>{{ suggestion.text }}</span>
          </button>
        </div>
      </div>

      <div v-if="selectedAgent" class="ai-guidance is-info" role="note">
        <Info :size="13" />
        <span>
          {{ t("aiAgent.localAgentActive", { label: selectedAgent.label }) }}
          {{ t("aiAgent.localAgentLocalHint") }}
        </span>
      </div>

      <div v-if="disabledReason" class="ai-guidance" role="note">
        <ShieldAlert :size="13" />
        <span>{{ t(`aiPanel.errors.${disabledReason}`) }}</span>
        <button class="ai-guidance-action" @click="openConfig">{{ t("aiPanel.agent.openSettings") }}</button>
      </div>

      <div v-if="panel.error.value" class="ai-error" role="alert">
        <Info :size="13" />
        <span class="ai-error-text">{{ t(`aiPanel.errors.${panel.error.value}`) }}</span>
        <span v-if="panel.errorDetail.value" class="ai-error-detail">{{ panel.errorDetail.value }}</span>
        <button class="ai-error-dismiss" :aria-label="t('close')" @click="panel.clearError()">
          <X :size="11" />
        </button>
      </div>

      <AiComposer
        data-guide="composer"
        :t="t"
        :busy="panel.busy.value"
        :awaiting="!!panel.awaitingApproval.value"
        :disabled-reason="disabledReason"
        :attachments="context.attachments.value"
        :commands="context.agentCommands.value"
        :commands-loading="context.commandsLoading.value"
        :commands-error="context.commandsError.value"
        @send="handleSend"
        @stop="panel.stop()"
        @mention="(query) => context.openFiles(query)"
        @command-open="context.ensureCommands()"
        @remove-attachment="removeAttachment"
      >
        <button
          class="ai-chip"
          :title="t('aiComposer.tools.files')"
          :aria-label="t('aiComposer.tools.files')"
          :disabled="!target || panel.busy.value"
          @click="context.openFiles()"
        >
          <span class="ai-chip-label">@</span>
        </button>
        <button
          class="ai-chip"
          :title="t('aiComposer.tools.skills')"
          :aria-label="t('aiComposer.tools.skills')"
          :disabled="panel.busy.value"
          @click="context.openSkills()"
        >
          <Sparkles :size="11" />
          <span class="ai-chip-label">{{ t("aiComposer.tools.skills") }}</span>
        </button>
        <AiAgentMenu
          :t="t"
          :agents="agents"
          :selected-agent-id="selectedAgentId"
          :loading="agentsLoading"
          :error="agentsError"
          @select-agent="onAgentSelect"
          @detect="detectAgents(true)"
          @open-settings="openConfig"
        />
        <AiAgentModelMenu
          v-if="selectedAgent"
          :t="t"
          :models="agentModels"
          :selected-model-id="selectedAgentModelId"
          :loading="agentModelsLoading"
          :error="agentModelsError"
          @select="setAgentModel"
          @refresh="ensureAgentModels(true)"
        />
        <AiModelMenu
          v-else
          :t="t"
          :models="models"
          :providers="providers"
          :selected-model-key="modelKey"
          :loading="modelsLoading"
          :error="modelsError"
          @select="pickModel"
          @manual="handleManualModel"
          @refresh="ensureModels(true)"
        />
        <AiModeMenu
          :t="t"
          :mode="permissionMode"
          :read-only="effectiveTarget?.readOnly === true"
          :disabled="panel.busy.value || !!panel.awaitingApproval.value"
          @change="setPermissionMode"
        />
      </AiComposer>
    </template>

    <AiAgentConfigDialog
      v-if="configOpen"
      :t="t"
      :agents="agents"
      :loading="agentsLoading"
      :error="agentsError"
      :selected-agent-id="selectedAgentId"
      :scope-label="agentScopeLabel"
      :detect="detectAgents"
      :verify="verifyAgent"
      :add-agent="saveCustomAgent"
      :delete-agent="deleteCustomAgent"
      :set-default="setAgentId"
      @close="configOpen = false"
    />

    <AiFilePicker
      v-if="context.filePickerOpen.value && target"
      :t="t"
      :session-id="target.sessionId"
      :target="target.target"
      :cwd="target.cwd"
      :initial-query="context.filePickerQuery.value"
      @attach="context.addFile"
      @close="context.closeFiles()"
    />

    <AiSkillPicker
      v-if="context.skillsOpen.value"
      :t="t"
      :skills="context.skills.value"
      :loading="context.skillsLoading.value"
      :busy="context.skillsBusy.value"
      :error="context.skillsError.value"
      :duplicates="context.skillDuplicates.value"
      :load="context.loadSkills"
      @confirm="(paths) => context.addSkills(paths)"
      @close="context.closeSkills()"
    />

    <AiGuide v-if="guideOpen && active !== false" :t="t" :offset="guideOffset" @done="closeGuide" @skip="closeGuide" />
  </div>
</template>

<style scoped src="./aiPanel.css"></style>
