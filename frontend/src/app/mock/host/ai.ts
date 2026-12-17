/**
 * AI 宿主桥夹具（host.ai.*，Warp AI 对齐批）：记录会话/生成/推荐位请求供
 * smoke 走查断言，并按 prompt 任务分流罐头（面板生成 / 失败修复）。
 */

import { UNHANDLED, type Unhandled } from "./shared";

/** ?aichat=1：面板走查夹具——按对话进度回「工具调用块 → 完成块」。 */
const aiChatFixture = new URLSearchParams(location.search).get("aichat") === "1";

export const aiConversations: Array<Record<string, unknown>> = [];
export const aiGenerations: Array<Record<string, unknown>> = [];
const aiRecommendations: Array<Record<string, unknown>> = [];
let aiRecommendationClears = 0;

export function getAiRecommendationStats(): { pushes: number; clears: number } {
  return { pushes: aiRecommendations.length, clears: aiRecommendationClears };
}

/** host.ai.* 请求分发（其余 request 方法由父入口处理）。 */
export function handleAiHostRequest(method: string, params?: unknown): unknown | Unhandled {
  // host.ai.openConversation（Warp AI 对齐批）：记录请求供 smoke 断言
  // （title/prompt/context 与真实宿主 createPluginAiConversation 同形入参）。
  if (method === "host.ai.openConversation") {
    aiConversations.push((params ?? {}) as Record<string, unknown>);
    return null;
  }
  // 直连生成 + 推荐位（Warp AI 对齐批跟进）：记录请求供 smoke 断言；生成
  // 回罐头「命令 + Why」两行，prompt 原样记录（断言 triage 提示位与脱敏）。
  if (method === "host.ai.listModels") {
    // 与 DBX 模型选择器同形的夹具：两个已配置 Provider（多模型）+ 默认标记。
    return [
      { configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: false },
      { configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-pro", isDefault: false },
      { configId: "deepseek", name: "DeepSeek", model: "deepseek-flash", isDefault: false },
      { configId: "magpie", name: "magpie", model: "lsxd-opencode-ds", isDefault: true },
      { configId: "magpie", name: "magpie", model: "free", isDefault: false },
      { configId: "magpie", name: "magpie", model: "deepseek/deepseek-flash", isDefault: false },
      { configId: "magpie", name: "magpie", model: "lsxd/claude-sonnet-5-5", isDefault: false },
      { configId: "magpie", name: "magpie", model: "lsxd/qwen4-max", isDefault: false },
    ];
  }
  if (method === "host.ai.listProviders") {
    return [
      { configId: "deepseek", name: "DeepSeek" },
      { configId: "magpie", name: "magpie" },
      { configId: "openrouter", name: "OpenRouter" },
    ];
  }
  if (method === "host.ai.discoverModels") {
    const input = (params ?? {}) as { configId?: string };
    if (input.configId === "deepseek") {
      return [
        { configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: false },
        { configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-pro", isDefault: false },
        { configId: "deepseek", name: "DeepSeek", model: "deepseek-flash", isDefault: false },
        { configId: "deepseek", name: "DeepSeek", model: "deepseek-reasoner", isDefault: false },
      ];
    }
    if (input.configId === "magpie") {
      return [
        { configId: "magpie", name: "magpie", model: "lsxd-opencode-ds", isDefault: true },
        { configId: "magpie", name: "magpie", model: "free", isDefault: false },
        { configId: "magpie", name: "magpie", model: "deepseek/deepseek-flash", isDefault: false },
        { configId: "magpie", name: "magpie", model: "lsxd/claude-sonnet-5-5", isDefault: false },
        { configId: "magpie", name: "magpie", model: "lsxd/qwen4-max", isDefault: false },
      ];
    }
    if (input.configId === "openrouter") {
      return [
        { configId: "openrouter", name: "OpenRouter", model: "anthropic/claude-sonnet-4.5", isDefault: false },
        { configId: "openrouter", name: "OpenRouter", model: "google/gemini-2.5-pro", isDefault: false },
      ];
    }
    return [];
  }
  if (method === "host.ai.generateText") {
    const input = (params ?? {}) as { prompt?: string };
    aiGenerations.push(input);
    // 按任务分流罐头（AI 体验改造 v2）：# 搜索 prompt 带「User request:」标记
    // → 回 ls -S；失败修复 prompt 带「Diagnose the failure」标记 → 回 df -h
    // （既有修复走查断言依赖）。两罐头同守「首行命令 + Why 行」输出契约。
    const prompt = typeof input.prompt === "string" ? input.prompt : "";
    // AI 助手面板（ai/* 执行面）：提示词里带 transcript 标记。第一次回一个
    // run_command 工具块，看到工具观察后再收尾，驱动「执行 → 回灌 → 总结」全链路。
    if (aiChatFixture && prompt.includes("--- conversation ---")) {
      // 只数「本回合」（最后一个 USER 之后）的工具步：跨回合的旧工具卡不算。
      const turn = prompt.slice(Math.max(0, prompt.lastIndexOf("USER: ")));
      const steps = turn.split("ASSISTANT (tool call):").length - 1;
      const restart = turn.includes("restart");
      const reply =
        steps === 0
          ? restart
            ? 'Restarting the API service.\n```json\n{"tool":"run_command","command":"systemctl restart api"}\n```'
            : 'Let me check the disk first.\n```json\n{"tool":"run_command","command":"df -h","timeoutSecs":10}\n```'
          : restart
            ? '```json\n{"tool":"done","summary":"api.service restarted and is active."}\n```'
            : '```json\n{"tool":"done","summary":"Disk is 95% full on / (58G of 64G used). /srv still has room."}\n```';
      return new Promise((resolve) => setTimeout(() => resolve(reply), 300));
    }
    const can = prompt.includes("User request:")
      ? "ls -S\nWhy: sorts by size, largest first."
      : "df -h /srv\nWhy: the deploy failed because the disk filled up; check free space first.";
    // 400ms 延迟：等待态提示（loading 条 + 输入冻结）在走查里可观测。
    return new Promise((resolve) => setTimeout(() => resolve(can), 400));
  }
  if (method === "host.ai.setRecommendations") {
    aiRecommendations.push((params ?? {}) as Record<string, unknown>);
    return null;
  }
  if (method === "host.ai.clearRecommendations") {
    aiRecommendationClears += 1;
    return null;
  }
  return UNHANDLED;
}
