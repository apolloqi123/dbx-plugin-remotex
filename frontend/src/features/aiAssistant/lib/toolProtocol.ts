// 模型回复解析：宿主 `generateText` 没有 tool-calling，工具调用靠约定好的
// JSON 块。解析必须宽容（模型会加解释、加围栏、漏围栏），但只接受
// `run_command` / `done` 两种形状——其它内容一律当普通文本。
//
// 纯函数：面板循环与单测共用同一套判定，避免"看起来像工具调用"的文本被
// 误当命令执行。

/** 唯一的执行工具（v1）。 */
export interface RunCommandCall {
  tool: "run_command";
  command: string;
  cwd?: string;
  timeoutSecs?: number;
}

export type ModelReply =
  | { kind: "tool"; call: RunCommandCall }
  | { kind: "done"; summary: string }
  | { kind: "text"; text: string };

const FENCE = /```[a-zA-Z0-9_-]*[ \t]*\n?([\s\S]*?)```/g;

/** 解析一条模型回复。最后一个合法 JSON 块生效（模型常先解释再给块）。 */
export function parseModelReply(raw: string): ModelReply {
  const text = typeof raw === "string" ? raw : "";
  const trimmed = text.trim();
  if (!trimmed) return { kind: "text", text: "" };

  const fenced = fencedBlocks(text);
  for (let index = fenced.length - 1; index >= 0; index -= 1) {
    const reply = interpretJson(fenced[index]);
    if (reply) return reply;
  }

  const direct = interpretJson(trimmed);
  if (direct) return direct;

  const embedded = balancedObjects(text);
  for (let index = embedded.length - 1; index >= 0; index -= 1) {
    const reply = interpretJson(embedded[index]);
    if (reply) return reply;
  }

  return { kind: "text", text: stripFences(trimmed) };
}

/** 去掉围栏标记（非 JSON 围栏里的说明文字仍要显示给人看）。 */
export function stripFences(text: string): string {
  return text.replace(/```[a-zA-Z0-9_-]*[ \t]*\n?/g, "").replace(/```/g, "").trim();
}

function fencedBlocks(text: string): string[] {
  const blocks: string[] = [];
  for (const match of text.matchAll(FENCE)) {
    if (typeof match[1] === "string" && match[1].trim()) blocks.push(match[1].trim());
  }
  return blocks;
}

function interpretJson(text: string): ModelReply | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.tool === "run_command") {
    const command = typeof record.command === "string" ? record.command.trim() : "";
    // 模板占位符（模型复述约定示例：「<single shell command>」）不是真实调用。
    if (!command || /^<[^>]*>$/.test(command)) return null;
    const call: RunCommandCall = { tool: "run_command", command };
    if (typeof record.cwd === "string" && record.cwd.trim()) call.cwd = record.cwd.trim();
    if (typeof record.timeoutSecs === "number" && Number.isFinite(record.timeoutSecs)) {
      call.timeoutSecs = Math.round(record.timeoutSecs);
    }
    return { kind: "tool", call };
  }
  if (record.tool === "done") {
    return {
      kind: "done",
      summary: typeof record.summary === "string" ? record.summary.trim() : "",
    };
  }
  return null;
}

/** 扫描文本里所有平衡的 `{...}` 片段（跳过字符串内的花括号）。 */
function balancedObjects(text: string): string[] {
  const out: string[] = [];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') {
        inString = true;
        continue;
      }
      if (character === "{") depth += 1;
      else if (character === "}") {
        depth -= 1;
        if (depth === 0) {
          out.push(text.slice(start, index + 1));
          start = index;
          break;
        }
      }
    }
  }
  return out;
}
