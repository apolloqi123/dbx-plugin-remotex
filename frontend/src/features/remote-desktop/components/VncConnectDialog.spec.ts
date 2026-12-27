// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { pluginStore } from "../../../shared/lib/pluginStore";
import VncConnectDialog from "./VncConnectDialog.vue";

function byTestId<T extends HTMLElement>(id: string): T {
  const node = document.body.querySelector<T>(`[data-testid="${id}"]`);
  expect(node, id).toBeTruthy();
  return node!;
}

function connectButton(): HTMLButtonElement {
  const button = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.className.includes("primary-button"));
  expect(button).toBeTruthy();
  return button!;
}

describe("VncConnectDialog", () => {
  beforeEach(() => {
    pluginStore.removeItem("vnc-connect-last");
  });

  it("emits readOnly when the view-only checkbox is selected", async () => {
    const wrapper = mount(VncConnectDialog, {
      props: { locale: "zh-CN", open: false, seed: { host: "10.0.0.7", port: 5900 } },
      attachTo: document.body,
    });
    await wrapper.setProps({ open: true });
    await wrapper.vm.$nextTick();
    expect(document.body.textContent).toContain("仅查看");
    const checkbox = byTestId<HTMLInputElement>("vnc-read-only");
    expect(checkbox.checked).toBe(false);
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    await wrapper.vm.$nextTick();
    connectButton().click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("connect")).toHaveLength(1);
    expect(wrapper.emitted("connect")![0]![0]).toMatchObject({
      host: "10.0.0.7",
      port: 5900,
      readOnly: true,
      useStoredCredentials: false,
    });
    wrapper.unmount();
  });

  it("defaults readOnly to false", async () => {
    const wrapper = mount(VncConnectDialog, {
      props: { locale: "en", open: false, seed: { host: "10.0.0.7" } },
      attachTo: document.body,
    });
    await wrapper.setProps({ open: true });
    await wrapper.vm.$nextTick();
    expect(document.body.textContent).toContain("View only");
    connectButton().click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("connect")![0]![0]).toMatchObject({ readOnly: false });
    wrapper.unmount();
  });
});
