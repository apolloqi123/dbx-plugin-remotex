<script setup lang="ts">
// 输入框底部的执行权限选择器（只读 / 受限 / 完全访问）。
import { computed, ref } from "vue";
import { Check, ChevronDown, Lock, ShieldAlert, ShieldCheck } from "@lucide/vue";
import { Popover, PopoverAnchor, PopoverContent } from "../../../shared/ui/popover/index";
import { AI_PERMISSION_MODES, type AiPermissionMode } from "../lib/types";
import "./aiMenus.css";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  mode: AiPermissionMode;
  /** 连接本身只读：后端强制按只读档执行，选择器锁定。 */
  readOnly?: boolean;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: "change", mode: AiPermissionMode): void;
}>();

const open = ref(false);

const effectiveMode = computed<AiPermissionMode>(() =>
  props.readOnly ? "readonly" : props.mode,
);

const triggerIcon = computed(() => {
  if (effectiveMode.value === "full") return ShieldAlert;
  if (effectiveMode.value === "readonly") return Lock;
  return ShieldCheck;
});

const triggerClass = computed(() => `is-${effectiveMode.value}`);

function choose(mode: AiPermissionMode) {
  emit("change", mode);
  open.value = false;
}
</script>

<template>
  <Popover :open="open" @update:open="(value: boolean) => (open = value)">
    <PopoverAnchor as-child>
      <button
        class="ai-chip ai-mode-trigger ai-chip-compact"
        data-guide="mode"
        :class="triggerClass"
        :title="`${t(`aiPanel.mode.${effectiveMode}`)} · ${readOnly ? t('aiPanel.modeHint.readonly') : t('aiPanel.modeHint.' + effectiveMode)}`"
        :aria-label="`${t('aiPanel.modeLabel')}: ${t(`aiPanel.mode.${effectiveMode}`)}`"
        :aria-expanded="open"
        :disabled="readOnly || disabled"
        @pointerdown.stop
        @click.stop="open = !open"
      >
        <component :is="triggerIcon" :size="12" />
        <span class="ai-chip-label">{{ t(`aiPanel.mode.${effectiveMode}`) }}</span>
        <ChevronDown v-if="!readOnly" :size="11" class="ai-chip-chevron" />
      </button>
    </PopoverAnchor>
    <PopoverContent class="ai-mode-menu" side="top" align="end" :side-offset="6">
      <p class="ai-agent-group-head">{{ t("aiPanel.modeLabel") }}</p>
      <button
        v-for="option in AI_PERMISSION_MODES"
        :key="option"
        class="ai-agent-row"
        :class="{ 'is-selected': option === effectiveMode }"
        @click="choose(option)"
      >
        <span class="ai-mode-row-main">
          <span class="ai-agent-row-label">{{ t(`aiPanel.mode.${option}`) }}</span>
          <span class="ai-agent-row-meta">{{ t(`aiPanel.modeHint.${option}`) }}</span>
        </span>
        <Check v-if="option === effectiveMode" :size="12" class="ai-agent-check" />
      </button>
    </PopoverContent>
  </Popover>
</template>
