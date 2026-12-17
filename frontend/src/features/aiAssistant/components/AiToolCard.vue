<script setup lang="ts">
// 工具卡：一条模型提议的命令 + 它的执行状态/结果/审批动作。
// 审批时命令可编辑（批准的是屏幕上这一版），记住与否由后端按风险兜底。
import { computed, ref } from "vue";
import { Ban, Check, ChevronDown, ChevronUp, Copy, RefreshCw, ShieldAlert, ShieldCheck } from "@lucide/vue";
import type { AiToolState } from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  tool: AiToolState;
}>();

const emit = defineEmits<{
  (e: "approve", payload: { command?: string; remember: boolean }): void;
  (e: "deny"): void;
}>();

const draft = ref(props.tool.command);
const remember = ref(false);
const expanded = ref(false);
const copied = ref(false);

const awaiting = computed(() => props.tool.status === "awaiting-approval");
const editable = computed(() => props.tool.editable !== false);
const running = computed(() => props.tool.status === "running");
const statusLabel = computed(() => props.t("aiPanel.toolStatus." + props.tool.status));
const riskLabel = computed(() => (props.tool.risk ? props.t("aiPanel.risk." + props.tool.risk) : ""));
const denyText = computed(() =>
  props.tool.denial?.code === "expired"
    ? props.t("aiHistory.approvalExpired")
    : props.tool.denial?.reason || props.t("aiPanel.tool.deniedDefault"),
);

const output = computed(() => {
  const result = props.tool.result;
  if (!result) return "";
  const parts: string[] = [];
  if (result.stdout.trim()) parts.push(result.stdout.trim());
  if (result.stderr.trim()) parts.push(result.stderr.trim());
  return parts.join("\n");
});

const outputLines = computed(() => (output.value ? output.value.split("\n").length : 0));
const outputClip = computed(() => {
  const text = output.value;
  if (!text) return "";
  if (expanded.value || outputLines.value <= 12) return text;
  return text.split("\n").slice(0, 12).join("\n");
});

const exitLabel = computed(() => {
  const result = props.tool.result;
  if (!result) return "";
  if (result.timedOut) return props.t("aiPanel.tool.timedOut");
  if (result.exitCode === null) return props.t("aiPanel.tool.noExit");
  return props.t("aiPanel.tool.exitCode", { code: result.exitCode });
});

function approve() {
  const edited = draft.value.trim();
  emit("approve", {
    command: edited && edited !== props.tool.command ? edited : undefined,
    remember: remember.value && props.tool.rememberable === true,
  });
}

async function copyCommand() {
  try {
    await navigator.clipboard?.writeText(props.tool.command);
    copied.value = true;
    window.setTimeout(() => (copied.value = false), 1200);
  } catch {
    // 沙箱/无权限时静默：命令本身仍在屏幕上可选。
  }
}
</script>

<template>
  <div class="ai-tool-card" :class="`is-${tool.status}`">
    <div class="ai-tool-head">
      <span class="ai-tool-badge" :class="tool.risk ? `risk-${tool.risk}` : ''">
        <ShieldAlert v-if="tool.risk === 'destructive'" :size="11" />
        <ShieldCheck v-else :size="11" />
        <span v-if="riskLabel">{{ riskLabel }}</span>
        <span v-else>{{ t("aiPanel.tool.commandLabel") }}</span>
      </span>
      <span class="ai-tool-state">
        <RefreshCw v-if="running" :size="11" class="spinning" />
        <span>{{ statusLabel }}</span>
      </span>
      <button class="ai-tool-copy" :title="t('aiPanel.tool.copy')" :aria-label="t('aiPanel.tool.copy')" @click="copyCommand">
        <Check v-if="copied" :size="11" />
        <Copy v-else :size="11" />
      </button>
    </div>

    <textarea
      v-if="awaiting && editable"
      v-model="draft"
      class="ai-tool-command ai-tool-edit"
      rows="3"
      spellcheck="false"
      :aria-label="t('aiPanel.tool.editCommand')"
    />
    <pre v-else class="ai-tool-command">{{ tool.command }}</pre>

    <p v-if="tool.cwd" class="ai-tool-cwd">{{ t("aiPanel.tool.cwd", { path: tool.cwd }) }}</p>

    <p v-if="awaiting && tool.reason" class="ai-tool-reason">{{ tool.reason }}</p>

    <template v-if="awaiting">
      <label v-if="tool.rememberable" class="ai-tool-remember">
        <input v-model="remember" type="checkbox" />
        <span>{{ t("aiPanel.tool.remember") }}</span>
      </label>
      <div class="ai-tool-actions">
        <button class="ai-tool-approve" @click="approve"><Check :size="12" />{{ t("aiPanel.tool.approve") }}</button>
        <button class="ai-tool-deny" @click="emit('deny')"><Ban :size="12" />{{ t("aiPanel.tool.deny") }}</button>
      </div>
    </template>

    <template v-else-if="tool.status === 'denied'">
      <p class="ai-tool-denied">
        <Ban :size="12" />
        <span>{{ denyText }}</span>
      </p>
    </template>

    <template v-else-if="tool.status === 'error'">
      <p class="ai-tool-error">{{ tool.error || t("aiPanel.tool.errorDefault") }}</p>
    </template>

    <template v-else-if="tool.result">
      <div class="ai-tool-meta">
        <span>{{ exitLabel }}</span>
        <span v-if="tool.result.truncated">{{ t("aiPanel.tool.truncated") }}</span>
        <span v-if="tool.result.durationMs">{{ t("aiPanel.tool.duration", { ms: tool.result.durationMs }) }}</span>
      </div>
      <pre v-if="output" class="ai-tool-output">{{ outputClip }}</pre>
      <p v-else class="ai-tool-empty">{{ t("aiPanel.tool.noOutput") }}</p>
      <button v-if="outputLines > 12" class="ai-tool-more" @click="expanded = !expanded">
        <ChevronUp v-if="expanded" :size="11" />
        <ChevronDown v-else :size="11" />
        {{ expanded ? t("aiPanel.tool.collapse") : t("aiPanel.tool.expand", { lines: outputLines }) }}
      </button>
    </template>

    <p v-else-if="tool.status === 'running'" class="ai-tool-running" role="status">
      <RefreshCw :size="11" class="spinning" />
      <span>{{ t("aiPanel.tool.running") }}</span>
    </p>
  </div>
</template>

<style scoped>
.ai-tool-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border: 1px solid var(--border);
  border-left-width: 3px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--foreground) 3%, var(--background));
  padding: 7px 8px;
}
.ai-tool-card.is-awaiting-approval { border-left-color: #d9a13b; }
.ai-tool-card.is-ok { border-left-color: #3f9d63; }
.ai-tool-card.is-denied,
.ai-tool-card.is-error { border-left-color: var(--destructive, #e5484d); }
.ai-tool-card.is-running {
  border-color: color-mix(in srgb, var(--primary) 36%, var(--border));
  border-left-color: var(--primary);
  background: color-mix(in srgb, var(--primary) 5%, var(--background));
}
.ai-tool-head { display: flex; align-items: center; gap: 6px; }
.ai-tool-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0 6px;
  color: var(--muted-foreground);
  font-size: 9px;
  text-transform: uppercase;
}
.ai-tool-badge.risk-destructive { border-color: color-mix(in srgb, #e5484d 55%, var(--border)); color: #e5484d; }
.ai-tool-badge.risk-unknown { border-color: color-mix(in srgb, #d9a13b 55%, var(--border)); color: #c98a1e; }
.ai-tool-state {
  display: inline-flex;
  flex: 1;
  align-items: center;
  gap: 4px;
  justify-content: flex-end;
  color: var(--muted-foreground);
  font-size: 10px;
}
.ai-tool-copy {
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-foreground);
  padding: 2px;
  line-height: 0;
}
.ai-tool-copy:hover { background: color-mix(in srgb, var(--foreground) 8%, transparent); color: var(--foreground); }
.ai-tool-command {
  margin: 0;
  overflow: auto;
  border-radius: 5px;
  background: color-mix(in srgb, var(--foreground) 6%, transparent);
  padding: 6px 7px;
  font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}
.ai-tool-edit { resize: vertical; border: 1px solid var(--border); color: var(--foreground); }
.ai-tool-cwd { margin: 0; color: var(--muted-foreground); font-size: 10px; }
.ai-tool-reason { margin: 0; color: #c98a1e; font-size: 11px; }
.ai-tool-remember { display: flex; align-items: center; gap: 5px; color: var(--muted-foreground); font-size: 10px; }
.ai-tool-actions { display: flex; gap: 6px; }
.ai-tool-approve,
.ai-tool-deny {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: transparent;
  padding: 4px 9px;
  font-size: 11px;
}
.ai-tool-approve { border-color: color-mix(in srgb, #3f9d63 60%, var(--border)); color: #3f9d63; }
.ai-tool-approve:hover { background: color-mix(in srgb, #3f9d63 14%, transparent); }
.ai-tool-deny { color: var(--muted-foreground); }
.ai-tool-deny:hover { background: color-mix(in srgb, var(--foreground) 8%, transparent); color: var(--foreground); }
.ai-tool-denied,
.ai-tool-error,
.ai-tool-running {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin: 0;
  font-size: 11px;
}
.ai-tool-denied { color: var(--muted-foreground); }
.ai-tool-error { color: var(--destructive, #e5484d); }
.ai-tool-running { align-items: center; color: var(--primary); font-size: 10.5px; }
.ai-tool-meta { display: flex; flex-wrap: wrap; gap: 8px; color: var(--muted-foreground); font-size: 10px; }
.ai-tool-output {
  max-height: 260px;
  margin: 0;
  overflow: auto;
  border-radius: 5px;
  background: color-mix(in srgb, var(--foreground) 5%, transparent);
  padding: 6px 7px;
  font-family: var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10.5px;
  line-height: 1.4;
  white-space: pre-wrap;
  word-break: break-word;
}
.ai-tool-empty { margin: 0; color: var(--muted-foreground); font-size: 10px; }
.ai-tool-more {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  align-self: flex-start;
  border: 0;
  background: transparent;
  color: var(--muted-foreground);
  padding: 0;
  font-size: 10px;
}
.ai-tool-more:hover { color: var(--foreground); }
.spinning { animation: ai-tool-spin 0.9s linear infinite; }
@keyframes ai-tool-spin { to { transform: rotate(360deg); } }
</style>
