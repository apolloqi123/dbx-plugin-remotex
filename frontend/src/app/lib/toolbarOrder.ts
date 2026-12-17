// 工具条主操作按钮的自定义顺序：拖动图标重排，顺序按 pluginStore 全局持久化。
// 位置按“图标 key + 分组”描述，模板据此动态渲染并插入分组分隔线。

import { pluginStore } from "../../shared/lib/pluginStore";

export const TOOLBAR_ORDER_KEY = "ssh-toolbar-order";

export const DEFAULT_TOOLBAR_ORDER = [
  "pane-swap",
  "zoom-out",
  "zoom-in",
  "session",
  "serial-upload",
  "reconnect",
  "sudo",
  "forwards",
  "quick-commands",
  "batch-send",
  "agent",
  "record",
  "metrics",
  "docker",
  "transfers",
  "ai",
  "sftp",
  "audit",
  "settings",
] as const;

export type ToolbarItemKey = (typeof DEFAULT_TOOLBAR_ORDER)[number];

/** 分组只影响分隔线的位置（拖动跨组时分隔线自然跟随）。 */
export const TOOLBAR_SECTIONS: Record<ToolbarItemKey, string> = {
  "pane-swap": "view",
  "zoom-out": "view",
  "zoom-in": "view",
  session: "session",
  "serial-upload": "ops",
  reconnect: "ops",
  sudo: "ops",
  forwards: "ops",
  "quick-commands": "tools",
  "batch-send": "tools",
  agent: "tools",
  record: "record",
  metrics: "observe",
  docker: "observe",
  transfers: "panels",
  ai: "panels",
  sftp: "panels",
  audit: "config",
  settings: "config",
};

export interface ToolbarMode {
  rdpOrVnc: boolean;
  serial: boolean;
  local: boolean;
  telnet: boolean;
  vnc: boolean;
}

/** 当前模式是否显示某个工具条图标（与原模板各按钮的 v-if 条件逐条对齐）。 */
export function toolbarKeyVisible(key: string, mode: ToolbarMode): boolean {
  if (key === "session") return true;
  if (mode.rdpOrVnc) return false;
  if (key === "serial-upload") return mode.serial;
  if (["reconnect", "sudo", "batch-send", "sftp"].includes(key)) return !mode.local;
  if (key === "forwards") {
    return !mode.local && !mode.serial && !mode.telnet && !mode.vnc;
  }
  return true;
}

const KNOWN = new Set<string>(DEFAULT_TOOLBAR_ORDER);

/** 校验持久化顺序：只收已知 key、去重，缺失的新图标按默认顺序补到末尾。 */
export function normalizeToolbarOrder(raw: string | null): string[] {
  const parsed: unknown = raw ? safeParse(raw) : null;
  const out: string[] = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (typeof item === "string" && KNOWN.has(item) && !out.includes(item)) out.push(item);
    }
  }
  for (const key of DEFAULT_TOOLBAR_ORDER) {
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function loadToolbarOrder(): string[] {
  try {
    return normalizeToolbarOrder(pluginStore.getItem(TOOLBAR_ORDER_KEY));
  } catch {
    return [...DEFAULT_TOOLBAR_ORDER];
  }
}

export function saveToolbarOrder(order: readonly string[]): void {
  try {
    pluginStore.setItem(TOOLBAR_ORDER_KEY, JSON.stringify(normalizeToolbarOrder(JSON.stringify(order))));
  } catch {
    // 存储不可用时仅保留本次会话的排序。
  }
}

/** 把 source 移到 target 之前/之后（after=false 为之前）。 */
export function moveToolbarKey(
  order: readonly string[],
  source: string,
  target: string,
  after: boolean,
): string[] {
  const next = order.slice();
  const from = next.indexOf(source);
  if (from < 0 || source === target) return next;
  next.splice(from, 1);
  const targetIndex = next.indexOf(target);
  if (targetIndex < 0) return order.slice();
  next.splice(after ? targetIndex + 1 : targetIndex, 0, source);
  return next;
}
