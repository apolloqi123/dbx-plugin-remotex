<script setup lang="ts">
// 容器列表列（Task 7，自 DockerPanel 拆出）：10s 轮询（3 连败自动停）+
// 生命周期动作（start/stop/restart 直发；kill/rm 强制确认）+ 引擎设置 +
// 「在终端打开」。列表还持有本列的选中规则：首次加载后选中第一个 running
// 容器（否则第一个），轮询后选中项消失则按同一规则回退；选中签名（id +
// state/status/image/ports）变化或列表清空（上抛 null）时向上 emit，行点击
// 额外带 explicit 标记（父组件据此在详情收起后以日志重开）。
//
// 状态/轮询/动作在 composables/useDockerContainers，纯逻辑在 lib/dockerPanelModel，
// 三个 UI 块在 DockerEnginePopover / DockerRowMenu / DockerConfirmDialog。
import { computed, onScopeDispose, onUnmounted, ref, watch } from "vue";
import { Loader2, X } from "@lucide/vue";
import type { DockerEngineSettings } from "../lib/dockerEngine";
import type { DockerActionName } from "../lib/dockerActions";
import {
  dockerExecCommand,
  filterContainers,
  isDockerContainerRunning,
  searchContainers,
  searchImages,
  searchNetworks,
  searchVolumes,
  type ContainerFilter,
  type DockerContainer,
  type DockerListView,
} from "../lib/dockerPanelModel";
import { createRowMenuController } from "../lib/dockerRowMenu";
import { useDockerContainers } from "../composables/useDockerContainers";
import DockerEnginePopover from "./DockerEnginePopover.vue";
import DockerConfirmDialog from "./DockerConfirmDialog.vue";
import DockerListToolbar from "./DockerListToolbar.vue";
import DockerWhaleLogo from "./DockerWhaleLogo.vue";
import DockerResourceTabs from "./DockerResourceTabs.vue";
import DockerResourceList from "./DockerResourceList.vue";
import DockerContainerRow from "./DockerContainerRow.vue";

const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  /** 工作台当前连接的 SSH 会话；缺省时回落“最近存活会话 → 本机 daemon”。 */
  sessionId?: string;
  connectionId?: string;
}>();

const emit = defineEmits<{
  /** 选中快照（id/state/status/image/ports 变化时重发）；`null` = 列表已清空，
   *  父组件据此收起详情。`explicit` 为 true 表示用户行点击/行菜单，父组件据此
   *  在详情收起后以日志重开；自动选中（首轮/轮询/刷新）不带该标记。 */
  (e: "select", container: DockerContainer | null, explicit?: boolean): void;
  /** 行菜单「Logs」：打开该容器的日志详情。 */
  (e: "logs", container: DockerContainer): void;
  /** 行菜单「Files」：打开该容器的文件详情。 */
  (e: "files", container: DockerContainer): void;
  /** 资源类型页签切换：父组件在非容器视图隐藏详情分栏。 */
  (e: "view", view: DockerListView): void;
  /** 页头 X：关闭整个容器管理分屏（详情收起由详情页头的 X 负责）。 */
  (e: "close"): void;
}>();

const {
  mode,
  engineSettings,
  engineOpen,
  engineDraft,
  toggleEngineSettings,
  applyEngineSettings,
  containers,
  images,
  volumes,
  networks,
  available,
  needsSudo,
  loading,
  listError,
  pollPaused,
  resourcesLoaded,
  resourcesLoading,
  resourcesError,
  refresh,
  loadResources,
  markTargetChanged,
  retryPolling,
  actionError,
  rowBusy,
  confirmTarget,
  confirmBusy,
  requestAction,
  confirmAction,
} = useDockerContainers({
  sessionId: () => props.sessionId,
  connectionId: () => props.connectionId,
});
// —— 资源类型页签：容器 / 镜像 / 卷 / 网络 —————————————————————
const activeView = ref<DockerListView>("containers");
const resourceView = computed<"images" | "volumes" | "networks">(() =>
  activeView.value === "volumes" ? "volumes" : activeView.value === "networks" ? "networks" : "images",
);
function setActiveView(view: DockerListView): void {
  if (view === activeView.value) return;
  activeView.value = view;
  // 搜索词只作用于当前资源，切页签清空避免新页签一进来就被旧关键词过滤成空。
  searchQuery.value = "";
  emit("view", view);
  // 镜像/卷/网络按需独立加载，不拖慢容器列表首屏与 10s 轮询。
  if (view !== "containers") void loadResources();
}

// —— 状态筛选：默认只显示 running + 5 分钟内停止的容器 —————————————
const containerFilter = ref<ContainerFilter>("recent");
/** 搜索词（页头输入框）：与状态筛选叠加，空白分词 AND，按相关度排序。 */
const searchQuery = ref("");

const filteredContainers = computed(() =>
  searchContainers(filterContainers(containers.value, containerFilter.value), searchQuery.value),
);
const filteredImages = computed(() => searchImages(images.value, searchQuery.value));
const filteredVolumes = computed(() => searchVolumes(volumes.value, searchQuery.value));
const filteredNetworks = computed(() => searchNetworks(networks.value, searchQuery.value));

const activeFilteredCount = computed(() => {
  if (activeView.value === "images") return filteredImages.value.length;
  if (activeView.value === "volumes") return filteredVolumes.value.length;
  if (activeView.value === "networks") return filteredNetworks.value.length;
  return filteredContainers.value.length;
});

const searchActive = computed(() => searchQuery.value.trim().length > 0);
const searchPlaceholder = computed(() => {
  if (activeView.value === "images") return props.t("docker.searchPlaceholderImages");
  if (activeView.value === "volumes") return props.t("docker.searchPlaceholderVolumes");
  if (activeView.value === "networks") return props.t("docker.searchPlaceholderNetworks");
  return props.t("docker.searchPlaceholder");
});

const emptyMessage = computed(() => {
  const query = searchQuery.value.trim();
  if (activeView.value === "images") {
    return searchActive.value ? props.t("docker.searchEmptyImages", { query }) : props.t("docker.imagesEmpty");
  }
  if (activeView.value === "volumes") {
    return searchActive.value ? props.t("docker.searchEmptyVolumes", { query }) : props.t("docker.volumesEmpty");
  }
  if (activeView.value === "networks") {
    return searchActive.value ? props.t("docker.searchEmptyNetworks", { query }) : props.t("docker.networksEmpty");
  }
  return searchActive.value ? props.t("docker.searchEmpty", { query }) : props.t("docker.empty");
});
/** 齿轮弹层开合：只在关闭时落状态（与 reka 的 update:open 语义一致）。 */
function setEngineOpen(open: boolean): void {
  if (!open) engineOpen.value = false;
}

function setEngineDraft(draft: DockerEngineSettings): void {
  engineDraft.value = draft;
}
// —— 选中规则：首个 running，否则首个；消失则回退同一规则 —————————————
const selectedId = ref("");
/** 最近一次上抛的选中签名（id + 身份字段）。轮询重复命中同一容器时不重复
 *  emit；但 state/status/image/ports 变化必须重发，否则父组件手里一直是首次
 *  选中的旧快照（启停后详情页头/页签看到过期状态）。 */
let lastSignature = "";

function identitySignature(container: DockerContainer | null): string {
  return container
    ? [container.id, container.state, container.status, container.image, container.ports].join("\u0000")
    : "";
}

/** `force`：行点击总是上抛（即使签名未变）并带上显式标记，父组件可据此在详情
 *  收起后重开；自动选中（首轮/轮询）只上抛签名变化且不带该标记。 */
function emitSelection(container: DockerContainer | null, force = false): void {
  const signature = identitySignature(container);
  if (!force && signature === lastSignature) return;
  lastSignature = signature;
  // 自动选中沿用旧的两参数形态（explicit 缺省 undefined），行点击才带 true。
  if (force) emit("select", container, true);
  else emit("select", container);
}

function applySelection(rows: DockerContainer[]): void {
  if (!rows.length) {
    selectedId.value = "";
    // 空列表也要上抛：删掉最后一个容器后父组件必须收起详情。
    emitSelection(null);
    return;
  }
  const current = rows.find((container) => container.id === selectedId.value)
    ?? rows.find((container) => isDockerContainerRunning(container))
    ?? rows[0];
  selectedId.value = current.id;
  emitSelection(current);
}

// 仅在容器页签同步选中：浏览镜像/卷/网络时搜索词会重算 filteredContainers，
// 不能让它改写选中容器或上抛 null 把已打开的详情卸载。
watch([filteredContainers, activeView], ([rows, view]) => {
  if (view === "containers") applySelection(rows);
}, { flush: "post" });
// 连接切换：旧连接的选中项/去重标记立即失效；等新列表落地（watch containers）
// 再按规则选中，避免把上一台机器的容器重新抛给父组件。
watch([() => props.sessionId, () => props.connectionId], () => {
  selectedId.value = "";
  lastSignature = "";
  activeView.value = "containers";
  searchQuery.value = "";
  emit("view", "containers");
  markTargetChanged();
  // 立即按新目标重采并恢复轮询；否则首轮选中要等下一次 10s 轮询，
  // 或旧目标停掉的定时器不会重启。
  void retryList();
});

function selectRow(container: DockerContainer): void {
  selectedId.value = container.id;
  emitSelection(container, true);
}

// —— 行操作悬浮下拉（hover 开合，状态机在 lib/dockerRowMenu）———————————
const rowMenu = createRowMenuController();
onScopeDispose(() => rowMenu.close());

/** 菜单选项统一入口：先收菜单再派发（kill/rm 仍走确认弹层）。 */
function runMenuAction(container: DockerContainer, action: DockerActionName): void {
  rowMenu.close();
  requestAction(container, action);
}

function menuOpenLogs(container: DockerContainer): void {
  rowMenu.close();
  selectedId.value = container.id;
  emitSelection(container, true);
  emit("logs", container);
}

function menuOpenFiles(container: DockerContainer): void {
  rowMenu.close();
  selectedId.value = container.id;
  emitSelection(container, true);
  emit("files", container);
}
function menuOpenInTerminal(container: DockerContainer): void {
  rowMenu.close();
  openInTerminal(container);
}

/** 显式刷新：拉列表，选中项变化（含清空/状态变化）经 watch → select 上抛。 */
function refreshList(): Promise<void> {
  return activeView.value === "containers" ? refresh() : loadResources(true);
}
function retryList(): Promise<void> {
  if (activeView.value === "containers") return retryPolling();
  return Promise.all([loadResources(true), retryPolling()]).then(() => undefined);
}

// —— 「在终端打开」（window 事件 → App.vue 填入输入行，不回车）——————————
const DOCKER_OPEN_IN_TERMINAL_EVENT = "dbx:docker-open-in-terminal";

const fillRequestedId = ref("");
let fillReset: ReturnType<typeof setTimeout> | undefined;

function openInTerminal(container: DockerContainer): void {
  window.dispatchEvent(
    new CustomEvent(DOCKER_OPEN_IN_TERMINAL_EVENT, { detail: { command: dockerExecCommand(engineSettings.value.cli, container.id) } }),
  );
  fillRequestedId.value = container.id;
  if (fillReset) clearTimeout(fillReset);
  fillReset = setTimeout(() => {
    fillRequestedId.value = "";
  }, 2000);
}

onUnmounted(() => {
  if (fillReset) clearTimeout(fillReset);
});

const running = (container: DockerContainer): boolean => isDockerContainerRunning(container);
</script>

<template>
  <div class="container-list-pane">
    <header class="container-list-head">
      <span class="ui-icon-tile ui-tone-blue container-list-logo"><DockerWhaleLogo /></span>
      <strong class="container-list-title">{{ props.t("docker.title") }}</strong>
      <span v-if="mode === 'local'" class="docker-source-badge">{{ props.t("docker.localSource") }}</span>
      <span v-if="available && activeFilteredCount" class="docker-count">{{ activeFilteredCount }}</span>
      <span v-if="activeView !== 'containers'" class="container-list-spacer" />
      <DockerListToolbar
        v-if="activeView === 'containers'"
        inline
        :t="props.t"
        :search="searchQuery"
        :placeholder="searchPlaceholder"
        :clear-label="props.t('docker.searchClear')"
        :show-filter="true"
        :filter="containerFilter"
        :paused="pollPaused"
        :busy="loading"
        @update:search="searchQuery = $event"
        @update:filter="containerFilter = $event"
        @refresh="refreshList"
        @retry="retryList"
      />
      <button
        v-if="engineSettings.cli"
        type="button"
        class="docker-engine-badge"
        :title="props.t('docker.engineBadge', { cli: engineSettings.cli })"
        :aria-label="props.t('docker.engineBadge', { cli: engineSettings.cli })"
        @click="toggleEngineSettings"
      >
        {{ engineSettings.cli }}
      </button>
      <DockerEnginePopover
        :t="props.t"
        :open="engineOpen"
        :draft="engineDraft"
        @update:open="setEngineOpen"
        @update:draft="setEngineDraft"
        @toggle="toggleEngineSettings"
        @apply="applyEngineSettings"
      />
      <button
        type="button"
        class="icon-button compact container-manager-close"
        :title="props.t('docker.close')"
        :aria-label="props.t('docker.close')"
        @click="emit('close')"
      >
        <X />
      </button>
    </header>

    <DockerResourceTabs :t="props.t" :active="activeView" @select="setActiveView" />
    <DockerListToolbar
      v-if="activeView !== 'containers'"
      :t="props.t"
      :search="searchQuery"
      :placeholder="searchPlaceholder"
      :clear-label="props.t('docker.searchClear')"
      :show-filter="false"
      :filter="containerFilter"
      :paused="false"
      :busy="resourcesLoading"
      @update:search="searchQuery = $event"
      @update:filter="containerFilter = $event"
      @refresh="refreshList"
      @retry="retryList"
    />

    <p v-if="activeView === 'containers' && pollPaused" class="docker-hint docker-hint-warn">{{ props.t("docker.pollStopped") }}</p>
    <p v-if="activeView === 'containers' && listError && !pollPaused" class="docker-hint docker-hint-warn" :title="listError">
      {{ props.t("docker.listFailed") }}
    </p>
    <p v-if="activeView !== 'containers' && resourcesError" class="docker-hint docker-hint-warn" :title="resourcesError">
      {{ props.t("docker.resourcesFailed") }}
    </p>
    <p v-if="actionError" class="docker-hint docker-hint-error" :title="actionError">
      {{ props.t("docker.actionFailed", { error: actionError }) }}
    </p>

    <div id="docker-view-panel" class="docker-view-panel" role="tabpanel" :aria-labelledby="`docker-tab-${activeView}`">
      <!-- 加载中：容器首载用 docker.loading，资源页签按需加载用单独文案 -->
      <p v-if="loading && available === null" class="docker-empty"><Loader2 class="spinning" />{{ props.t("docker.loading") }}</p>
      <p v-else-if="activeView !== 'containers' && resourcesLoading && !resourcesLoaded" class="docker-empty">
        <Loader2 class="spinning" />{{ props.t("docker.loadingResources") }}
      </p>

      <!-- Docker 不可用：弱化空态，按探针结果解释原因（本机 daemon 拒绝走本地文案） -->
      <div v-else-if="available === false" class="docker-empty">
        <p class="docker-empty-title">{{ props.t("docker.unavailableTitle") }}</p>
        <p class="docker-empty-hint">
          <template v-if="!needsSudo">{{ props.t("docker.unavailableMissing") }}</template>
          <template v-else-if="mode === 'local'">{{ props.t("docker.unavailableSudoLocal") }}</template>
          <template v-else>{{ props.t("docker.unavailableSudo") }}</template>
        </p>
      </div>

      <!-- 空列表（有搜索词时提示“无匹配”，并保留清除入口） -->
      <p v-else-if="!activeFilteredCount" class="docker-empty">{{ emptyMessage }}</p>

      <!-- 容器行：名称 + 状态徽标在上，镜像/端口/状态文案在下（窄列可读） -->
      <ul v-else-if="activeView === 'containers'" class="container-rows" role="listbox" :aria-label="props.t('docker.title')">
        <DockerContainerRow
          v-for="container in filteredContainers"
          :key="container.id"
          :t="props.t"
          :container="container"
          :selected="selectedId === container.id"
          :menu="rowMenu"
          :fill-requested="fillRequestedId === container.id"
          :busy="rowBusy(container)"
          :running="running(container)"
          :can-open-terminal="mode === 'ssh'"
          @select="selectRow"
          @action="(action) => runMenuAction(container, action)"
          @logs="menuOpenLogs(container)"
          @files="menuOpenFiles(container)"
          @terminal="menuOpenInTerminal(container)"
        />
      </ul>

      <!-- 镜像 / 卷 / 网络：只读资源列表 -->
      <DockerResourceList
        v-else
        :t="props.t"
        :view="resourceView"
        :images="filteredImages"
        :volumes="filteredVolumes"
        :networks="filteredNetworks"
      />
    </div>

    <!-- kill/rm 强制确认 -->
    <DockerConfirmDialog
      :t="props.t"
      :target="confirmTarget"
      :busy="confirmBusy"
      :cli="engineSettings.cli"
      @resolve="confirmAction"
    />
  </div>
</template>

<style scoped>
.container-list-pane {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  /* 容器查询基准：超窄列（拖窄或分屏）里优先保住刷新/引擎/关闭按钮。 */
  container-type: inline-size;
}

.container-list-head {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  padding: 3px 6px 1px;
}

.container-list-title {
  font-size: 12px;
  white-space: nowrap;
}

.container-list-spacer {
  flex: 1;
}

.docker-count {
  font-size: 11px;
  opacity: 0.65;
}

.docker-source-badge,
.docker-engine-badge {
  padding: 0 6px;
  border-radius: 8px;
  font-size: 10px;
  line-height: 16px;
  background: var(--tone-blue-soft);
  color: var(--tone-blue);
  white-space: nowrap;
}

.docker-engine-badge {
  border: none;
  font-family: inherit;
  color: inherit;
  cursor: pointer;
}

.docker-view-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}

.container-rows {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
  border-top: 1px solid var(--border, rgba(128, 128, 128, 0.25));
}

.docker-empty {
  opacity: 0.65;
  font-size: 12px;
  padding: 8px 4px;
}

.docker-empty-title {
  font-weight: 600;
  opacity: 0.85;
}

.docker-empty-hint {
  margin-top: 2px;
}

.docker-hint {
  flex: 0 0 auto;
  font-size: 11px;
  opacity: 0.7;
}

.docker-hint-warn {
  opacity: 0.85;
}

.docker-hint-error {
  color: var(--danger, #d64545);
  opacity: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
