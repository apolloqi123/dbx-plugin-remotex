// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import AiGuide from "./AiGuide.vue";

const t = (key: string) => key;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("AiGuide", () => {
  it("walks three steps and emits done on the final action", async () => {
    const wrapper = mount(AiGuide, {
      props: { t },
      attachTo: document.body,
    });
    expect(wrapper.find(".aig-c").text()).toContain("1 / 3");
    expect(wrapper.text()).toContain("aiPanel.guide.b1");
    await wrapper.find(".aig-b").trigger("click");
    expect(wrapper.find(".aig-c").text()).toContain("2 / 3");
    expect(wrapper.text()).toContain("aiPanel.agent.menuTitle");
    expect(wrapper.text()).toContain("aiPanel.guide.b2");
    await wrapper.find(".aig-b").trigger("click");
    expect(wrapper.find(".aig-c").text()).toContain("3 / 3");
    expect(wrapper.text()).toContain("aiPanel.modeLabel");
    expect(wrapper.find(".aig-b").text()).toBe("aiPanel.toolStatus.ok");
    await wrapper.find(".aig-b").trigger("click");
    expect(wrapper.emitted("done")).toHaveLength(1);
    expect(wrapper.emitted("skip")).toBeUndefined();
    wrapper.unmount();
  });

  it("shows the continuation step counter when opened after the toolbar entry", () => {
    const wrapper = mount(AiGuide, { props: { t, offset: 1 }, attachTo: document.body });
    expect(wrapper.find(".aig-c").text()).toContain("2 / 4");
    wrapper.unmount();
  });

  it("skips via the close button or Escape", async () => {
    const first = mount(AiGuide, { props: { t }, attachTo: document.body });
    await first.find(".aig-h button").trigger("click");
    expect(first.emitted("skip")).toHaveLength(1);
    first.unmount();
    const second = mount(AiGuide, { props: { t }, attachTo: document.body });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(second.emitted("skip")).toHaveLength(1);
    second.unmount();
  });
});
