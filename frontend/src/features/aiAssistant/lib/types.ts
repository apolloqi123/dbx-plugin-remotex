// AI 助手面板的类型契约（与 sidecar `ai/*` 的 camelCase 线协议逐字对应）。
//
// 推理在宿主 AI 通道完成（`host.ai.generateText`，凭据由 DBX 管理），命令由
// sidecar 的 `ai/tool/exec` 执行；前端只持有展示态，不自行判定权限。

/** 三档权限（与后端 `PermissionMode::name` 同字面量）。 */
export type AiPermissionMode = "readonly" | "restricted" | "full";

/** 执行目标：当前工作台会话（SSH 远端或本机 shell）。 */
export type AiTargetKind = "ssh" | "local";

/** 本机 Agent 的安装/连通状态（与后端 `AgentStatus` 同字面量）。 */
export type AiAgentStatus = "ready" | "missing-adapter" | "missing";

/** 可作为纯文本规划器运行的本机 Agent（OpenCode 注入禁用工具的隔离配置）。 */
export const AI_LOCAL_PLANNER_IDS: readonly string[] = ["opencode"];

export function canPlanWithLocalAgent(entry: AiAgentEntry): boolean {
  return entry.status === "ready" && AI_LOCAL_PLANNER_IDS.includes(entry.id);
}

/** 本机 CLI agent 探测结果（`ai/agents/detect` + 自定义条目）。 */
export interface AiAgentEntry {
  id: string;
  label: string;
  /** 展示用启动命令：`/opt/homebrew/bin/opencode acp`。 */
  command: string;
  /** 实际探测的可执行文件路径（未找到为空）。 */
  path: string;
  /** 基础 CLI 路径（claude/codex 等适配器与 CLI 分体的场景）。 */
  cliPath: string;
  version: string;
  status: AiAgentStatus;
  /** 仅当 ACP 握手成功时为 true。 */
  adapter: boolean;
  reason?: string | null;
  /** 供手动安装的终端命令（目录内建条目；自定义条目为空）。 */
  installCommand: string;
  custom: boolean;
}

/** 本机 ACP Agent 提供的可选模型（`ai/acp/models`，来自 ACP configOptions）。 */
export interface AiAgentModel {
  id: string;
  name: string;
}

export interface AiAgentModelsResult {
  current: string | null;
  models: AiAgentModel[];
}

/** 本机 ACP Agent 声明的斜杠命令（`ai/acp/commands`）。 */
export interface AiAgentCommand {
  name: string;
  description: string;
}

export interface AiAgentCommandsResult {
  commands: AiAgentCommand[];
}

/** 用户选中的上下文附件（文件正文或 SKILL.md 正文）。 */
export interface AiAttachment {
  kind: "file" | "skill";
  name: string;
  path: string;
  content: string;
  truncated?: boolean;
  size?: number;
}

/** `ai/context/list` 的目录项。 */
export interface AiFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size?: number | null;
}

export interface AiFileListing {
  path: string;
  parent: string | null;
  home: string | null;
  entries: AiFileEntry[];
}

/** `ai/skills/list` 的本地 skill 元数据。 */
export interface AiSkillEntry {
  name: string;
  description: string;
  /** 来源根目录标签：agents / opencode / claude / codex / project。 */
  source: string;
  path: string;
}

export interface AiSkillListResult {
  skills: AiSkillEntry[];
  directories: Array<{ label: string; path: string }>;
  duplicates: string[];
}

/** `ai/agents/verify` 的握手结果。 */
export interface AiAgentVerifyResult {
  ok: boolean;
  /** ok | not-found | handshake-failed */
  code: string;
  detail: string;
  name: string;
  version: string;
  latencyMs: number;
}

/** `ai/agents/custom/save` 入参。 */
export interface AiCustomAgentInput {
  id?: string;
  name: string;
  command: string;
  args?: string;
}

/** 宿主已配置/发现的模型（`host.ai.listModels` + 发现结果投影）。 */
export interface AiModelChoice {
  configId: string;
  model: string;
  /** 提供商配置名（DeepSeek / magpie / ...）。 */
  name: string;
  isDefault: boolean;
  /** 来自 `host.ai.discoverModels` 的发现结果（非已配置列表）。 */
  discovered?: boolean;
  /** 用户手动输入的模型 ID。 */
  manual?: boolean;
}

/** 一次命令执行的结果（`status: "ok"`）。 */
export interface AiToolResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

export type AiToolStatus = "running" | "awaiting-approval" | "ok" | "denied" | "error";

export type AiRisk = "readonly" | "unknown" | "destructive";

/** 面板级错误码（文案在 aiPanel.errors.*）。 */
export type AiPanelError =
  | "no-session"
  | "no-model"
  | "no-capability"
  | "generation-failed"
  | "tool-failed"
  | "empty-reply";

/** 消息内嵌的工具卡状态（命令、审批与结果同卡）。 */
export interface AiToolState {
  command: string;
  cwd?: string;
  status: AiToolStatus;
  /** ACP 工具卡：命令由本机 Agent 决定，不允许在审批卡里改写。 */
  editable?: boolean;
  risk?: AiRisk;
  challengeId?: string;
  reason?: string;
  rememberable?: boolean;
  result?: AiToolResult;
  denial?: { code: string; reason: string };
  error?: string;
}

/** 对话消息：user / assistant 文本，tool 卡挂在 assistant 侧。 */
export interface AiMessage {
  id: string;
  role: "user" | "assistant" | "note";
  text: string;
  at: number;
  tool?: AiToolState;
  /** 用户消息附带的文件/技能上下文。 */
  attachments?: AiAttachment[];
}

/** `ai/tool/exec` 的响应联合。 */
export type AiToolExecResponse =
  | ({ status: "ok" } & AiToolResult)
  | {
      status: "approval-required";
      challengeId: string;
      sessionId: string;
      command: string;
      risk: AiRisk;
      mode: AiPermissionMode;
      reason: string;
      rememberable: boolean;
    }
  | { status: "denied"; code: string; reason: string; risk?: AiRisk };

/** 当前工作台会话的执行目标（面板每次调用现取，切换连接后自动跟随）。 */
export interface AiPanelTarget {
  sessionId: string;
  target: AiTargetKind;
  readOnly: boolean;
  /** SSH 连接 id（历史会话按服务器维度的键；本地为 "local"）。 */
  connectionId?: string;
  /** 本地 shell 当前工作目录（本机 ACP Agent 的会话 cwd）。 */
  cwd?: string;
}

/** 跨组件投递到 AI 助手输入区的待发送请求（如终端失败命令修复）。 */
export interface AiIncomingPrompt {
  id: number;
  text: string;
  /** 入队时的执行目标键（`target:sessionId`），切换会话后旧请求失效。 */
  targetKey?: string;
}

/** ACP 工具调用的快照（`ai/acp/poll`）。 */
export type AcpToolWireStatus = "running" | "awaiting-approval" | "ok" | "error" | "denied";

export interface AcpToolWire {
  id: string;
  title: string;
  command: string;
  status: AcpToolWireStatus;
  exitCode: number | null;
  output: string;
  kind: string;
}

export interface AcpPendingApproval {
  challengeId: string;
  toolCallId: string;
  command: string;
  title: string;
  risk: AiRisk;
  reason: string;
  rememberable: boolean;
}

export interface AcpSnapshot {
  turnId: string;
  status: "running" | "awaiting-approval" | "done" | "error";
  text: string;
  tools: AcpToolWire[];
  pending: AcpPendingApproval | null;
  error: string | null;
  stopReason: string | null;
  title: string | null;
}

/** 历史会话列表项（`ai/history/list`）。 */
export interface AiHistoryMeta {
  id: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

/** 历史会话详情（`ai/history/get`）。 */
export interface AiHistorySession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: AiMessage[];
}

export type AiHistoryError = "listFailed" | "loadFailed" | "deleteFailed" | "saveFailed";

/** 面板持久化偏好（pluginStore 单键 JSON）。 */
export interface AiPanelPrefs {
  agentId: string;
  mode: AiPermissionMode;
  /** 内置 Agent 的宿主模型键（`configId::model`）。 */
  modelKey: string;
  /** 本机 ACP Agent 选中的模型 ID，按 agentId 记忆。 */
  agentModels: Record<string, string>;
}

export const AI_BUILTIN_AGENT_ID = "builtin";

export const AI_PERMISSION_MODES: readonly AiPermissionMode[] = ["restricted", "readonly", "full"];

export function sanitizeAiPermissionMode(value: unknown): AiPermissionMode {
  return value === "readonly" || value === "full" ? value : "restricted";
}
