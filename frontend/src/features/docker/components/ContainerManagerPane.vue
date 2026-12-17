<script setup lang="ts">
// 容器管理分屏外壳（Task 6 外壳 + Task 7 列表/详情编排）：终端列底部的独立
// 区域，默认显示「列表 + 日志」分栏。列表首轮非空数据落地后自动选中并打开
// 详情（activeTab = logs，只发生一次）；用户收起详情后列表恢复整宽，行点击/
// 行菜单以日志重开（行点击带 explicit 标记），轮询/刷新只更新已打开的快照。
// 分栏线可拖拽或方向键调整。本组件只持有选中容器、活动页签、首轮自动打开
// 标记与分栏宽度；列表（轮询/动作/引擎设置）与详情（页头/页签/日志、文件与
// 终端页）各自自治。分屏不再单占一行标题：关闭入口在列表页头，日志/文件/
// 终端页签与容器名称同排。
//
// props 契约：t / sessionId / connectionId / canWrite，以及可选的工作台终端
// 主题/字体与 docker/terminal/state 订阅（原样下传详情页，容器终端消费）。
// sessionId 缺省时列表回落本机 daemon（与容器面板既有语义一致）。
import { computed, onUnmounted, ref, watch } from "vue";
import type { ContainerTerminalStateEvent } from "../composables/useContainerTerminal";
import type { DockerContainer, DockerListView } from "../lib/dockerPanelModel";
import ContainerListPane from "./ContainerListPane.vue";
import ContainerDetailPane from "./ContainerDetailPane.vue";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  /** 工作台当前 SSH 会话；缺省表示本机 daemon 目标。 */
  sessionId?: string;
  connectionId?: string;
  /** 只读连接禁止上传/导入（下传给详情页签）。 */
  canWrite?: boolean;
  /** 工作台终端主题/字体（可选，容器终端缺省用内置回退）。 */
  theme?: Record<string, unknown>;
  fontFamily?: string;
  fontSize?: number;
  terminalStateEvents?: (handler: (event: ContainerTerminalStateEvent) => void) => () => void;
}>();

const emit = defineEmits<{ (e: "close"): void }>();

const DEFAULT_LIST_WIDTH = 30;
const MIN_LIST_WIDTH = 25;
const MAX_LIST_WIDTH = 70;

const selected = ref<DockerContainer>();
type DetailTab = "logs" | "files" | "terminal" | "monitor";
const activeTab = ref<DetailTab>("logs");
/** 首轮自动打开只发生一次：列表首轮非空数据落地后以 logs 打开详情。 */
const autoOpened = ref(false);
/** 当前资源页签：镜像/卷/网络是只读列表，不占详情分栏。 */
const listView = ref<DockerListView>("containers");

/** 详情打开且处于容器页签时才占分栏宽度；否则列表恢复整宽。 */
const detailOpen = computed(() => selected.value !== undefined && listView.value === "containers");

/** 列表占 body 的百分比；拖拽/方向键都会经过同一夹取。 */
const listWidth = ref(DEFAULT_LIST_WIDTH);
const bodyRef = ref<HTMLElement>();

function clampWidth(value: number): number {
  return Math.min(MAX_LIST_WIDTH, Math.max(MIN_LIST_WIDTH, value));
}

function setListWidth(value: number): void {
  listWidth.value = clampWidth(Math.round(value * 10) / 10);
}

/**
 * 列表选中：`explicit` 为行点击/行菜单（true），自动选中与轮询不带该标记。
 * - `null`（列表清空）：收起详情。
 * - 显式：总是打开/切换目标；详情原本收起时用 logs 打开，已打开时保留当前页签。
 * - 非显式：只更新已打开的快照；首轮非空且详情未打开时自动以 logs 打开一次；
 *   详情收起后轮询/刷新绝不重开。
 */
function select(container: DockerContainer | null, explicit = false): void {
  if (!container) {
    selected.value = undefined;
    return;
  }
  if (explicit) {
    const wasOpen = detailOpen.value;
    selected.value = container;
    if (!wasOpen) activeTab.value = "logs";
    autoOpened.value = true;
    return;
  }
  if (detailOpen.value) {
    selected.value = container;
    return;
  }
  if (!autoOpened.value) {
    autoOpened.value = true;
    selected.value = container;
    activeTab.value = "logs";
  }
}

/** 行菜单 Logs/Files：打开（或切换）详情并定位页签；同样消费首轮自动打开。 */
function openDetail(container: DockerContainer, tab: "logs" | "files"): void {
  selected.value = container;
  activeTab.value = tab;
  autoOpened.value = true;
}

/** 详情页头 X：只收起详情，不关闭整个分屏（整个分屏的 X 在列表页头）。 */
function closeDetail(): void {
  selected.value = undefined;
}

// —— 分隔条拖拽：window 级监听，pointerup/cancel/卸载时摘除 ——————————————
let dragStartX = 0;
let dragStartWidth = DEFAULT_LIST_WIDTH;
let dragging = false;

function onPointerMove(event: PointerEvent): void {
  const rect = bodyRef.value?.getBoundingClientRect();
  if (!dragging || !rect || !rect.width) return;
  setListWidth(dragStartWidth + ((event.clientX - dragStartX) / rect.width) * 100);
}

function stopDrag(): void {
  if (!dragging) return;
  dragging = false;
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", stopDrag);
  window.removeEventListener("pointercancel", stopDrag);
}

function startDrag(event: PointerEvent): void {
  if (event.button > 0) return;
  event.preventDefault();
  dragging = true;
  dragStartX = event.clientX;
  dragStartWidth = listWidth.value;
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", stopDrag);
  window.addEventListener("pointercancel", stopDrag);
}

/** 方向键 ±4%，Shift ×3；两端由 setListWidth 夹到 25–70。 */
function onDividerKeydown(event: KeyboardEvent): void {
  const step = event.shiftKey ? 12 : 4;
  if (event.key === "ArrowLeft") setListWidth(listWidth.value - step);
  else if (event.key === "ArrowRight") setListWidth(listWidth.value + step);
  else return;
  event.preventDefault();
}

onUnmounted(stopDrag);

// 连接切换：旧选中项不属于新目标，收起详情并复位「首轮自动打开」；列表按新
// 目标重新轮询，新列表首轮落地后再次自动打开。
watch([() => props.sessionId, () => props.connectionId], () => {
  selected.value = undefined;
  activeTab.value = "logs";
  autoOpened.value = false;
  listView.value = "containers";
});
</script>

<template>
  <section class="container-manager-pane" :aria-label="t('docker.toolbarTitle')">
    <div ref="bodyRef" class="container-manager-body">
      <div class="container-manager-list" :style="{ flexBasis: detailOpen ? `${listWidth}%` : '100%' }">
        <ContainerListPane
          :t="t"
          :session-id="sessionId"
          :connection-id="connectionId"
          @select="select"
          @view="listView = $event"
          @logs="openDetail($event, 'logs')"
          @files="openDetail($event, 'files')"
          @close="emit('close')"
        />
      </div>
      <template v-if="selected">
        <div
          v-show="listView === 'containers'"
          class="container-manager-divider"
          role="separator"
          aria-orientation="vertical"
          :aria-valuenow="listWidth"
          :aria-valuemin="MIN_LIST_WIDTH"
          :aria-valuemax="MAX_LIST_WIDTH"
          tabindex="0"
          @pointerdown="startDrag"
          @keydown="onDividerKeydown"
        />
        <div v-show="listView === 'containers'" class="container-manager-detail">
          <ContainerDetailPane
            :t="t"
            :container="selected"
            :active-tab="activeTab"
            :hidden="listView !== 'containers'"
            :session-id="sessionId"
            :connection-id="connectionId"
            :can-write="canWrite"
            :theme="theme"
            :font-family="fontFamily"
            :font-size="fontSize"
            :terminal-state-events="terminalStateEvents"
            @update:active-tab="activeTab = $event"
            @close="closeDetail"
          />
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.container-manager-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--background);
}

.container-manager-body {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

/* 列表列：详情关闭时内联 flex-basis 100%；打开后由拖拽宽度决定（25–70%）。 */
.container-manager-list {
  display: flex;
  flex: 0 0 auto;
  min-width: 0;
  min-height: 0;
}

/* 分隔条：卡片之间只留 2px 线；命中区向左右各扩 4px，hover/拖拽时高亮。 */
.container-manager-divider {
  flex: 0 0 2px;
  margin: 0;
  background: transparent;
  cursor: col-resize;
  position: relative;
  z-index: 1;
  outline: none;
  touch-action: none;
}

.container-manager-divider::after {
  content: "";
  position: absolute;
  inset: 0 -4px;
}

.container-manager-divider:hover,
.container-manager-divider:focus-visible {
  background: var(--primary);
}

.container-manager-divider:hover::after,
.container-manager-divider:focus-visible::after {
  background: color-mix(in srgb, var(--primary) 18%, transparent);
}

.container-manager-detail {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
</style>
