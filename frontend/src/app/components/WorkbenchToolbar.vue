<script setup lang="ts">
import { onBeforeUnmount, watch, type CSSProperties } from "vue";
import { Bot, X } from "@lucide/vue";
import { AGENT_MODES } from "../../features/agent/lib/agentTerminal";
import type { AgentTerminalMode } from "../../features/agent/lib/agentTerminal";
import type { QuickCommand, QuickCommandGroup } from "../../features/quick-commands/lib/quickCommands";
import type { FolderUploadProgress } from "../../features/sftp/lib/transfer/folderUpload";
import type { VncScaleMode } from "../../features/remote-desktop/lib/vncFrame";
import type { TransferHistoryEntry } from "../../features/transfers/lib/transferHistory";
import type { ResumableUploadTask } from "../../features/transfers/lib/transferResume";
import type { BatchUploadSummary, TransferTask } from "../../features/transfers/lib/transferQueue";
import DockerWhaleLogo from "../../features/docker/components/DockerWhaleLogo.vue";
import PortForwardMenu from "../../features/forwarding/components/PortForwardMenu.vue";
import type { PortForwardsController } from "../../features/forwarding/composables/usePortForwards";
import { Popover, PopoverAnchor, PopoverContent } from "../../shared/ui/popover/index";
import WorkbenchGlyph from "../../shared/ui/icons/WorkbenchGlyph.vue";
import ConnectionInfoPopover from "./ConnectionInfoPopover.vue";
import QuickCommandsMenu from "./QuickCommandsMenu.vue";
import RecordingMenu from "../../features/recording/components/RecordingMenu.vue";
import RdpToolbarControls from "./RdpToolbarControls.vue";
import VncToolbarControls from "./VncToolbarControls.vue";
import SessionMenu from "./SessionMenu.vue";
import TransferPopover from "./TransferPopover.vue";
import type { SshWorkbenchPaneOrder } from "../lib/workbenchLayout";
import { TOOLBAR_SECTIONS, toolbarKeyVisible, type ToolbarItemKey } from "../lib/toolbarOrder";
import {
  aiEntryIntroOpen,
  dismissAiEntryIntro,
  finishAiEntryIntro,
  hideAiEntryIntro,
  openAiEntryIntro,
} from "../../features/aiAssistant/lib/onboarding";
import { useToolbarDrag } from "../workbench/composables/useToolbarDrag";
import type {
  DockConnectionEntry,
  LocalShellEntry,
  WorkbenchToolbarActions,
} from "../lib/workbenchToolbarActions";

/** 工作台工具条外壳（T19 自 App.vue 模板迁入）：<header class="toolbar"> 整段，
 *  含身份区（连接名/会话徽章/Info）、SSH 视图段与主操作位、传输弹层单实例。
 *  会话下拉 / 快速命令 / RDP / VNC 工具组拆成同级子组件；dock 面板不渲染本
 *  组件（顶部插件工具条整行消失）。
 *
 *  数据面全部显式下传：只读态走 props，可写开关（各弹层 open、RDP 自定义宽高、
 *  快速命令搜索词）走 v-model 链，动作统一经 `actions` 类型化对象上抛——组件内
 *  不 inject、不读全局，也不持有会话逻辑，与迁移前 App 模板的绑定名逐字一致。 */
const props = defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  toolbarStyle: CSSProperties | undefined;
  connection: {
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    color?: string;
    readOnly?: boolean;
  };
  connectionIdentity: string;
  connectionReadOnly: boolean;
  sessionStatus: string;
  sessionPillText: string;
  reconnectCountdown: { seconds: number; attempt: number; percent: number } | null;
  metricsDistroBadge: { color: string; name: string; label: string } | null;
  connectionAuthMethodLabel: string;
  connectionLatency: number | null;
  connectionLatencyBusy: boolean;
  connectionLatencyFailed: boolean;
  connected: boolean;
  isRdpConnection: boolean;
  isRdpMode: boolean;
  isSerialMode: boolean;
  /** VNC 连接级门控（协议命中或会话激活）：SSH/终端工具组整组隐藏。 */
  isVncConnection: boolean;
  isVncMode: boolean;
  isTelnetMode: boolean;
  localUiMode: boolean;
  isLocalMode: boolean;
  localShellRestored: boolean;
  paneOrder: SshWorkbenchPaneOrder;
  sftpPaneOpen: boolean;
  sftpViewActive: boolean;
  rightPanelView: string;
  terminalState: string;
  reconnectPending: boolean;
  serialUploadBusy: boolean;
  connectionId: string;
  dockerPaneOpen: boolean;
  /** 批量发送条开合（props 名避开 "batch-bar-open" 子串：结构守卫据此
   *  断言批量条 DOM 已移出终端 pane，工具条只传状态）。 */
  batchSendBarOpen: boolean;
  agentMode: AgentTerminalMode;
  agentModeBusy: boolean;
  agentModeHint: string;
  recordingActive: boolean;
  recordingTarget: { kind: "ssh" | "local"; sessionId: string } | undefined;
  recordCountdown: number | null;
  recordingElapsedSec: number;
  recordingsOpen: boolean;
  recordingsCount: number;
  /** 端口映射控制器：工具条按钮徽标与快捷弹层共用工作台的同一实例。 */
  forwards: PortForwardsController;
  activeTransfers: number;
  // 会话下拉（转发 SessionMenu）
  localShells: LocalShellEntry[];
  localShellsLoading: boolean;
  localShellPref: string;
  localShellIntegrationPref: boolean;
  selectedShellInjectable: boolean | undefined;
  localShellCwdPref: string;
  localShellEnvPref: Array<{ name: string; value: string }>;
  localState: string;
  canOpenLocalTab: boolean;
  dockConnections: DockConnectionEntry[];
  // 命令管理弹层（转发 QuickCommandsMenu）
  quickCommands: QuickCommand[];
  quickGroups: QuickCommandGroup[];
  quickSaving: boolean;
  quickImporting: boolean;
  // RDP 工具组（转发 RdpToolbarControls）
  applePlatform: boolean;
  rdpNativeFileClipboard: boolean;
  rdpServerFileClipboard: boolean;
  rdpServerFileClipboardKnown: boolean;
  rdpClipboardEnabled: boolean;
  resolutionPresets: ReadonlyArray<{ width: number; height: number }>;
  rdpResizing: boolean;
  rdpAutoFit: boolean;
  rdpDesktopSize: { width: number; height: number } | null;
  rdpTypingBusy: boolean;
  rdpTypingSent: number;
  rdpTypingTotal: number;
  // VNC 工具组（转发 VncToolbarControls）
  vncResolutionPresets: ReadonlyArray<{ width: number; height: number }>;
  vncResizing: boolean;
  vncCanResize: boolean;
  vncAutoFit: boolean;
  vncResizeSupported: boolean | null;
  vncDesktopSize: { width: number; height: number } | null;
  vncReadOnly: boolean;
  // 传输弹层单实例（工具条内）
  transferList: TransferTask[];
  transferHistory: TransferHistoryEntry[];
  resumableTasks: ResumableUploadTask[];
  folderUploadProgress: FolderUploadProgress | undefined;
  fileBatchProgress: BatchUploadSummary | undefined;
  pausedTaskIds: Set<string>;
  transferSpeeds: Record<string, number>;
  transferHistoryMenu: { taskId: string } | undefined;
  transferHistoryLoading: boolean;
  transferHistoryFailed: boolean;
  resumableLoading: boolean;
  folderUploadPercent: (state: FolderUploadProgress) => number;
  batchUploadPercent: (summary: BatchUploadSummary) => number;
  formatBytes: (value?: number) => string;
  transferPercent: (task: TransferTask) => number;
  transferShownBytes: (task: TransferTask) => number;
  transferPausable: (status: string) => boolean;
  actions: WorkbenchToolbarActions;
}>();

// 可写开关（App 持有状态）：v-model 链，赋值即上抛 update，行为与迁移前的直接赋值一致。
const connectionInfoOpen = defineModel<boolean>("connectionInfoOpen", { required: true });
const agentModeOpen = defineModel<boolean>("agentModeOpen", { required: true });
const importPanelOpen = defineModel<boolean>("importPanelOpen", { required: true });
const transferPanelOpen = defineModel<boolean>("transferPanelOpen", { required: true });
const transferHistoryClearOpen = defineModel<boolean>("transferHistoryClearOpen", { required: true });
const serialUploadDialogOpen = defineModel<boolean>("serialUploadDialogOpen", { required: true });
const forwardsMenuOpen = defineModel<boolean>("forwardsMenuOpen", { required: true });
const forwardsOpen = defineModel<boolean>("forwardsOpen", { required: true });
const forwardsFocusForm = defineModel<boolean>("forwardsFocusForm", { required: true });
const sessionMenuOpen = defineModel<boolean>("sessionMenuOpen", { required: true });
const sessionMenuShellOpen = defineModel<boolean>("sessionMenuShellOpen", { required: true });
const sessionMenuShellPickOpen = defineModel<boolean>("sessionMenuShellPickOpen", { required: true });
const localShellSurfaceOpen = defineModel<boolean>("localShellSurfaceOpen", { required: true });
const quickMenuOpen = defineModel<boolean>("quickMenuOpen", { required: true });
const rdpScaleMode = defineModel<"fit" | "stretch" | "actual">("rdpScaleMode", { required: true });
const rdpResolutionOpen = defineModel<boolean>("rdpResolutionOpen", { required: true });
const rdpCustomWidth = defineModel<string>("rdpCustomWidth", { required: true });
const rdpCustomHeight = defineModel<string>("rdpCustomHeight", { required: true });
const rdpPasteOpen = defineModel<boolean>("rdpPasteOpen", { required: true });
const rdpPasteText = defineModel<string>("rdpPasteText", { required: true });
const rdpFileHintOpen = defineModel<boolean>("rdpFileHintOpen", { required: true });
const vncScaleMode = defineModel<VncScaleMode>("vncScaleMode", { required: true });
const vncResolutionOpen = defineModel<boolean>("vncResolutionOpen", { required: true });
const vncCustomWidth = defineModel<string>("vncCustomWidth", { required: true });
const vncCustomHeight = defineModel<string>("vncCustomHeight", { required: true });

const emit = defineEmits<{
  /** 传输历史右键菜单收起：写的是 App 的 ref，留在 App 侧收口。 */
  (e: "close-history-menu"): void;
}>();

const t = props.t;
const actions = props.actions;
// 动作名与迁移前 App 模板里的绑定名逐字一致，模板不需要改写。
const {
  toggleConnectionInfo,
  measureLatency,
  togglePaneOrder,
  toggleSftpPane,
  adjustTerminalZoom,
  reconnectNow,
  sendSudoRefresh,
  toggleDockerPane,
  toggleBatchBar,
  toggleAgentModeMenu,
  toggleForwardsMenu,
  applyAgentMode,
  toggleMetricsPanel,
  toggleAiPanel,
  toggleRecording,
  toggleRecordings,
  cancelRecordCountdown,
  openSettings,
  openAuditLog,
  toggleTransferPanel,
  showTransferHistoryMenu,
  toggleTransferPause,
  cancelTransfer,
  revealTransferTarget,
  openTransferTarget,
  refreshTransferPanel,
  beginResumeUpload,
  onResumeFilePicked,
  openNewSessionTab,
} = props.actions;
const recordingActions = { toggleRecording, toggleRecordings, cancelRecordCountdown };

/** 刚打开 SSH 服务器连接时，先提示 AI 助手入口；点击图标或提示按钮打开面板并进入功能引导。 */
function aiEntryEligible(): boolean {
  return (
    props.connected &&
    !props.localUiMode &&
    !props.isLocalMode &&
    !props.isRdpConnection &&
    !props.isVncConnection &&
    !props.isSerialMode &&
    !props.isTelnetMode
  );
}

watch(
  () => [aiEntryEligible(), props.sftpPaneOpen, props.rightPanelView] as const,
  ([eligible, paneOpen, view]) => {
    if (paneOpen && view === "ai") {
      finishAiEntryIntro();
      return;
    }
    if (!eligible) {
      hideAiEntryIntro();
      return;
    }
    openAiEntryIntro();
  },
  { immediate: true },
);

function openAiFromEntry() {
  finishAiEntryIntro();
  toggleAiPanel();
}

onBeforeUnmount(hideAiEntryIntro);

function openForwardManager(mode: "add" | "manage") {
  forwardsMenuOpen.value = false;
  forwardsFocusForm.value = mode === "add";
  forwardsOpen.value = true;
}

// 工具条图标拖动排序：可见性与分组分隔线语义在此，交互逻辑在 useToolbarDrag。
function isToolbarKeyVisible(key: string): boolean {
  return toolbarKeyVisible(key, {
    rdpOrVnc: props.isRdpConnection || props.isVncConnection,
    serial: props.isSerialMode,
    local: props.localUiMode,
    telnet: props.isTelnetMode,
    vnc: props.isVncMode,
  });
}

function toolbarSection(key: string): string {
  return TOOLBAR_SECTIONS[key as ToolbarItemKey] ?? "";
}

const { dragKey, toolbarActionsEl, visibleToolbarKeys, onItemPointerDown, onToolbarKeydown } =
  useToolbarDrag(isToolbarKeyVisible);
</script>

<template>
  <header class="toolbar" :style="toolbarStyle">
    <!-- 连接信息入口：Info 图标按钮紧跟标识区（状态徽章右侧），弹层左对齐锚定。 -->
    <div class="identity-side">
      <div class="identity">
        <span v-if="connection.color" class="connection-color" :style="{ backgroundColor: connection.color }" />
        <!-- 主标题跟随 ConnectingCard 的口径：连接名优先，未命名回退 user@host:port；
             hover 仍可看到技术标识（UUID 只在名称与 host 全缺失时兜底出现）。 -->
        <strong :title="connectionIdentity">{{ connection.name || connectionIdentity }}</strong>
        <span v-if="isRdpConnection || isVncConnection" class="protocol-badge" :class="isRdpConnection ? 'protocol-badge-rdp' : 'protocol-badge-vnc'">
          <WorkbenchGlyph :name="isRdpConnection ? 'protocol-rdp' : 'protocol-vnc'" :size="12" />
          <span class="protocol-badge-label">{{ isRdpConnection ? "RDP" : "VNC" }}</span>
        </span>
        <span v-if="connection.readOnly || connectionReadOnly" class="read-only-badge">{{ t("readOnly") }}</span>
        <span class="session-pill" :class="`session-${sessionStatus}`"><span class="session-dot" aria-hidden="true" />{{ sessionPillText }}<span v-if="sessionStatus === 'reconnecting' && reconnectCountdown" class="session-pill-countdown mono">{{ t("sessionStatus.reconnectCountdown", { seconds: reconnectCountdown.seconds, attempt: reconnectCountdown.attempt }) }}</span></span>
      </div>
      <ConnectionInfoPopover
        :connection-info-open="connectionInfoOpen"
        :connection="connection"
        :metrics-distro-badge="metricsDistroBadge"
        :connection-auth-method-label="connectionAuthMethodLabel"
        :connection-read-only="connectionReadOnly"
        :connection-latency="connectionLatency"
        :connection-latency-busy="connectionLatencyBusy"
        :connection-latency-failed="connectionLatencyFailed"
        :connected="connected"
        :t="t"
        @update:connectionInfoOpen="(value) => { if (!value) connectionInfoOpen = false; }"
        @toggle="toggleConnectionInfo"
        @measure="measureLatency"
      />
    </div>
    <div ref="toolbarActionsEl" class="toolbar-actions">
      <!-- —— RDP/VNC 独立工具组（不可排序）：与 SSH 工具组互斥。 -->
      <RdpToolbarControls
        v-if="isRdpMode"
        v-model:rdp-scale-mode="rdpScaleMode"
        v-model:rdp-resolution-open="rdpResolutionOpen"
        v-model:rdp-custom-width="rdpCustomWidth"
        v-model:rdp-custom-height="rdpCustomHeight"
        v-model:rdp-paste-open="rdpPasteOpen"
        v-model:rdp-paste-text="rdpPasteText"
        v-model:rdp-file-hint-open="rdpFileHintOpen"
        :t="t"
        :apple-platform="applePlatform"
        :native-file-clipboard="rdpNativeFileClipboard"
        :server-file-clipboard="rdpServerFileClipboard"
        :server-file-clipboard-known="rdpServerFileClipboardKnown"
        :clipboard-enabled="rdpClipboardEnabled"
        :resolution-presets="resolutionPresets"
        :rdp-resizing="rdpResizing"
        :rdp-auto-fit="rdpAutoFit"
        :rdp-desktop-size="rdpDesktopSize"
        :rdp-typing-busy="rdpTypingBusy"
        :rdp-typing-sent="rdpTypingSent"
        :rdp-typing-total="rdpTypingTotal"
        :actions="actions"
      />
      <VncToolbarControls
        v-if="isVncMode"
        v-model:vnc-scale-mode="vncScaleMode"
        v-model:vnc-resolution-open="vncResolutionOpen"
        v-model:vnc-custom-width="vncCustomWidth"
        v-model:vnc-custom-height="vncCustomHeight"
        :t="t"
        :resolution-presets="vncResolutionPresets"
        :vnc-resizing="vncResizing"
        :vnc-can-resize="vncCanResize"
        :vnc-auto-fit="vncAutoFit"
        :vnc-resize-supported="vncResizeSupported"
        :vnc-desktop-size="vncDesktopSize"
        :vnc-read-only="vncReadOnly"
        :actions="actions"
      />
      <!-- —— SSH/本地工具条图标统一走可拖动排序列表；分组分隔线按当前顺序动态穿插。 -->
      <template v-for="(key, index) in visibleToolbarKeys" :key="key">
        <span
          v-if="(index > 0 && toolbarSection(key) !== toolbarSection(visibleToolbarKeys[index - 1])) || (index === 0 && (isRdpConnection || isVncConnection))"
          class="toolbar-separator"
          aria-hidden="true"
        />
        <div
          class="toolbar-item"
          :data-toolbar-key="key"
          :class="{
            'is-sortable': visibleToolbarKeys.length > 1,
            'is-dragging': dragKey === key,
          }"
          @pointerdown.capture="onItemPointerDown($event, key)"
          @keydown="onToolbarKeydown($event, key)"
        >
          <button v-if="key === 'pane-swap'" class="icon-button icon-neutral" :title="paneOrder === 'terminal-left' ? t('moveSftpLeft') : t('moveTerminalLeft')" :aria-label="paneOrder === 'terminal-left' ? t('moveSftpLeft') : t('moveTerminalLeft')" @click="togglePaneOrder"><WorkbenchGlyph name="pane-swap" /></button>
          <button v-else-if="key === 'zoom-out'" class="icon-button" :title="t('terminalFontDecrease')" :aria-label="t('terminalFontDecrease')" @click="adjustTerminalZoom(-1)"><span class="font-step-label" aria-hidden="true">A−</span></button>
          <button v-else-if="key === 'zoom-in'" class="icon-button" :title="t('terminalFontIncrease')" :aria-label="t('terminalFontIncrease')" @click="adjustTerminalZoom(1)"><span class="font-step-label" aria-hidden="true">A+</span></button>
          <SessionMenu
            v-else-if="key === 'session'"
            v-model:session-menu-open="sessionMenuOpen"
            v-model:session-menu-shell-open="sessionMenuShellOpen"
            v-model:session-menu-shell-pick-open="sessionMenuShellPickOpen"
            v-model:local-shell-surface-open="localShellSurfaceOpen"
            :t="t"
            :connection-id="connectionId"
            :connected="connected"
            :local-ui-mode="localUiMode"
            :is-rdp-connection="isRdpConnection"
            :is-vnc-connection="isVncConnection"
            :is-rdp-mode="isRdpMode"
            :is-vnc-mode="isVncMode"
            :is-serial-mode="isSerialMode"
            :is-telnet-mode="isTelnetMode"
            :local-shell-restored="localShellRestored"
            :is-local-mode="isLocalMode"
            :local-shells="localShells"
            :local-shells-loading="localShellsLoading"
            :local-shell-pref="localShellPref"
            :local-shell-integration-pref="localShellIntegrationPref"
            :selected-shell-injectable="selectedShellInjectable"
            :local-shell-cwd-pref="localShellCwdPref"
            :local-shell-env-pref="localShellEnvPref"
            :local-state="localState"
            :can-open-local-tab="canOpenLocalTab"
            :dock-connections="dockConnections"
            :actions="actions"
            @open-import="importPanelOpen = true"
          />
          <button v-else-if="key === 'serial-upload'" class="icon-button icon-emerald" :title="t('serial.upload.open')" :aria-label="t('serial.upload.open')" :disabled="serialUploadBusy" @click="serialUploadDialogOpen = true"><WorkbenchGlyph name="upload-file" /></button>
          <button v-else-if="key === 'reconnect'" class="icon-button icon-emerald" :title="t('reconnect')" :aria-label="t('reconnect')" :disabled="terminalState === 'connecting' && !reconnectPending" @click="reconnectNow"><WorkbenchGlyph name="reconnect" /></button>
          <button v-else-if="key === 'sudo'" class="icon-button icon-emerald" :title="t('sudoRefresh.title')" :aria-label="t('sudoRefresh.title')" :disabled="!connected" @click="sendSudoRefresh"><WorkbenchGlyph name="sudo-shield" /></button>
          <div v-else-if="key === 'forwards'">
            <Popover :open="forwardsMenuOpen" @update:open="(open) => { if (!open) forwardsMenuOpen = false; }">
              <PopoverAnchor as-child>
                <button
                  class="icon-button forward-toolbar-button"
                  :class="forwards.summary.value.running ? 'icon-cyan is-active' : 'icon-cyan'"
                  :title="t('forwards.title')"
                  :aria-label="t('forwards.title')"
                  :aria-pressed="forwardsMenuOpen"
                  :disabled="!connectionId"
                  @pointerdown.stop
                  @click.stop="toggleForwardsMenu"
                >
                  <WorkbenchGlyph name="forwards" />
                  <span v-if="forwards.summary.value.running" class="toolbar-count">{{ forwards.summary.value.running }}</span>
                </button>
              </PopoverAnchor>
              <PopoverContent class="popover forward-menu-popover" align="end" :side-offset="5">
                <PortForwardMenu :controller="forwards" :t="t" @add="openForwardManager('add')" @manage="openForwardManager('manage')" />
              </PopoverContent>
            </Popover>
          </div>
          <QuickCommandsMenu
            v-else-if="key === 'quick-commands'"
            v-model:quick-menu-open="quickMenuOpen"
            :t="t"
            :connected="connected"
            :quick-commands="quickCommands"
            :quick-groups="quickGroups"
            :quick-saving="quickSaving"
            :quick-importing="quickImporting"
            :actions="actions"
          />
          <button v-else-if="key === 'batch-send'" class="icon-button icon-neutral" :class="{ 'is-active': batchSendBarOpen }" :title="t('batchSendTitle')" :aria-label="t('batchSendTitle')" :aria-pressed="batchSendBarOpen" :disabled="!connected" @click="toggleBatchBar"><WorkbenchGlyph name="batch-send" /></button>
          <div v-else-if="key === 'agent'">
            <Popover :open="agentModeOpen" @update:open="(open) => { if (!open) agentModeOpen = false; }">
              <PopoverAnchor as-child>
                <button class="icon-button" :class="agentMode === 'off' ? 'icon-neutral' : 'icon-emerald is-active'" :title="t('agentTerminalQuickHint')" :aria-label="t('agentTerminalQuickHint')" :aria-pressed="agentMode !== 'off'" :disabled="!connected" @pointerdown.stop @click.stop="toggleAgentModeMenu"><WorkbenchGlyph name="agent" /></button>
              </PopoverAnchor>
              <PopoverContent class="popover agent-mode-popover" align="end" :side-offset="5">
                <h3>{{ t("agentTerminalSection") }}</h3>
                <label v-for="mode in AGENT_MODES" :key="mode" class="agent-mode-option">
                  <input type="radio" name="agent-mode" :checked="agentMode === mode" :disabled="agentModeBusy" @change="applyAgentMode(mode)" />
                  <span>{{ t(`agentTerminal${mode === "off" ? "Off" : mode === "auto" ? "Auto" : "Strict"}`) }}</span>
                </label>
                <p class="muted agent-mode-note">{{ agentModeHint }}</p>
              </PopoverContent>
            </Popover>
          </div>
          <RecordingMenu
            v-else-if="key === 'record'"
            :t="t"
            :can-record="!!recordingTarget"
            :recording-active="recordingActive"
            :record-countdown="recordCountdown"
            :recording-elapsed-sec="recordingElapsedSec"
            :recordings-count="recordingsCount"
            :recordings-open="recordingsOpen"
            :actions="recordingActions"
          />
          <button v-else-if="key === 'metrics'" class="icon-button icon-emerald" :class="{ 'is-active': sftpPaneOpen && rightPanelView === 'metrics' }" :title="t('metrics')" :aria-label="t('metrics')" :aria-pressed="sftpPaneOpen && rightPanelView === 'metrics'" :disabled="!connected" @click="toggleMetricsPanel"><WorkbenchGlyph name="metrics" /></button>
          <button v-else-if="key === 'docker'" class="icon-button icon-blue" :class="{ 'is-active': dockerPaneOpen }" :title="t('docker.toolbarTitle')" :aria-label="t('docker.toolbarTitle')" :aria-pressed="dockerPaneOpen" @click.stop="toggleDockerPane"><DockerWhaleLogo /></button>
          <button v-else-if="key === 'transfers'" class="icon-button icon-blue" :title="t('transfers')" :aria-label="t('transfers')" @pointerdown.stop @click.stop="toggleTransferPanel"><WorkbenchGlyph name="transfers" /><span v-if="activeTransfers" class="activity-dot" /></button>
          <template v-else-if="key === 'ai'">
            <button class="icon-button icon-violet" :class="{ 'is-active': sftpPaneOpen && rightPanelView === 'ai', 'ai-entry-target': aiEntryIntroOpen }" :title="t('aiPanel.title')" :aria-label="t('aiPanel.title')" :aria-pressed="sftpPaneOpen && rightPanelView === 'ai'" :disabled="(!connected && !localUiMode) || isTelnetMode || isSerialMode" @click="openAiFromEntry"><Bot :size="16" /></button>
            <div v-if="aiEntryIntroOpen" class="ai-entry" role="status">
              <div class="ai-entry-head">
                <span>1 / 4</span>
                <button class="icon-button compact" :title="t('close')" :aria-label="t('close')" @click.stop="dismissAiEntryIntro"><X :size="12" /></button>
              </div>
              <strong>{{ t("aiPanel.title") }}</strong>
              <p>{{ t("aiPanel.guide.entry") }}</p>
              <button class="ai-entry-btn" @click.stop="openAiFromEntry">{{ t("open") }}</button>
            </div>
          </template>
          <button v-else-if="key === 'sftp'" class="icon-button icon-cyan" :class="{ 'is-active': sftpPaneOpen && sftpViewActive }" :title="sftpPaneOpen && sftpViewActive ? t('sftpPane.close') : t('sftpPane.open')" :aria-label="sftpPaneOpen && sftpViewActive ? t('sftpPane.close') : t('sftpPane.open')" :aria-pressed="sftpPaneOpen && sftpViewActive" @click="toggleSftpPane"><WorkbenchGlyph :name="sftpPaneOpen && sftpViewActive ? 'panel-close' : 'panel-sftp'" /></button>
          <button v-else-if="key === 'audit'" class="icon-button icon-amber" :title="t('auditLog.title')" :aria-label="t('auditLog.title')" @click="openAuditLog"><WorkbenchGlyph name="audit" /></button>
          <button v-else-if="key === 'settings'" class="icon-button icon-violet" :title="t('settings')" :aria-label="t('settings')" @click="openSettings"><WorkbenchGlyph name="settings" /></button>
        </div>
      </template>
    </div>
    <!-- 传输弹层单实例：Popover 挂在 header 层，锚点是工具条右缘下的隐形
         定位点（.transfer-popover-anchor，固定定位不随工具条高度变化）；
         工具条的传输按钮只是 toggleTransferPanel 的普通开关，共享锚点让同
         一个弹层在工具条下方弹出（内容单拷贝零复制）。 -->
    <TransferPopover
      :transfer-panel-open="transferPanelOpen"
      :transfer-list="transferList"
      :transfer-history="transferHistory"
      :resumable-tasks="resumableTasks"
      :folder-upload-progress="folderUploadProgress"
      :file-batch-progress="fileBatchProgress"
      :paused-task-ids="pausedTaskIds"
      :transfer-speeds="transferSpeeds"
      :transfer-history-menu="transferHistoryMenu"
      :transfer-history-loading="transferHistoryLoading"
      :transfer-history-failed="transferHistoryFailed"
      :resumable-loading="resumableLoading"
      :folder-upload-percent="folderUploadPercent"
      :batch-upload-percent="batchUploadPercent"
      :format-bytes="formatBytes"
      :transfer-percent="transferPercent"
      :transfer-shown-bytes="transferShownBytes"
      :transfer-pausable="transferPausable"
      :t="t"
      @update:transferPanelOpen="(value) => { if (!value && !transferHistoryMenu) transferPanelOpen = false; }"
      @close-history-menu="emit('close-history-menu')"
      @show-history-menu="showTransferHistoryMenu"
      @toggle-pause="toggleTransferPause"
      @cancel="cancelTransfer"
      @reveal="revealTransferTarget"
      @open-file="openTransferTarget"
      @refresh="refreshTransferPanel"
      @open-clear="transferHistoryClearOpen = true"
      @begin-resume="beginResumeUpload"
      @resume-picked="onResumeFilePicked"
    />
  </header>
</template>

<style scoped>
/* 工具栏 A+/A- 字号步进按钮（复用 Ctrl+滚轮的 clampFontSize 语义） */
.font-step-label { font-size: 11px; font-weight: 600; line-height: 1; letter-spacing: 0; }
/* 录制中图标按钮（原 App.vue scoped 样式随 DOM 迁入）。 */
.is-recording { color: var(--destructive); }
/* 终端 MCP 模式快速开关（工具栏弹出层，与设置弹窗共用三档文案；根规则见 style.css 全局） */
.agent-mode-popover h3 { margin: 4px 0 8px; font-size: 12px; }
.agent-mode-option { display: flex; align-items: center; gap: 8px; padding: 4px 0; font-size: 12px; cursor: pointer; }
.agent-mode-note { margin: 8px 0 0; font-size: 11px; }
</style>
