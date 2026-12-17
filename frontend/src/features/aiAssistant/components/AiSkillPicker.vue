<script setup lang="ts">
// 本地 skill 多选面板：读取 `~/.agents/skills` 等目录的 SKILL.md，勾选后把
// 正文作为上下文注入提示词（相同 name 的重复 skill 会给出警告）。
import { computed, ref } from "vue";
import { Check, RefreshCw, X } from "@lucide/vue";
import "./aiAgentConfig.css";
import type { AiSkillEntry } from "../lib/types";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  skills: AiSkillEntry[];
  loading: boolean;
  busy: boolean;
  error: string | null;
  duplicates: string[];
  load: (force?: boolean) => Promise<void>;
}>();

const emit = defineEmits<{
  (e: "confirm", paths: string[]): void;
  (e: "close"): void;
}>();

const query = ref("");
const selected = ref<Set<string>>(new Set());

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return props.skills;
  return props.skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(needle) ||
      skill.description.toLowerCase().includes(needle),
  );
});

const groups = computed(() => {
  const map = new Map<string, AiSkillEntry[]>();
  for (const skill of filtered.value) {
    const list = map.get(skill.source) ?? [];
    list.push(skill);
    map.set(skill.source, list);
  }
  return [...map.entries()].map(([source, items]) => ({ source, items }));
});

const selectedCount = computed(() => selected.value.size);

function sourceLabel(source: string): string {
  const key = `aiComposer.skills.source.${source}`;
  const text = props.t(key);
  return text === key ? source : text;
}

function toggle(path: string) {
  const next = new Set(selected.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  selected.value = next;
}

function selectAll() {
  selected.value = new Set(filtered.value.map((skill) => skill.path));
}

function clearAll() {
  selected.value = new Set();
}

function confirm() {
  if (!selected.value.size || props.busy) return;
  emit("confirm", [...selected.value]);
}

if (!props.skills.length && !props.loading) void props.load();
</script>

<template>
  <div class="ai-config-overlay" @click.self="emit('close')">
    <section class="ai-config-dialog ai-skill-dialog" role="dialog" aria-modal="true">
      <header class="ai-config-head">
        <div class="ai-config-head-text">
          <h2>{{ t("aiComposer.skills.title") }}</h2>
          <p>{{ t("aiComposer.skills.subtitle") }}</p>
        </div>
        <button class="ai-config-icon" :title="t('close')" :aria-label="t('close')" @click="emit('close')">
          <X :size="15" />
        </button>
      </header>

      <div class="ai-skill-body">
        <p v-if="duplicates.length" class="ai-skill-warning" role="alert">
          {{ t("aiComposer.skills.duplicate", { names: duplicates.join(", ") }) }}
        </p>
        <p v-if="error" class="ai-skill-error" role="alert">{{ error }}</p>

        <input
          v-model="query"
          class="ai-skill-search"
          :placeholder="t('aiComposer.skills.search')"
          :aria-label="t('aiComposer.skills.search')"
          spellcheck="false"
        />

        <p v-if="loading && !skills.length" class="ai-skill-state">{{ t("aiComposer.skills.loading") }}</p>
        <p v-else-if="!filtered.length" class="ai-skill-state">{{ t("aiComposer.skills.empty") }}</p>
        <div v-else class="ai-skill-list">
          <div v-for="group in groups" :key="group.source" class="ai-skill-group">
            <p class="ai-skill-group-name">{{ sourceLabel(group.source) }}</p>
            <button
              v-for="skill in group.items"
              :key="skill.path"
              class="ai-skill-row"
              :class="{ 'is-selected': selected.has(skill.path) }"
              :aria-pressed="selected.has(skill.path)"
              @click="toggle(skill.path)"
            >
              <span class="ai-skill-check" aria-hidden="true">
                <Check v-if="selected.has(skill.path)" :size="11" />
              </span>
              <span class="ai-skill-text">
                <span class="ai-skill-name">{{ skill.name }}</span>
                <span class="ai-skill-desc">{{ skill.description }}</span>
              </span>
            </button>
          </div>
        </div>
      </div>

      <footer class="ai-skill-footer">
        <button class="ai-skill-link" @click="selectAll">{{ t("aiComposer.skills.selectAll") }}</button>
        <button class="ai-skill-link" @click="clearAll">{{ t("aiComposer.skills.clear") }}</button>
        <button class="ai-skill-link is-refresh" :disabled="loading" @click="load(true)">
          <RefreshCw :size="11" />
          {{ t("aiComposer.skills.refresh") }}
        </button>
        <span class="ai-skill-count">
          {{ selectedCount ? t("aiComposer.skills.selected", { count: selectedCount }) : "" }}
        </span>
        <button class="ai-skill-add" :disabled="!selectedCount || busy" @click="confirm">
          {{ busy ? t("aiComposer.skills.adding") : t("aiComposer.skills.add", { count: selectedCount }) }}
        </button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.ai-skill-dialog {
  width: min(560px, 94vw);
  max-height: min(82vh, 700px);
}
.ai-skill-body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  padding: 0 20px 10px;
}
.ai-skill-warning {
  margin: 0;
  border: 1px solid color-mix(in srgb, #c98a1e 55%, var(--border));
  border-radius: 7px;
  background: color-mix(in srgb, #c98a1e 14%, transparent);
  color: color-mix(in srgb, #c98a1e 70%, var(--foreground));
  padding: 8px 10px;
  font-size: 11px;
}
.ai-skill-error {
  margin: 0;
  color: var(--destructive, #e5484d);
  font-size: 11px;
}
.ai-skill-search {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: color-mix(in srgb, var(--foreground) 3%, transparent);
  color: var(--foreground);
  padding: 7px 9px;
  font-size: 12px;
  outline: none;
}
.ai-skill-state {
  margin: 0;
  padding: 14px 2px;
  color: var(--muted-foreground);
  font-size: 11.5px;
}
.ai-skill-list {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.ai-skill-group-name {
  position: sticky;
  top: 0;
  z-index: 1;
  margin: 0;
  border-bottom: 1px solid var(--border);
  background: var(--background);
  color: var(--muted-foreground);
  padding: 6px 10px;
  font-size: 10px;
  text-transform: uppercase;
}
.ai-skill-row {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 8px;
  border: 0;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  background: transparent;
  color: var(--foreground);
  padding: 8px 10px;
  text-align: left;
}
.ai-skill-row:hover,
.ai-skill-row.is-selected {
  background: color-mix(in srgb, var(--primary) 9%, transparent);
}
.ai-skill-check {
  display: inline-flex;
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border: 1px solid color-mix(in srgb, var(--foreground) 28%, transparent);
  border-radius: 4px;
  color: var(--primary-foreground, #fff);
}
.ai-skill-row.is-selected .ai-skill-check {
  border-color: var(--primary);
  background: var(--primary);
}
.ai-skill-text {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}
.ai-skill-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
}
.ai-skill-desc {
  display: -webkit-box;
  overflow: hidden;
  color: var(--muted-foreground);
  font-size: 10.5px;
  line-height: 1.4;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.ai-skill-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  border-top: 1px solid var(--border);
  padding: 9px 20px 12px;
}
.ai-skill-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: var(--muted-foreground);
  padding: 0;
  font-size: 11px;
}
.ai-skill-link:hover:not(:disabled) {
  color: var(--foreground);
}
.ai-skill-link.is-refresh {
  margin-left: auto;
}
.ai-skill-count {
  color: var(--muted-foreground);
  font-size: 10.5px;
}
.ai-skill-add {
  flex: 0 0 auto;
  border: 0;
  border-radius: 6px;
  background: var(--primary);
  color: var(--primary-foreground, #fff);
  padding: 5px 10px;
  font-size: 11px;
}
.ai-skill-add:disabled {
  opacity: 0.45;
}
</style>
