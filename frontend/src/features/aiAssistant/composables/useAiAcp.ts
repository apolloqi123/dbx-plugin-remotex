// 本机 ACP Agent 作为「纯文本规划模型」的调用封装：
//   - 本地 OpenCode 等 Agent 在宿主机运行（OpenCode 注入禁用内置工具的配置）；
//   - 每轮把系统提示词 + transcript 发给它，取回完整文本；
//   - 真正的命令执行由面板既有循环经 `ai/tool/exec` 在当前工作台会话（SSH
//     服务器或本地 shell）上按权限门执行，因此这里的工具调用一律拒绝。
// 每轮开始前 reset 会话：prompt 本身已是完整上下文，复用 ACP 会话会重复历史。

import type { Ref } from "vue";
import type { AcpSnapshot, AiPanelTarget, AiPermissionMode } from "../lib/types";

export interface AcpEngineChoice {
  agentId: string;
  label: string;
  /** Optional model id offered by the agent (`ai/acp/models`). */
  model?: string;
}

export interface AcpRuntimeOptions {
  stopping: Ref<boolean>;
  getTarget: () => AiPanelTarget | null;
  getMode: () => AiPermissionMode;
  getServerKey: () => string;
  /** 无进展超时（毫秒）：测试可缩短，默认 {@link ACP_STALL_TIMEOUT_MS}。 */
  stallTimeoutMs?: number;
  /** 轮询间隔（毫秒）：测试可缩短，默认 160。 */
  pollIntervalMs?: number;
}

/**
 * 无进展超时：只要轮询快照有变化（流式文本变长、工具状态变化、出现待审批），
 * 就重新计时；整轮不设总时长上限。与后端 `acp/session.rs` 的
 * `ACP_STALL_TIMEOUT`（900s）保持一致——后端先到点时由它返回带秒数的超时错误，
 * 前端这里只作兜底。经过 magpie 等慢路由时，模型思考/排队再久也不会被 3 分钟
 * 硬砍，只有真正卡死（900 秒零输出、零状态变化）才会超时。
 */
export const ACP_STALL_TIMEOUT_MS = 15 * 60_000;
const POLL_INTERVAL_MS = 160;

/** 轮询快照的“有进展”指纹：任何字段变化都算进展并重置无进展计时。 */
function progressSignature(snapshot: AcpSnapshot): string {
  const text = typeof snapshot.text === "string" ? snapshot.text.length : 0;
  const tools = Array.isArray(snapshot.tools)
    ? snapshot.tools
        .map((tool) => `${tool.id}:${tool.status}:${tool.output?.length ?? 0}:${tool.exitCode ?? ""}`)
        .join(",")
    : "";
  return `${snapshot.status}|${text}|${tools}|${snapshot.pending?.challengeId ?? ""}|${snapshot.title ?? ""}`;
}

export function useAiAcpRuntime(options: AcpRuntimeOptions) {
  const stallTimeoutMs = options.stallTimeoutMs ?? ACP_STALL_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  let lastKey: string | null = null;
  // Serialize reset/prompt calls so a fire-and-forget reset from a context
  // switch can never kill the process a just-started turn is polling.
  let tail: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  }

  function acpKey(): string {
    return options.getServerKey() || options.getTarget()?.sessionId || "local";
  }

  async function invokeReset(key: string): Promise<void> {
    if (typeof window !== "undefined" && window.dbxPlugin) {
      await window.dbxPlugin.invoke("ai/acp/reset", { key }).catch(() => undefined);
    }
  }

  function reset(): Promise<void> {
    const key = lastKey;
    lastKey = null;
    if (!key) return Promise.resolve();
    return enqueue(async () => {
      await invokeReset(key);
    });
  }

  function generate(prompt: string, engine: AcpEngineChoice): Promise<string> {
    return enqueue(async () => {
      const key = acpKey();
      lastKey = key;
      await invokeReset(key);
      const target = options.getTarget();
      const started = await window.dbxPlugin.invoke<{ turnId?: string }>("ai/acp/prompt", {
        key,
        agentId: engine.agentId,
        text: prompt,
        mode: options.getMode(),
        textOnly: true,
        ...(engine.model ? { model: engine.model } : {}),
        ...(target?.cwd ? { cwd: target.cwd } : {}),
      });
      const turnId = started?.turnId;
      if (!turnId) throw new Error("missing turn id");
      let lastProgressAt = Date.now();
      let lastSignature = "";
      const denied = new Set<string>();
      while (true) {
        if (options.stopping.value) {
          await window.dbxPlugin.invoke("ai/acp/cancel", { key }).catch(() => undefined);
          return "";
        }
        const snapshot = await window.dbxPlugin.invoke<AcpSnapshot>("ai/acp/poll", {
          key,
          turnId,
        });
        if (snapshot.status === "done") return snapshot.text || "";
        if (snapshot.status === "error") throw new Error(snapshot.error || "agent error");
        const signature = progressSignature(snapshot);
        if (signature !== lastSignature) {
          lastSignature = signature;
          lastProgressAt = Date.now();
        }
        if (
          snapshot.status === "awaiting-approval" &&
          snapshot.pending &&
          !denied.has(snapshot.pending.challengeId)
        ) {
          // Backend auto-denies tool requests for text-only planners; this is
          // a fallback. Mark only on success so a failed call is retried.
          try {
            await window.dbxPlugin.invoke("ai/acp/resolve", {
              key,
              turnId,
              challengeId: snapshot.pending.challengeId,
              decision: "deny",
            });
            denied.add(snapshot.pending.challengeId);
          } catch {
            // Retry on the next poll until the stall timeout.
          }
        }
        const stalledMs = Date.now() - lastProgressAt;
        if (stalledMs >= stallTimeoutMs) {
          await window.dbxPlugin.invoke("ai/acp/cancel", { key }).catch(() => undefined);
          const seconds = Math.round(stalledMs / 1000);
          throw new Error(
            `local agent timed out: no progress from the agent for ${seconds}s`,
          );
        }
        await new Promise((resolve) => window.setTimeout(resolve, pollIntervalMs));
      }
    });
  }

  return { generate, reset };
}
