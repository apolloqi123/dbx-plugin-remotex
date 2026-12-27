// @vitest-environment happy-dom
// AI 助手空对话欢迎页：顶部品牌区 + 三张建议卡片（图标 / 标题 / 描述 / 箭头），
// 点击卡片发送完整提示词；窄面板工具条收缩规则由源码守卫。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import AiAssistantPanel from "./AiAssistantPanel.vue";
import { resetAiEntryIntro } from "../lib/onboarding";
import { AI_GUIDE_STORE_KEY } from "../lib/panelStore";
import { pluginStore } from "../../../shared/lib/pluginStore";
import composerSource from "./AiComposer.vue?raw";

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
  it("renders the brand hero above the suggestion cards", async () => {
    installMock();
    const wrapper = mountPanel();
    await flushPromises();

    const empty = wrapper.find(".ai-empty");
    expect(empty.exists()).toBe(true);
    expect(empty.find(".ai-empty-kicker").text()).toBe("aiPanel.emptyKicker");
    expect(empty.find(".ai-empty-lead").text()).toBe("aiPanel.emptyTitle");
    expect(empty.find(".ai-empty-sub").text()).toBe("aiPanel.emptyBody");
    expect(empty.find(".ai-empty-emblem svg").exists()).toBe(true);
    expect(empty.find(".ai-empty-spark").exists()).toBe(true);
    // 头部在建议区之前（靠上构图，不居中悬空）。
    const hero = empty.find(".ai-empty-hero").element;
    const cards = empty.find(".ai-suggestions").element;
    expect(hero.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    wrapper.unmount();
  });

  it("shows three cards with icon, title, description and arrow", async () => {
    installMock();
    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find(".ai-suggestions-label").text()).toBe("aiPanel.suggestionsLabel");
    const cards = wrapper.findAll(".ai-suggestion");
    expect(cards).toHaveLength(3);
    expect(cards.map((card) => card.classes().filter((name) => name.startsWith("is-")))).toEqual([
      ["is-disk"],
      ["is-services"],
      ["is-ports"],
    ]);
    for (const card of cards) {
      expect(card.find(".ai-suggestion-icon svg").exists()).toBe(true);
      expect(card.find(".ai-suggestion-title").text()).not.toBe("");
      expect(card.find(".ai-suggestion-desc").text()).not.toBe("");
      expect(card.find(".ai-suggestion-arrow").exists()).toBe(true);
    }
    expect(cards[0].find(".ai-suggestion-title").text()).toBe("aiPanel.suggestion.diskTitle");
    expect(cards[1].find(".ai-suggestion-desc").text()).toBe("aiPanel.suggestion.servicesDesc");
    expect(cards[2].find(".ai-suggestion-title").text()).toBe("aiPanel.suggestion.portsTitle");
    wrapper.unmount();
  });

  it("sends the full prompt of the clicked card and leaves the empty state", async () => {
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
