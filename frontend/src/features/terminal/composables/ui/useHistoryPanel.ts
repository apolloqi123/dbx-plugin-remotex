import { getCurrentScope, onScopeDispose, ref, watch, type Ref } from "vue";
import type { Terminal } from "@xterm/xterm";
import type { SuggestionAnchor } from "../../../../shared/lib/overlayPlacement";
import { extractEchoedCommand } from "../../lib/behavior/terminalEnterCapture";
import { settingsPreferences } from "../../../settings/lib/settingsPreferences";
import {
  canOpenHistoryPanel,
  clampHistoryPanelIndex,
  decorateHistoryEntries,
  filterHistoryEntries,
  historyPanelConfirmConsumesKey,
  moveHistoryPanelIndex,
  resolveHistoryPanelKey,
  type HistoryMetaRow,
  type HistoryPanelEntry,
} from "../../lib/panels/historyPanel";

/** Warp 式 history 面板（↑ 唤起）：commandHistory 过滤结果可视化快速回填，
 *  选中即回填不执行（shell ↑ 语义）。纯逻辑（过滤/键位映射/门判定）在
 *  lib/panels/historyPanel.ts；这里收口状态接线与按键消费，App 只做数据接线。 */
export function useHistoryPanel(options: {
  terminal: () => Terminal | undefined;
  commandHistory: () => readonly string[];
  commandHistoryTimes: () => Readonly<Record<string, number>>;
  commandHistoryMeta: () => Readonly<Record<string, HistoryMetaRow>>;
  commandHistoryCounts?: () => Readonly<Record<string, number>>;
  getPendingTerminalInput: () => string;
  getSessionId: () => string | undefined;
  isLocalMode: () => boolean;
  commandRunning: () => boolean;
  terminalTransferBusy: () => boolean;
  completionOpen: () => boolean;
  suggestionOpen: () => boolean;
  quickSelectOpen: () => boolean;
  searchOpen: () => boolean;
  interactivePromptPending: () => boolean;
  terminalMenuOpen: Ref<boolean>;
  loadRemoteShellHistory: (sessionId: string) => Promise<void>;
  replaceTerminalLineWith: (line: string, pressEnter: boolean) => void;
  readEchoTextBeforeCursor: () => string | null;
  readTerminalSuggestionAnchor: () => SuggestionAnchor | null;
  hideGhostSuggestion: () => void;
  closeSuggestions: () => void;
  dismissPromptHints: () => void;
}) {
  const {
    terminal: terminalGet,
    commandHistory,
    commandHistoryTimes,
    commandHistoryMeta,
    commandHistoryCounts,
    getPendingTerminalInput,
    getSessionId,
    isLocalMode,
    commandRunning,
    terminalTransferBusy,
    completionOpen,
    suggestionOpen,
    quickSelectOpen,
    searchOpen,
    interactivePromptPending,
    terminalMenuOpen,
    loadRemoteShellHistory,
    replaceTerminalLineWith,
    readEchoTextBeforeCursor,
    readTerminalSuggestionAnchor,
    hideGhostSuggestion,
    closeSuggestions,
    dismissPromptHints,
  } = options;

  // 打开即全量视图 + 聚焦面板内搜索框（过滤只认搜索框 query，不读行缓冲——
  // 行缓冲模型在 Ctrl+U/方向键编辑后会残留残影）。打开后焦点留在命令行
  // （#138 交互跟进），↑↓/Enter/Tab/Esc 由 App 的面板分支统一消费；搜索框
  // 点击聚焦后字符键实时过滤，其余按键放行。
  const historyPanelOpen = ref(false);
  // 历史面板功能开关（issue #169）：默认开（现状）；关闭后提示符下的 ↑ 与
  // Ctrl+R / Ctrl+Shift+H 热键都归还远端 shell（↑/Ctrl+R 走 shell 原生历史与
  // 反向搜索），面板整体不可唤起。命令历史采集与建议浮层是独立功能（各有
  // 开关），不受此键影响。偏好权威 = settingsPreferences store（设置弹窗与
  // App 共享同一 ref + 唯一落盘点），此处不再自读 pluginStore。
  const historyPanelEnabled = settingsPreferences.historyPanelEnabled;
  function setHistoryPanelEnabled(next: boolean) {
    settingsPreferences.setHistoryPanelEnabled(next);
  }
  // 热键唤起时置 true（挂载即聚焦搜索框，批 3d）；裸 ↑ 唤起恒 false。
  const historyPanelFocusSearch = ref(false);
  // 面板内搜索框的 query（点击聚焦后打字即过滤；关闭随面板清空）。
  const historyPanelQuery = ref("");
  const historyPanelEntries = ref<HistoryPanelEntry[]>([]);
  const historyPanelActiveIndex = ref(0);
  const historyPanelAnchor = ref<SuggestionAnchor | null>(null);
  // 打开前的输入行快照：选中同步会改写行缓冲，取消导航（Esc / 底部再 ↓）时
  // 原样恢复，等价 shell readline 的历史栈回退。原始屏幕回显也留一份：模型
  // 不跟踪 Alt+./Ctrl+Y 这类 readline 编辑，空历史导入回填前用它判断输入行
  // 是否被用户动过。
  let historyPanelOriginalLine = "";
  let historyPanelOriginalEcho: string | null = null;

  /** 打开门：任一浮层/alternate 屏/命令运行中/传输占用/终端交互提示待答
   *  （issue #150 及其反馈扩展，询问输入/选择场景）时不拦截 ↑。 */
  function historyPanelGateOpen(): boolean {
    return canOpenHistoryPanel({
      completionOpen: completionOpen(),
      suggestionOpen: suggestionOpen(),
      quickSelectOpen: quickSelectOpen(),
      searchOpen: searchOpen(),
      alternateActive: terminalGet()?.buffer.active.type === "alternate",
      commandRunning: commandRunning(),
      transferBusy: terminalTransferBusy(),
      interactivePromptPending: interactivePromptPending(),
    });
  }

  /** focusSearch（批 3d）：热键唤起（⌘⇧H / Ctrl+Shift+H）传 true——打开即
   *  聚焦面板搜索框（Warp Ctrl+R 心智，打字即过滤）；裸 ↑ 唤起不传，焦点留
   *  在命令行（shell ↑ 心智）。两个入口两种心智，互不打断。 */
  function openHistoryPanel(focusSearch = false) {
    if (!terminalGet()) return;
    // 用过即散：面板是引导条教的键位之一，真用过就不再教（持久化旗标）。
    dismissPromptHints();
    terminalMenuOpen.value = false;
    historyPanelFocusSearch.value = focusSearch;
    // 每次打开都是全量视图:清掉上一次的搜索词,不读行缓冲(pendingTerminalInput
    // 是简单字符模型,Ctrl+U/方向键/Ctrl+W 等编辑后会残留残影,曾把面板过滤得
    // 只剩一条)。过滤只走面板内搜索框。
    historyPanelQuery.value = "";
    // 远端历史导入尚未成功时(首次拉取赶上会话未就绪/超时),打开面板顺带重试
    // 一次;loadRemoteShellHistory 按会话去重,成功过即跳过。
    const panelSessionId = getSessionId();
    if (panelSessionId && !isLocalMode()) void loadRemoteShellHistory(panelSessionId);
    const next = decorateHistoryEntries(filterHistoryEntries(commandHistory(), "", undefined, commandHistoryCounts?.() ?? {}), commandHistoryTimes(), commandHistoryMeta(), commandHistoryCounts?.() ?? {});
    historyPanelEntries.value = next;
    // shell ↑ 语义:初始高亮最底部(最新执行的命令),↑ 一直往上翻更旧的;
    // 打开即回填——按下 ↑ 的瞬间输入行就出现最新一条,与 shell 完全一致。
    historyPanelActiveIndex.value = clampHistoryPanelIndex(next.length - 1, next.length);
    // 打开前输入行快照要做屏幕对账（issue #169）：模型行失真（Tab 补全后停在
    // 前缀）时直接存模型行，Esc 取消导航会把 `cd blen` 写回屏幕上本已是
    // `cd blender/` 的行，补全结果被吞。以回显提取的真实行为快照；屏幕不可
    // 测时回落模型行。
    historyPanelOriginalLine = extractEchoedCommand(readEchoTextBeforeCursor(), getPendingTerminalInput()) ?? getPendingTerminalInput();
    historyPanelOriginalEcho = readEchoTextBeforeCursor();
    syncHistoryPanelLine();
    historyPanelAnchor.value = readTerminalSuggestionAnchor();
    hideGhostSuggestion();
    // 装配已完成，监听数据面异步变化安全（见 startHistoryWatch）。
    startHistoryWatch();
    // 与建议/补全浮层互斥：打开时连带关闭结构化补全（含在途结果）并落输入门，
    // 后续选中回填触发的 lineChanged 重调度不再把补全菜单滑到面板之下；开启
    // 期间 onData 键入分流本就不开浮层，两侧单向互斥闭环。
    closeSuggestions();
    historyPanelOpen.value = true;
  }

  function closeHistoryPanel() {
    if (!historyPanelOpen.value) return;
    historyPanelOpen.value = false;
    historyPanelQuery.value = "";
    historyPanelEntries.value = [];
    historyPanelActiveIndex.value = 0;
    historyPanelAnchor.value = null;
    stopHistoryWatchIfIdle();
    terminalGet()?.focus();
  }

  /** 高亮项实时回填输入行（shell ↑ 语义）：光标处内容与面板高亮一致；行内容
   *  已相同时跳过（重复激活/重过滤不产生无谓的擦除重打字节）。悬停不改行——
   *  面板条目不派发悬停激活，选中只认键盘 ↑↓ 与点击。 */
  function syncHistoryPanelLine() {
    const entry = historyPanelEntries.value[historyPanelActiveIndex.value];
    if (!entry || getPendingTerminalInput() === entry.command) return;
    replaceTerminalLineWith(entry.command, false);
  }

  /** 取消导航：恢复打开前的原输入行并收起面板。行未被改写过（无候选/未同步/
   *  用户此后自己在终端打字）时为零字节操作。 */
  function cancelHistoryPanelSelection() {
    if (getPendingTerminalInput() !== historyPanelOriginalLine) replaceTerminalLineWith(historyPanelOriginalLine, false);
    closeHistoryPanel();
  }

  function moveHistoryPanelActive(delta: number) {
    historyPanelActiveIndex.value = moveHistoryPanelIndex(historyPanelActiveIndex.value, delta, historyPanelEntries.value.length);
    syncHistoryPanelLine();
  }

  /** 面板开启期间的过滤联动:只认搜索框 query(点击聚焦后,打字即过滤;终端焦点
   *  路径的打字进命令行,不过滤);重算条目后高亮置底(最新/最相关匹配,shell ↑
   *  语义),锚点跟随光标。syncLine 仅搜索框驱动的重过滤置真——高亮变化同步进
   *  输入行;终端 onData 的无参重算路径不改行(用户正在终端打字,行内容不归
   *  面板管)。 */
  function updateHistoryPanelFilter(syncLine = false) {
    if (!historyPanelOpen.value) return;
    const next = decorateHistoryEntries(filterHistoryEntries(commandHistory(), historyPanelQuery.value, undefined, commandHistoryCounts?.() ?? {}), commandHistoryTimes(), commandHistoryMeta(), commandHistoryCounts?.() ?? {});
    historyPanelEntries.value = next;
    historyPanelActiveIndex.value = clampHistoryPanelIndex(next.length - 1, next.length);
    historyPanelAnchor.value = readTerminalSuggestionAnchor();
    if (syncLine) syncHistoryPanelLine();
  }

  /** 数据面异步变化（首次打开触发的远端 shell 历史导入）后的就地刷新：重算
   *  条目但保持当前高亮项（按命令文本重定位）与输入行不动——导入前用户可能
   *  已经在翻旧条目，不能把选中项重置回最新一条、也不能改写他正在编辑的行。 */
  function refreshHistoryPanelEntries() {
    if (!historyPanelOpen.value) return;
    const hadEntries = historyPanelEntries.value.length > 0;
    const activeCommand = historyPanelEntries.value[historyPanelActiveIndex.value]?.command;
    const next = decorateHistoryEntries(filterHistoryEntries(commandHistory(), historyPanelQuery.value, undefined, commandHistoryCounts?.() ?? {}), commandHistoryTimes(), commandHistoryMeta(), commandHistoryCounts?.() ?? {});
    historyPanelEntries.value = next;
    const kept = activeCommand ? next.findIndex((entry) => entry.command === activeCommand) : -1;
    historyPanelActiveIndex.value = clampHistoryPanelIndex(kept >= 0 ? kept : next.length - 1, next.length);
    historyPanelAnchor.value = readTerminalSuggestionAnchor();
    // 打开时历史为空、输入行仍是打开前的原样：导入到达后补一次回填（等价
    // 于「带着历史打开面板」的初始高亮，见 openHistoryPanel）。模型行不跟踪
    // Alt+./Ctrl+Y 等 readline 编辑，所以同时对照屏幕回显：用户动过行时
    // （模型没变但屏幕变了）不抢。
    const screen = readEchoTextBeforeCursor();
    const lineUntouched =
      getPendingTerminalInput() === historyPanelOriginalLine &&
      (screen === null || historyPanelOriginalEcho === null || screen === historyPanelOriginalEcho);
    if (!hadEntries && next.length > 0 && lineUntouched) syncHistoryPanelLine();
  }

  // 远端历史导入在 openHistoryPanel 里异步触发；结果合并进 commandHistory 后
  // 面板仍开着时要即时可见（否则必须关掉重开才看得到服务器历史）。watcher
  // 在首次打开时才创建：setup 期读 commandHistory 会经 historyScope 触达后段
  // 才安装的 late 绑定（TDZ 保护），必须等装配完成。三个数据面都监听：导入
  // 可能只补时间戳（命令已在环内）而不改命令环。
  let stopHistoryWatch: (() => void) | null = null;
  function startHistoryWatch() {
    stopHistoryWatch?.();
    stopHistoryWatch = watch(
      [() => commandHistory(), () => commandHistoryTimes(), () => commandHistoryMeta(), () => commandHistoryCounts?.() ?? {}],
      () => refreshHistoryPanelEntries(),
      { flush: "sync" },
    );
  }
  function stopHistoryWatchIfIdle() {
    stopHistoryWatch?.();
    stopHistoryWatch = null;
  }
  // 面板开着时组件卸载/HMR：watcher 不随 setup 的 effect scope 自动回收（它
  // 是打开事件里创建的），显式挂到作用域清理上。
  if (getCurrentScope()) onScopeDispose(stopHistoryWatchIfIdle);

  /** 点击路径的选中回填：抹掉当前行缓冲后写入命令文本，不回车（用户可再
   *  编辑/自行执行）。键盘导航路径不再经此——行内容已实时同步，Enter/Tab 在
   *  handleHistoryPanelKey 按焦点来源分流，整行替换会覆盖用户对行的编辑。 */
  function selectHistoryEntry(command: string) {
    closeHistoryPanel();
    replaceTerminalLineWith(command, false);
  }

  /** 面板开启时的按键消费（键位→动作映射在 lib/historyPanel.resolveHistory
   *  PanelKey）：↑↓ 移动并实时同步行、Esc/底部再 ↓ 取消恢复原行，其余按键
   *  放行。Enter 恒由面板消费——行内容已与高亮实时同步，按键只收起面板、
   *  仅回填不执行（再按一次回车才交给 shell，避免浏览历史时误跑命令）；
   *  Tab 在命令行路径放行给 shell 补全，搜索框路径消费并归还终端焦点
   *  （#138 交互跟进）。两侧都不做整行替换——那会覆盖用户对行的编辑。 */
  function handleHistoryPanelKey(event: KeyboardEvent, fromSearchBox = false): boolean {
    if (event.type !== "keydown" || event.isComposing || event.keyCode === 229) return false;
    const action = resolveHistoryPanelKey(event.key, historyPanelActiveIndex.value, historyPanelEntries.value.length);
    if (!action) return false;
    if (action.kind === "move") moveHistoryPanelActive(action.delta);
    else if (action.kind === "stay") {
      // 顶部最旧一条再 ↑：消费按键、停住不回绕也不关面板（readline 到最旧即止；
      // #138 丝滑度 review P0-D——原先落进兜底 else 被当成 close，翻到顶面板
      // 直接消失）。
    }
    else if (action.kind === "fill" || action.kind === "close") {
      closeHistoryPanel();
      return historyPanelConfirmConsumesKey(event.key, fromSearchBox);
    } else if (action.kind === "cancel") cancelHistoryPanelSelection();
    else closeHistoryPanel();
    return true;
  }

  /** 面板搜索框的键盘转发：焦点在输入框时导航/确认/关闭键由 App 的同一
   *  handleHistoryPanelKey 以搜索框路径消费（preventDefault 挡住输入框的
   *  光标移动/焦点转移/表单提交），其余字符键放行进 query。 */
  function handleHistoryPanelPanelKey(event: KeyboardEvent) {
    if (handleHistoryPanelKey(event, true)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  return {
    historyPanelOpen,
    historyPanelEnabled,
    setHistoryPanelEnabled,
    historyPanelFocusSearch,
    historyPanelQuery,
    historyPanelEntries,
    historyPanelActiveIndex,
    historyPanelAnchor,
    historyPanelGateOpen,
    openHistoryPanel,
    closeHistoryPanel,
    updateHistoryPanelFilter,
    selectHistoryEntry,
    handleHistoryPanelKey,
    handleHistoryPanelPanelKey,
  };
}
