<script setup lang="ts">
// 输入框底部的模型选择器（对齐 DBX 模型列表）：搜索、按提供商分组可折叠、
// 已配置 + 发现模型合并去重、每个分组支持手动输入模型 ID、刷新模型列表。
import { computed, nextTick, ref, type ComponentPublicInstance } from "vue";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Pencil,
  RefreshCw,
  Search,
} from "@lucide/vue";
import { Popover, PopoverAnchor, PopoverContent } from "../../../shared/ui/popover/index";
import type { AiProviderRow } from "../../agent/lib/aiBridge";
import { modelKeyOf } from "../lib/panelStore";
import type { AiModelChoice } from "../lib/types";
import "./aiMenus.css";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  models: AiModelChoice[];
  providers: AiProviderRow[];
  selectedModelKey: string;
  loading: boolean;
  error: string | null;
}>();

const emit = defineEmits<{
  (e: "select", key: string): void;
  (e: "manual", payload: { configId: string; model: string }): void;
  (e: "refresh"): void;
}>();

const open = ref(false);
const query = ref("");
const collapsed = ref<Record<string, boolean>>({});
const editingGroupId = ref<string | null>(null);
const manualValue = ref("");
const manualInput = ref<HTMLInputElement | null>(null);

function setManualInput(el: Element | ComponentPublicInstance | null) {
  manualInput.value = el instanceof HTMLInputElement ? el : null;
}

interface ModelGroup {
  configId: string;
  name: string;
  models: AiModelChoice[];
}

const selected = computed(
  () =>
    props.models.find((row) => modelKeyOf(row.configId, row.model) === props.selectedModelKey) ??
    null,
);

const triggerLabel = computed(() => {
  const model = selected.value;
  if (model) return model.model;
  if (props.selectedModelKey) {
    const separator = props.selectedModelKey.indexOf("::");
    if (separator > 0) return props.selectedModelKey.slice(separator + 2);
  }
  if (props.loading) return props.t("aiPanel.modelLoading");
  return props.t("aiPanel.modelEmpty");
});

/** 完整标题（提供方 / 模型），窄面板只显示模型名时由 title 补全。 */
const triggerTitle = computed(() => {
  const model = selected.value;
  const provider = model?.name?.trim() ?? "";
  if (provider && model && !triggerLabel.value.startsWith(provider)) {
    return `${provider} / ${triggerLabel.value}`;
  }
  return triggerLabel.value;
});

const groups = computed<ModelGroup[]>(() => {
  const map = new Map<string, ModelGroup>();
  for (const provider of props.providers) {
    if (!map.has(provider.configId)) {
      map.set(provider.configId, {
        configId: provider.configId,
        name: provider.name || provider.configId,
        models: [],
      });
    }
  }
  for (const row of props.models) {
    let group = map.get(row.configId);
    if (!group) {
      group = { configId: row.configId, name: row.name || row.configId, models: [] };
      map.set(row.configId, group);
    } else if (row.name) {
      group.name = row.name;
    }
    group.models.push(row);
  }
  return [...map.values()];
});

const filteredGroups = computed(() => {
  const q = query.value.trim().toLowerCase();
  return groups.value
    .map((group) => {
      const providerMatches =
        !q || group.name.toLowerCase().includes(q) || group.configId.toLowerCase().includes(q);
      const models =
        !q || providerMatches
          ? group.models
          : group.models.filter(
              (row) =>
                row.model.toLowerCase().includes(q) ||
                (row.name || "").toLowerCase().includes(q),
            );
      return { ...group, models, total: group.models.length };
    })
    .filter((group) => {
      if (editingGroupId.value === group.configId) return true;
      if (!q) return true;
      return group.models.length > 0;
    });
});

function isCollapsed(configId: string): boolean {
  return !query.value.trim() && collapsed.value[configId] === true;
}

function toggleGroup(configId: string) {
  collapsed.value = { ...collapsed.value, [configId]: !collapsed.value[configId] };
}

function onOpenChange(value: boolean) {
  open.value = value;
  if (!value) {
    query.value = "";
    editingGroupId.value = null;
    manualValue.value = "";
  }
}

function choose(key: string) {
  emit("select", key);
  onOpenChange(false);
}

function beginManual(configId: string) {
  editingGroupId.value = configId;
  manualValue.value =
    selected.value && selected.value.configId === configId ? selected.value.model : "";
  void nextTick(() => manualInput.value?.focus());
}

function cancelManual() {
  editingGroupId.value = null;
  manualValue.value = "";
}

function submitManual(configId: string) {
  const model = manualValue.value.trim();
  if (!model) return;
  emit("manual", { configId, model });
  onOpenChange(false);
}

function isSelected(row: AiModelChoice): boolean {
  return props.selectedModelKey === modelKeyOf(row.configId, row.model);
}
</script>

<template>
  <Popover :open="open" @update:open="onOpenChange">
    <PopoverAnchor as-child>
      <button
        class="ai-chip ai-model-trigger"
        :title="`${t('aiAgent.model.menuTitle')} · ${triggerTitle}`"
        :aria-label="`${t('aiAgent.model.menuTitle')}: ${triggerTitle}`"
        :aria-expanded="open"
        :disabled="!models.length && !providers.length && !loading && !selectedModelKey"
        @pointerdown.stop
        @click.stop="open = !open"
      >
        <Cpu :size="12" />
        <span class="ai-chip-label">{{ triggerLabel }}</span>
        <ChevronDown :size="11" class="ai-chip-chevron" />
      </button>
    </PopoverAnchor>
    <PopoverContent class="ai-model-menu" side="top" align="start" :side-offset="6">
      <div class="ai-model-search">
        <Search :size="13" class="ai-model-search-icon" />
        <input
          v-model="query"
          type="text"
          spellcheck="false"
          :placeholder="t('aiAgent.model.searchPlaceholder')"
          :aria-label="t('aiAgent.model.searchPlaceholder')"
        />
        <button
          class="ai-model-refresh"
          :title="t('aiAgent.model.refresh')"
          :aria-label="t('aiAgent.model.refresh')"
          :disabled="loading"
          @click="emit('refresh')"
        >
          <RefreshCw :size="12" :class="{ 'ai-menu-spinning': loading }" />
        </button>
      </div>

      <p v-if="error && filteredGroups.length" class="ai-agent-error" role="alert">
        {{ t(`aiPanel.errors.${error}`) }}
      </p>
      <div v-if="filteredGroups.length" class="ai-model-groups">
        <section v-for="group in filteredGroups" :key="group.configId" class="ai-model-group">
          <button
            class="ai-model-group-head"
            :aria-expanded="!isCollapsed(group.configId)"
            @click="toggleGroup(group.configId)"
          >
            <component :is="isCollapsed(group.configId) ? ChevronRight : ChevronDown" :size="12" />
            <Cpu :size="13" />
            <span class="ai-model-group-name">{{ group.name }}</span>
            <span class="ai-model-group-count">{{ group.total }}</span>
          </button>
          <div v-if="!isCollapsed(group.configId)" class="ai-model-list">
            <p v-if="!group.models.length" class="ai-model-group-empty">
              {{ t("aiPanel.modelEmpty") }}
            </p>
            <button
              v-for="row in group.models"
              :key="modelKeyOf(row.configId, row.model)"
              class="ai-model-row"
              :class="{ 'is-selected': isSelected(row) }"
              :title="row.model"
              @click="choose(modelKeyOf(row.configId, row.model))"
            >
              <span class="ai-model-row-label">{{ row.model }}</span>
              <span v-if="row.manual" class="ai-model-tag">{{ t("aiAgent.model.manualBadge") }}</span>
              <span v-else-if="row.isDefault" class="ai-model-tag">{{ t("aiAgent.model.defaultBadge") }}</span>
              <Check v-if="isSelected(row)" :size="13" class="ai-model-check" />
            </button>

            <form
              v-if="editingGroupId === group.configId"
              class="ai-model-manual"
              @submit.prevent="submitManual(group.configId)"
            >
              <input
                :ref="setManualInput"
                v-model="manualValue"
                type="text"
                spellcheck="false"
                :placeholder="t('aiAgent.model.manualPlaceholder')"
                :aria-label="t('aiAgent.model.manualPlaceholder')"
                @keydown.esc.stop.prevent="cancelManual"
                @click.stop
              />
              <button
                class="ai-model-manual-use"
                type="submit"
                :disabled="!manualValue.trim()"
              >
                {{ t("aiAgent.model.use") }}
              </button>
            </form>
            <button
              v-else
              class="ai-model-manual-trigger"
              @click="beginManual(group.configId)"
            >
              <Pencil :size="12" />
              <span>{{ t("aiAgent.model.manual") }}</span>
            </button>
          </div>
        </section>
      </div>
      <p v-else-if="error" class="ai-agent-error" role="alert">
        {{ t(`aiPanel.errors.${error}`) }}
      </p>
      <p v-else-if="loading" class="ai-agent-empty">{{ t("aiPanel.modelLoading") }}</p>
      <p v-else-if="query.trim()" class="ai-agent-empty">{{ t("aiAgent.model.noResults") }}</p>
      <p v-else class="ai-agent-empty">{{ t("aiPanel.modelEmpty") }}</p>
    </PopoverContent>
  </Popover>
</template>
