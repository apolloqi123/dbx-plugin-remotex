// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import VncSurface from "./VncSurface.vue";
import RdpSurface from "./RdpSurface.vue";

const originalPlatform = navigator.platform;
const originalBridge = (window as unknown as { dbxPlugin?: unknown }).dbxPlugin;

beforeEach(() => {
  Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true });
  (window as unknown as { dbxPlugin: unknown }).dbxPlugin = {
    clipboard: { readText: async () => "clip", writeText: async () => undefined },
    decodeBase64: () => new Uint8Array(),
  };
});

afterEach(() => {
  Object.defineProperty(window.navigator, "platform", { value: originalPlatform, configurable: true });
  (window as unknown as { dbxPlugin?: unknown }).dbxPlugin = originalBridge;
});

describe("remote desktop surfaces", () => {
/** happy-dom has no CompositionEvent data field; build a plain event carrying `data`. */
function compositionEvent(type: "compositionstart" | "compositionend", data?: string): Event {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "data", { value: data });
  return event;
}

  it("VNC: macOS Cmd sends Control down and releases it on Cmd keyup", async () => {
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      const canvas = wrapper.get("canvas");
      await canvas.trigger("keydown", { code: "MetaLeft", key: "Meta", metaKey: true });
      const down = wrapper.emitted("input") ?? [];
      expect(down).toHaveLength(1);
      expect(down[0][0]).toMatchObject({ kind: "key", keysym: 0xffe3, pressed: true });

      await canvas.trigger("keyup", { code: "MetaLeft", key: "Meta", metaKey: false });
      const events = wrapper.emitted("input") ?? [];
      expect(events).toHaveLength(2);
      expect(events[1][0]).toMatchObject({ kind: "key", keysym: 0xffe3, pressed: false });
    } finally {
      wrapper.unmount();
    }
  });

  it("VNC: macOS Cmd+C copies on the remote as Control+C", async () => {
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      const canvas = wrapper.get("canvas");
      await canvas.trigger("keydown", { code: "MetaLeft", key: "Meta", metaKey: true });
      await canvas.trigger("keydown", { code: "KeyC", key: "c", metaKey: true });
      await canvas.trigger("keyup", { code: "KeyC", key: "c", metaKey: true });
      await canvas.trigger("keyup", { code: "MetaLeft", key: "Meta", metaKey: false });
      expect(wrapper.emitted("input")).toEqual([
        [{ kind: "key", keysym: 0xffe3, pressed: true }],
        [{ kind: "key", keysym: 0x63, pressed: true }],
        [{ kind: "key", keysym: 0x63, pressed: false }],
        [{ kind: "key", keysym: 0xffe3, pressed: false }],
      ]);
    } finally {
      wrapper.unmount();
    }
  });

  it("RDP: macOS Cmd+C copies on the remote as Control+C", async () => {
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit" } });
    try {
      const canvas = wrapper.get("canvas");
      await canvas.trigger("keydown", { code: "MetaLeft", key: "Meta", metaKey: true });
      await canvas.trigger("keydown", { code: "KeyC", key: "c", metaKey: true });
      await canvas.trigger("keyup", { code: "KeyC", key: "c", metaKey: true });
      await canvas.trigger("keyup", { code: "MetaLeft", key: "Meta", metaKey: false });
      const events = (wrapper.emitted("input") ?? []).map((call) => call[0]);
      expect(events).toMatchObject([
        { kind: "key-down", scanCode: 0x1d },
        { kind: "key-down", scanCode: 0x2e },
        { kind: "key-up", scanCode: 0x2e },
        { kind: "key-up", scanCode: 0x1d },
      ]);
      expect(events).toHaveLength(4);
    } finally {
      wrapper.unmount();
    }
  });

  it("RDP: accepts a batched frame (multi-rect) on the shared decoder", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit" } });
    try {
      const width = 16;
      const height = 16;
      const first = new Uint8Array(4 * 2 * 2);
      const second = new Uint8Array(4 * 1 * 1);
      const frame = new Uint8Array(44 + 24 * 2 + first.length + second.length);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 5n, true);
      view.setUint32(8, width, true);
      view.setUint32(12, height, true);
      view.setUint32(24, width, true);
      view.setUint32(28, height, true);
      view.setUint32(36, 3, true); // batch marker
      view.setUint32(40, 2, true);
      let offset = 44;
      const rects = [
        { x: 0, y: 0, w: 2, h: 2, payload: first },
        { x: 4, y: 4, w: 1, h: 1, payload: second },
      ];
      for (const rect of rects) {
        view.setUint32(offset, rect.x, true);
        view.setUint32(offset + 4, rect.y, true);
        view.setUint32(offset + 8, rect.w, true);
        view.setUint32(offset + 12, rect.h, true);
        view.setUint32(offset + 16, rect.w * 4, true);
        view.setUint32(offset + 20, rect.payload.length, true);
        offset += 24;
        frame.set(rect.payload, offset);
        offset += rect.payload.length;
      }
      const accepted = (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      expect(accepted).toBe(true);
      await nextTick();
      const canvas = wrapper.get("canvas").element as HTMLCanvasElement;
      expect(canvas.width).toBe(width);
      expect(canvas.height).toBe(height);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("RDP: macOS Cmd sends Control down and releases it on Cmd keyup", async () => {
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit" } });
    try {
      const canvas = wrapper.get("canvas");
      await canvas.trigger("keydown", { code: "MetaLeft", key: "Meta", metaKey: true });
      let events = wrapper.emitted("input") ?? [];
      expect(events).toHaveLength(1);
      expect(events[0][0]).toMatchObject({ kind: "key-down", scanCode: 0x1d });

      await canvas.trigger("keyup", { code: "MetaLeft", key: "Meta", metaKey: false });
      events = wrapper.emitted("input") ?? [];
      expect(events).toHaveLength(2);
      expect(events[1][0]).toMatchObject({ kind: "key-up", scanCode: 0x1d });
    } finally {
      wrapper.unmount();
    }
  });

  it("RDP: reports pane size changes so auto-fit can renegotiate resolution", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit" } });
    try {
      observer.callback?.([{ contentRect: { width: 800, height: 600 } } as ResizeObserverEntry], {} as ResizeObserver);
      expect(wrapper.emitted("container-resize")?.[0]).toEqual([{ width: 800, height: 600 }]);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: fit scales the canvas to fill the pane (up and down)", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      observer.callback?.([{ contentRect: { width: 400, height: 200 } } as ResizeObserverEntry], {} as ResizeObserver);
      const frame = new Uint8Array(44 + 2 * 2 * 4);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 1n, true);
      view.setUint32(8, 2, true);
      view.setUint32(12, 2, true);
      view.setUint32(24, 2, true);
      view.setUint32(28, 2, true);
      view.setUint32(32, 8, true);
      view.setUint32(36, 2, true);
      view.setUint32(40, 16, true);
      (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      await nextTick();
      const canvas = wrapper.get("canvas").element as HTMLCanvasElement;
      // 2×2 desktop in a 400×200 pane: contain scales to 200×200 (upscaled).
      expect(canvas.style.width).toBe("200px");
      expect(canvas.style.height).toBe("200px");
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: cover scales the canvas until both axes are covered (overflow scrolls)", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(VncSurface, { props: { scaleMode: "cover" } });
    try {
      observer.callback?.([{ contentRect: { width: 400, height: 200 } } as ResizeObserverEntry], {} as ResizeObserver);
      const frame = new Uint8Array(44 + 2 * 2 * 4);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 1n, true);
      view.setUint32(8, 2, true);
      view.setUint32(12, 2, true);
      view.setUint32(24, 2, true);
      view.setUint32(28, 2, true);
      view.setUint32(32, 8, true);
      view.setUint32(36, 2, true);
      view.setUint32(40, 16, true);
      (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      await nextTick();
      const canvas = wrapper.get("canvas").element as HTMLCanvasElement;
      // 2×2 desktop in a 400×200 pane: cover scales to 400×400 (scrolls vertically).
      expect(canvas.style.width).toBe("400px");
      expect(canvas.style.height).toBe("400px");
      expect(wrapper.get(".vnc-surface-holder").classes()).toContain("vnc-scale-cover");
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: cover scrolls the overflowed canvas locally before forwarding the wheel", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(VncSurface, { props: { scaleMode: "cover" } });
    try {
      observer.callback?.([{ contentRect: { width: 400, height: 200 } } as ResizeObserverEntry], {} as ResizeObserver);
      const frame = new Uint8Array(44 + 2 * 2 * 4);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 1n, true);
      view.setUint32(8, 2, true);
      view.setUint32(12, 2, true);
      view.setUint32(24, 2, true);
      view.setUint32(28, 2, true);
      view.setUint32(32, 8, true);
      view.setUint32(36, 2, true);
      view.setUint32(40, 16, true);
      (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      await nextTick();

      const holder = wrapper.get(".vnc-surface-holder").element as HTMLElement;
      Object.defineProperty(holder, "clientHeight", { value: 200, configurable: true });
      Object.defineProperty(holder, "scrollHeight", { value: 400, configurable: true });
      Object.defineProperty(holder, "clientWidth", { value: 400, configurable: true });
      Object.defineProperty(holder, "scrollWidth", { value: 400, configurable: true });
      Object.defineProperty(holder, "scrollTop", { value: 100, writable: true, configurable: true });
      Object.defineProperty(holder, "scrollLeft", { value: 0, writable: true, configurable: true });
      const canvas = wrapper.get("canvas").element as HTMLCanvasElement;
      // happy-dom returns a zero rect; give the canvas a real box so the wheel
      // can be mapped to a remote pointer position.
      canvas.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200, x: 0, y: 0, toJSON() {} }) as DOMRect;

      // Mid-scroll: the wheel must scroll the local viewport, not the remote.
      // happy-dom does not implement defaultPrevented reliably, so spy on the
      // call itself; the pure scroll decision has its own unit tests.
      const local = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
      const localPrevent = vi.spyOn(local, "preventDefault");
      canvas.dispatchEvent(local);
      expect(localPrevent).not.toHaveBeenCalled();
      expect(wrapper.emitted("input")).toBeUndefined();

      // At the bottom edge the wheel goes to the remote desktop.
      holder.scrollTop = 200;
      const remote = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
      const remotePrevent = vi.spyOn(remote, "preventDefault");
      canvas.dispatchEvent(remote);
      expect(remotePrevent).toHaveBeenCalledTimes(1);
      expect(wrapper.emitted("input")?.length).toBe(2);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: Alt panning releases the forwarded Alt before swallowing the arrow", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(VncSurface, { props: { scaleMode: "cover" } });
    try {
      observer.callback?.([{ contentRect: { width: 400, height: 200 } } as ResizeObserverEntry], {} as ResizeObserver);
      const frame = new Uint8Array(44 + 2 * 2 * 4);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 1n, true);
      view.setUint32(8, 2, true);
      view.setUint32(12, 2, true);
      view.setUint32(24, 2, true);
      view.setUint32(28, 2, true);
      view.setUint32(32, 8, true);
      view.setUint32(36, 2, true);
      view.setUint32(40, 16, true);
      (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      await nextTick();

      const holder = wrapper.get(".vnc-surface-holder").element as HTMLElement;
      Object.defineProperty(holder, "clientHeight", { value: 200, configurable: true });
      Object.defineProperty(holder, "scrollHeight", { value: 400, configurable: true });
      Object.defineProperty(holder, "clientWidth", { value: 400, configurable: true });
      Object.defineProperty(holder, "scrollWidth", { value: 400, configurable: true });
      Object.defineProperty(holder, "scrollTop", { value: 100, writable: true, configurable: true });
      const canvas = wrapper.get("canvas").element as HTMLCanvasElement;

      canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", code: "AltLeft", bubbles: true, cancelable: true }));
      canvas.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowDown",
        code: "ArrowDown",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }));
      // Alt press + Alt release, and no ArrowDown forwarded to the remote.
      expect(wrapper.emitted("input")).toEqual([
        [{ kind: "key", keysym: 0xffe9, pressed: true }],
        [{ kind: "key", keysym: 0xffe9, pressed: false }],
      ]);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: a collapsed holder measurement does not pin the canvas to a few pixels", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      // Transitional/collapsed pane: 1×1 must be treated as "not measured".
      observer.callback?.([{ contentRect: { width: 1, height: 1 } } as ResizeObserverEntry], {} as ResizeObserver);
      const frame = new Uint8Array(44 + 2 * 2 * 4);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 1n, true);
      view.setUint32(8, 1920, true);
      view.setUint32(12, 1080, true);
      view.setUint32(24, 2, true);
      view.setUint32(28, 2, true);
      view.setUint32(32, 8, true);
      view.setUint32(36, 2, true);
      view.setUint32(40, 16, true);
      (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      await nextTick();

      const canvas = wrapper.get("canvas").element as HTMLCanvasElement;
      expect(canvas.style.width).toBe("");
      expect(canvas.style.height).toBe("");
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: switching to cover re-measures and fills the pane", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      observer.callback?.([{ contentRect: { width: 480, height: 300 } } as ResizeObserverEntry], {} as ResizeObserver);
      const frame = new Uint8Array(44 + 640 * 360 * 4);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 1n, true);
      view.setUint32(8, 640, true);
      view.setUint32(12, 360, true);
      view.setUint32(24, 640, true);
      view.setUint32(28, 360, true);
      view.setUint32(32, 640 * 4, true);
      view.setUint32(36, 2, true);
      view.setUint32(40, 640 * 360 * 4, true);
      (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      await nextTick();

      const canvas = wrapper.get("canvas").element as HTMLCanvasElement;
      expect(canvas.style.width).toBe("480px");

      await wrapper.setProps({ scaleMode: "cover" });
      await nextTick();
      expect(canvas.style.width).toBe("533px");
      expect(canvas.style.height).toBe("300px");
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: reports pane size changes so auto-fit can renegotiate resolution", async () => {
    const observer = { callback: null as ResizeObserverCallback | null };
    class FakeResizeObserver {
      constructor(next: ResizeObserverCallback) { observer.callback = next; }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      observer.callback?.([{ contentRect: { width: 1024, height: 768 } } as ResizeObserverEntry], {} as ResizeObserver);
      expect(wrapper.emitted("container-resize")?.[0]).toEqual([{ width: 1024, height: 768 }]);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("VNC: sendPasteShortcut emits one complete Control+V sequence", () => {
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      (wrapper.vm as unknown as { sendPasteShortcut(): void }).sendPasteShortcut();
      expect(wrapper.emitted("input")).toEqual([
        [{ kind: "key", keysym: 0xffe3, pressed: true }],
        [{ kind: "key", keysym: 0x76, pressed: true }],
        [{ kind: "key", keysym: 0x76, pressed: false }],
        [{ kind: "key", keysym: 0xffe3, pressed: false }],
      ]);
    } finally {
      wrapper.unmount();
    }
  });

  it("RDP: sendPasteShortcut emits one complete Control+V sequence", () => {
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit" } });
    try {
      (wrapper.vm as unknown as { sendPasteShortcut(): void }).sendPasteShortcut();
      const events = (wrapper.emitted("input") ?? []).map((call) => call[0]);
      expect(events).toMatchObject([
        { kind: "key-down", scanCode: 0x1d },
        { kind: "key-down", scanCode: 0x2f },
        { kind: "key-up", scanCode: 0x2f },
        { kind: "key-up", scanCode: 0x1d },
      ]);
      expect(events).toHaveLength(4);
    } finally {
      wrapper.unmount();
    }
  });

  it("VNC: Ctrl+V emits a paste request when a clipboard path exists", async () => {
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      await wrapper.get("canvas").trigger("keydown", { code: "KeyV", key: "v", ctrlKey: true });
      expect(wrapper.emitted("paste-request")).toHaveLength(1);
      expect(wrapper.emitted("input")).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
  });

  it("RDP: Ctrl+V emits a paste request when a clipboard path exists", async () => {
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit" } });
    try {
      await wrapper.get("canvas").trigger("keydown", { code: "KeyV", key: "v", ctrlKey: true });
      expect(wrapper.emitted("paste-request")).toHaveLength(1);
      expect(wrapper.emitted("input")).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
  });

  it("RDP: Ctrl+V is forwarded to the remote when clipboard sharing is disabled", async () => {
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit", clipboardEnabled: false } });
    try {
      await wrapper.get("canvas").trigger("keydown", { code: "ControlLeft", key: "Control", ctrlKey: true });
      await wrapper.get("canvas").trigger("keydown", { code: "KeyV", key: "v", ctrlKey: true });
      expect(wrapper.emitted("paste-request")).toBeUndefined();
      expect((wrapper.emitted("input") ?? []).map((call) => call[0])).toMatchObject([
        { kind: "key-down", scanCode: 0x1d },
        { kind: "key-down", scanCode: 0x2f },
      ]);
    } finally {
      wrapper.unmount();
    }
  });

  it("RDP: IME composition commits text and keeps candidate keys away from the remote", async () => {
    const wrapper = mount(RdpSurface, { props: { scaleMode: "fit" } });
    try {
      const canvas = wrapper.get("canvas");
      const element = canvas.element as HTMLCanvasElement;
      const now = vi.spyOn(performance, "now");
      now.mockReturnValue(1000);
      element.dispatchEvent(compositionEvent("compositionstart"));
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, bubbles: true, cancelable: true }));
      await canvas.trigger("keydown", { code: "KeyA", key: "a", isComposing: true });
      expect(wrapper.emitted("input")).toBeUndefined();

      element.dispatchEvent(compositionEvent("compositionend", "中文"));
      expect(wrapper.emitted("input")).toEqual([[{ kind: "unicode", text: "中文" }]]);

      // Enter that confirms the IME candidate right after compositionend is swallowed.
      now.mockReturnValue(1040);
      await canvas.trigger("keydown", { code: "Enter", key: "Enter" });
      expect(wrapper.emitted("input")).toHaveLength(1);

      // A later real Enter reaches the remote normally.
      now.mockReturnValue(1300);
      await canvas.trigger("keydown", { code: "Enter", key: "Enter" });
      expect(wrapper.emitted("input")).toHaveLength(2);
      expect((wrapper.emitted("input") ?? [])[1][0]).toMatchObject({ kind: "key-down", scanCode: 0x1c });
      now.mockRestore();
    } finally {
      wrapper.unmount();
    }
  });

  it("VNC: IME composition commits each character as keysym press/release", async () => {
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      const canvas = wrapper.get("canvas");
      const element = canvas.element as HTMLCanvasElement;
      element.dispatchEvent(compositionEvent("compositionstart"));
      await canvas.trigger("keydown", { code: "Space", key: " ", keyCode: 229 });
      expect(wrapper.emitted("input")).toBeUndefined();

      element.dispatchEvent(compositionEvent("compositionend", "中a"));
      expect(wrapper.emitted("input")).toEqual([
        [{ kind: "key", keysym: 0x01004e2d, pressed: true }],
        [{ kind: "key", keysym: 0x01004e2d, pressed: false }],
        [{ kind: "key", keysym: 0x61, pressed: true }],
        [{ kind: "key", keysym: 0x61, pressed: false }],
      ]);
    } finally {
      wrapper.unmount();
    }
  });

  it("VNC: view-only mode shows a pill and drops pointer, wheel, keyboard and paste input", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit", readOnly: true, readOnlyLabel: "View only" } });
    try {
      expect(wrapper.get(".vnc-read-only-pill").text()).toBe("View only");
      expect(wrapper.get(".vnc-surface-holder").classes()).toContain("is-read-only");
      const canvas = wrapper.get("canvas");
      const element = canvas.element as HTMLCanvasElement;
      const frame = new Uint8Array(44 + 2 * 2 * 4);
      const view = new DataView(frame.buffer);
      view.setBigUint64(0, 1n, true);
      view.setUint32(8, 2, true);
      view.setUint32(12, 2, true);
      view.setUint32(24, 2, true);
      view.setUint32(28, 2, true);
      view.setUint32(32, 8, true);
      view.setUint32(36, 2, true);
      view.setUint32(40, 16, true);
      (wrapper.vm as unknown as { acceptFrame(frame: Uint8Array): boolean }).acceptFrame(frame);
      await nextTick();
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
        x: 0, y: 0, left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, toJSON: () => ({}),
      } as DOMRect);

      element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 10, clientY: 10, buttons: 1 }));
      element.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 20, clientY: 20, buttons: 1 }));
      element.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 20, clientY: 20 }));
      element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100, clientX: 10, clientY: 10 }));
      await canvas.trigger("keydown", { code: "KeyA", key: "a" });
      await canvas.trigger("keyup", { code: "KeyA", key: "a" });
      element.dispatchEvent(compositionEvent("compositionend", "中"));
      const paste = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(paste, "clipboardData", { value: { getData: () => "secret" } });
      element.dispatchEvent(paste);
      expect(wrapper.emitted("input")).toBeUndefined();
      expect(wrapper.emitted("paste-request")).toBeUndefined();
      expect(wrapper.emitted("clipboard-out")).toBeUndefined();

      await wrapper.setProps({ readOnly: false, readOnlyLabel: "View only" });
      expect(wrapper.find(".vnc-read-only-pill").exists()).toBe(false);
      expect(wrapper.get(".vnc-surface-holder").classes()).not.toContain("is-read-only");
      await canvas.trigger("keydown", { code: "KeyA", key: "a" });
      element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 100, clientY: 100, buttons: 1 }));
      expect((wrapper.emitted("input") ?? []).map((call) => call[0])).toMatchObject([
        { kind: "key", keysym: 0x61, pressed: true },
        { kind: "pointer", x: 1, y: 1, buttonMask: 1 },
      ]);
    } finally {
      wrapper.unmount();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("VNC: turning view-only on releases keys already held on the remote", async () => {
    const wrapper = mount(VncSurface, { props: { scaleMode: "fit" } });
    try {
      const canvas = wrapper.get("canvas");
      await canvas.trigger("keydown", { code: "KeyA", key: "a" });
      await wrapper.setProps({ readOnly: true });
      const events = (wrapper.emitted("input") ?? []).map((call) => call[0]);
      expect(events).toMatchObject([
        { kind: "key", keysym: 0x61, pressed: true },
        { kind: "key", keysym: 0x61, pressed: false },
      ]);
    } finally {
      wrapper.unmount();
    }
  });
});
