// 历史会话的净化与标题推导：后端只做长度/条数上限，消息结构由前端把关。
// 恢复旧会话时挂起中的审批挑战（awaiting-approval）与运行中的命令都不再
// 有效：前者转为「已过期」拒绝卡，后者转为错误卡，避免出现可点击的失效按钮。

import { clipHead } from "./clip";
import type {
  AiAttachment,
  AiHistoryMeta,
  AiHistorySession,
  AiMessage,
  AiToolState,
} from "./types";

const ROLES = new Set<AiMessage["role"]>(["user", "assistant", "note"]);
const TOOL_STATUSES = new Set<AiToolState["status"]>([
  "running",
  "awaiting-approval",
  "ok",
  "denied",
  "error",
]);
const RISKS = new Set<NonNullable<AiToolState["risk"]>>(["readonly", "unknown", "destructive"]);

function sanitizeTool(raw: Record<string, unknown>): AiToolState | null {
  if (typeof raw.command !== "string") return null;
  const status = TOOL_STATUSES.has(raw.status as AiToolState["status"])
    ? (raw.status as AiToolState["status"])
    : "error";
  const tool: AiToolState = { command: raw.command, status };
  if (typeof raw.cwd === "string") tool.cwd = raw.cwd;
  if (typeof raw.risk === "string" && RISKS.has(raw.risk as NonNullable<AiToolState["risk"]>)) {
    tool.risk = raw.risk as AiToolState["risk"];
  }
  if (typeof raw.reason === "string") tool.reason = raw.reason;
  if (typeof raw.rememberable === "boolean") tool.rememberable = raw.rememberable;
  if (typeof raw.editable === "boolean") tool.editable = raw.editable;
  if (raw.denial && typeof raw.denial === "object") {
    const denial = raw.denial as Record<string, unknown>;
    tool.denial = {
      code: typeof denial.code === "string" ? denial.code : "denied",
      reason: typeof denial.reason === "string" ? denial.reason : "",
    };
  }
  if (raw.result && typeof raw.result === "object") {
    const result = raw.result as Record<string, unknown>;
    tool.result = {
      exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
      stdout: typeof result.stdout === "string" ? result.stdout : "",
      stderr: typeof result.stderr === "string" ? result.stderr : "",
      truncated: result.truncated === true,
      timedOut: result.timedOut === true,
      durationMs: typeof result.durationMs === "number" ? result.durationMs : 0,
    };
  }
  if (typeof raw.error === "string") tool.error = raw.error;
  if (status === "awaiting-approval") {
    tool.status = "denied";
    tool.denial = { code: "expired", reason: "" };
    delete tool.challengeId;
  } else if (status === "running") {
    tool.status = "error";
    if (!tool.error) tool.error = "";
  }
  return tool;
}

/** 校验并投影持久化的消息数组。 */
export function sanitizeStoredMessages(raw: unknown): AiMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: AiMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id) continue;
    if (!ROLES.has(record.role as AiMessage["role"])) continue;
    const role = record.role as AiMessage["role"];
    const message: AiMessage = {
      id: record.id,
      role,
      text: typeof record.text === "string" ? record.text : "",
      at: typeof record.at === "number" ? record.at : 0,
    };
    if (record.tool && typeof record.tool === "object") {
      const tool = sanitizeTool(record.tool as Record<string, unknown>);
      if (tool) message.tool = tool;
    }
    if (Array.isArray(record.attachments)) {
      const attachments = record.attachments
        .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object")
        .map((entry) => {
          if (entry.kind !== "file" && entry.kind !== "skill") return null;
          if (typeof entry.path !== "string" || typeof entry.content !== "string") return null;
          const attachment: AiAttachment = {
            kind: entry.kind,
            name: typeof entry.name === "string" ? entry.name : entry.path,
            path: entry.path,
            content: entry.content,
          };
          if (typeof entry.truncated === "boolean") attachment.truncated = entry.truncated;
          if (typeof entry.size === "number") attachment.size = entry.size;
          return attachment;
        })
        .filter((entry): entry is AiAttachment => entry !== null)
        .slice(0, 24);
      if (attachments.length) message.attachments = attachments;
    }
    out.push(message);
  }
  return out;
}

const HISTORY_ATTACHMENT_CHARS = 2_000;
const HISTORY_MESSAGES_BYTES = 96_000;
/** Mirrors the backend's `MAX_MESSAGES_PER_SESSION`. */
const HISTORY_MESSAGES_MAX = 200;

/**
 * Bound attachment bodies for persistence so a conversation with several
 * large attachments stays inside the backend's 128 KiB per-session limit.
 * The live panel keeps the full text; only the stored copy is trimmed.
 */
export function clampMessagesForHistory(messages: readonly AiMessage[]): AiMessage[] {
  const note = "\n… (trimmed for history)";
  const recent = messages.slice(-HISTORY_MESSAGES_MAX);
  const out = recent.map((message) => {
    if (!message.attachments?.length) return message;
    return {
      ...message,
      attachments: message.attachments.map((attachment) => {
        if (attachment.content.length <= HISTORY_ATTACHMENT_CHARS) return attachment;
        return {
          ...attachment,
          content: `${clipHead(attachment.content, HISTORY_ATTACHMENT_CHARS - note.length)}${note}`,
          truncated: true,
        };
      }),
    };
  });
  const encoder = new TextEncoder();
  const encodedBytes = (items: AiMessage[]) => encoder.encode(JSON.stringify(items)).length;
  let bytes = encodedBytes(out);
  for (let index = 0; bytes > HISTORY_MESSAGES_BYTES && index < out.length; index += 1) {
    const message = out[index];
    if (!message.attachments?.length) continue;
    out[index] = {
      ...message,
      attachments: message.attachments.map((attachment) => ({
        ...attachment,
        content: "",
        truncated: true,
      })),
    };
    bytes = encodedBytes(out);
  }
  // Attachments are not the only unbounded payload: tool outputs and long
  // messages can exceed the backend limit too. Drop the oldest messages, then
  // shrink the last one so the save RPC is guaranteed to fit.
  while (bytes > HISTORY_MESSAGES_BYTES && out.length > 1) {
    out.shift();
    bytes = encodedBytes(out);
  }
  for (let index = 0; bytes > HISTORY_MESSAGES_BYTES && index < out.length; index += 1) {
    out[index] = shrinkMessageForHistory(out[index]);
    bytes = encodedBytes(out);
  }
  // Extremely unlikely after bounded shrinking, but keep the hard guarantee.
  for (let index = 0; bytes > HISTORY_MESSAGES_BYTES && index < out.length; index += 1) {
    const current = out[index];
    out[index] = { id: current.id, role: current.role, text: "", at: current.at };
    bytes = encodedBytes(out);
  }
  return out;
}

function shrinkMessageForHistory(message: AiMessage): AiMessage {
  const next: AiMessage = { ...message, text: clipHead(message.text, 2_000) };
  if (message.tool) {
    const tool: AiToolState = {
      ...message.tool,
      command: clipHead(message.tool.command, 500),
    };
    if (message.tool.cwd !== undefined) tool.cwd = clipHead(message.tool.cwd, 500);
    if (message.tool.error !== undefined) tool.error = clipHead(message.tool.error, 2_000);
    if (message.tool.reason !== undefined) tool.reason = clipHead(message.tool.reason, 1_000);
    if (message.tool.denial) {
      tool.denial = {
        code: clipHead(message.tool.denial.code, 64),
        reason: clipHead(message.tool.denial.reason, 1_000),
      };
    }
    if (message.tool.result) {
      tool.result = {
        ...message.tool.result,
        stdout: clipHead(message.tool.result.stdout, 4_000),
        stderr: clipHead(message.tool.result.stderr, 4_000),
      };
    }
    next.tool = tool;
  }
  if (message.attachments?.length) {
    next.attachments = message.attachments.map((attachment) => ({
      ...attachment,
      name: clipHead(attachment.name, 200),
      path: clipHead(attachment.path, 500),
      content: "",
      truncated: true,
    }));
  }
  return next;
}

/** 校验 `ai/history/list` 返回的列表项。 */
export function sanitizeHistoryMeta(raw: unknown): AiHistoryMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: AiHistoryMeta[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id) continue;
    out.push({
      id: record.id,
      title: typeof record.title === "string" ? record.title : "",
      preview: typeof record.preview === "string" ? record.preview : "",
      createdAt: typeof record.createdAt === "number" ? record.createdAt : 0,
      updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
      messageCount: typeof record.messageCount === "number" ? record.messageCount : 0,
    });
  }
  return out.slice(0, 200);
}

/** 校验 `ai/history/get` 返回的会话。 */
export function sanitizeHistorySession(raw: unknown): AiHistorySession | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id) return null;
  return {
    id: record.id,
    title: typeof record.title === "string" ? record.title : "",
    createdAt: typeof record.createdAt === "number" ? record.createdAt : 0,
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
    messages: sanitizeStoredMessages(record.messages),
  };
}

/** 由会话内容推导标题：首条用户消息优先，其次助手消息，空白折叠并截断。 */
export function deriveHistoryTitle(messages: readonly AiMessage[]): string {
  const first =
    messages.find((message) => message.role === "user" && message.text.trim()) ??
    messages.find((message) => message.role === "assistant" && message.text.trim());
  const text = (first?.text ?? "").split(/\s+/).filter(Boolean).join(" ");
  if (text.length <= 80) return text;
  return `${clipHead(text, 79)}…`;
}
