// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import RdpConnectDialog, { type RdpConnectOptions } from "./RdpConnectDialog.vue";

const seed: RdpConnectOptions = {
  host: "10.0.0.8",
  port: 3389,
  username: "administrator",
  width: 1280,
  height: 800,
  certificatePolicy: "prompt",
  clipboard: true,
  scaleMode: "fit",
};

/** DialogContent 走 Teleport：表单与按钮都在 document.body，不在 wrapper 子树。 */
function mounded() {
  return mount(RdpConnectDialog, {
    props: { locale: "zh-CN", open: false, seed },
    attachTo: document.body,
  });
}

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

describe("RdpConnectDialog", () => {
  it("submits interactiveLogon with the rest of the connection options", async () => {
    const wrapper = mounded();
    // open 变化才把 seed 填进表单（首次连接与回落弹窗共用这条路径）。
    await wrapper.setProps({ open: true });
    await wrapper.vm.$nextTick();
    expect(document.body.textContent).toContain("交互式登录");
    const toggle = byTestId<HTMLInputElement>("rdp-interactive-logon");
    expect(toggle.checked).toBe(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    await wrapper.vm.$nextTick();
    connectButton().click();
    await wrapper.vm.$nextTick();
    const emitted = wrapper.emitted("connect");
    expect(emitted).toHaveLength(1);
    expect(emitted![0]![0]).toMatchObject({
      host: "10.0.0.8",
      username: "administrator",
      interactiveLogon: true,
    });
    wrapper.unmount();
  });

  it("omits the password from the payload in interactive mode", async () => {
    // 交互式登录的凭据只在 Windows 登录界面输入：弹窗自己就不把密码交给下游，
    // 免得未来新增消费方直接转发（issue #6）。
    const wrapper = mount(RdpConnectDialog, {
      props: { locale: "zh-CN", open: false, seed: { ...seed, interactiveLogon: true } },
      attachTo: document.body,
    });
    await wrapper.setProps({ open: true });
    const password = document.body.querySelector<HTMLInputElement>('input[type="password"]');
    expect(password).toBeTruthy();
    password!.value = "hunter2";
    password!.dispatchEvent(new Event("input", { bubbles: true }));
    await wrapper.vm.$nextTick();
    connectButton().click();
    await wrapper.vm.$nextTick();
    const payload = wrapper.emitted("connect")![0]![0] as Record<string, unknown>;
    expect(payload.password).toBeUndefined();
    wrapper.unmount();
  });

  it("seeds interactiveLogon from the saved connection", async () => {
    // 连接配置里打开过的开关必须在回落弹窗回显：否则一次弹窗连接就会把它
    // 静默改回 false（issue #6 的配置路径失效）。
    const wrapper = mount(RdpConnectDialog, {
      props: { locale: "zh-CN", open: false, seed: { ...seed, interactiveLogon: true } },
      attachTo: document.body,
    });
    await wrapper.setProps({ open: true });
    await wrapper.vm.$nextTick();
    expect(byTestId<HTMLInputElement>("rdp-interactive-logon").checked).toBe(true);
    connectButton().click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("connect")![0]![0]).toMatchObject({ interactiveLogon: true });
    wrapper.unmount();
  });

  it("seeds and emits the desktop scale factor", async () => {
    const wrapper = mount(RdpConnectDialog, {
      props: { locale: "zh-CN", open: false, seed: { ...seed, scaleFactor: 150 } },
      attachTo: document.body,
    });
    await wrapper.setProps({ open: true });
    await wrapper.vm.$nextTick();
    const select = byTestId<HTMLSelectElement>("rdp-scale-factor");
    expect(select.value).toBe("150");
    select.value = "175";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await wrapper.vm.$nextTick();
    connectButton().click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("connect")![0]![0]).toMatchObject({ scaleFactor: 175 });
    wrapper.unmount();
  });

  it("falls back to 100% for an out-of-range scale factor", async () => {
    const wrapper = mount(RdpConnectDialog, {
      props: { locale: "zh-CN", open: false, seed: { ...seed, scaleFactor: 9999 } },
      attachTo: document.body,
    });
    await wrapper.setProps({ open: true });
    await wrapper.vm.$nextTick();
    expect(byTestId<HTMLSelectElement>("rdp-scale-factor").value).toBe("100");
    connectButton().click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("connect")![0]![0]).toMatchObject({ scaleFactor: 100 });
    wrapper.unmount();
  });
});
