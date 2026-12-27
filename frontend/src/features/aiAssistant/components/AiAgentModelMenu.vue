<script setup lang="ts">
// 本机 ACP Agent 的模型选择器：模型列表来自该 Agent 的 ACP `configOptions`
// （`ai/acp/models`），按提供方分组、可搜索折叠，选择结果会随 prompt 下发。
import { computed, ref } from "vue";
import { Check, ChevronDown, ChevronRight, Cpu, RefreshCw, Search } from "@lucide/vue";
import { Popover, PopoverAnchor, PopoverContent } from "../../../shared/ui/popover/index";
import type { AiAgentModel } from "../lib/types";
import "./aiMenus.css";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  models: AiAgentModel[];
  selectedModelId: string;
  loading: boolean;
  error: string | null;
}>();

const emit = defineEmits<{
  (e: "select", id: string): void;
  (e: "refresh"): void;
}>();

const open = ref(false);
const query = ref("");
const collapsed = ref<Record<string, boolean>>({});

interface AgentModelGroup {
  key: string;
  name: string;
  models: Array<{ id: string; label: string; fullName: string }>;
}

function providerOf(model: AiAgentModel): { key: string; name: string } {
  const separator = model.name.indexOf(" / ");
  if (separator > 0) {
    return {
      key: model.id.includes("/") ? model.id.slice(0, model.id.indexOf("/")) : model.name.slice(0, separator),
      name: model.name.slice(0, separator),
    };
  }
  const slash = model.id.indexOf("/");
  if (slash > 0) {
    const key = model.id.slice(0, slash);
    return { key, name: key };
  }
  return { key: "models", name: props.t("aiAgent.group.local") };
}

function labelOf(model: AiAgentModel, provider: string): string {
  const prefix = `${provider} / `;
  return model.name.startsWith(prefix) ? model.name.slice(prefix.length) : model.name;
}

const groups = computed<AgentModelGroup[]>(() => {
  const map = new Map<string, AgentModelGroup>();
  for (const model of props.models) {
    const provider = providerOf(model);
    let group = map.get(provider.key);
    if (!group) {
      group = { key: provider.key, name: provider.name, models: [] };
      map.set(provider.key, group);
    }
    group.models.push({
      id: model.id,
      label: labelOf(model, provider.name),
      fullName: model.name || model.id,
    });
  }
  return [...map.values()];
});

const filteredGroups = computed(() => {
  const q = query.value.trim().toLowerCase();
  return groups.value
    .map((group) => {
      const providerMatches =
        !q || group.name.toLowerCase().includes(q) || group.key.toLowerCase().includes(q);
      const models = !q
        ? group.models
        : group.models.filter(
            (row) =>
              providerMatches ||
              row.id.toLowerCase().includes(q) ||
              row.label.toLowerCase().includes(q) ||
              row.fullName.toLowerCase().includes(q),
          );
      return { ...group, models, total: group.models.length };
    })
    .filter((group) => !q || group.models.length > 0);
});

const selected = computed(
  () => props.models.find((row) => row.id === props.selectedModelId) ?? null,
);

/** 触发按钮只显示模型名（提供方前缀与相邻的 Agent 触发器重复），完整名称放 title。 */
const triggerLabel = computed(() => {
  const model = selected.value;
  if (model) return labelOf(model, providerOf(model).name);
  const id = props.selectedModelId;
  if (id) {
    const separator = id.indexOf(" / ");
    return separator > 0 ? id.slice(separator + 3) : id;
  }
  if (props.loading) return props.t("aiPanel.modelLoading");
  return props.t("aiPanel.modelEmpty");
});

const triggerTitle = computed(() => {
  const model = selected.value;
  return model ? model.name || model.id : triggerLabel.value;
});

function isCollapsed(key: string): boolean {
  return !query.value.trim() && collapsed.value[key] === true;
}

function toggleGroup(key: string) {
  collapsed.value = { ...collapsed.value, [key]: !collapsed.value[key] };
}

function onOpenChange(value: boolean) {
  open.value = value;
  if (!value) query.value = "";
}

function choose(id: string) {
  emit("select", id);
  onOpenChange(false);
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
        <section v-for="group in filteredGroups" :key="group.key" class="ai-model-group">
          <button
            class="ai-model-group-head"
            :aria-expanded="!isCollapsed(group.key)"
            @click="toggleGroup(group.key)"
          >
            <component :is="isCollapsed(group.key) ? ChevronRight : ChevronDown" :size="12" />
            <Cpu :size="13" />
            <span class="ai-model-group-name">{{ group.name }}</span>
            <span class="ai-model-group-count">{{ group.total }}</span>
          </button>
          <div v-if="!isCollapsed(group.key)" class="ai-model-list">
            <button
              v-for="row in group.models"
              :key="row.id"
              class="ai-model-row"
              :class="{ 'is-selected': selectedModelId === row.id }"
              :title="`${row.fullName} (${row.id})`"
              @click="choose(row.id)"
            >
              <span class="ai-model-row-label">{{ row.label }}</span>
              <Check v-if="selectedModelId === row.id" :size="13" class="ai-model-check" />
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
