<script setup lang="ts">
// 列表搜索框：只负责输入/清除的呈现，过滤逻辑留在 ContainerListPane
// （状态筛选 + 搜索在同一 computed 里叠加）。Esc 清空，非空时显示清除按钮。
import { Search, X } from "@lucide/vue";

defineProps<{
  modelValue: string;
  placeholder: string;
  clearLabel: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

function onInput(event: Event): void {
  emit("update:modelValue", (event.target as HTMLInputElement).value);
}

function clear(): void {
  emit("update:modelValue", "");
}
</script>

<template>
  <label class="docker-search">
    <Search class="docker-search-icon" aria-hidden="true" />
    <input
      :value="modelValue"
      type="text"
      class="docker-search-input"
      :placeholder="placeholder"
      :aria-label="placeholder"
      autocomplete="off"
      spellcheck="false"
      @input="onInput"
      @keydown.esc.stop.prevent="clear"
    />
    <button
      v-if="modelValue"
      type="button"
      class="docker-search-clear"
      :title="clearLabel"
      :aria-label="clearLabel"
      @click="clear"
    >
      <X />
    </button>
  </label>
</template>

<style scoped>
.docker-search {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  align-items: center;
  gap: 7px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0 7px 0 9px;
  background: color-mix(in srgb, var(--foreground) 2%, var(--background));
  color: var(--muted-foreground);
  transition: border-color 120ms ease, background 120ms ease;
}

.docker-search:focus-within {
  border-color: color-mix(in srgb, var(--primary) 55%, var(--border));
  background: var(--background);
}

.docker-search-icon {
  width: 13px;
  height: 13px;
  flex: 0 0 13px;
}

.docker-search-input {
  min-width: 0;
  flex: 1 1 auto;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--foreground);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.docker-search-input::placeholder {
  color: var(--muted-foreground);
}

.docker-search-clear {
  display: inline-flex;
  width: 18px;
  height: 18px;
  flex: 0 0 18px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  padding: 0;
  background: transparent;
  color: var(--muted-foreground);
  cursor: pointer;
}

.docker-search-clear:hover {
  background: var(--accent);
  color: var(--foreground);
}

.docker-search-clear svg {
  width: 11px;
  height: 11px;
}
</style>
