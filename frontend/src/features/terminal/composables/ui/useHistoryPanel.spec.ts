// useHistoryPanel 按键接线回归：Enter 恒由面板消费（仅回填、不执行），
// Tab 在命令行路径放行给 shell 补全。纯逻辑映射在 historyPanel.spec，
// 这里锁住「面板按键消费返回值」这一层——它决定 useTerminalKeys 是否把键
// 放进 xterm（返回 false 会把回车发往 PTY 直接执行命令）。
import { describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { useHistoryPanel } from "./useHistoryPanel";

function setup(
  history: () => readonly string[] = () => ["git status", "ls"],
  pendingLine: () => string = () => "ls",
  readEcho: () => string | null = () => null,
) {
  const replaceTerminalLineWith = vi.fn();
  const terminal = { buffer: { active: { type: "normal" } }, focus: vi.fn() };
  const historyPanel = useHistoryPanel({
    terminal: () => terminal as never,
    commandHistory: history,
    commandHistoryTimes: () => ({}),
    commandHistoryMeta: () => ({}),
    getPendingTerminalInput: () => pendingLine(),
    getSessionId: () => undefined,
    isLocalMode: () => true,
    commandRunning: () => false,
    terminalTransferBusy: () => false,
    completionOpen: () => false,
    suggestionOpen: () => false,
    quickSelectOpen: () => false,
    searchOpen: () => false,
    interactivePromptPending: () => false,
    terminalMenuOpen: ref(false),
    loadRemoteShellHistory: vi.fn(),
    replaceTerminalLineWith,
    readEchoTextBeforeCursor: () => readEcho(),
    readTerminalSuggestionAnchor: () => ({ x: 0, y: 100, cellHeight: 17, cellWidth: 8 }),
    hideGhostSuggestion: vi.fn(),
    closeSuggestions: vi.fn(),
    dismissPromptHints: vi.fn(),
  });
  return { historyPanel, terminal, replaceTerminalLineWith };
}

function keydown(key: string): KeyboardEvent {
  return { type: "keydown", key, isComposing: false, keyCode: key === "Enter" ? 13 : key === "Tab" ? 9 : 0 } as KeyboardEvent;
}

describe("handleHistoryPanelKey (Enter 仅回填)", () => {
  it("swallows Enter and closes without sending it to the shell", () => {
    const { historyPanel, terminal } = setup();
    historyPanel.openHistoryPanel();
    expect(historyPanel.historyPanelOpen.value).toBe(true);
    // true = 消费：useTerminalKeys 不会把 Enter 交给 xterm，命令只留在输入行。
    expect(historyPanel.handleHistoryPanelKey(keydown("Enter"))).toBe(true);
    expect(historyPanel.historyPanelOpen.value).toBe(false);
    expect(terminal.focus).toHaveBeenCalled();
  });

  it("still lets Tab through to shell completion from the terminal path", () => {
    const { historyPanel } = setup();
    historyPanel.openHistoryPanel();
    // false = 放行：面板收起，Tab 交给 shell 原生补全（不是回填执行）。
    expect(historyPanel.handleHistoryPanelKey(keydown("Tab"))).toBe(false);
    expect(historyPanel.historyPanelOpen.value).toBe(false);
  });

  it("consumes Enter from the search box as well", () => {
    const { historyPanel } = setup();
    historyPanel.openHistoryPanel(true);
    expect(historyPanel.handleHistoryPanelKey(keydown("Enter"), true)).toBe(true);
    expect(historyPanel.historyPanelOpen.value).toBe(false);
  });
});

describe("面板开启期间远端历史异步到达", () => {
  it("refreshes entries in place without resetting the highlighted entry or the input line", async () => {
    const history = ref<string[]>(["ls -la"]);
    const { historyPanel, replaceTerminalLineWith } = setup(() => history.value);
    historyPanel.openHistoryPanel();
    expect(historyPanel.historyPanelEntries.value.map((entry) => entry.command)).toEqual(["ls -la"]);
    // 打开时回填最新一条（一次整行替换）。
    expect(replaceTerminalLineWith).toHaveBeenCalledTimes(1);

    // 远端 shell 历史导入完成：新条目即时出现在已打开的面板里。
    history.value = ["new-remote", "ls -la"];
    await nextTick();
    expect(historyPanel.historyPanelEntries.value.map((entry) => entry.command)).toEqual(["ls -la", "new-remote"]);
    // 高亮保持仍存在的 `ls -la`，不再改写输入行（用户可能正在编辑它）。
    expect(historyPanel.historyPanelEntries.value[historyPanel.historyPanelActiveIndex.value].command).toBe("ls -la");
    expect(replaceTerminalLineWith).toHaveBeenCalledTimes(1);
  });

  it("fills the newest imported command when the panel was opened with empty history", async () => {
    const history = ref<string[]>([]);
    const { historyPanel, replaceTerminalLineWith } = setup(() => history.value, () => "");
    historyPanel.openHistoryPanel();
    expect(historyPanel.historyPanelEntries.value).toEqual([]);
    expect(replaceTerminalLineWith).not.toHaveBeenCalled();

    history.value = ["remote-cmd"];
    await nextTick();
    expect(historyPanel.historyPanelEntries.value.map((entry) => entry.command)).toEqual(["remote-cmd"]);
    // 输入行仍是打开前的空行：补一次与「带历史打开」一致的初始回填。
    expect(replaceTerminalLineWith).toHaveBeenCalledWith("remote-cmd", false);
  });

  it("does not overwrite the input line when the user edited it via readline keys the model misses", async () => {
    const history = ref<string[]>([]);
    let screen = "❯ ";
    const { historyPanel, replaceTerminalLineWith } = setup(() => history.value, () => "", () => screen);
    historyPanel.openHistoryPanel();
    // Alt+./Ctrl+Y 一类编辑只改屏幕、不改 pendingTerminalInput。
    screen = "❯ previous-arg";
    history.value = ["remote-cmd"];
    await nextTick();
    expect(historyPanel.historyPanelEntries.value.map((entry) => entry.command)).toEqual(["remote-cmd"]);
    expect(replaceTerminalLineWith).not.toHaveBeenCalled();
  });
});
