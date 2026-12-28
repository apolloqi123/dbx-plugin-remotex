// @vitest-environment happy-dom
// AI 助手空对话欢迎页：居中细线图标 + 标题/副标题 + 三条轻描边建议（文字 + 细箭头），
// 点击条目发送完整提示词；窄面板工具条收缩规则由源码守卫。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import AiAssistantPanel from "./AiAssistantPanel.vue";
import { resetAiEntryIntro } from "../lib/onboarding";
import { AI_GUIDE_STORE_KEY } from "../lib/panelStore";
import { pluginStore } from "../../../shared/lib/pluginStore";
// @ts-ignore — Node 内建类型未在 frontend tsconfig 的 types 中引入（仅 vite/client）。
import { readFileSync } from "node:fs";
// @ts-ignore — 同上。
import { resolve } from "node:path";
import composerSource from "./AiComposer.vue?raw";

// happy-dom 下 import.meta.url 不是 file: 协议，按仓库的 frontend 工作目录读取样式源码。
// @ts-ignore — process 来自 Node 全局类型，未在 tsconfig types 中引入。
const emptyStateCss = readFileSync(resolve(process.cwd(), "src/features/aiAssistant/components/aiEmptyState.css"), "utf8");

const target = { sessionId: "s1", target: "ssh", readOnly: false, connectionId: "c1" } as const;

function installMock() {
  const prompts: string[] = [];
  window.dbxPlugin = {
    capabilities: { aiCompletion: true },
    request: async (method: string, params?: Record<string, unknown>) => {
      if (method === "host.ai.listModels") {
        return [{ configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: true }];
      }
      if (method === "host.ai.generateText") {
        prompts.push(String(params?.prompt ?? ""));
        return '```json\n{"tool":"done","summary":"all clear"}\n```';
      }
      return null;
    },
    invoke: async (method: string) => {
      if (method === "ai/agents/detect") return { agents: [] };
      if (method === "ai/session/open") return { readOnly: false };
      return null;
    },
  } as never;
  return prompts;
}

function mountPanel() {
  return mount(AiAssistantPanel, {
    props: {
      t: (key: string) => key,
      locale: "zh-CN",
      target: { ...target },
      active: true,
    },
    attachTo: document.body,
  });
}

beforeEach(() => {
  pluginStore.setItem(AI_GUIDE_STORE_KEY, "99");
  resetAiEntryIntro();
});

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
  pluginStore.removeItem(AI_GUIDE_STORE_KEY);
  resetAiEntryIntro();
  document.body.innerHTML = "";
});

describe("AiAssistantPanel empty state", () => {
  it("renders the centered hero (monitor icon, title, subtitle) above the suggestions", async () => {
    installMock();
    const wrapper = mountPanel();
    await flushPromises();

    const empty = wrapper.find(".ai-empty");
    expect(empty.exists()).toBe(true);
    expect(empty.find(".ai-empty-emblem svg").exists()).toBe(true);
    expect(empty.find(".ai-empty-lead").text()).toBe("aiPanel.emptyTitle");
    expect(empty.find(".ai-empty-sub").text()).toBe("aiPanel.emptyBody");
    // 没有旧的机器人 / 星标 / kicker / 分区标题等装饰。
    expect(empty.find(".ai-empty-kicker").exists()).toBe(false);
    expect(empty.find(".ai-empty-spark").exists()).toBe(false);
    expect(empty.find(".ai-suggestions-label").exists()).toBe(false);
    // 头部在建议区之前。
    const hero = empty.find(".ai-empty-hero").element;
    const cards = empty.find(".ai-suggestions").element;
    expect(hero.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    wrapper.unmount();
  });

  it("shows three plain suggestion rows with text and a trailing arrow", async () => {
    installMock();
    const wrapper = mountPanel();
    await flushPromises();

    const rows = wrapper.findAll(".ai-suggestion");
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.find(".ai-suggestion-text").text())).toEqual([
      "aiPanel.suggestion.disk",
      "aiPanel.suggestion.services",
      "aiPanel.suggestion.ports",
    ]);
    for (const row of rows) {
      expect(row.find(".ai-suggestion-icon").exists()).toBe(false);
      expect(row.find(".ai-suggestion-desc").exists()).toBe(false);
      expect(row.find(".ai-suggestion-arrow").exists()).toBe(true);
    }
    wrapper.unmount();
  });

  it("uses the light outlined row style from the reference design", () => {
    expect(emptyStateCss).toMatch(/\.ai-empty\s*\{[^}]*justify-content:\s*center/s);
    expect(emptyStateCss).toMatch(/\.ai-suggestion\s*\{[^}]*background:\s*transparent/s);
    expect(emptyStateCss).toMatch(/\.ai-suggestion\s*\{[^}]*border:\s*1px solid var\(--card-border\)/s);
    expect(emptyStateCss).toMatch(/\.ai-suggestion\s*\{[^}]*font-weight:\s*400/s);
    expect(emptyStateCss).not.toContain("var(--tone-");
    expect(emptyStateCss).not.toContain("radial-gradient");
  });

  it("sends the full prompt of the clicked row and leaves the empty state", async () => {
    const prompts = installMock();
    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.findAll(".ai-suggestion")[2].trigger("click");
    await flushPromises();
    await nextTick();

    expect(wrapper.text()).toContain("aiPanel.suggestion.ports");
    expect(wrapper.find(".ai-empty").exists()).toBe(false);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("aiPanel.suggestion.ports");
    wrapper.unmount();
  });

  it("keeps the narrow-panel collapse rules in the composer stylesheet", () => {
    expect(composerSource).toContain("container-type: inline-size");
    expect(composerSource).toMatch(/@container \(max-width: \d+px\)/);
    expect(composerSource).toContain(".ai-chip-compact .ai-chip-label");
    expect(composerSource).toContain(".ai-model-trigger");
  });
});
