// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AiMessageList from "./AiMessageList.vue";
import type { AiMessage } from "../lib/types";

const t = (key: string) => key;
const messages: AiMessage[] = [
  { id: "u1", role: "user", text: "check disk", at: 1 },
  { id: "a1", role: "assistant", text: "Disk is **95%** full.", at: 2 },
];

afterEach(() => {
  vi.restoreAllMocks();
  delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("AiMessageList actions", () => {
  it("copies a message and shows copied feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const wrapper = mount(AiMessageList, { props: { t, messages, busy: false } });
    const copyButtons = wrapper.findAll('button[aria-label="aiPanel.message.copy"]');
    expect(copyButtons).toHaveLength(2);
    await copyButtons[1].trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("Disk is **95%** full.");
    expect(
      wrapper.findAll('button[aria-label="aiPanel.message.copied"]').length,
    ).toBe(1);
  });

  it("shows executing-command feedback while a tool is running", () => {
    const running: AiMessage[] = [
      { id: "a1", role: "assistant", text: "", at: 1, tool: { command: "systemctl restart api", status: "running" } },
    ];
    const wrapper = mount(AiMessageList, { props: { t, messages: running, busy: true } });
    expect(wrapper.find(".ai-tool-running").text()).toBe("aiPanel.tool.running");
    expect(wrapper.find(".ai-thinking").text()).toBe("aiPanel.tool.running");
    const thinking = mount(AiMessageList, { props: { t, messages, busy: true } });
    expect(thinking.find(".ai-thinking").text()).toBe("aiPanel.thinking");
  });

  it("emits retry for user and assistant messages and disables it while busy", async () => {
    const wrapper = mount(AiMessageList, {
      props: { t, messages, busy: false, retryDisabled: false },
    });
    const retryButtons = wrapper.findAll('button[aria-label="aiPanel.message.retry"]');
    expect(retryButtons).toHaveLength(2);
    await retryButtons[0].trigger("click");
    await retryButtons[1].trigger("click");
    expect(wrapper.emitted("retry")).toEqual([["u1"], ["a1"]]);

    await wrapper.setProps({ busy: true });
    expect(
      wrapper
        .findAll('button[aria-label="aiPanel.message.retry"]')
        .every((button) => (button.element as HTMLButtonElement).disabled),
    ).toBe(true);
    await wrapper.setProps({ busy: false, retryDisabled: true });
    expect(
      wrapper
        .findAll('button[aria-label="aiPanel.message.retry"]')
        .every((button) => (button.element as HTMLButtonElement).disabled),
    ).toBe(true);
  });
});
