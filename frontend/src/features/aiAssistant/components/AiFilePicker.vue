<script setup lang="ts">
// `@` 文件选择器：以懒加载文件树浏览当前工作台会话（SSH 或本地 shell），
// 只在展开目录时请求该目录的子项，选中文件后由 sidecar 读取正文并作为一条
// 上下文附件加入输入区。
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { ArrowUp, FileText, Folder, HardDrive, RefreshCw, X } from "@lucide/vue";
import "./aiAgentConfig.css";
import type { AiAttachment, AiFileEntry, AiFileListing, AiTargetKind } from "../lib/types";

interface TreeNode extends AiFileEntry {
  depth: number;
  expanded: boolean;
  loaded: boolean;
  loading: boolean;
  children: TreeNode[];
}

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  sessionId: string;
  target: AiTargetKind;
  cwd?: string;
  initialQuery?: string;
}>();

const emit = defineEmits<{
  (e: "attach", attachment: AiAttachment): void;
  (e: "close"): void;
}>();

const path = ref("");
const parent = ref<string | null>(null);
const home = ref<string | null>(null);
const nodes = ref<TreeNode[]>([]);
const loading = ref(false);
const readingPath = ref<string | null>(null);
const error = ref<string | null>(null);
const query = ref(props.initialQuery ?? "");
const activeIndex = ref(0);
const search = ref<HTMLInputElement | null>(null);
let generation = 0;

function decorate(entries: AiFileEntry[] | undefined, depth: number): TreeNode[] {
  return (Array.isArray(entries) ? entries : []).map((entry) => ({
    ...entry,
    depth,
    expanded: false,
    loaded: false,
    loading: false,
    children: [],
  }));
}

const visibleNodes = computed<TreeNode[]>(() => {
  const needle = query.value.trim().toLowerCase();
  const out: TreeNode[] = [];
  const walk = (list: TreeNode[], all: boolean) => {
    for (const node of list) {
      if (!needle || node.name.toLowerCase().includes(needle)) out.push(node);
      if (node.loaded && (all || node.expanded)) walk(node.children, all);
    }
  };
  walk(nodes.value, Boolean(needle));
  return out;
});

const activeNode = computed(() => visibleNodes.value[activeIndex.value] ?? null);

watch(
  () => [query.value, visibleNodes.value.length] as const,
  ([needle, length]) => {
    activeIndex.value = needle.trim() ? 0 : Math.min(activeIndex.value, Math.max(0, length - 1));
  },
);

function errorText(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(cause);
}

function sizeText(size?: number | null): string {
  if (typeof size !== "number" || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function listDir(targetPath?: string) {
  return window.dbxPlugin.invoke<AiFileListing>("ai/context/list", {
    sessionId: props.sessionId,
    target: props.target,
    ...(targetPath ? { path: targetPath } : {}),
    ...(props.cwd ? { cwd: props.cwd } : {}),
  });
}

async function loadRoot(targetPath?: string) {
  if (loading.value) return;
  const token = ++generation;
  loading.value = true;
  error.value = null;
  try {
    const listing = await listDir(targetPath);
    if (token !== generation) return;
    path.value = listing.path;
    parent.value = listing.parent;
    home.value = listing.home;
    nodes.value = decorate(listing.entries, 0);
    activeIndex.value = 0;
  } catch (cause) {
    if (token === generation) error.value = errorText(cause);
  } finally {
    if (token === generation) loading.value = false;
  }
}

async function toggleDir(node: TreeNode) {
  if (node.loading) return;
  if (node.expanded) {
    node.expanded = false;
    return;
  }
  node.expanded = true;
  if (node.loaded) return;
  node.loading = true;
  error.value = null;
  const token = generation;
  try {
    const listing = await listDir(node.path);
    if (token !== generation) return;
    node.children = decorate(listing.entries, node.depth + 1);
    node.loaded = true;
  } catch (cause) {
    if (token !== generation) return;
    node.expanded = false;
    error.value = errorText(cause);
  } finally {
    node.loading = false;
  }
}

async function activate(node: TreeNode) {
  if (node.isDir) {
    await toggleDir(node);
    return;
  }
  if (readingPath.value) return;
  readingPath.value = node.path;
  error.value = null;
  try {
    const read = await window.dbxPlugin.invoke<{ content: string; truncated: boolean; size: number }>(
      "ai/context/read",
      {
        sessionId: props.sessionId,
        target: props.target,
        path: node.path,
        maxBytes: 64 * 1024,
      },
    );
    emit("attach", {
      kind: "file",
      name: node.name,
      path: node.path,
      content: typeof read?.content === "string" ? read.content : "",
      truncated: read?.truncated === true,
      size: typeof read?.size === "number" ? read.size : undefined,
    });
    emit("close");
  } catch (cause) {
    error.value = errorText(cause);
  } finally {
    readingPath.value = null;
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const total = visibleNodes.value.length;
    if (!total) return;
    const delta = event.key === "ArrowDown" ? 1 : -1;
    activeIndex.value = (activeIndex.value + delta + total) % total;
    return;
  }
  if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && activeNode.value?.isDir) {
    event.preventDefault();
    const node = activeNode.value;
    if (event.key === "ArrowRight" && !node.expanded) void toggleDir(node);
    if (event.key === "ArrowLeft" && node.expanded) void toggleDir(node);
    return;
  }
  if (event.key === "Enter") {
    // Let focused native buttons (close/home/up/refresh/tree rows) handle
    // Enter themselves instead of hijacking them to the active tree node.
    if ((event.target as HTMLElement | null)?.closest("button")) return;
    event.preventDefault();
    if (activeNode.value) void activate(activeNode.value);
  }
}

onMounted(() => {
  void loadRoot();
  void nextTick(() => search.value?.focus());
});
</script>

<template>
  <div class="ai-config-overlay" @click.self="emit('close')">
    <section class="ai-config-dialog ai-file-dialog" role="dialog" aria-modal="true" @keydown="onKeydown">
      <header class="ai-config-head">
        <div class="ai-config-head-text">
          <h2>{{ t("aiComposer.files.title") }}</h2>
          <p>{{ t("aiComposer.files.subtitle") }}</p>
        </div>
        <button class="ai-config-icon" :title="t('close')" :aria-label="t('close')" @click="emit('close')">
          <X :size="15" />
        </button>
      </header>

      <div class="ai-file-body">
        <div class="ai-file-pathbar">
          <button
            class="ai-file-icon"
            :title="t('aiComposer.files.home')"
            :aria-label="t('aiComposer.files.home')"
            :disabled="loading"
            @click="loadRoot(home ?? undefined)"
          >
            <HardDrive :size="13" />
          </button>
          <button
            class="ai-file-icon"
            :title="t('aiComposer.files.up')"
            :aria-label="t('aiComposer.files.up')"
            :disabled="!parent || loading"
            @click="parent && loadRoot(parent)"
          >
            <ArrowUp :size="13" />
          </button>
          <span class="ai-file-path" :title="path">{{ path || "…" }}</span>
          <button
            class="ai-file-icon"
            :title="t('aiComposer.files.refresh')"
            :aria-label="t('aiComposer.files.refresh')"
            :disabled="loading"
            @click="loadRoot(path || undefined)"
          >
            <RefreshCw :size="12" />
          </button>
        </div>

        <input
          ref="search"
          v-model="query"
          class="ai-file-search"
          :placeholder="t('aiComposer.files.search')"
          :aria-label="t('aiComposer.files.search')"
          spellcheck="false"
        />

        <p v-if="error" class="ai-file-error" role="alert">{{ error }}</p>
        <p v-if="loading && !nodes.length" class="ai-file-state">{{ t("aiComposer.files.loading") }}</p>
        <p v-else-if="!visibleNodes.length && !error" class="ai-file-state">{{ t("aiComposer.files.empty") }}</p>
        <div v-if="!loading && visibleNodes.length" class="ai-file-list" role="tree">
          <button
            v-for="(node, index) in visibleNodes"
            :key="node.path"
            class="ai-file-row"
            :class="{ 'is-active': index === activeIndex }"
            role="treeitem"
            :aria-expanded="node.isDir ? node.expanded : undefined"
            :aria-selected="index === activeIndex"
            :style="{ paddingLeft: `${10 + node.depth * 14}px` }"
            @mouseenter="activeIndex = index"
            @focus="activeIndex = index"
            @click="activate(node)"
          >
            <span class="ai-file-caret" aria-hidden="true">{{ node.isDir ? (node.expanded ? "▾" : "▸") : "" }}</span>
            <Folder v-if="node.isDir" :size="14" class="ai-file-kind is-dir" />
            <FileText v-else :size="14" class="ai-file-kind" />
            <span class="ai-file-name">{{ node.name }}</span>
            <span v-if="node.loading || readingPath === node.path" class="ai-file-spinner" aria-hidden="true">…</span>
            <span v-else class="ai-file-size">{{ node.isDir ? "" : sizeText(node.size) }}</span>
          </button>
        </div>
      </div>

      <footer class="ai-file-footer">
        <span>{{ t("aiComposer.files.hint") }}</span>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.ai-file-dialog {
  width: min(620px, 94vw);
  max-height: min(80vh, 680px);
}
.ai-file-body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  padding: 0 20px 8px;
}
.ai-file-pathbar {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: color-mix(in srgb, var(--foreground) 3%, transparent);
  padding: 4px 6px;
}
.ai-file-icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted-foreground);
}
.ai-file-icon:hover:not(:disabled) {
  background: color-mix(in srgb, var(--foreground) 9%, transparent);
  color: var(--foreground);
}
.ai-file-path {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--foreground);
  font-family: var(--mono-font, monospace);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-file-search {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: color-mix(in srgb, var(--foreground) 3%, transparent);
  color: var(--foreground);
  padding: 7px 9px;
  font-size: 12px;
  outline: none;
}
.ai-file-state,
.ai-file-error {
  margin: 0;
  padding: 12px 2px;
  color: var(--muted-foreground);
  font-size: 11.5px;
}
.ai-file-error {
  color: var(--destructive, #e5484d);
}
.ai-file-list {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.ai-file-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 8px;
  border: 0;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
  background: transparent;
  color: var(--foreground);
  padding: 7px 10px;
  text-align: left;
}
.ai-file-row:hover,
.ai-file-row.is-active {
  background: color-mix(in srgb, var(--primary) 10%, transparent);
}
.ai-file-caret {
  width: 10px;
  flex: 0 0 auto;
  color: var(--muted-foreground);
  font-size: 10px;
  text-align: center;
}
.ai-file-kind {
  flex: 0 0 auto;
  color: var(--muted-foreground);
}
.ai-file-kind.is-dir {
  color: color-mix(in srgb, var(--primary) 80%, var(--foreground));
}
.ai-file-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-file-size {
  flex: 0 0 auto;
  color: var(--muted-foreground);
  font-size: 10px;
}
.ai-file-spinner {
  flex: 0 0 auto;
  color: var(--muted-foreground);
  font-size: 10px;
}
.ai-file-footer {
  border-top: 1px solid var(--border);
  padding: 8px 20px 12px;
  color: var(--muted-foreground);
  font-size: 10px;
}
</style>
