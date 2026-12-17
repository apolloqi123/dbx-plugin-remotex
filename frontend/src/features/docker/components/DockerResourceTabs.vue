<script setup lang="ts">
// Docker 资源类型页签：容器 / 镜像 / 卷 / 网络（仅图标 + 名称）。
import { computed, markRaw, nextTick } from "vue";
import type { ComponentPublicInstance } from "vue";
import { Box, Boxes, Database, Network } from "@lucide/vue";
import type { DockerListView } from "../lib/dockerPanelModel";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  active: DockerListView;
}>();

const emit = defineEmits<{
  (e: "select", view: DockerListView): void;
}>();

const tabs = computed(() => [
  { id: "containers" as const, label: props.t("docker.tabContainers"), icon: markRaw(Box) },
  { id: "images" as const, label: props.t("docker.tabImages"), icon: markRaw(Boxes) },
  { id: "volumes" as const, label: props.t("docker.tabVolumes"), icon: markRaw(Database) },
  { id: "networks" as const, label: props.t("docker.tabNetworks"), icon: markRaw(Network) },
]);

const tabButtons: Array<HTMLButtonElement | undefined> = [];

function setTabButton(el: Element | ComponentPublicInstance | null, index: number): void {
  if (el && "$el" in el) tabButtons[index] = el.$el as HTMLButtonElement;
  else if (el) tabButtons[index] = el as HTMLButtonElement;
}

function onTabKeydown(event: KeyboardEvent, index: number): void {
  const count = tabs.value.length;
  let next = index;
  if (event.key === "ArrowRight") next = (index + 1) % count;
  else if (event.key === "ArrowLeft") next = (index - 1 + count) % count;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = count - 1;
  else return;
  event.preventDefault();
  emit("select", tabs.value[next].id);
  void nextTick(() => tabButtons[next]?.focus());
}
</script>

<template>
  <nav class="docker-list-tabs" role="tablist" :aria-label="props.t('docker.viewsLabel')">
    <button
      v-for="(tab, index) in tabs"
      :id="`docker-tab-${tab.id}`"
      :key="tab.id"
      :ref="(el) => setTabButton(el, index)"
      type="button"
      role="tab"
      class="docker-list-tab"
      :data-view="tab.id"
      :aria-selected="props.active === tab.id"
      aria-controls="docker-view-panel"
      :tabindex="props.active === tab.id ? 0 : -1"
      @click="emit('select', tab.id)"
      @keydown="onTabKeydown($event, index)"
    >
      <component :is="tab.icon" class="docker-list-tab-icon" aria-hidden="true" />
      <span class="docker-list-tab-label">{{ tab.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.docker-list-tabs {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 3px;
  padding: 1px 6px 3px;
  overflow-x: auto;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  scrollbar-width: none;
}

.docker-list-tabs::-webkit-scrollbar {
  display: none;
}

.docker-list-tab {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border: none;
  border-radius: 7px;
  background: none;
  color: var(--muted-foreground);
  font: inherit;
  font-size: 11px;
  line-height: 15px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.docker-list-tab:hover {
  background: color-mix(in srgb, var(--foreground) 6%, transparent);
  color: var(--foreground);
}

.docker-list-tab[aria-selected="true"] {
  background: color-mix(in srgb, var(--primary) 22%, transparent);
  color: var(--foreground);
  font-weight: 600;
}

.docker-list-tab-icon {
  width: 13px;
  height: 13px;
  opacity: 0.85;
}

.docker-list-tab[aria-selected="true"] .docker-list-tab-icon {
  opacity: 1;
}
</style>
