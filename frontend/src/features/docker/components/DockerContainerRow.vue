<script setup lang="ts">
// 单个容器行：行点击选中 + 右侧悬浮操作菜单。菜单 controller 由列表首页持有。
import { dockerStateClass, type DockerContainer } from "../lib/dockerPanelModel";
import type { DockerActionName } from "../lib/dockerActions";
import type { RowMenuController } from "../lib/dockerRowMenu";
import DockerRowMenu from "./DockerRowMenu.vue";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  container: DockerContainer;
  selected: boolean;
  menu: RowMenuController;
  fillRequested: boolean;
  busy: boolean;
  running: boolean;
  canOpenTerminal: boolean;
}>();

const emit = defineEmits<{
  select: [container: DockerContainer];
  action: [action: DockerActionName];
  logs: [];
  files: [];
  terminal: [];
}>();
</script>

<template>
  <li class="container-row-item">
    <button
      type="button"
      role="option"
      class="container-row"
      :class="{ 'is-selected': props.selected }"
      :aria-selected="props.selected"
      :data-container-id="props.container.id"
      @click="emit('select', props.container)"
    >
      <span class="container-row-line">
        <strong class="mono container-row-name" :title="props.container.id">
          {{ props.container.name || props.container.id.slice(0, 12) }}
        </strong>
        <span class="docker-badge" :class="dockerStateClass(props.container.state)">{{ props.container.state }}</span>
      </span>
      <span class="mono container-row-meta" :title="props.container.image">{{ props.container.image }}</span>
      <span v-if="props.container.ports" class="mono container-row-meta" :title="props.container.ports">
        {{ props.container.ports }}
      </span>
      <small v-if="props.container.status" class="container-row-status" :title="props.container.status">
        {{ props.container.status }}
      </small>
    </button>
    <DockerRowMenu
      :t="props.t"
      :container="props.container"
      :menu="props.menu"
      :fill-requested="props.fillRequested"
      :busy="props.busy"
      :running="props.running"
      :can-open-terminal="props.canOpenTerminal"
      @action="(action) => emit('action', action)"
      @logs="emit('logs')"
      @files="emit('files')"
      @terminal="emit('terminal')"
    />
  </li>
</template>

<style scoped>
.container-row-item {
  display: flex;
  align-items: flex-start;
  gap: 2px;
  border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.15));
}

.container-row-item:hover {
  background: color-mix(in srgb, var(--foreground) 5%, transparent);
}

.container-row {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  border: none;
  background: none;
  color: inherit;
  text-align: left;
  padding: 4px 6px;
  cursor: pointer;
  font: inherit;
}

.container-row.is-selected {
  background: color-mix(in srgb, var(--primary) 14%, transparent);
}

.container-row-line {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.container-row-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--foreground);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: -0.005em;
}

.container-row-meta,
.container-row-status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted-foreground);
  font-size: var(--text-2xs);
}

.container-row-status {
  color: color-mix(in srgb, var(--muted-foreground) 80%, transparent);
}

.docker-badge {
  display: inline-block;
  flex: 0 0 auto;
  border-radius: var(--radius-pill);
  padding: 0 6px;
  background: color-mix(in srgb, var(--muted-foreground) 16%, transparent);
  color: color-mix(in srgb, var(--foreground) 82%, transparent);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 15px;
}

.docker-state-running {
  background: var(--tone-emerald-soft);
  color: var(--tone-emerald);
}

.docker-state-paused,
.docker-state-restarting {
  background: var(--tone-amber-soft);
  color: var(--tone-amber);
}

.docker-state-dead {
  background: var(--tone-rose-soft);
  color: var(--tone-rose);
}
</style>
