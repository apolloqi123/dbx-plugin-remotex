// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { pluginStore } from "../../../shared/lib/pluginStore";
import {
  AI_GUIDE_STORE_KEY,
  AI_GUIDE_VERSION,
  AI_PANEL_DEFAULTS,
  AI_PANEL_STORE_KEY,
  loadAiPanelPrefs,
  markAiGuideSeen,
  modelKeyOf,
  saveAiPanelPrefs,
  sanitizeAiPanelPrefs,
  shouldShowAiGuide,
} from "./panelStore";

beforeEach(() => {
  localStorage.clear();
  pluginStore.removeItem(AI_PANEL_STORE_KEY);
});

describe("AI panel preferences", () => {
  it("falls back to the built-in agent, restricted tier and no model", () => {
    expect(loadAiPanelPrefs()).toEqual(AI_PANEL_DEFAULTS);
  });

  it("round-trips the three persisted choices", () => {
    saveAiPanelPrefs({
      agentId: "builtin",
      mode: "full",
      modelKey: modelKeyOf("cfg", "gpt"),
      agentModels: { opencode: "deepseek/deepseek-v4-pro" },
    });
    expect(loadAiPanelPrefs()).toEqual({
      agentId: "builtin",
      mode: "full",
      modelKey: "cfg::gpt",
      agentModels: { opencode: "deepseek/deepseek-v4-pro" },
    });
  });

  it("sanitizes unknown modes and empty agent ids", () => {
    saveAiPanelPrefs({
      agentId: "  ",
      mode: "yolo" as never,
      modelKey: 7 as never,
      agentModels: { " opencode ": " m1 ", bad: 7 } as never,
    });
    expect(loadAiPanelPrefs()).toEqual({
      agentId: "builtin",
      mode: "restricted",
      modelKey: "",
      agentModels: { opencode: "m1" },
    });
  });

  it("survives corrupt JSON", () => {
    pluginStore.setItem(AI_PANEL_STORE_KEY, "{not json");
    expect(loadAiPanelPrefs()).toEqual(AI_PANEL_DEFAULTS);
  });

  it("keeps a custom agent id and trims it", () => {
    expect(sanitizeAiPanelPrefs({ agentId: " opencode ", mode: "readonly" })).toEqual({
      agentId: "opencode",
      mode: "readonly",
      modelKey: "",
      agentModels: {},
    });
  });
});

describe("AI panel guide", () => {
  it("shows once after upgrade and stays dismissed across saves", () => {
    expect(shouldShowAiGuide()).toBe(true);
    markAiGuideSeen();
    expect(pluginStore.getItem(AI_GUIDE_STORE_KEY)).toBe(String(AI_GUIDE_VERSION));
    expect(shouldShowAiGuide()).toBe(false);
    // 0.1.7 的旧偏好键没有引导标记，升级后首次打开仍会显示。
    pluginStore.removeItem(AI_GUIDE_STORE_KEY);
    pluginStore.setItem(AI_PANEL_STORE_KEY, JSON.stringify({ agentId: "builtin", mode: "restricted" }));
    expect(shouldShowAiGuide()).toBe(true);
  });

  it("treats older or corrupt versions as unseen", () => {
    pluginStore.setItem(AI_GUIDE_STORE_KEY, "0");
    expect(shouldShowAiGuide()).toBe(true);
    // 旧版 v1 仅面板引导：升级到含连接入口步骤的 v2 后再展示一次。
    pluginStore.setItem(AI_GUIDE_STORE_KEY, "1");
    expect(shouldShowAiGuide()).toBe(true);
    pluginStore.setItem(AI_GUIDE_STORE_KEY, "not-a-version");
    expect(shouldShowAiGuide()).toBe(true);
    pluginStore.setItem(AI_GUIDE_STORE_KEY, "3");
    expect(shouldShowAiGuide()).toBe(false);
  });
});
