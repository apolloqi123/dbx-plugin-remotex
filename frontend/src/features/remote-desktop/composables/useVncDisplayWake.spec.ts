import { afterEach, describe, expect, it, vi } from "vitest";
import { useVncDisplayWake } from "./useVncDisplayWake";

afterEach(() => {
  vi.useRealTimers();
});

function harness(overrides: Partial<Parameters<typeof useVncDisplayWake>[0]> = {}) {
  const sendInput = vi.fn();
  const showNotice = vi.fn();
  const options = {
    active: () => true,
    hasFrame: () => false,
    sendInput,
    showNotice,
    tinyNotice: (width: number, height: number) => `tiny ${width}x${height}`,
    noFrameNotice: () => "no-frame",
    ...overrides,
  };
  return { api: useVncDisplayWake(options), sendInput, showNotice };
}

describe("VNC display wake", () => {
  it("wakes a sleeping remote display when no frame arrives", async () => {
    vi.useFakeTimers();
    const { api, sendInput } = harness();
    api.start();
    await vi.advanceTimersByTimeAsync(2500);
    expect(sendInput).toHaveBeenCalledWith({ kind: "pointer", x: 0, y: 0, buttonMask: 0 });
  });

  it("shows one no-frame notice after six seconds", async () => {
    vi.useFakeTimers();
    const { api, showNotice } = harness();
    api.start();
    await vi.advanceTimersByTimeAsync(6000);
    expect(showNotice).toHaveBeenCalledWith("no-frame");
  });

  it("wakes immediately and notifies once for a tiny framebuffer", async () => {
    const { api, sendInput, showNotice } = harness();
    api.onFrame(1, 1);
    api.onFrame(1, 1);
    expect(sendInput).toHaveBeenCalledTimes(1);
    expect(showNotice).toHaveBeenCalledTimes(1);
    expect(showNotice).toHaveBeenCalledWith("tiny 1x1");
  });

  it("cancels the no-frame notice when a frame arrives first", async () => {
    vi.useFakeTimers();
    const { api, showNotice } = harness();
    api.start();
    api.onFrame(1920, 1080);
    await vi.advanceTimersByTimeAsync(6000);
    expect(showNotice).not.toHaveBeenCalledWith("no-frame");
  });

  it("does not wake when the session is inactive", async () => {
    vi.useFakeTimers();
    const { api, sendInput } = harness({ active: () => false });
    api.start();
    await vi.advanceTimersByTimeAsync(2500);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("stops pending timers", async () => {
    vi.useFakeTimers();
    const { api, sendInput, showNotice } = harness();
    api.start();
    api.stop();
    await vi.advanceTimersByTimeAsync(7000);
    expect(sendInput).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
  });
});
