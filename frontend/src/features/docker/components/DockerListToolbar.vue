<script setup lang="ts">
// 资源页签下的工具栏：整行搜索框、容器状态筛选与刷新/重试按钮。
import { ChevronDown, Loader2, RefreshCw } from "@lucide/vue";
import type { ContainerFilter } from "../lib/dockerPanelModel";
import DockerSearchField from "./DockerSearchField.vue";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  search: string;
  placeholder: string;
  clearLabel: string;
  showFilter: boolean;
  filter: ContainerFilter;
  paused: boolean;
  busy: boolean;
  /** 容器页签：搜索框嵌在 Docker 标题栏内，右对齐并限制最大宽度。 */
  inline?: boolean;
}>();

const emit = defineEmits<{
  "update:search": [value: string];
  "update:filter": [value: ContainerFilter];
  refresh: [];
  retry: [];
}>();

function onFilterChange(event: Event): void {
  emit("update:filter", (event.target as HTMLSelectElement).value as ContainerFilter);
}
</script>

<template>
  <div class="container-toolbar" :class="{ 'container-toolbar--inline': props.inline }">
    <DockerSearchField
      :model-value="props.search"
      :placeholder="props.placeholder"
      :clear-label="props.clearLabel"
      @update:model-value="emit('update:search', $event)"
    />
    <div v-if="props.showFilter" class="container-filter-wrap">
      <select
        :value="props.filter"
        class="container-filter-select"
        :aria-label="props.t('docker.filterLabel')"
        @change="onFilterChange"
      >
        <option value="recent">{{ props.t("docker.filterRecent") }}</option>
        <option value="running">{{ props.t("docker.filterRunning") }}</option>
        <option value="stopped">{{ props.t("docker.filterStopped") }}</option>
        <option value="all">{{ props.t("docker.filterAll") }}</option>
      </select>
      <ChevronDown class="container-filter-chevron" />
    </div>
    <button
      v-if="props.paused"
      type="button"
      class="docker-link-button"
      :title="props.t('docker.pollStopped')"
      :aria-label="props.t('docker.pollStopped')"
      @click="emit('retry')"
    >
      {{ props.t("docker.refresh") }}
    </button>
    <button
      v-else
      type="button"
      class="icon-button compact container-refresh"
      :title="props.t('docker.refresh')"
      :aria-label="props.t('docker.refresh')"
      @click="emit('refresh')"
    >
      <Loader2 v-if="props.busy" class="spinning" />
      <RefreshCw v-else />
    </button>
  </div>
</template>

<style scoped>
.container-toolbar {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  padding: 0 6px 2px;
}

.container-toolbar--inline {
  flex: 1 1 auto;
  justify-content: flex-end;
  min-width: 0;
  padding: 0;
}

.container-toolbar--inline :deep(.docker-search) {
  flex: 0 1 230px;
  min-width: 88px;
}

.container-filter-wrap {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
}

.container-filter-select {
  appearance: none;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0 22px 0 8px;
  background: var(--background);
  color: var(--foreground);
  font-size: 11px;
  cursor: pointer;
  outline: none;
}

.container-filter-select:focus {
  border-color: color-mix(in srgb, var(--primary) 55%, var(--border));
}

.container-filter-chevron {
  position: absolute;
  right: 6px;
  width: 11px;
  height: 11px;
  pointer-events: none;
  color: var(--muted-foreground);
}

.container-refresh {
  flex: 0 0 auto;
  width: 26px;
  height: 26px;
}

.docker-link-button {
  flex: 0 0 auto;
  background: none;
  border: none;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
  padding: 2px 4px;
}

.spinning {
  animation: docker-spin 1s linear infinite;
}

@keyframes docker-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
