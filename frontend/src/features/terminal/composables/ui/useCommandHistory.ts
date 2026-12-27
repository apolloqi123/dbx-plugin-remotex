import { computed, ref } from "vue";
import { pluginStore } from "../../../../shared/lib/pluginStore";
import { randomUUID } from "../../../../shared/lib/uuid";
import { rpc } from "../../../../shared/lib/rpc";
import { settingsPreferences } from "../../../settings/lib/settingsPreferences";
import {
  mergeShellHistoryEntries,
  parseShellHistoryEntries,
  persistableCommandHistoryBuckets,
  pushCommandHistory,
  sanitizeCommandHistoryBuckets,
  sanitizeCommandHistoryLimit,
  stripTruncatedShellHead,
  trimCommandHistoryBuckets,
  pruneHistoryCountsBuckets,
  recordHistoryCount,
  sanitizeHistoryCountsBuckets,
  trimHistoryCountsBuckets,
} from "../../lib/panels/commandHistory";
import {
  persistableHistoryMetaBuckets,
  pruneHistoryTimesBuckets,
  recordHistoryMeta,
  recordHistoryTime,
  sanitizeHistoryMetaBuckets,
  sanitizeHistoryTimesBuckets,
  type HistoryMetaRow,
} from "../../lib/panels/historyPanel";

// 命令历史按作用域隔离（scope = 连接 id；本地/串口终端各占固定桶）：↑ history
// 面板/建议/ghost/命令弹窗只读当前作用域的桶，多终端（多连接）历史不再互串
// ——以终端的历史为准。三个 pluginStore 键保持单键（宿主 storage 无列键、
// 按连接动态键不可声明，同 ssh-docker-engine 先例），值内分桶；旧版全局环
// 一次性迁入 local 桶，SSH 连接以各自 shell 历史文件回填（loadRemoteShellHistory）。
const HISTORY_SCOPE_LOCAL = "local";
const HISTORY_SCOPE_SERIAL = "serial";
const COMMAND_HISTORY_KEY = "ssh-command-history";
const COMMAND_HISTORY_TIMES_KEY = "ssh-command-history-times";
const COMMAND_HISTORY_META_KEY = "ssh-command-history-meta";
const COMMAND_HISTORY_COUNTS_KEY = "ssh-command-history-counts";
const EMPTY_HISTORY_RING: string[] = [];
const EMPTY_HISTORY_TIMES: Record<string, number> = {};
const EMPTY_HISTORY_META: Record<string, HistoryMetaRow> = {};
const EMPTY_HISTORY_COUNTS: Record<string, number> = {};
// 远端历史导入尚未成功时(首次拉取赶上会话未就绪/超时),面板下次打开会再试
// 一次;loadRemoteShellHistory 按会话去重,成功过即跳过。
const REMOTE_HISTORY_FETCH_LIMIT = 500;

export function useCommandHistory(options: {
  getConnectionId: () => string;
  getSerialSessionId: () => string | undefined;
}) {
  const { getConnectionId, getSerialSessionId } = options;

  // scope 引用后段声明的 connectionId/serialSession——可写 computed 惰性求值，
  // 首读在挂载后，无 TDZ 问题（watch 则必须放 setup 尾部，同 promptHints 先例）。
  const historyScope = computed(
    () => getConnectionId() || (getSerialSessionId() ? HISTORY_SCOPE_SERIAL : HISTORY_SCOPE_LOCAL),
  );
  // 历史显示条数（issue #192）：命令环上限，设置弹窗可配（10..1000，默认 100）。
  // 权威态 = settingsPreferences store（唯一落盘点；设置弹窗与 App 共享同一
  // ref）；本组合式函数在采集口 pushCommandHistory / 水合 sanitize / shell
  // 历史合并 mergeShellHistory 三处穿参，收紧时各桶立即裁剪并落盘。
  const commandHistoryLimit = settingsPreferences.commandHistoryLimit;

  // —— 三键均为单键分桶档（值内 Record<scope, …>）：读档经 *Buckets sanitize
  // （旧版全局档一次性迁入 local 桶），写档逐桶过滤/修剪后整表落盘。——
  function loadCommandHistoryBuckets(): Record<string, string[]> {
    try {
      return sanitizeCommandHistoryBuckets(JSON.parse(pluginStore.getItem(COMMAND_HISTORY_KEY) || "null"), { legacyScope: HISTORY_SCOPE_LOCAL }, commandHistoryLimit.value);
    } catch {
      return {};
    }
  }

  function loadCommandHistoryTimesBuckets(): Record<string, Record<string, number>> {
    try {
      return sanitizeHistoryTimesBuckets(JSON.parse(pluginStore.getItem(COMMAND_HISTORY_TIMES_KEY) || "null"), { legacyScope: HISTORY_SCOPE_LOCAL }, commandHistoryLimit.value);
    } catch {
      return {};
    }
  }

  function loadCommandHistoryMetaBuckets(): Record<string, Record<string, HistoryMetaRow>> {
    try {
      return sanitizeHistoryMetaBuckets(JSON.parse(pluginStore.getItem(COMMAND_HISTORY_META_KEY) || "null"), { legacyScope: HISTORY_SCOPE_LOCAL }, commandHistoryLimit.value);
    } catch {
      return {};
    }
  }

  function loadCommandHistoryCountsBuckets(): Record<string, Record<string, number>> {
    try {
      return sanitizeHistoryCountsBuckets(JSON.parse(pluginStore.getItem(COMMAND_HISTORY_COUNTS_KEY) || "null"), { legacyScope: HISTORY_SCOPE_LOCAL }, commandHistoryLimit.value);
    } catch {
      return {};
    }
  }

  const historyBuckets = ref<Record<string, string[]>>(loadCommandHistoryBuckets());
  const historyTimeBuckets = ref<Record<string, Record<string, number>>>(loadCommandHistoryTimesBuckets());
  const historyMetaBuckets = ref<Record<string, Record<string, HistoryMetaRow>>>(loadCommandHistoryMetaBuckets());
  // 频次表：命令 → 累计执行次数（对标 motty Entry.Count），建议/历史面板排序用。
  const historyCountBuckets = ref<Record<string, Record<string, number>>>(loadCommandHistoryCountsBuckets());
  // 当前作用域的活跃视图（可写 computed）：采集/清空/回填照旧写这三个名字，
  // 落点即当前连接的桶；缺桶时返回稳定空对象，避免消费方被新引用反复触发。
  const commandHistory = computed<string[]>({
    get: () => historyBuckets.value[historyScope.value] ?? EMPTY_HISTORY_RING,
    set: (next) => {
      historyBuckets.value = { ...historyBuckets.value, [historyScope.value]: next };
    },
  });
  // 命令 → 最近执行时刻（Warp 式 history 面板相对时间的数据面），与命令环同采集口推进。
  const commandHistoryTimes = computed<Record<string, number>>({
    get: () => historyTimeBuckets.value[historyScope.value] ?? EMPTY_HISTORY_TIMES,
    set: (next) => {
      historyTimeBuckets.value = { ...historyTimeBuckets.value, [historyScope.value]: next };
    },
  });
  // 富元数据映射（批 4d，Warp command search 同位）：命令 → {时长, 退出码}，
  // OSC 633 D 帧写入；并行结构与时间映射同款，随其持久化。
  const commandHistoryMeta = computed<Record<string, HistoryMetaRow>>({
    get: () => historyMetaBuckets.value[historyScope.value] ?? EMPTY_HISTORY_META,
    set: (next) => {
      historyMetaBuckets.value = { ...historyMetaBuckets.value, [historyScope.value]: next };
    },
  });
  // 频次视图（当前作用域）：建议/面板排序与右侧次数徽标用。
  const commandHistoryCounts = computed<Record<string, number>>({
    get: () => historyCountBuckets.value[historyScope.value] ?? EMPTY_HISTORY_COUNTS,
    set: (next) => {
      historyCountBuckets.value = { ...historyCountBuckets.value, [historyScope.value]: next };
    },
  });
  // 命令历史浏览态（命令弹窗 ↑↓）；index 为 -1 表示未在浏览历史，作用域切换时作废。
  const commandHistoryIndex = ref(-1);
  const commandHistoryBackup = ref("");

  function applyCommandHistoryLimit(next: number) {
    const limit = sanitizeCommandHistoryLimit(next);
    // 偏好权威 = settingsPreferences store（唯一落盘点；App/设置弹窗共享）。
    settingsPreferences.setCommandHistoryLimit(limit);
    commandHistoryLimit.value = limit;
    // 收紧立即生效：各桶裁到新上限（最新在前，裁最旧），times/meta 以命令环
    // 为准的修剪在随后 persist 中自然跟进。
    historyBuckets.value = trimCommandHistoryBuckets(historyBuckets.value, limit);
    historyCountBuckets.value = trimHistoryCountsBuckets(historyCountBuckets.value, historyBuckets.value);
    persistCommandHistory();
    persistCommandHistoryTimes();
    persistCommandHistoryMeta();
    persistCommandHistoryCounts();
  }

  function persistCommandHistory() {
    try {
      // 逐桶过滤：疑似内嵌凭据 / 超长 / 多行的命令只留在内存，不写持久层。
      pluginStore.setItem(COMMAND_HISTORY_KEY, JSON.stringify(persistableCommandHistoryBuckets(historyBuckets.value)));
    } catch {
      // localStorage 不可用时命令历史仅保留在内存中。
    }
  }

  function persistCommandHistoryTimes() {
    try {
      pluginStore.setItem(COMMAND_HISTORY_TIMES_KEY, JSON.stringify(pruneHistoryTimesBuckets(historyTimeBuckets.value, historyBuckets.value)));
    } catch {
      // 存储不可用时时间戳仅保留在内存中（面板回退为不显示时间）。
    }
  }

  function persistCommandHistoryMeta() {
    try {
      pluginStore.setItem(COMMAND_HISTORY_META_KEY, JSON.stringify(persistableHistoryMetaBuckets(historyMetaBuckets.value, historyBuckets.value)));
    } catch {
      // 存储不可用时元数据仅保留在内存中（面板回退为不显示时长/退出码）。
    }
  }

  function persistCommandHistoryCounts() {
    try {
      pluginStore.setItem(COMMAND_HISTORY_COUNTS_KEY, JSON.stringify(pruneHistoryCountsBuckets(historyCountBuckets.value, historyBuckets.value)));
    } catch {
      // 存储不可用时频次仅保留在内存中。
    }
  }

  /**
   * 终端命令历史的统一采集口：命令环 + 执行时间映射同步推进、一并持久化。
   * 五个采集点（trackPendingInput 回车行兜底 / OSC 633 E 帧 / 命令弹窗
   * 批量发送 / 建议自动执行）共用，保证环与时间映射不漂移。
   */
  function pushTerminalCommandHistory(command: string) {
    commandHistory.value = pushCommandHistory(commandHistory.value, command, commandHistoryLimit.value);
    // 时间/元数据映射与命令环同容量（设置可配 10..1000）：固定 100 会让
    // 调大环上限后第 101 条起的老命令丢相对时间/时长/退出码列。
    commandHistoryTimes.value = recordHistoryTime(commandHistoryTimes.value, command, Date.now(), commandHistoryLimit.value);
    commandHistoryCounts.value = recordHistoryCount(commandHistoryCounts.value, command);
    persistCommandHistory();
    persistCommandHistoryTimes();
    persistCommandHistoryCounts();
  }

  /** OSC 633 D 帧归档：命令 → {时长, 退出码}，合并写（两值分帧到达），随
   *  时间映射同款存续集淘汰 + 持久化。 */
  function recordCommandExecutionMeta(command: string, patch: Partial<HistoryMetaRow>) {
    commandHistoryMeta.value = recordHistoryMeta(
      commandHistoryMeta.value,
      command,
      patch,
      new Set(commandHistory.value),
      commandHistoryLimit.value,
    );
    persistCommandHistoryMeta();
  }

  // —— 远端 shell 历史导入(↑ history 面板内容对齐 shell)——插件自采集只覆盖
  // 本会话键入的命令;连接建立后经 ssh/exec(非交互通道,不进终端视图、不回显)
  // 拉取远端历史文件存量(~/.bash_history / ~/.zsh_history,HISTFILE 优先),
  // 解析合并进命令环(含历史文件自带的时间戳)。成功过即不再拉;失败(超时/
  // 受限 shell/无历史文件)时移出已加载集合,面板下次打开会再试一次——首次
  // 拉取赶上会话未就绪也不至于永远只有本会话采集。命令兼容 BusyBox tail
  // (无 `--` 分隔符)与未设 HISTFILE 的非交互 shell(~ 展开回落固定文件名)。
  const remoteHistoryLoadedSessions = new Set<string>();

  async function loadRemoteShellHistory(sessionId: string) {
    if (!sessionId || remoteHistoryLoadedSessions.has(sessionId)) return;
    remoteHistoryLoadedSessions.add(sessionId);
    try {
      // 作用域在 await 前锁定：拉取期间切连接时结果仍落回发起时的桶，不会把
      // 远端历史串进新连接的条目里。读取放在 try 内：late 绑定异常时同样走
      // 失败清理，不留下「已加载」假标记。
      const scope = historyScope.value;
      // 多取一行再丢首行：tail 从文件中间截断时首行是半条命令，直接合并会
      // 得到一条缺前半截的坏记录（文件尾部才是最新，丢最旧的半条无损失）。
      const command = `for f in "$HISTFILE" ~/.bash_history ~/.zsh_history ~/.zhistory; do [ -f "$f" ] && { tail -n ${REMOTE_HISTORY_FETCH_LIMIT + 1} "$f"; break; }; done`;
      const result = await rpc<{ success: boolean; output?: string; exitCode?: number }>("ssh/exec", {
        sessionId,
        execId: randomUUID(),
        command,
        sudo: false,
      }, { timeoutMs: 15_000 });
      if (!result?.success || !result.output?.trim()) {
        remoteHistoryLoadedSessions.delete(sessionId);
        return;
      }
      const rawLines = result.output.replace(/\r\n/g, "\n").split("\n");
      if (rawLines.length && rawLines[rawLines.length - 1] === "") rawLines.pop();
      const lines =
        rawLines.length > REMOTE_HISTORY_FETCH_LIMIT ? stripTruncatedShellHead(rawLines) : rawLines;
      const entries = parseShellHistoryEntries(lines.join("\n"));
      if (!entries.length) {
        remoteHistoryLoadedSessions.delete(sessionId);
        return;
      }
      const currentCommands = historyBuckets.value[scope] ?? [];
      const merged = mergeShellHistoryEntries(currentCommands, entries, commandHistoryLimit.value);
      // 先写时间映射再写命令环：面板开启时的就地刷新由命令环变化触发，顺序
      // 反了会先渲染一批「无相对时间」的新条目（直到下次重过滤才补上）。
      // 历史文件自带时间戳（zsh EXTENDED_HISTORY / bash HISTTIMEFORMAT）补进
      // 时间映射：面板相对时间不再只覆盖本插件会话期间执行的命令。取较新的
      // 执行时刻（同一命令可能在其他 shell 里更晚执行过），但拒绝远端时钟
      // 显著超前的时间戳（超前值会让相对时间永远显示为「无」）。
      const now = Date.now();
      const currentTimes = historyTimeBuckets.value[scope] ?? {};
      const nextTimes = { ...currentTimes };
      let timesChanged = false;
      for (const [entryCommand, ts] of Object.entries(merged.times)) {
        if (ts > now + 60_000) continue;
        const previous = nextTimes[entryCommand];
        if (previous === undefined || ts > previous) {
          nextTimes[entryCommand] = ts;
          timesChanged = true;
        }
      }
      if (timesChanged) historyTimeBuckets.value = { ...historyTimeBuckets.value, [scope]: nextTimes };
      // 环满时合并只换条目、长度不变：逐项比对，别用长度判断是否要落盘。
      const ringChanged =
        merged.commands.length !== currentCommands.length ||
        merged.commands.some((command, index) => command !== currentCommands[index]);
      if (ringChanged) historyBuckets.value = { ...historyBuckets.value, [scope]: merged.commands };
      if (ringChanged) persistCommandHistory();
      if (timesChanged) persistCommandHistoryTimes();
    } catch {
      // 通道不可用/超时:静默降级;移出集合允许面板下次打开时重试。
      remoteHistoryLoadedSessions.delete(sessionId);
    }
  }

  return {
    historyScope,
    commandHistoryLimit,
    applyCommandHistoryLimit,
    commandHistory,
    commandHistoryTimes,
    commandHistoryMeta,
    commandHistoryCounts,
    commandHistoryIndex,
    commandHistoryBackup,
    persistCommandHistory,
    persistCommandHistoryTimes,
    pushTerminalCommandHistory,
    recordCommandExecutionMeta,
    loadRemoteShellHistory,
  };
}
