// useCommandHistory 数据面回归：远端 shell 历史导入（作用域锁定 / 时间戳补全 /
// tail 截断半行丢弃）与 times/meta 容量跟命令环上限一致。纯解析/合并规则在
// lib/panels/commandHistory.spec 与 historyPanel.spec，这里锁 composable 的接线。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { settingsPreferences } from "../../../settings/lib/settingsPreferences";

const { store, rpcMock } = vi.hoisted(() => ({
  store: {
    getItem: vi.fn((): string | null => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
  rpcMock: vi.fn(),
}));

vi.mock("../../../../shared/lib/pluginStore", () => ({ pluginStore: store }));
vi.mock("../../../../shared/lib/rpc", () => ({ rpc: rpcMock }));
vi.mock("../../../../shared/lib/uuid", () => ({ randomUUID: () => "exec-1" }));

import { useCommandHistory } from "./useCommandHistory";

function createHistory(getConnectionId: () => string) {
  return useCommandHistory({ getConnectionId, getSerialSessionId: () => undefined });
}

function zshHistory(...commands: Array<[number, string]>): string {
  return commands.map(([ts, command]) => `: ${ts}:0;${command}`).join("\n") + "\n";
}

beforeEach(() => {
  store.getItem.mockReset().mockReturnValue(null);
  store.setItem.mockReset();
  rpcMock.mockReset();
  settingsPreferences.setCommandHistoryLimit(100);
});

describe("times/meta 容量跟命令环上限（issue #192）", () => {
  it("keeps time entries beyond 100 when the ring limit is raised", () => {
    settingsPreferences.setCommandHistoryLimit(1000);
    const history = createHistory(() => "conn-1");
    for (let i = 0; i < 150; i += 1) history.pushTerminalCommandHistory(`cmd-${i}`);
    expect(history.commandHistory.value).toHaveLength(150);
    // 固定 100 会让第 101 条起的老命令丢相对时间列。
    expect(Object.keys(history.commandHistoryTimes.value)).toHaveLength(150);
  });

  it("follows a lowered limit too", () => {
    settingsPreferences.setCommandHistoryLimit(10);
    const history = createHistory(() => "conn-1");
    for (let i = 0; i < 12; i += 1) history.pushTerminalCommandHistory(`cmd-${i}`);
    expect(history.commandHistory.value).toHaveLength(10);
    expect(Object.keys(history.commandHistoryTimes.value)).toHaveLength(10);
  });
});

describe("loadRemoteShellHistory", () => {
  it("merges remote history and its timestamps into the captured scope only", async () => {
    const connectionId = ref("conn-1");
    const history = createHistory(() => connectionId.value);
    let resolveRpc: ((value: unknown) => void) | undefined;
    rpcMock.mockImplementation(() => new Promise((resolve) => { resolveRpc = resolve; }));

    const pending = history.loadRemoteShellHistory("sess-1");
    // 拉取途中切到另一条连接：结果必须落回发起时的桶。
    connectionId.value = "conn-2";
    resolveRpc?.({ success: true, output: zshHistory([1700000000, "ls -la"], [1700000005, "pwd"]) });
    await pending;

    expect(history.commandHistory.value).toEqual([]);
    connectionId.value = "conn-1";
    expect(history.commandHistory.value).toEqual(["pwd", "ls -la"]);
    expect(history.commandHistoryTimes.value).toEqual({ "ls -la": 1700000000000, pwd: 1700000005000 });
  });

  it("drops the partial first line when tail truncated the file", async () => {
    settingsPreferences.setCommandHistoryLimit(1000);
    const history = createHistory(() => "conn-1");
    const lines = Array.from({ length: 501 }, (_, i) => `cmd-${i}`);
    rpcMock.mockResolvedValue({ success: true, output: `${lines.join("\n")}\n` });

    await history.loadRemoteShellHistory("sess-1");

    // 多取一行后丢首行：cmd-0 是 tail 截断产生的半条记录候选，不能入史。
    expect(history.commandHistory.value).toContain("cmd-1");
    expect(history.commandHistory.value).not.toContain("cmd-0");
    expect(history.commandHistory.value).toHaveLength(500);
    // 最新的远端命令在最前。
    expect(history.commandHistory.value[0]).toBe("cmd-500");
  });

  it("keeps live timestamps over imported ones", async () => {
    const history = createHistory(() => "conn-1");
    history.pushTerminalCommandHistory("pwd");
    const live = history.commandHistoryTimes.value.pwd;
    rpcMock.mockResolvedValue({ success: true, output: zshHistory([1700000000, "pwd"]) });

    await history.loadRemoteShellHistory("sess-1");

    expect(history.commandHistoryTimes.value.pwd).toBe(live);
  });

  it("does not refetch a session that already loaded", async () => {
    const history = createHistory(() => "conn-1");
    rpcMock.mockResolvedValue({ success: true, output: zshHistory([1700000000, "ls"]) });

    await history.loadRemoteShellHistory("sess-1");
    await history.loadRemoteShellHistory("sess-1");

    expect(rpcMock).toHaveBeenCalledTimes(1);
  });

  it("allows a retry after a failed fetch", async () => {
    const history = createHistory(() => "conn-1");
    rpcMock.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ success: true, output: zshHistory([1700000000, "ls"]) });

    await history.loadRemoteShellHistory("sess-1");
    await history.loadRemoteShellHistory("sess-1");

    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(history.commandHistory.value).toEqual(["ls"]);
  });
});
