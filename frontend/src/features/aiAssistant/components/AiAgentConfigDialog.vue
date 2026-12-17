<script setup lang="ts">
// 本机 Agent (ACP) 配置对话框：探测状态、手动安装命令、连接验证、设为默认
// 与自定义 CLI 添加（参照主流 ACP 客户端的配置面板）。
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { Check, Copy, Plus, RefreshCw, Settings, Trash2, X } from "@lucide/vue";
import "./aiAgentConfig.css";
import type {
  AiAgentEntry,
  AiAgentVerifyResult,
  AiCustomAgentInput,
} from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  agents: AiAgentEntry[];
  loading: boolean;
  error: string | null;
  selectedAgentId: string;
  /** 检测范围标签：当前 SSH 服务器 / 本机。 */
  scopeLabel: string;
  detect: (force?: boolean) => Promise<void>;
  verify: (id: string) => Promise<AiAgentVerifyResult>;
  addAgent: (input: AiCustomAgentInput) => Promise<{ ok: boolean; error?: string }>;
  deleteAgent: (id: string) => Promise<{ ok: boolean; error?: string }>;
  setDefault: (id: string) => void;
}>();

const emit = defineEmits<{ (e: "close"): void }>();

const dialogRef = ref<HTMLElement | null>(null);
const copiedId = ref<string | null>(null);
const verifyState = reactive<Record<string, { busy: boolean; result?: AiAgentVerifyResult }>>({});
const form = reactive({ name: "", command: "", args: "" });
const addBusy = ref(false);
const addError = ref("");
const actionError = ref("");
const deletingId = ref<string | null>(null);

const readyCount = computed(() => props.agents.filter((entry) => entry.status === "ready").length);
const totalCount = computed(() => props.agents.length);
const canAdd = computed(
  () => !addBusy.value && form.name.trim().length > 0 && form.command.trim().length > 0,
);

function statusKey(agent: AiAgentEntry): string {
  if (agent.status === "ready") return "ready";
  if (agent.status === "missing-adapter") return "missingAdapter";
  return "missing";
}

function statusLabel(agent: AiAgentEntry): string {
  return props.t(`aiAgent.status.${statusKey(agent)}`);
}

function detailText(agent: AiAgentEntry): string {
  if (agent.status === "ready") return agent.command;
  if (agent.status === "missing-adapter") {
    if (agent.cliPath) {
      return props.t("aiAgent.detail.cliDetected", { path: agent.cliPath });
    }
    return props.t("aiAgent.detail.handshakeFailed", { path: agent.path || agent.command });
  }
  if (agent.custom) {
    return props.t("aiAgent.detail.commandMissing", { command: agent.command });
  }
  return props.t("aiAgent.detail.notInstalled", { command: agent.command });
}

function versionText(agent: AiAgentEntry): string {
  if (agent.status !== "ready" || !agent.version) return "";
  return /^v/i.test(agent.version) ? agent.version : `v${agent.version}`;
}

async function copyCommand(agent: AiAgentEntry) {
  if (!agent.installCommand || !navigator.clipboard) return;
  try {
    await navigator.clipboard.writeText(agent.installCommand);
    copiedId.value = agent.id;
    window.setTimeout(() => {
      if (copiedId.value === agent.id) copiedId.value = null;
    }, 1500);
  } catch {
    // 剪贴板不可用时静默：命令文本本身可选中复制。
  }
}

async function runVerify(agent: AiAgentEntry) {
  const current = verifyState[agent.id];
  if (current?.busy) return;
  verifyState[agent.id] = { busy: true, result: current?.result };
  try {
    verifyState[agent.id] = { busy: false, result: await props.verify(agent.id) };
  } catch (cause) {
    verifyState[agent.id] = {
      busy: false,
      result: {
        ok: false,
        code: "error",
        detail: cause instanceof Error ? cause.message : String(cause),
        name: "",
        version: "",
        latencyMs: 0,
      },
    };
  }
}

function verifyText(agent: AiAgentEntry, result: AiAgentVerifyResult): string {
  if (result.ok) {
    const version = result.version
      ? /^v/i.test(result.version)
        ? result.version
        : `v${result.version}`
      : "";
    const name = [result.name || agent.label, version].filter(Boolean).join(" ");
    return props.t("aiAgent.verifyOk", { name, ms: result.latencyMs });
  }
  return result.detail
    ? props.t("aiAgent.verifyFail", { detail: result.detail })
    : props.t("aiAgent.verifyFailNoDetail");
}

async function addCustom() {
  if (!canAdd.value) return;
  addBusy.value = true;
  addError.value = "";
  actionError.value = "";
  const result = await props.addAgent({
    name: form.name.trim(),
    command: form.command.trim(),
    args: form.args.trim(),
  });
  addBusy.value = false;
  if (!result.ok) {
    addError.value = result.error
      ? `${props.t("aiAgent.config.addFailed")}: ${result.error}`
      : props.t("aiAgent.config.addFailed");
    return;
  }
  form.name = "";
  form.command = "";
  form.args = "";
}

async function removeCustom(agent: AiAgentEntry) {
  if (deletingId.value) return;
  deletingId.value = agent.id;
  actionError.value = "";
  const result = await props.deleteAgent(agent.id);
  deletingId.value = null;
  if (!result.ok) {
    actionError.value = result.error
      ? `${props.t("aiAgent.config.deleteFailed")}: ${result.error}`
      : props.t("aiAgent.config.deleteFailed");
  }
}

let previousFocus: HTMLElement | null = null;

function focusableElements(): HTMLElement[] {
  const root = dialogRef.value;
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    ),
  );
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    emit("close");
    return;
  }
  if (event.key !== "Tab") return;
  const items = focusableElements();
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === dialogRef.value)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  window.addEventListener("keydown", onKeydown);
  void nextTick(() => dialogRef.value?.focus());
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
});
</script>

<template>
  <Teleport to="body">
    <div class="ai-config-overlay" @click.self="emit('close')">
      <section
        ref="dialogRef"
        class="ai-config-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="t('aiAgent.config.title')"
        tabindex="-1"
      >
        <header class="ai-config-head">
          <div class="ai-config-head-text">
            <h2>{{ t("aiAgent.config.title") }}</h2>
            <p>{{ t("aiAgent.config.desc") }}</p>
          </div>
          <button class="ai-config-icon" :title="t('close')" :aria-label="t('close')" @click="emit('close')">
            <X :size="15" />
          </button>
        </header>

        <div class="ai-config-body">
          <div class="ai-config-stats">
            <div class="ai-config-stats-text">
              <span>{{ t("aiAgent.config.readyCount", { ready: readyCount, total: totalCount }) }}</span>
              <span class="ai-config-scope">{{ t("aiAgent.config.scope", { target: scopeLabel }) }}</span>
            </div>
            <button class="ai-config-redetect" :disabled="loading" @click="detect(true)">
              <RefreshCw :size="12" :class="{ spinning: loading }" />
              {{ t("aiAgent.config.redetect") }}
            </button>
          </div>

          <p v-if="error" class="ai-config-error" role="alert">{{ t(`aiPanel.errors.${error}`) }}</p>
          <p v-if="actionError" class="ai-config-error" role="alert">{{ actionError }}</p>

          <div class="ai-config-row ai-config-builtin">
            <div class="ai-config-row-head">
              <div class="ai-config-title">
                <strong>{{ t("aiPanel.agent.builtin") }}</strong>
              </div>
              <span class="ai-config-status is-ready">
                <span class="ai-config-dot" />
                {{ t("aiAgent.status.ready") }}
              </span>
            </div>
            <p class="ai-config-detail">{{ t("aiPanel.agent.builtinMeta") }}</p>
            <div class="ai-config-actions">
              <button
                class="ai-config-default"
                :class="{ 'is-default': selectedAgentId === 'builtin' }"
                :disabled="selectedAgentId === 'builtin'"
                @click="setDefault('builtin')"
              >
                {{ selectedAgentId === "builtin" ? t("aiAgent.defaultBadge") : t("aiAgent.setDefault") }}
              </button>
            </div>
          </div>

          <div v-for="agent in agents" :key="agent.id" class="ai-config-row">
            <div class="ai-config-row-head">
              <div class="ai-config-title">
                <strong>{{ agent.label }}</strong>
                <span v-if="agent.custom" class="ai-config-badge">{{ t("aiAgent.customBadge") }}</span>
              </div>
              <div class="ai-config-row-right">
                <span class="ai-config-status" :class="`is-${agent.status}`">
                  <span class="ai-config-dot" />
                  {{ statusLabel(agent) }}
                </span>
                <button
                  v-if="agent.custom"
                  class="ai-config-icon is-danger"
                  :title="t('aiAgent.config.deleteTitle')"
                  :aria-label="t('aiAgent.config.deleteTitle')"
                  :disabled="deletingId === agent.id"
                  @click="removeCustom(agent)"
                >
                  <Trash2 :size="13" />
                </button>
              </div>
            </div>

            <p class="ai-config-detail">
              <span class="ai-config-command-text">{{ detailText(agent) }}</span>
              <span v-if="versionText(agent)" class="ai-config-version">{{ versionText(agent) }}</span>
            </p>

            <div v-if="agent.installCommand && agent.status !== 'ready'" class="ai-config-install">
              <code><span class="ai-config-prompt">$</span> {{ agent.installCommand }}</code>
              <button
                class="ai-config-copy"
                :title="t('aiAgent.config.copy')"
                :aria-label="t('aiAgent.config.copy')"
                @click="copyCommand(agent)"
              >
                <Check v-if="copiedId === agent.id" :size="12" />
                <Copy v-else :size="12" />
                <span>{{ copiedId === agent.id ? t("aiAgent.config.copied") : t("aiAgent.config.copy") }}</span>
              </button>
            </div>

            <div v-if="agent.status === 'ready'" class="ai-config-actions">
              <button
                class="ai-config-default"
                :class="{ 'is-default': selectedAgentId === agent.id }"
                :disabled="selectedAgentId === agent.id"
                @click="setDefault(agent.id)"
              >
                {{ selectedAgentId === agent.id ? t("aiAgent.defaultBadge") : t("aiAgent.setDefault") }}
              </button>
              <button
                class="ai-config-verify"
                :disabled="!!verifyState[agent.id]?.busy"
                @click="runVerify(agent)"
              >
                {{ verifyState[agent.id]?.busy ? t("aiAgent.verifying") : t("aiAgent.verify") }}
              </button>
            </div>

            <p
              v-if="verifyState[agent.id]?.result"
              class="ai-config-verify-result"
              :class="{
                'is-ok': verifyState[agent.id]?.result?.ok,
                'is-fail': !verifyState[agent.id]?.result?.ok,
              }"
              role="status"
            >
              {{ verifyText(agent, verifyState[agent.id]!.result!) }}
            </p>
          </div>

          <div class="ai-config-add">
            <input
              v-model="form.name"
              type="text"
              :placeholder="t('aiAgent.config.addName')"
              :aria-label="t('aiAgent.config.addName')"
            />
            <input
              v-model="form.command"
              type="text"
              spellcheck="false"
              :placeholder="t('aiAgent.config.addCommand')"
              :aria-label="t('aiAgent.config.addCommand')"
            />
            <input
              v-model="form.args"
              type="text"
              spellcheck="false"
              :placeholder="t('aiAgent.config.addArgs')"
              :aria-label="t('aiAgent.config.addArgs')"
            />
            <button class="ai-config-add-button" :disabled="!canAdd" @click="addCustom">
              <Plus :size="13" />
              {{ addBusy ? t("aiAgent.config.adding") : t("aiAgent.config.add") }}
            </button>
          </div>
          <p v-if="addError" class="ai-config-error" role="alert">{{ addError }}</p>

          <p class="ai-config-model-hint">
            <Settings :size="12" />
            <span>{{ t("aiAgent.config.modelHint") }}</span>
          </p>
        </div>
      </section>
    </div>
  </Teleport>
</template>
