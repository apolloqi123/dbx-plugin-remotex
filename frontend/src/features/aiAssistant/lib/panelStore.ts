// 面板偏好持久化（pluginStore 单键 JSON）：选中的 agent / 模型 / 权限档。
//
// 对话内容不落盘——重启即清，避免把可能含敏感输出的 transcript 写进宿主
// 存储；只有"下次打开用哪套设置"这三位需要跨会话记住。

import { pluginStore } from "../../../shared/lib/pluginStore";
import {
  AI_BUILTIN_AGENT_ID,
  sanitizeAiPermissionMode,
  type AiPanelPrefs,
  type AiPermissionMode,
} from "./types";

export const AI_PANEL_STORE_KEY = "ssh-ai-panel";

/** 首次使用指引的已读版本（0.1.8 升级后无此键或旧版本 = 首次打开显示）。
 *  v2：新增连接后工具条入口步骤（1/4 → 面板 2/4–4/4），已看过旧版面板引导的用户也再引导一次。 */
export const AI_GUIDE_STORE_KEY = "ssh-ai-panel-guide";
export const AI_GUIDE_VERSION = 2;

export function shouldShowAiGuide(): boolean {
  try {
    const version = Number(pluginStore.getItem(AI_GUIDE_STORE_KEY));
    return !Number.isFinite(version) || version < AI_GUIDE_VERSION;
  } catch {
    return true;
  }
}

export function markAiGuideSeen(): void {
  try {
    pluginStore.setItem(AI_GUIDE_STORE_KEY, String(AI_GUIDE_VERSION));
  } catch {
    // 持久化失败不阻断：最坏情况下次打开再显示一次指引。
  }
}

export const AI_PANEL_DEFAULTS: AiPanelPrefs = {
  agentId: AI_BUILTIN_AGENT_ID,
  mode: "restricted",
  modelKey: "",
  agentModels: {},
};

function sanitizeAgentModels(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean: Record<string, string> = {};
  for (const [agentId, model] of Object.entries(raw as Record<string, unknown>)) {
    const id = agentId.trim();
    if (!id || typeof model !== "string") continue;
    const value = model.trim();
    if (value) clean[id] = value;
  }
  return clean;
}

export function sanitizeAiPanelPrefs(raw: unknown): AiPanelPrefs {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    agentId:
      typeof source.agentId === "string" && source.agentId.trim()
        ? source.agentId.trim()
        : AI_PANEL_DEFAULTS.agentId,
    mode: sanitizeAiPermissionMode(source.mode),
    modelKey: typeof source.modelKey === "string" ? source.modelKey : "",
    agentModels: sanitizeAgentModels(source.agentModels),
  };
}

export function loadAiPanelPrefs(): AiPanelPrefs {
  try {
    const raw = pluginStore.getItem(AI_PANEL_STORE_KEY);
    return sanitizeAiPanelPrefs(raw == null || raw === "" ? undefined : JSON.parse(raw));
  } catch {
    return { ...AI_PANEL_DEFAULTS };
  }
}

export function saveAiPanelPrefs(prefs: AiPanelPrefs): void {
  try {
    pluginStore.setItem(AI_PANEL_STORE_KEY, JSON.stringify(prefs));
  } catch {
    // 持久化失败不阻断本次会话：内存态仍然生效。
  }
}

/** 模型选择键：`configId::model`（宿主可能同时配置多个同模型条目）。 */
export function modelKeyOf(configId: string, model: string): string {
  return `${configId}::${model}`;
}

/** 解析模型选择键（手动输入的模型 ID 也靠它还原 configId/model）。 */
export function parseModelKey(key: string): { configId: string; model: string } | null {
  const separator = key.indexOf("::");
  if (separator <= 0) return null;
  const configId = key.slice(0, separator).trim();
  const model = key.slice(separator + 2).trim();
  if (!configId || !model) return null;
  return { configId, model };
}

export function permissionModeLabelKey(mode: AiPermissionMode): string {
  return `aiPanel.mode.${mode}`;
}
