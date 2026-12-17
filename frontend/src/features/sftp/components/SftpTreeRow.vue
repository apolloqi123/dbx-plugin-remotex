<script setup lang="ts">
// 单行文件树（SftpTreePane 的呈现层）：只做行内 DOM 与交互事件的语义化上抛
// （选中/展开/打开/右键/改名/键盘/详情卡/拖放），节点状态与虚拟窗口由父级
// 维护。样式必须与行同处一个 scoped 块：父级 scoped CSS 到不了子组件内部。
import { computed, onBeforeUnmount, onMounted, onUpdated, ref } from "vue";
import {
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  FileText,
  FolderClosed,
  FolderOpen,
  Info,
  Link2,
  TriangleAlert,
} from "@lucide/vue";
import type { SftpSanitizedEntry } from "../lib/entries/sftpEntries";
import { rowModifiedText, rowModifiedTitle, rowPermissionsText, rowSizeText, rowSizeTitle } from "../lib/entries/sftpRowMeta";
import type { SftpFileTreeNode } from "../lib/tree/sftpFileTree";

const props = defineProps<{
  row: { node: SftpFileTreeNode; depth: number; index: number };
  tabIndex: number;
  /** 行的展示名（根节点统一显示为 "/"，由父级决定）。 */
  name: string;
  caretLabel: string;
  current: boolean;
  selected: boolean;
  dragOver: boolean;
  renaming: boolean;
  renameValue: string;
  renameSubmitting: boolean;
  t: (key: string, values?: Record<string, string | number>) => string;
  /** 行尾修改时间的 locale（缺省跟随系统）。 */
  locale?: string;
}>();

const emit = defineEmits<{
  (event: "select", entry: SftpSanitizedEntry, sourceEvent: MouseEvent): void;
  (event: "toggle", node: SftpFileTreeNode): void;
  (event: "open", node: SftpFileTreeNode): void;
  (event: "context", node: SftpFileTreeNode, mouseEvent: MouseEvent): void;
  (event: "row-focus", node: SftpFileTreeNode): void;
  (event: "keydown", node: SftpFileTreeNode, keyEvent: KeyboardEvent): void;
  (event: "rename-input", inputEvent: Event): void;
  (event: "rename-commit", node: SftpFileTreeNode): void;
  (event: "rename-cancel"): void;
  (event: "info-enter", node: SftpFileTreeNode, mouseEvent: MouseEvent): void;
  (event: "info-focus", node: SftpFileTreeNode, focusEvent: FocusEvent): void;
  (event: "info-hide"): void;
  (event: "row-drag-over", node: SftpFileTreeNode, dragEvent: DragEvent): void;
  (event: "row-drag-leave", node: SftpFileTreeNode, dragEvent: DragEvent): void;
  (event: "row-drop", node: SftpFileTreeNode, dragEvent: DragEvent): void;
}>();

// 行尾元信息：根节点（"/"）不显示，其余行右对齐展示大小/修改时间/权限码。
const showMeta = computed(() => props.name !== "/");
const sizeText = computed(() => rowSizeText(props.row.node.entry));
const sizeTitle = computed(() => rowSizeTitle(props.row.node.entry));
const modifiedText = computed(() => rowModifiedText(props.row.node.entry.modifiedAt, props.locale ?? ""));
const modifiedTitle = computed(() => rowModifiedTitle(props.row.node.entry.modifiedAt, props.locale ?? ""));
const permissionsText = computed(() => rowPermissionsText(props.row.node.entry));
// 文件名较长时会覆盖右侧元信息：量出文字所需宽度，与元信息左缘相交时标记
// covered，默认隐藏整块元信息（避免只露出半截数字），悬停元信息区域时再显示。
const rowEl = ref<HTMLElement | null>(null);
const nameEl = ref<HTMLElement | null>(null);
const metaEl = ref<HTMLElement | null>(null);
const metaCovered = ref(false);
let rowObserver: ResizeObserver | undefined;

function refreshMetaCovered() {
  const name = nameEl.value;
  const meta = metaEl.value;
  if (!name || !meta) {
    metaCovered.value = false;
    return;
  }
  const metaRect = meta.getBoundingClientRect();
  if (!metaRect.width) {
    metaCovered.value = false;
    return;
  }
  const nameRect = name.getBoundingClientRect();
  const textWidth = Math.max(name.scrollWidth, nameRect.width);
  metaCovered.value = nameRect.left + textWidth + 2 > metaRect.left;
}

onMounted(() => {
  refreshMetaCovered();
  if (typeof ResizeObserver !== "undefined" && rowEl.value) {
    rowObserver = new ResizeObserver(refreshMetaCovered);
    rowObserver.observe(rowEl.value);
  }
});
onUpdated(refreshMetaCovered);
onBeforeUnmount(() => rowObserver?.disconnect());

// 视觉上是次要信息，但辅助技术仍应能读到（行内元信息标了 aria-hidden）。
const rowLabel = computed(() => {
  const parts = [props.name];
  if (props.row.node.kind === "symlink") parts.push(props.t("sftpDetails.symlink"));
  if (props.row.node.entry.lossy) parts.push(props.t("sftpName.lossyTitle"));
  if (showMeta.value) {
    parts.push(
      `${props.t("sftpDetails.size")} ${sizeText.value}`,
      `${props.t("sftpDetails.modified")} ${modifiedText.value}`,
      `${props.t("sftpDetails.permissions")} ${permissionsText.value}`,
    );
  }
  return parts.join(", ");
});

function onRowClick(event: MouseEvent) {
  // 双击的第二次 click（detail > 1）忽略：首击已选中/展开，dblclick 只
  // 负责 open，避免同一行连发两次动作。
  if (event.detail > 1) return;
  const node = props.row.node;
  // 文件与文件夹统一单击选中并高亮；文件夹普通单击同时展开/收起（带修饰
  // 键时只做多选，交给 Ctrl/Cmd 切换与 Shift 范围）。
  emit("select", node.entry, event);
  if (node.kind === "directory" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    emit("toggle", node);
  }
}

function onCaretClick(event: MouseEvent) {
  // caret 双击是「展开 + 打开」手势的组成部分：第二次 click 不再 toggle，
  // 否则会先展开再收起（与行双击的 detail 守卫一致）。
  if (event.detail > 1) return;
  emit("toggle", props.row.node);
}

function onInfoEnter(event: MouseEvent) {
  emit("info-enter", props.row.node, event);
}

function onInfoFocus(event: FocusEvent) {
  emit("info-focus", props.row.node, event);
}

function onDragOver(event: DragEvent) {
  emit("row-drag-over", props.row.node, event);
}

function onDragLeave(event: DragEvent) {
  emit("row-drag-leave", props.row.node, event);
}

function onDrop(event: DragEvent) {
  emit("row-drop", props.row.node, event);
}
</script>

<template>
  <div
    ref="rowEl"
    class="sftp-tree-row"
    :class="{
      'is-current': current,
      'is-selected': selected,
      'is-file': row.node.kind !== 'directory',
      'is-drop-target': dragOver,
      'is-meta-covered': metaCovered,
    }"
    role="treeitem"
    :aria-level="row.depth + 1"
    :aria-expanded="row.node.kind === 'directory' ? (row.node.expanded ? 'true' : 'false') : undefined"
    :aria-selected="selected ? 'true' : 'false'"
    :aria-label="rowLabel"
    :data-tree-index="row.index"
    :tabindex="tabIndex"
    :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
    @click="onRowClick($event)"
    @dblclick="emit('open', row.node)"
    @focus="emit('row-focus', row.node)"
    @keydown="emit('keydown', row.node, $event)"
    @contextmenu="emit('context', row.node, $event)"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <button
      v-if="row.node.kind === 'directory'"
      type="button"
      class="sftp-tree-caret"
      :aria-label="caretLabel"
      @click.stop="onCaretClick($event)"
      @dblclick.stop
      @keydown.stop
    >
      <span v-if="row.node.loading" class="sftp-tree-spinner" />
      <ChevronDown v-else-if="row.node.expanded" />
      <ChevronRight v-else />
    </button>
    <span v-else class="sftp-tree-caret-spacer" aria-hidden="true"></span>

    <FolderOpen v-if="row.node.kind === 'directory' && row.node.expanded" class="sftp-tree-dir-icon" />
    <FolderClosed v-else-if="row.node.kind === 'directory'" class="sftp-tree-dir-icon" />
    <Link2 v-else-if="row.node.kind === 'symlink'" class="sftp-tree-file-icon is-link" />
    <FileText v-else-if="row.node.kind === 'other'" class="sftp-tree-file-icon is-other" />
    <FileIcon v-else class="sftp-tree-file-icon" />

    <input
      v-if="renaming"
      :value="renameValue"
      class="rename-input"
      :disabled="renameSubmitting"
      spellcheck="false"
      autofocus
      @input="emit('rename-input', $event)"
      @click.stop
      @dblclick.stop
      @keydown.stop
      @keydown.enter.stop.prevent="emit('rename-commit', row.node)"
      @keydown.escape.stop.prevent="emit('rename-cancel')"
      @blur="emit('rename-commit', row.node)"
    />
    <span v-else ref="nameEl" class="sftp-tree-name">{{ name }}</span>
    <TriangleAlert
      v-if="row.node.entry.lossy"
      class="sftp-lossy-icon"
      :title="t('sftpName.lossyTitle')"
    />
    <span v-if="showMeta && !renaming" ref="metaEl" class="sftp-tree-meta" aria-hidden="true">
      <span class="sftp-tree-size" :title="sizeTitle">{{ sizeText }}</span>
      <span class="sftp-tree-modified" :title="modifiedTitle">{{ modifiedText }}</span>
      <span class="sftp-tree-perms">{{ permissionsText }}</span>
    </span>
    <button
      type="button"
      class="sftp-tree-info"
      :aria-label="t('sftpDetails.title')"
      @click.stop
      @dblclick.stop
      @keydown.stop
      @mouseenter="onInfoEnter($event)"
      @mouseleave="emit('info-hide')"
      @focus="onInfoFocus($event)"
      @blur="emit('info-hide')"
    >
      <Info />
    </button>
  </div>
</template>

<style scoped>
.sftp-tree-row {
  position: relative;
  height: 28px;
  min-height: 28px;
  flex: 0 0 28px;
  outline: none;
  /* 行底必须不透明：文件名/元信息用 background: inherit 相互遮挡。 */
  background-color: var(--card-surface);
}

.sftp-tree-row:hover {
  background-color: var(--card-surface-raised);
}

.sftp-tree-row.is-current {
  background-color: color-mix(in srgb, var(--primary) 14%, var(--card-surface-raised));
}

.sftp-tree-row:focus-visible {
  outline: 1px solid var(--primary);
  outline-offset: -1px;
}

/* 键盘把焦点落进行内（行本身或行内按钮）时给同款底色：Info 的 background:
   inherit 才有不透明底可盖住权限码，也顺带明确「当前键盘所在行」。 */
.sftp-tree-row:focus-within {
  background: var(--accent);
}

.sftp-tree-row.is-selected,
.sftp-tree-row.is-selected:hover {
  background: var(--accent);
  color: var(--accent-foreground);
}

.sftp-tree-row.is-selected .sftp-tree-name {
  color: var(--primary);
  font-weight: 600;
}

.sftp-tree-caret-spacer {
  flex: 0 0 14px;
  width: 14px;
  height: 14px;
}

/* 宿主同款 Lucide 线性文件夹/文件：与宿主树一致的 14px 尺寸（无彩色底块），
   琥珀色文件夹 + 蓝色文件 + 青色符号链接；描边也沿用 Lucide 默认 2。 */
.sftp-tree-row > svg.sftp-tree-dir-icon,
.sftp-tree-row > svg.sftp-tree-file-icon {
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
  padding: 0;
  stroke-width: 2;
}

.sftp-tree-row > svg.sftp-tree-dir-icon { color: var(--tone-amber); }
.sftp-tree-row > svg.sftp-tree-file-icon { color: var(--tone-blue); }
.sftp-tree-row > svg.sftp-tree-file-icon.is-link { color: var(--tone-cyan); }
.sftp-tree-row > svg.sftp-tree-file-icon.is-other { color: var(--muted-foreground); }

/* 文件名优先：宽度只受整行可用空间约束（长名可一直铺到行尾、盖住元信息）；
   短名保留自然宽度，右侧元信息照常可见。pointer-events: none 让覆盖在
   元信息上方的区域仍能悬停命中元信息。 */
.sftp-tree-name {
  position: relative;
  z-index: 1;
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  pointer-events: none;
  text-overflow: ellipsis;
}

/* 行尾元信息：绝对定位贴行尾（right 对齐行内边距）且铺满行高，位于文件名
   下层；悬停该区域时由全局规则把列表内所有行的元信息同步抬到上层、完整
   显示日期与权限码（窄面板原先收起的列也一并展开）。 */
.sftp-tree-meta {
  position: absolute;
  right: 6px;
  top: 0;
  bottom: 0;
  z-index: 0;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  min-width: 0;
  padding-left: 4px;
  border-radius: 3px;
  background: inherit;
  color: var(--muted-foreground);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  opacity: 0.72;
  white-space: nowrap;
  transition: opacity 120ms ease;
}

.sftp-tree-row.is-selected .sftp-tree-meta,
.sftp-tree-row.is-current .sftp-tree-meta {
  /* 选中/当前行底色更深：改 inherit 保持可读，仍用低不透明度维持次要层级。 */
  color: inherit;
  opacity: 0.62;
}

.sftp-tree-row.is-meta-covered .sftp-tree-meta:not(:hover) {
  opacity: 0;
}

.sftp-tree-row .sftp-tree-meta:hover {
  z-index: 2;
  opacity: 1;
}

.sftp-tree-meta > span {
  flex: 0 0 auto;
  text-align: right;
}

.sftp-tree-size {
  min-width: 36px;
}

.sftp-tree-modified {
  min-width: 48px;
}

.sftp-tree-perms {
  min-width: 24px;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  letter-spacing: 0.02em;
}

/* 窄面板默认按容器宽度逐级收起权限码/时间；悬停元信息区域时临时展开，
   让日期与权限码完整显示。 */
@container (max-width: 300px) {
  .sftp-tree-perms {
    display: none;
  }
  .sftp-tree-meta:hover .sftp-tree-perms {
    display: inline;
  }
}

@container (max-width: 230px) {
  .sftp-tree-modified {
    display: none;
  }
  .sftp-tree-meta:hover .sftp-tree-modified {
    display: inline;
  }
}

/* 行尾 Info：不占列宽，默认隐藏，鼠标所在行悬停/键盘焦点时覆盖在权限码
   上方显示；background: inherit 取当前行底色。 */
.sftp-tree-info {
  position: absolute;
  right: 3px;
  top: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: inherit;
  color: var(--muted-foreground);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transform: translateY(-50%);
  transition: opacity 120ms ease;
  z-index: 3;
}

.sftp-tree-info svg {
  width: 12px;
  height: 12px;
}

.sftp-tree-row:hover .sftp-tree-info,
.sftp-tree-row:focus-within .sftp-tree-info,
.sftp-tree-info:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.sftp-tree-info:hover {
  background: color-mix(in srgb, var(--muted-foreground) 20%, transparent);
  color: var(--foreground);
}

/* 拖拽目标行必须压过 App 层 .drop-overlay（z=12）：否则整屏拖拽提示的
   半透明底色会盖住行高亮，看起来像“没有高亮”。 */
.sftp-tree-row.is-drop-target {
  position: relative;
  z-index: 13;
  background: color-mix(in srgb, var(--primary) 24%, var(--background));
  box-shadow: inset 0 0 0 2px var(--primary);
}

.rename-input {
  min-width: 0;
  flex: 1 1 auto;
  height: 22px;
  margin-right: 28px;
}
</style>
