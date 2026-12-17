/**
 * AI 助手执行面与 Agent 配置夹具（`ai/*`，无真实 sidecar 时使用）：
 * - `ai/tool/exec|resolve` 按同一权限矩阵模拟直接执行、等待审批、拒绝；
 * - `ai/agents/detect|verify|custom/save|custom/delete` 提供与真实 sidecar
 *   同形的本机 Agent 目录（含安装命令与 ACP 握手状态）和内存自定义条目。
 * 判定刻意简化（只读动词白名单 + 少量灾难性前缀），真实分类器在
 * backend/src/features/mcp/safety。
 */

import { UNHANDLED, type Unhandled } from "./shared";
import { writable } from "./fixture";
import { handleContext, handleSkills } from "./aiContext";

/** 走查断言用：面板发起的每次 exec/resolve 都留档。 */
export const aiToolRequests: Array<Record<string, unknown>> = [];

const pending = new Map<string, { command: string; sessionId: string }>();
let seq = 0;

interface MockCustomAgent {
  id: string;
  name: string;
  command: string;
  args: string;
}

const customAgents: MockCustomAgent[] = [];

interface MockConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: unknown[];
}

const historyByServer = new Map<string, MockConversation[]>();
const MAX_HISTORY_PER_SERVER = 30;

function historyKey(raw: unknown): string {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!key) throw new Error("ai: serverKey is required");
  return key;
}

function messageText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const record = message as { role?: unknown; text?: unknown };
  return typeof record.text === "string" ? record.text.trim() : "";
}

function firstHistoryText(messages: unknown[], role: string): string {
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    if ((message as { role?: unknown }).role !== role) continue;
    const text = messageText(message);
    if (text) return text;
  }
  return "";
}

function collapseWs(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function historyPreview(messages: unknown[]): string {
  const source = firstHistoryText(messages, "user") || firstHistoryText(messages, "assistant");
  return clipText(collapseWs(source), 120);
}

function historyMeta(session: MockConversation) {
  return {
    id: session.id,
    title: session.title,
    preview: historyPreview(session.messages),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
  };
}

function handleHistory(method: string, input: Record<string, unknown>): unknown {
  if (method === "ai/history/list") {
    const key = historyKey(input.serverKey);
    const sessions = [...(historyByServer.get(key) ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
    return { sessions: sessions.map(historyMeta) };
  }
  if (method === "ai/history/get") {
    const key = historyKey(input.serverKey);
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id) throw new Error("ai: invalid conversation id");
    const session = (historyByServer.get(key) ?? []).find((item) => item.id === id) ?? null;
    return { session };
  }
  if (method === "ai/history/save") {
    const key = historyKey(input.serverKey);
    const raw = input.session as Partial<MockConversation> | undefined;
    if (!raw || typeof raw !== "object") throw new Error("ai: invalid session payload");
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id) throw new Error("ai: invalid conversation id");
    const messages = Array.isArray(raw.messages) ? raw.messages : [];
    if (messages.length > 200) throw new Error("ai: a conversation is limited to 200 messages");
    const now = Date.now();
    const createdAt = typeof raw.createdAt === "number" && raw.createdAt > 0 ? raw.createdAt : now;
    const updatedAt =
      typeof raw.updatedAt === "number" && raw.updatedAt > 0 ? Math.max(raw.updatedAt, createdAt) : createdAt;
    const rawTitle = typeof raw.title === "string" ? collapseWs(raw.title) : "";
    const title = clipText(
      rawTitle || collapseWs(firstHistoryText(messages, "user") || firstHistoryText(messages, "assistant")),
      200,
    );
    const session: MockConversation = { id, title, createdAt, updatedAt, messages };
    const sessions = historyByServer.get(key) ?? [];
    const index = sessions.findIndex((item) => item.id === id);
    if (index >= 0) sessions[index] = session;
    else sessions.unshift(session);
    sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    if (sessions.length > MAX_HISTORY_PER_SERVER) sessions.length = MAX_HISTORY_PER_SERVER;
    historyByServer.set(key, sessions);
    return { ok: true, session };
  }
  if (method === "ai/history/delete") {
    const key = historyKey(input.serverKey);
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!id) throw new Error("ai: invalid conversation id");
    const sessions = historyByServer.get(key) ?? [];
    const before = sessions.length;
    const remaining = sessions.filter((item) => item.id !== id);
    if (remaining.length) historyByServer.set(key, remaining);
    else historyByServer.delete(key);
    return { deleted: remaining.length !== before };
  }
  return UNHANDLED;
}

interface MockAgent {
  id: string;
  label: string;
  command: string;
  path: string;
  cliPath: string;
  version: string;
  status: string;
  adapter: boolean;
  reason: string | null;
  installCommand: string;
  custom: boolean;
}

const CATALOG: MockAgent[] = [
  {
    id: "opencode",
    label: "OpenCode",
    command: "/opt/homebrew/bin/opencode acp",
    path: "/opt/homebrew/bin/opencode",
    cliPath: "",
    version: "2.5.1",
    status: "ready",
    adapter: true,
    reason: null,
    installCommand: "npm install -g opencode-ai@latest",
    custom: false,
  },
  {
    id: "claude",
    label: "Claude Code",
    command: "/opt/homebrew/bin/claude",
    path: "/opt/homebrew/bin/claude",
    cliPath: "/opt/homebrew/bin/claude",
    version: "2.1.332",
    status: "missing-adapter",
    adapter: false,
    reason: "adapter-missing",
    installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
    custom: false,
  },
  {
    id: "codex",
    label: "Codex",
    command: "/opt/homebrew/bin/codex",
    path: "/opt/homebrew/bin/codex",
    cliPath: "/opt/homebrew/bin/codex",
    version: "0.172.0",
    status: "missing-adapter",
    adapter: false,
    reason: "adapter-missing",
    installCommand: "npm install -g @agentclientprotocol/codex-acp",
    custom: false,
  },
  {
    id: "antigravity",
    label: "Antigravity CLI",
    command: "agy acp",
    path: "",
    cliPath: "",
    version: "",
    status: "missing",
    adapter: false,
    reason: "not-installed",
    installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    custom: false,
  },
  {
    id: "deepseek",
    label: "DeepSeek Harness",
    command: "dsh --profile acp",
    path: "",
    cliPath: "",
    version: "",
    status: "missing",
    adapter: false,
    reason: "not-installed",
    installCommand: "npm install -g @deepseek-ai/dsh@latest",
    custom: false,
  },
];

function mockAgents(): MockAgent[] {
  const custom = customAgents.map((agent) => ({
    id: agent.id,
    label: agent.name,
    command: [agent.command, agent.args].filter(Boolean).join(" "),
    path: agent.command,
    cliPath: "",
    version: "1.0.0",
    status: "ready",
    adapter: true,
    reason: null,
    installCommand: "",
    custom: true,
  }));
  return [...CATALOG, ...custom];
}

const READ_ONLY_VERBS = new Set([
  "ls", "cat", "head", "tail", "grep", "rg", "ps", "df", "du", "free", "uptime",
  "whoami", "id", "uname", "hostname", "date", "pwd", "wc", "stat", "ss", "netstat",
  "systemctl", "journalctl", "docker",
]);

const DESTRUCTIVE = [/rm\s+-[a-z]*r[a-z]*f?\s+\/(\s|$)/, /mkfs/, /dd\s+[^\n]*of=\/dev\//, /shutdown/, /reboot/];

function riskOf(command: string): "readonly" | "unknown" | "destructive" {
  const text = command.trim();
  if (DESTRUCTIVE.some((pattern) => pattern.test(text))) return "destructive";
  // 复合命令 / 重定向 / 命令替换一律按 unknown：与真实分类器的保守方向一致。
  if (/[;&|<>`]|\$\(/.test(text)) return "unknown";
  const verb = text.split(/\s+/)[0] ?? "";
  if (!READ_ONLY_VERBS.has(verb)) return "unknown";
  if (verb === "systemctl" && !/\s(status|list-units|is-active|show)\b/.test(text)) return "unknown";
  if (verb === "docker" && !/^(ps|images|volume|network|logs|inspect|version|info)/.test(text.slice(6).trim())) return "unknown";
  return "readonly";
}

function cannedOutput(command: string): string {
  const text = command.trim();
  if (text.startsWith("df")) {
    return [
      "Filesystem      Size  Used Avail Use% Mounted on",
      "/dev/vda1        64G   58G  3.2G  95% /",
      "tmpfs           2.0G     0  2.0G   0% /dev/shm",
      "/dev/vdb1       200G   71G  119G  38% /srv",
    ].join("\n");
  }
  if (text.includes("systemctl")) {
    return [
      "UNIT                 LOAD   ACTIVE SUB    DESCRIPTION",
      "api.service          loaded failed failed RemoteX API",
      "worker.service       loaded failed failed RemoteX worker",
    ].join("\n");
  }
  if (text.startsWith("ss") || text.startsWith("netstat")) {
    return [
      "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
      "LISTEN 0      128    0.0.0.0:22         0.0.0.0:*     users:((\"sshd\",pid=812,fd=3))",
      "LISTEN 0      511    *:8080             *:*           users:((\"api\",pid=1904,fd=9))",
    ].join("\n");
  }
  if (text.startsWith("ls")) return "api  worker  migrations  Makefile";
  return `(mock) ran: ${text}`;
}

function okResult(command: string) {
  return {
    status: "ok",
    exitCode: 0,
    stdout: cannedOutput(command),
    stderr: "",
    truncated: false,
    timedOut: false,
    durationMs: 42,
  };
}

function approvalRequired(command: string, risk: string, sessionId: string, rememberable = true) {
  seq += 1;
  const challengeId = `mock-ai-approval-${seq}`;
  pending.set(challengeId, { command, sessionId });
  return {
    status: "approval-required",
    challengeId,
    sessionId,
    command,
    risk,
    mode: "restricted",
    reason:
      risk === "destructive"
        ? "This command can destroy data or the machine; it always needs a confirmation."
        : "This command changes state, so it needs your approval.",
    rememberable: risk !== "destructive" && rememberable,
  };
}

interface MockAcpTurn {
  turnId: string;
  text: string;
  model: string;
}

const MOCK_ACP_MODELS = [
  { id: "opencode/deepseek-v4.1-flash-free", name: "OpenCode API / DeepSeek V4.1 Flash Free" },
  { id: "deepseek/deepseek-flash", name: "DeepSeek / DeepSeek V4.1 Flash 1214" },
  { id: "opencode-go/deepseek-v4.1-flash", name: "OpenCode Go / DeepSeek V4.1 Flash 1214" },
  { id: "zai/glm-5.3", name: "Z.AI / GLM-5.3" },
];

const acpModelByKey = new Map<string, string>();

const acpTurns = new Map<string, MockAcpTurn>();
let acpSeq = 0;

function mockPlannerReply(prompt: string): string {
  if (!prompt.includes("--- conversation ---")) return "OK (mock local agent).";
  const hasObservation = prompt.includes("TOOL run_command:");
  if (!hasObservation) {
    return '```json\n{"tool":"run_command","command":"df -h","timeoutSecs":10}\n```';
  }
  return '```json\n{"tool":"done","summary":"Disk is 95% full on / (58G of 64G used). /srv still has room."}\n```';
}

function handleAcp(method: string, input: Record<string, unknown>): unknown {
  if (method === "ai/acp/prompt") {
    const key = typeof input.key === "string" ? input.key : "";
    const agentId = typeof input.agentId === "string" ? input.agentId : "";
    const agent = mockAgents().find((entry) => entry.id === agentId);
    if (!agent) throw new Error("ai: unknown agent");
    if (agent.status !== "ready") throw new Error("ai: the local agent is not ready");
    const text = typeof input.text === "string" ? input.text : "";
    if (!text.trim()) throw new Error("ai: prompt is empty");
    const model =
      typeof input.model === "string" && input.model.trim()
        ? input.model.trim()
        : acpModelByKey.get(key) || MOCK_ACP_MODELS[0].id;
    acpModelByKey.set(key, model);
    acpSeq += 1;
    const turnId = `acp-mock-${acpSeq}`;
    acpTurns.set(key, { turnId, text, model });
    return { turnId };
  }
  if (method === "ai/acp/models") {
    return {
      current: MOCK_ACP_MODELS[0].id,
      models: MOCK_ACP_MODELS,
    };
  }
  if (method === "ai/acp/commands") {
    const agentId = typeof input.agentId === "string" ? input.agentId : "";
    const agent = mockAgents().find((entry) => entry.id === agentId);
    if (!agent) throw new Error("ai: unknown agent");
    if (agent.status !== "ready") throw new Error("ai: the local agent is not ready");
    return { commands: MOCK_ACP_COMMANDS };
  }
  if (method === "ai/acp/poll") {
    const key = typeof input.key === "string" ? input.key : "";
    const turnId = typeof input.turnId === "string" ? input.turnId : "";
    const turn = acpTurns.get(key);
    if (!turn || turn.turnId !== turnId) {
      throw new Error("ai: this agent turn is no longer active");
    }
    return {
      turnId: turn.turnId,
      status: "done",
      text: mockPlannerReply(turn.text),
      tools: [],
      pending: null,
      error: null,
      stopReason: "end_turn",
      title: null,
    };
  }
  if (method === "ai/acp/resolve") {
    const key = typeof input.key === "string" ? input.key : "";
    const turn = acpTurns.get(key);
    if (!turn) throw new Error("ai: the local agent session is no longer running");
    if (input.turnId !== turn.turnId) throw new Error("ai: this agent turn is no longer active");
    return { ok: true };
  }
  if (method === "ai/acp/cancel") {
    return { ok: true };
  }
  if (method === "ai/acp/reset") {
    acpTurns.delete(typeof input.key === "string" ? input.key : "");
    return { ok: true };
  }
  return UNHANDLED;
}

const MOCK_ACP_COMMANDS = [
  { name: "init", description: "Create or refresh AGENTS.md for this project" },
  { name: "review", description: "Review the pending changes" },
  { name: "compact", description: "Summarize and compact the conversation" },
  { name: "dogfood", description: "Exploratory QA of a web app" },
  { name: "dws", description: "Operate DingTalk workspace resources" },
];

export function handleAiAssistantInvoke(method: string, params?: unknown): unknown | Unhandled {
  if (!method.startsWith("ai/")) return UNHANDLED;
  const input = (params ?? {}) as Record<string, unknown>;
  if (method.startsWith("ai/history/")) return handleHistory(method, input);
  if (method.startsWith("ai/context/")) return handleContext(method, input);
  if (method.startsWith("ai/skills/")) return handleSkills(method, input);
  if (method.startsWith("ai/acp/")) return handleAcp(method, input);
  if (method === "ai/agents/detect") {
    return { agents: mockAgents() };
  }
  if (method === "ai/agents/verify") {
    const id = typeof input.id === "string" ? input.id : "";
    const agent = mockAgents().find((entry) => entry.id === id);
    if (!agent) throw new Error("ai: unknown agent");
    if (agent.status === "ready") {
      return {
        ok: true,
        code: "ok",
        detail: "",
        name: agent.label,
        version: agent.version || "1.0.0",
        latencyMs: 86,
      };
    }
    if (agent.status === "missing") {
      return {
        ok: false,
        code: "not-found",
        detail: `executable not found: ${agent.command}`,
        name: agent.label,
        version: "",
        latencyMs: 0,
      };
    }
    return {
      ok: false,
      code: "handshake-failed",
      detail: "ACP adapter is not installed (mock)",
      name: agent.label,
      version: "",
      latencyMs: 12,
    };
  }
  if (method === "ai/agents/custom/save") {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const command = typeof input.command === "string" ? input.command.trim() : "";
    const args = typeof input.args === "string" ? input.args.trim() : "";
    if (!name) throw new Error("ai: name is required");
    if (!command) throw new Error("ai: command is required");
    const id = typeof input.id === "string" && input.id ? input.id : "";
    const existing = id ? customAgents.find((agent) => agent.id === id) : undefined;
    if (id && !existing) throw new Error("ai: custom agent not found");
    if (existing) {
      existing.name = name;
      existing.command = command;
      existing.args = args;
    } else {
      seq += 1;
      customAgents.push({ id: `custom-mock-${seq}`, name, command, args });
    }
    return { agents: mockAgents() };
  }
  if (method === "ai/agents/custom/delete") {
    const id = typeof input.id === "string" ? input.id : "";
    if (!id.startsWith("custom-")) throw new Error("ai: the built-in catalog cannot be deleted");
    const index = customAgents.findIndex((agent) => agent.id === id);
    if (index < 0) throw new Error("ai: custom agent not found");
    customAgents.splice(index, 1);
    return { agents: mockAgents() };
  }
  if (method === "ai/session/open") {
    return {
      target: input.target === "local" ? "local" : "ssh",
      sessionId: typeof input.sessionId === "string" ? input.sessionId : "",
      connectionId: input.target === "local" ? "" : "visual-connection",
      readOnly: input.target === "local" ? false : !writable,
    };
  }
  if (method === "ai/tool/exec") {
    aiToolRequests.push({ kind: "exec", ...input });
    const command = typeof input.command === "string" ? input.command : "";
    const sessionId = typeof input.sessionId === "string" ? input.sessionId : "";
    const mode = typeof input.mode === "string" ? input.mode : "restricted";
    const readOnlySession = input.target !== "local" && !writable;
    const risk = riskOf(command);
    if (readOnlySession && risk !== "readonly") {
      return { status: "denied", code: "read-only-mode", reason: "The connection is read-only; only inspection commands may run.", risk };
    }
    if (mode === "readonly" && risk !== "readonly") {
      return { status: "denied", code: "read-only-mode", reason: "Read-only tier: only inspection commands are allowed.", risk };
    }
    const canRemember = input.target !== "local";
    if (risk === "destructive") return approvalRequired(command, risk, sessionId, false);
    if (mode === "restricted" && risk !== "readonly") {
      return approvalRequired(command, risk, sessionId, canRemember);
    }
    return okResult(command);
  }
  if (method === "ai/tool/resolve") {
    aiToolRequests.push({ kind: "resolve", ...input });
    const challengeId = typeof input.challengeId === "string" ? input.challengeId : "";
    const entry = pending.get(challengeId);
    pending.delete(challengeId);
    if (typeof input.decision === "string" && input.decision === "deny") {
      return { status: "denied", code: "denied-by-user", reason: "Denied by the user." };
    }
    const command = typeof input.command === "string" && input.command.trim() ? input.command.trim() : entry?.command ?? "";
    if (!command) {
      throw new Error("ai: this approval expired; ask again");
    }
    return okResult(command);
  }
  return UNHANDLED;
}
