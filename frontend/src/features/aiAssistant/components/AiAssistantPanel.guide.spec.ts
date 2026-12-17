// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import AiAssistantPanel from "./AiAssistantPanel.vue";
import { aiEntryIntroDone, resetAiEntryIntro } from "../lib/onboarding";
import { AI_GUIDE_STORE_KEY, AI_GUIDE_VERSION, shouldShowAiGuide } from "../lib/panelStore";
import { pluginStore } from "../../../shared/lib/pluginStore";

const target = { sessionId: "s1", target: "ssh", readOnly: false, connectionId: "c1" } as const;

function installMock() {
  window.dbxPlugin = {
    capabilities: { aiCompletion: true },
    request: async (method: string) => {
      if (method === "host.ai.listModels") {
        return [{ configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: true }];
      }
      return null;
    },
    invoke: async (method: string) => {
      if (method === "ai/agents/detect") return { agents: [] };
      if (method === "ai/session/open") return { readOnly: false };
      return null;
    },
  } as never;
}

function mountPanel(active = true) {
  return mount(AiAssistantPanel, {
    props: {
      t: (key: string) => key,
      locale: "zh-CN",
      target: { ...target },
      active,
    },
    attachTo: document.body,
  });
}

beforeEach(() => {
  pluginStore.removeItem(AI_GUIDE_STORE_KEY);
  resetAiEntryIntro();
  installMock();
});

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
  pluginStore.removeItem(AI_GUIDE_STORE_KEY);
  resetAiEntryIntro();
  document.body.innerHTML = "";
});

describe("AiAssistantPanel first-open guide", () => {
  it("shows on first open after upgrade, completes, and stays closed next time", async () => {
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.find(".aig").exists()).toBe(true);
    expect(wrapper.find("[data-guide='composer']").exists()).toBe(true);
    expect(wrapper.find("[data-guide='agent']").exists()).toBe(true);
    expect(wrapper.find("[data-guide='mode']").exists()).toBe(true);

    await wrapper.find(".aig-b").trigger("click");
    await wrapper.find(".aig-b").trigger("click");
    await wrapper.find(".aig-b").trigger("click");
    expect(wrapper.find(".aig").exists()).toBe(false);
    expect(pluginStore.getItem(AI_GUIDE_STORE_KEY)).toBe(String(AI_GUIDE_VERSION));
    wrapper.unmount();

    const second = mountPanel();
    await flushPromises();
    expect(second.find(".aig").exists()).toBe(false);
    // 打开历史视图后再点指引：先退出历史，确保被高亮的输入区存在。
    await second.find("button[title='aiHistory.title']").trigger("click");
    expect(second.find(".ai-history-view").exists()).toBe(true);
    await second.find("button[title='aiPanel.guide.open']").trigger("click");
    expect(second.find(".ai-history-view").exists()).toBe(false);
    expect(second.find("[data-guide='composer']").exists()).toBe(true);
    expect(second.find(".aig").exists()).toBe(true);
    await second.find(".aig-h button").trigger("click");
    expect(second.find(".aig").exists()).toBe(false);
    second.unmount();
  });

  it("does not consume Escape or mark seen while hidden by v-show", async () => {
    const wrapper = mountPanel(false);
    await flushPromises();
    expect(wrapper.find(".aig").exists()).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(pluginStore.getItem(AI_GUIDE_STORE_KEY)).toBeNull();
    await wrapper.setProps({ active: true });
    await nextTick();
    expect(wrapper.find(".aig").exists()).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.find(".aig").exists()).toBe(false);
    expect(pluginStore.getItem(AI_GUIDE_STORE_KEY)).toBe(String(AI_GUIDE_VERSION));
    wrapper.unmount();
  });

  it("continues as 2/4 after the toolbar entry step, then replays standalone as 1/3", async () => {
    aiEntryIntroDone.value = true;
    const wrapper = mountPanel();
    await flushPromises();
    expect(wrapper.find(".aig-c").text()).toContain("2 / 4");
    await wrapper.find(".aig-b").trigger("click");
    expect(wrapper.find(".aig-c").text()).toContain("3 / 4");
    await wrapper.find(".aig-b").trigger("click");
    expect(wrapper.find(".aig-c").text()).toContain("4 / 4");
    await wrapper.find(".aig-b").trigger("click");
    await nextTick();
    expect(wrapper.find(".aig").exists()).toBe(false);
    expect(shouldShowAiGuide()).toBe(false);
    await wrapper.find("button[title='aiPanel.guide.open']").trigger("click");
    await nextTick();
    expect(wrapper.find(".aig-c").text()).toContain("1 / 3");
    wrapper.unmount();
  });

  it("skip also marks the guide as seen", async () => {
    const wrapper = mountPanel();
    await flushPromises();
    await wrapper.find(".aig-h button").trigger("click");
    expect(pluginStore.getItem(AI_GUIDE_STORE_KEY)).toBe(String(AI_GUIDE_VERSION));
    wrapper.unmount();
  });
});
