// AI 助手面板的会话状态机：多轮「生成 → 解析 → 执行 → 回灌」循环。
//
// 宿主 `generateText` 没有 tool-calling 也没有流式，所以一轮就是一次纯文本
// 往返；工具调用由 `toolProtocol` 从回复里解析。权限判定完全在后端
// （`ai/tool/exec` 返回 ok / approval-required / denied），这里只负责把三种
// 结果呈现成卡片并继续对话。
//
// 停止语义是诚实的：正在进行的那一次生成/执行不可中断，`stop()` 在下一个
// 检查点生效。

import { computed, onBeforeUnmount, ref } from "vue";
import { generateAiText } from "../../agent/lib/aiBridge";
import { randomUUID } from "../../../shared/lib/uuid";
import { buildSystemPrompt } from "../lib/systemPrompt";
import { buildTranscript } from "../lib/transcript";
import { parseModelReply, type RunCommandCall } from "../lib/toolProtocol";
import { useAiAcpRuntime, type AcpEngineChoice } from "./useAiAcp";
import type {
  AiAttachment,
  AiMessage,
  AiPanelError,
  AiPanelTarget,
  AiPermissionMode,
  AiToolExecResponse,
  AiToolState,
} from "../lib/types";

export interface AiAssistantPanelOptions {
  /** 每次调用现取：连接切换后自动跟随新会话。 */
  getTarget: () => AiPanelTarget | null;
  getMode: () => AiPermissionMode;
  getModel: () => { configId: string; model: string } | null;
  /** 系统提示词里的环境位（locale 决定回复语言，不参与权限判定）。 */
  getEnvironment: () => { os: string; shell?: string; hostLabel?: string; locale?: string };
  /** 选中的已就绪本机 Agent（非 null 时作为纯文本规划模型调用）。 */
  getAcpEngine?: () => AcpEngineChoice | null;
  /** 本机 ACP 会话的隔离键（SSH connectionId / "local"）。 */
  getServerKey?: () => string;
}

/** 单个用户请求最多自动执行多少轮工具调用。 */
export const MAX_TOOL_ROUNDS = 8;

export function useAiAssistantPanel(options: AiAssistantPanelOptions) {
  const messages = ref<AiMessage[]>([]);
  const busy = ref(false);
  const stopping = ref(false);
  const error = ref<AiPanelError | null>(null);
  const errorDetail = ref<string | null>(null);
  let round = 0;
  let activeEngine: AcpEngineChoice | null = null;
  /** 会话切换发生在 loop 进行中：下一个检查点静默中止并清空。 */
  let resetOnIdle = false;

  const awaitingApproval = computed(() =>
    messages.value.find((message) => message.tool?.status === "awaiting-approval") ?? null,
  );

  const hasMessages = computed(() => messages.value.length > 0);

  function clearError() {
    error.value = null;
    errorDetail.value = null;
  }

  function pushUser(text: string, attachments: AiAttachment[] = []) {
    const message: AiMessage = { id: randomUUID(), role: "user", text, at: Date.now() };
    if (attachments.length) message.attachments = attachments.map((item) => ({ ...item }));
    messages.value.push(message);
  }

  function pushAssistant(text: string) {
    if (!text) return;
    messages.value.push({ id: randomUUID(), role: "assistant", text, at: Date.now() });
  }

  /** 提示条：`text` 是 i18n 键（组件对 role=note 走 t()）。 */
  function pushNote(key: string) {
    messages.value.push({ id: randomUUID(), role: "note", text: key, at: Date.now() });
  }

  const acp = useAiAcpRuntime({
    stopping,
    getTarget: options.getTarget,
    getMode: options.getMode,
    getServerKey: () => options.getServerKey?.() ?? "",
  });

  function ready(engine: AcpEngineChoice | null): boolean {
    clearError();
    const target = options.getTarget();
    if (!target?.sessionId) {
      error.value = "no-session";
      return false;
    }
    if (!engine && !options.getModel()) {
      error.value = "no-model";
      return false;
    }
    return true;
  }

  async function send(text: string, attachments: AiAttachment[] = []): Promise<boolean> {
    const trimmed = text.trim();
    if ((!trimmed && !attachments.length) || busy.value || awaitingApproval.value) return false;
    const engine = options.getAcpEngine?.() ?? null;
    if (!ready(engine)) return false;
    stopping.value = false;
    round = 0;
    activeEngine = engine;
    pushUser(trimmed, attachments);
    await runLoop();
    return true;
  }

  async function runLoop() {
    busy.value = true;
    error.value = null;
    errorDetail.value = null;
    try {
      while (true) {
        if (stopping.value) {
          pushNote("aiPanel.notes.stopped");
          return;
        }
        if (round >= MAX_TOOL_ROUNDS) {
          pushNote("aiPanel.notes.roundLimit");
          return;
        }
        const model = options.getModel();
        const target = options.getTarget();
        if (!target?.sessionId) {
          error.value = "no-session";
          return;
        }
        if (!activeEngine && !model) {
          error.value = "no-model";
          return;
        }
        round += 1;
        const prompt = composePrompt(target);
        let reply: string;
        try {
          reply = activeEngine
            ? await acp.generate(prompt, activeEngine)
            : await generateAiText(window.dbxPlugin, {
                configId: model!.configId,
                model: model!.model,
                prompt,
              });
        } catch (cause) {
          if (stopping.value) {
            pushNote("aiPanel.notes.stopped");
            return;
          }
          error.value = "generation-failed";
          errorDetail.value = errorText(cause);
          return;
        }
        if (stopping.value) {
          pushNote("aiPanel.notes.stopped");
          return;
        }
        const parsed = parseModelReply(typeof reply === "string" ? reply : "");
        if (parsed.kind === "text") {
          if (!parsed.text.trim()) {
            error.value = "empty-reply";
            return;
          }
          pushAssistant(parsed.text);
          return;
        }
        if (parsed.kind === "done") {
          if (parsed.summary) pushAssistant(parsed.summary);
          else pushNote("aiPanel.notes.done");
          return;
        }
        const tool = await callTool(parsed.call, target);
        if (tool.status === "awaiting-approval") return;
      }
    } finally {
      busy.value = false;
      if (resetOnIdle) {
        resetOnIdle = false;
        resetState();
      }
    }
  }

  async function callTool(call: RunCommandCall, target: AiPanelTarget): Promise<AiToolState> {
    const tool: AiToolState = {
      command: call.command,
      ...(call.cwd ? { cwd: call.cwd } : {}),
      status: "running",
    };
    const message: AiMessage = {
      id: randomUUID(),
      role: "assistant",
      text: "",
      at: Date.now(),
      tool,
    };
    messages.value.push(message);
    // 取回响应式代理再改：直接改 push 前的原始对象不会触发工具卡重渲染。
    const live = messages.value[messages.value.length - 1]?.tool;
    if (!live) return tool;
    let response: AiToolExecResponse;
    try {
      response = await window.dbxPlugin.invoke<AiToolExecResponse>("ai/tool/exec", {
        sessionId: target.sessionId,
        target: target.target,
        mode: options.getMode(),
        tool: "run_command",
        command: call.command,
        ...(call.cwd ? { cwd: call.cwd } : {}),
        ...(call.timeoutSecs ? { timeoutSecs: call.timeoutSecs } : {}),
      });
    } catch (cause) {
      live.status = "error";
      live.error = errorText(cause);
      return live;
    }
    applyToolResponse(live, response);
    return live;
  }

  function applyToolResponse(tool: AiToolState, response: AiToolExecResponse) {
    if (!response || typeof response !== "object") {
      tool.status = "error";
      tool.error = "malformed tool response";
      return;
    }
    if (response.status === "ok") {
      tool.status = "ok";
      // 执行完成后不再悬挂「需审批」徽标；灾难性命令保留风险标记。
      if (tool.risk !== "destructive") delete tool.risk;
      tool.result = {
        exitCode: typeof response.exitCode === "number" ? response.exitCode : null,
        stdout: typeof response.stdout === "string" ? response.stdout : "",
        stderr: typeof response.stderr === "string" ? response.stderr : "",
        truncated: response.truncated === true,
        timedOut: response.timedOut === true,
        durationMs: typeof response.durationMs === "number" ? response.durationMs : 0,
      };
      return;
    }
    if (response.status === "denied") {
      tool.status = "denied";
      tool.denial = { code: response.code || "denied", reason: response.reason || "" };
      if (response.risk) tool.risk = response.risk;
      return;
    }
    if (response.status === "approval-required") {
      tool.status = "awaiting-approval";
      tool.challengeId = response.challengeId;
      tool.reason = response.reason;
      tool.rememberable = response.rememberable === true;
      tool.risk = response.risk;
      tool.command = response.command || tool.command;
      return;
    }
    tool.status = "error";
    tool.error = "unknown tool status";
  }

  /** 批准（可带用户编辑后的命令）；批准后继续对话循环。 */
  async function approve(editedCommand?: string, remember = false) {
    const message = awaitingApproval.value;
    if (!message?.tool?.challengeId || busy.value) return;
    const target = options.getTarget();
    if (!target?.sessionId) {
      error.value = "no-session";
      return;
    }
    busy.value = true;
    const tool = message.tool;
    const effective =
      editedCommand && editedCommand.trim() ? editedCommand.trim() : tool.command;
    // 点击批准即进入执行态：resolve 请求在宿主侧同步等待命令结束，期间
    // 立即切换卡片与底部状态为“正在执行命令…”，避免看起来没有反馈。
    tool.status = "running";
    tool.command = effective;
    let response: AiToolExecResponse;
    try {
      response = await window.dbxPlugin.invoke<AiToolExecResponse>("ai/tool/resolve", {
        challengeId: tool.challengeId,
        sessionId: target.sessionId,
        decision: "approve",
        ...(editedCommand && editedCommand.trim() ? { command: editedCommand.trim() } : {}),
        remember: remember === true,
      });
    } catch (cause) {
      tool.status = "error";
      tool.error = errorText(cause);
      busy.value = false;
      error.value = "tool-failed";
      errorDetail.value = errorText(cause);
      return;
    }
    applyToolResponse(tool, response);
    if (response.status === "approval-required") {
      busy.value = false;
      return;
    }
    // 批准的是编辑后的版本：卡片与回灌 transcript 都以实际执行的命令为准。
    if (response && (response.status === "ok" || response.status === "denied")) {
      tool.command = effective;
    }
    round = 0;
    await runLoop();
  }

  /** 拒绝：把拒绝理由回灌给模型，让它换方案。 */
  async function deny() {
    const message = awaitingApproval.value;
    if (!message?.tool?.challengeId || busy.value) return;
    const target = options.getTarget();
    if (!target?.sessionId) {
      error.value = "no-session";
      return;
    }
    busy.value = true;
    const tool = message.tool;
    let response: AiToolExecResponse;
    try {
      response = await window.dbxPlugin.invoke<AiToolExecResponse>("ai/tool/resolve", {
        challengeId: tool.challengeId,
        sessionId: target.sessionId,
        decision: "deny",
      });
    } catch (cause) {
      tool.status = "error";
      tool.error = errorText(cause);
      busy.value = false;
      return;
    }
    applyToolResponse(tool, response);
    round = 0;
    await runLoop();
  }

  /** 重试：用户消息从该处重新发送；助手回答从该处重新生成（丢弃其后内容）。 */
  async function retry(messageId: string) {
    if (busy.value || awaitingApproval.value) return;
    const index = messages.value.findIndex((message) => message.id === messageId);
    if (index < 0) return;
    const target = messages.value[index];
    const isUser =
      target.role === "user" && (target.text.trim().length > 0 || (target.attachments?.length ?? 0) > 0);
    const isAssistant =
      target.role === "assistant" && !target.tool && target.text.trim().length > 0;
    if (!isUser && !isAssistant) return;
    const engine = options.getAcpEngine?.() ?? null;
    if (!ready(engine)) return;
    stopping.value = false;
    round = 0;
    activeEngine = engine;
    // Drop any cached local-agent context that still contains the discarded reply.
    void acp.reset();
    messages.value = messages.value.slice(0, index);
    if (isUser) pushUser(target.text.trim(), target.attachments ?? []);
    await runLoop();
  }

  /** 保存用快照：纯 JSON 副本，避免响应式代理混入持久化载荷。 */
  function snapshot(): AiMessage[] {
    return JSON.parse(JSON.stringify(messages.value)) as AiMessage[];
  }

  /** 载入历史会话（重置循环状态；消息净化由调用方 lib/history 完成）。 */
  function loadMessages(next: AiMessage[]) {
    resetOnIdle = false;
    void acp.reset();
    messages.value = next;
    round = 0;
    stopping.value = false;
    clearError();
  }

  /** 在下一个检查点停止（进行中的一次生成/执行不会被打断）。 */
  function stop() {
    if (!busy.value) return;
    stopping.value = true;
  }

  function resetState() {
    void acp.reset();
    messages.value = [];
    round = 0;
    stopping.value = false;
    clearError();
  }

  function clear() {
    if (busy.value) return;
    resetState();
  }

  /** 会话切换：忙碌时在下一个检查点中止并清空，空闲时立即清空。 */
  function handleSessionChange() {
    if (busy.value) {
      resetOnIdle = true;
      stopping.value = true;
      return;
    }
    resetState();
  }

  function composePrompt(target: AiPanelTarget): string {
    const environment = options.getEnvironment();
    const skills = messages.value
      .flatMap((message) => message.attachments ?? [])
      .filter((attachment) => attachment.kind === "skill");
    const system = buildSystemPrompt({
      mode: options.getMode(),
      target: target.target,
      os: environment.os,
      shell: environment.shell,
      hostLabel: environment.hostLabel,
      locale: environment.locale,
      readOnly: target.readOnly,
      skills,
    });
    const transcript = buildTranscript(messages.value);
    return `${system}\n\n--- conversation ---\n${transcript}\n\nNext: reply with one JSON block or your final answer.`;
  }

  onBeforeUnmount(() => {
    void acp.reset();
  });

  return {
    messages,
    busy,
    stopping,
    error,
    errorDetail,
    awaitingApproval,
    hasMessages,
    send,
    approve,
    deny,
    retry,
    stop,
    clear,
    handleSessionChange,
    snapshot,
    loadMessages,
    clearError,
  };
}

function errorText(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(cause);
}
