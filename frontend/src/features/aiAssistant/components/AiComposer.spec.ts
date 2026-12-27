// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import AiComposer from "./AiComposer.vue";

const t = (key: string) => key;

function mountComposer(overrides: Partial<Record<string, unknown>> = {}) {
  return mount(AiComposer, {
    props: {
      t,
      busy: false,
      awaiting: false,
      disabledReason: null,
      attachments: [],
      commands: [],
      commandsLoading: false,
      commandsError: null,
      ...overrides,
    },
  });
}

function keydown(wrapper: VueWrapper, init: KeyboardEventInit & { keyCode?: number } = {}) {
  const textarea = wrapper.find("textarea");
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: init.keyCode, configurable: true });
  }
  textarea.element.dispatchEvent(event);
  return event;
}

async function type(wrapper: VueWrapper, value: string) {
  const textarea = wrapper.find("textarea");
  await textarea.setValue(value);
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("AiComposer IME composition handling", () => {
  it("sends on plain Enter and keeps Shift+Enter as a newline", async () => {
    const wrapper = mountComposer();
    await type(wrapper, "hello");
    keydown(wrapper, { key: "Enter", shiftKey: true });
    expect(wrapper.emitted("send")).toBeUndefined();
    keydown(wrapper, { key: "Enter" });
    expect(wrapper.emitted("send")).toHaveLength(1);
    expect(wrapper.emitted("send")?.[0]).toEqual(["hello", []]);
    wrapper.unmount();
  });

  it("ignores Enter flagged with isComposing", async () => {
    const wrapper = mountComposer();
    await type(wrapper, "你好");
    const event = keydown(wrapper, { key: "Enter", isComposing: true });
    expect(wrapper.emitted("send")).toBeUndefined();
    expect(event.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it("ignores Enter with keyCode 229 even when isComposing is false", async () => {
    const wrapper = mountComposer();
    await type(wrapper, "nihao");
    const event = keydown(wrapper, { key: "Enter", keyCode: 229 });
    expect(wrapper.emitted("send")).toBeUndefined();
    expect(event.defaultPrevented).toBe(false);
    // A real Enter afterwards still sends.
    keydown(wrapper);
    expect(wrapper.emitted("send")).toHaveLength(1);
    wrapper.unmount();
  });

  it("does not send for Enter between compositionstart and compositionend", async () => {
    const wrapper = mountComposer();
    const textarea = wrapper.find("textarea");
    await type(wrapper, "zhong");
    await textarea.trigger("compositionstart");
    // Some browsers omit isComposing on the candidate-confirm Enter.
    keydown(wrapper, { key: "Enter", keyCode: 13 });
    expect(wrapper.emitted("send")).toBeUndefined();
    await textarea.trigger("compositionend");
    wrapper.unmount();
  });

  it("swallows the Enter that immediately follows compositionend, then sends on the next one", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const wrapper = mountComposer();
    const textarea = wrapper.find("textarea");
    await type(wrapper, "你好");
    await textarea.trigger("compositionstart");
    await textarea.trigger("compositionend");

    // Safari/Chrome confirm Enter arrives right after compositionend as a
    // plain keydown (isComposing=false, keyCode=13).
    vi.spyOn(Date, "now").mockReturnValue(1_010);
    const confirm = keydown(wrapper, { key: "Enter", keyCode: 13 });
    expect(confirm.defaultPrevented).toBe(true);
    expect(wrapper.emitted("send")).toBeUndefined();

    // The user has to press Enter again after composition has ended.
    vi.spyOn(Date, "now").mockReturnValue(1_500);
    keydown(wrapper);
    expect(wrapper.emitted("send")).toHaveLength(1);
    expect(wrapper.emitted("send")?.[0]?.[0]).toBe("你好");
    wrapper.unmount();
  });

  it("sends on a later Enter even when compositionend just happened with no confirm Enter", async () => {
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    const wrapper = mountComposer();
    const textarea = wrapper.find("textarea");
    await type(wrapper, "ok");
    await textarea.trigger("compositionstart");
    await textarea.trigger("compositionend");
    vi.spyOn(Date, "now").mockReturnValue(2_005);
    keydown(wrapper);
    expect(wrapper.emitted("send")).toBeUndefined();
    vi.spyOn(Date, "now").mockReturnValue(2_400);
    keydown(wrapper);
    expect(wrapper.emitted("send")).toHaveLength(1);
    wrapper.unmount();
  });

  it("clears the composing state on blur so Enter works after refocusing", async () => {
    const wrapper = mountComposer();
    const textarea = wrapper.find("textarea");
    await type(wrapper, "abc");
    await textarea.trigger("compositionstart");
    await textarea.trigger("blur");
    keydown(wrapper);
    expect(wrapper.emitted("send")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("AiComposer slash commands with IME", () => {
  it("does not pick a command on an IME Enter and picks it on a real Enter", async () => {
    const wrapper = mountComposer({
      commands: [{ name: "compact", description: "Compact" }],
    });
    const textarea = wrapper.find("textarea");
    await type(wrapper, "/cl");
    await textarea.trigger("click");
    expect(wrapper.find(".ai-command-menu").exists()).toBe(true);

    keydown(wrapper, { key: "Enter", keyCode: 229 });
    expect(wrapper.find("textarea").element.value).toBe("/cl");
    expect(wrapper.find(".ai-command-menu").exists()).toBe(true);

    keydown(wrapper, { key: "Enter", keyCode: 13 });
    await wrapper.vm.$nextTick();
    expect(wrapper.find("textarea").element.value).toBe("/clear ");
    expect(wrapper.find(".ai-command-menu").exists()).toBe(false);
    expect(wrapper.emitted("send")).toBeUndefined();
    wrapper.unmount();
  });

  it("does not pick a command on the confirm Enter right after compositionend", async () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    const wrapper = mountComposer();
    const textarea = wrapper.find("textarea");
    await type(wrapper, "/sk");
    await textarea.trigger("click");
    await textarea.trigger("compositionstart");
    await textarea.trigger("compositionend");
    vi.spyOn(Date, "now").mockReturnValue(5_020);
    keydown(wrapper, { key: "Enter", keyCode: 13 });
    expect(wrapper.find("textarea").element.value).toBe("/sk");
    expect(wrapper.find(".ai-command-menu").exists()).toBe(true);

    vi.spyOn(Date, "now").mockReturnValue(5_600);
    keydown(wrapper, { key: "Enter", keyCode: 13 });
    await wrapper.vm.$nextTick();
    expect(wrapper.find("textarea").element.value).toBe("/skills ");
    wrapper.unmount();
  });
});
