// @vitest-environment happy-dom
// 输入区选择器的触发按钮：title 带完整「菜单名 · 当前值」，本机 Agent 的模型
// 触发器只显示模型名（提供方前缀与相邻 Agent 触发器重复），完整名称放 title。
import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import type { Component } from "vue";
import AiAgentMenu from "./AiAgentMenu.vue";
import AiAgentModelMenu from "./AiAgentModelMenu.vue";
import AiModeMenu from "./AiModeMenu.vue";
import AiModelMenu from "./AiModelMenu.vue";

const t = (key: string) => key;

const stubs = {
  Popover: { template: "<div><slot /></div>" },
  PopoverAnchor: { template: "<span><slot /></span>" },
  PopoverContent: { template: "<div><slot /></div>" },
};

function mountMenu(component: Component, props: Record<string, unknown>) {
  return mount(component, { props: { t, ...props }, global: { stubs } });
}

describe("composer trigger buttons", () => {
  it("names the chosen agent in the agent trigger title", () => {
    const wrapper = mountMenu(AiAgentMenu, {
      agents: [],
      selectedAgentId: "builtin",
      loading: false,
      error: null,
    });
    const trigger = wrapper.find(".ai-agent-trigger");
    expect(trigger.classes()).toContain("ai-chip-compact");
    expect(trigger.attributes("title")).toBe("aiPanel.agent.menuTitle · aiPanel.agent.builtin");
    expect(trigger.attributes("aria-label")).toBe("aiPanel.agent.menuTitle");
    expect(trigger.find(".ai-chip-label").text()).toBe("aiPanel.agent.builtin");
  });

  it("names the permission mode and its hint in the mode trigger title", () => {
    const wrapper = mountMenu(AiModeMenu, { mode: "full", readOnly: false, disabled: false });
    const trigger = wrapper.find(".ai-mode-trigger");
    expect(trigger.classes()).toContain("ai-chip-compact");
    expect(trigger.attributes("title")).toBe("aiPanel.mode.full · aiPanel.modeHint.full");
    expect(trigger.attributes("aria-label")).toBe("aiPanel.modeLabel: aiPanel.mode.full");
  });

  it("keeps the full provider / model name in the builtin model trigger title", () => {
    const wrapper = mountMenu(AiModelMenu, {
      models: [{ configId: "deepseek", model: "deepseek-v4-flash", name: "DeepSeek", isDefault: true }],
      providers: [{ configId: "deepseek", name: "DeepSeek" }],
      selectedModelKey: "deepseek::deepseek-v4-flash",
      loading: false,
      error: null,
    });
    const trigger = wrapper.find(".ai-model-trigger");
    expect(trigger.find(".ai-chip-label").text()).toBe("deepseek-v4-flash");
    expect(trigger.attributes("title")).toBe("aiAgent.model.menuTitle · DeepSeek / deepseek-v4-flash");
    expect(trigger.attributes("aria-label")).toBe("aiAgent.model.menuTitle: DeepSeek / deepseek-v4-flash");
  });

  it("drops the provider prefix from the local agent model trigger label", () => {
    const wrapper = mountMenu(AiAgentModelMenu, {
      models: [
        { id: "deepseek/v4-flash", name: "DeepSeek / DeepSeek V4.1 Flash" },
        { id: "anthropic/sonnet", name: "Anthropic / Claude Sonnet" },
      ],
      selectedModelId: "deepseek/v4-flash",
      loading: false,
      error: null,
    });
    const trigger = wrapper.find(".ai-model-trigger");
    expect(trigger.find(".ai-chip-label").text()).toBe("DeepSeek V4.1 Flash");
    expect(trigger.attributes("title")).toBe("aiAgent.model.menuTitle · DeepSeek / DeepSeek V4.1 Flash");
  });

  it("falls back to the raw id when the selected local agent model is unknown", () => {
    const wrapper = mountMenu(AiAgentModelMenu, {
      models: [],
      selectedModelId: "deepseek / v4-flash",
      loading: false,
      error: null,
    });
    expect(wrapper.find(".ai-chip-label").text()).toBe("v4-flash");
  });
});
