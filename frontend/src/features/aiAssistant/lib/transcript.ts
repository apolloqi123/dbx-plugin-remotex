// 对话折平：把 UI 消息（含工具卡与上下文附件）压成模型可读的 transcript，
// 并施加预算上限（宿主 `generateText` 的 prompt 上限 100k，这里留足余量给
// 系统提示词与技能正文）。
//
// 预算是硬门：单条消息、附件正文、单次工具输出、总长四级裁剪，超限时从最旧
// 的消息开始丢弃——AI 助手是"当前任务"导向，最新的工具结果永远优先保留。

import { clipWithNote } from "./clip";
import type { AiAttachment, AiMessage, AiToolState } from "./types";

export interface TranscriptLimits {
  /** 整个 transcript 的字符上限。 */
  maxChars: number;
  /** 单条用户/助手消息上限。 */
  maxMessageChars: number;
  /** 单个附件正文上限。 */
  maxAttachmentChars: number;
  /** 单次工具观察（命令 + 输出）上限。 */
  maxObservationChars: number;
}

export const DEFAULT_TRANSCRIPT_LIMITS: TranscriptLimits = {
  maxChars: 48_000,
  maxMessageChars: 6_000,
  maxAttachmentChars: 8_000,
  maxObservationChars: 8_000,
};

/** 工具卡的观察文本（回灌给模型的唯一数据面）。 */
export function formatToolObservation(tool: AiToolState, limits: TranscriptLimits = DEFAULT_TRANSCRIPT_LIMITS): string {
  const header = `TOOL run_command: ${tool.command}${tool.cwd ? ` (cwd ${tool.cwd})` : ""}`;
  if (tool.status === "running") return `${header}\nresult: still running`;
  if (tool.status === "awaiting-approval") return `${header}\nresult: waiting for the user's approval`;
  if (tool.status === "denied") {
    const code = tool.denial?.code ?? "denied";
    const reason = tool.denial?.reason ?? tool.reason ?? "refused by the host";
    return `${header}\nresult: denied (${code}) — ${reason}`;
  }
  if (tool.status === "error" || !tool.result) {
    return `${header}\nresult: error — ${tool.error ?? "the command could not be executed"}`;
  }
  const result = tool.result;
  const flags = [
    result.timedOut ? "timed out" : "",
    result.truncated ? "output truncated" : "",
  ].filter(Boolean);
  const lines = [
    header,
    `result: exit code ${result.exitCode ?? "none"}${flags.length ? ` (${flags.join(", ")})` : ""}`,
  ];
  const stdout = clip(result.stdout.trim(), limits.maxObservationChars);
  if (stdout) lines.push(`stdout:\n${stdout}`);
  const stderr = clip(result.stderr.trim(), limits.maxObservationChars);
  if (stderr) lines.push(`stderr:\n${stderr}`);
  if (!stdout && !stderr) lines.push("(no output)");
  return lines.join("\n");
}

/** 文件附件的模型可读段落；技能正文走系统提示词，不重复进 transcript。 */
export function formatFileAttachment(
  attachment: AiAttachment,
  limits: TranscriptLimits = DEFAULT_TRANSCRIPT_LIMITS,
): string {
  const body = clip(attachment.content.trim(), limits.maxAttachmentChars);
  const note = attachment.truncated ? "\n… (file truncated when read)" : "";
  return `ATTACHED FILE: ${attachment.path}\n${body}${note}\nEND ATTACHED FILE`;
}

/** 折平 transcript（只含对话与工具结果；UI 提示条不发给模型）。 */
export function buildTranscript(
  messages: readonly AiMessage[],
  limits: TranscriptLimits = DEFAULT_TRANSCRIPT_LIMITS,
): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      const text = clip(message.text.trim(), limits.maxMessageChars);
      const files = (message.attachments ?? [])
        .filter((attachment) => attachment.kind === "file")
        .map((attachment) => formatFileAttachment(attachment, limits));
      const combined = [text, ...files].filter(Boolean).join("\n\n");
      if (combined) {
        // A single message is never dropped by the loop below, so it must
        // already respect the whole-transcript budget (16 large attachments
        // can easily exceed it on their own).
        parts.push(`USER: ${clipWithNote(combined, limits.maxChars)}`);
      }
      continue;
    }
    if (message.role !== "assistant") continue;
    if (message.tool) {
      parts.push(`ASSISTANT (tool call):\n${formatToolObservation(message.tool, limits)}`);
      continue;
    }
    const text = clip(message.text.trim(), limits.maxMessageChars);
    if (text) parts.push(`ASSISTANT: ${text}`);
  }
  let total = parts.reduce((sum, part) => sum + part.length + 2, 0);
  while (parts.length > 1 && total > limits.maxChars) {
    total -= (parts.shift()?.length ?? 0) + 2;
  }
  const joined = parts.join("\n\n");
  // The loop never drops the last part, so enforce the hard cap on it too.
  return joined.length > limits.maxChars ? clipWithNote(joined, limits.maxChars) : joined;
}

/** UTF-16 安全的头裁剪（保留开头：错误信息与表头通常在前几行）。 */
export function clip(text: string, max: number): string {
  return clipWithNote(text, max);
}
