// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useVncSession, type VncSurfaceHandle } from "./useVncSession";

/** useVncSession 隔离单测：不挂载 App.vue，仅用 effectScope 提供组件作用域
 * （组合式函数内的 onScopeDispose 清理在 scope.stop() 时触发），RPC 全部
 * 经 window.dbxPlugin.invoke 桩观察，断言方法字符串/载荷与状态机不变。 */

const originalBridge = (window as unknown as { dbxPlugin?: unknown }).dbxPlugin;

function installBridge(invoke: ReturnType<typeof vi.fn>) {
  (window as unknown as { dbxPlugin: { invoke: typeof invoke } }).dbxPlugin = { invoke };
}

type SurfaceMock = VncSurfaceHandle & {
  acceptFrame: Mock<(frame: Uint8Array) => boolean>;
  reset: Mock<() => void>;
  applyPointer: Mock<() => void>;
  canvasFocus: Mock<() => void>;
};

function buildSurface(): SurfaceMock {
  const canvasFocus = vi.fn();
  return {
    acceptFrame: vi.fn(() => true),
    reset: vi.fn(),
    applyPointer: vi.fn(),
    canvasFocus,
    $el: {
      querySelector: vi.fn(() => ({ focus: canvasFocus })),
      getBoundingClientRect: () => ({ width: 1200, height: 800 }),
    },
  };
}

/** Minimal 44-byte patch header: only the desktop dims are read by the session. */
function frameHeader(width: number, height: number): Uint8Array {
  const frame = new Uint8Array(44);
  const view = new DataView(frame.buffer);
  view.setUint32(8, width, true);
  view.setUint32(12, height, true);
  return frame;
}

function createHarness() {
  const invoke = vi.fn();
  installBridge(invoke);
  const showError = vi.fn();
  const showNotice = vi.fn();
  const terminalFocus = vi.fn();
  let disposed = false;
  const scope = effectScope();
  const api = scope.run(() =>
    useVncSession({
      t: (key: string) => key,
      showError,
      showNotice,
      connectionId: ref("connection-1"),
      workbenchId: ref("workbench-1"),
      runtimeEndpoint: ref({ host: "runtime.local", port: 5901 }),
      isDisposed: () => disposed,
      getTerminal: () => ({ focus: terminalFocus }),
    }),
  );
  if (!api) throw new Error("useVncSession did not initialize");
  return {
    api,
    invoke,
    showError,
    showNotice,
    terminalFocus,
    scope,
    setDisposed: (value: boolean) => {
      disposed = value;
    },
  };
}

function connectOptions(overrides: Record<string, unknown> = {}) {
  return { host: "10.0.0.7", port: 5900, scaleMode: "fit" as const, ...overrides };
}

function startResult() {
  return { sessionId: "vnc-1", host: "10.0.0.7", port: 5900 };
}

afterEach(() => {
  (window as unknown as { dbxPlugin?: unknown }).dbxPlugin = originalBridge;
});

describe("useVncSession state machine", () => {
  it("starts idle with no session, target or error", () => {
    const { api, scope } = createHarness();
    expect(api.vncSession.value).toBeNull();
    expect(api.vncState.value).toBe("idle");
    expect(api.vncError.value).toBe("");
    expect(api.isVncMode.value).toBe(false);
    expect(api.vncTarget.value).toBe("");
    expect(api.vncScaleMode.value).toBe("fit");
    expect(api.vncResizeSupported.value).toBeNull();
    scope.stop();
  });

  it("paste reads the host clipboard and surfaces read failures", async () => {
    const { api, invoke, showError, showNotice, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    const bridge = (window as unknown as { dbxPlugin: { clipboard?: unknown } }).dbxPlugin;
    bridge.clipboard = { readText: vi.fn(async () => "hello"), writeText: vi.fn(async () => undefined) };
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();
    invoke.mockClear();
    await api.pasteVncClipboard();
    expect(invoke).toHaveBeenCalledWith("vnc/set-clipboard", { sessionId: "vnc-1", text: "hello" });

    bridge.clipboard = { readText: vi.fn(async () => { throw new Error("denied"); }), writeText: vi.fn(async () => undefined) };
    // Age out the cached host read so the denied read is actually attempted.
    await new Promise((resolve) => setTimeout(resolve, 950));
    // Remove the native fallback so the failing bridge is the only read path.
    const nativeClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    let pasted = false;
    try {
      pasted = await api.pasteVncClipboard();
    } finally {
      Object.defineProperty(navigator, "clipboard", { value: nativeClipboard, configurable: true });
    }
    // A denied host read must not swallow the user's paste key.
    expect(pasted).toBe(true);
    expect(showNotice).toHaveBeenCalledWith("vnc.clipboardAccessDenied");
    expect(showError).not.toHaveBeenCalled();
    scope.stop();
  });

  it("connect success: sets connecting state, session, scale mode and focuses the canvas", async () => {
    const { api, invoke, scope } = createHarness();
    const surface = buildSurface();
    api.vncSurface.value = surface;
    invoke.mockResolvedValueOnce(startResult());

    const ok = await api.startVncSession(connectOptions({ scaleMode: "stretch", username: "111", password: "s3cret" }));

    expect(ok).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("vnc/start", {
      connectionId: "connection-1",
      workbenchId: "workbench-1",
      host: "10.0.0.7",
      port: 5900,
      runtimeHost: "runtime.local",
      runtimePort: 5901,
      scaleMode: "stretch",
      readOnly: false,
      batchFrames: true,
      acceptNeedsCredentials: true,
      username: "111",
      password: "s3cret",
    });
    expect(api.vncSession.value).toEqual(startResult());
    expect(api.vncState.value).toBe("connecting");
    expect(api.vncError.value).toBe("");
    expect(api.vncScaleMode.value).toBe("stretch");
    expect(api.isVncMode.value).toBe(true);
    expect(api.vncTarget.value).toBe("10.0.0.7:5900");
    expect(surface.reset).toHaveBeenCalledTimes(1);
    await nextTick();
    expect(surface.canvasFocus).toHaveBeenCalledTimes(1);
    scope.stop();
  });

  it("dialog path disables stored credential merging", async () => {
    const { api, invoke, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());

    await api.startVncSession(connectOptions({ useStoredCredentials: false }));
    expect(invoke).toHaveBeenCalledWith("vnc/start", expect.objectContaining({
      useStoredCredentials: false,
    }));
    scope.stop();
  });

  it("connect: needsCredentials opens the dialog without an error flash", async () => {
    const { api, invoke, showError, scope } = createHarness();
    invoke.mockResolvedValueOnce({ needsCredentials: true, host: "10.0.0.7", port: 5900, username: "111" });

    const ok = await api.startVncSession(connectOptions({ username: "111" }));
    expect(ok).toBe(false);
    expect(api.vncDialogOpen.value).toBe(true);
    expect(api.vncSession.value).toBeNull();
    expect(showError).not.toHaveBeenCalled();
    scope.stop();
  });

  it("connect success: runtime endpoint falls back to form host/port when the context is empty", async () => {
    const invoke = vi.fn().mockResolvedValueOnce(startResult());
    installBridge(invoke);
    const scope = effectScope();
    const api = scope.run(() =>
      useVncSession({
        t: (key: string) => key,
        showError: vi.fn(),
        showNotice: vi.fn(),
        connectionId: ref(""),
        workbenchId: ref("workbench-1"),
        runtimeEndpoint: ref({}),
        isDisposed: () => false,
        getTerminal: () => undefined,
      }),
    )!;

    await api.startVncSession(connectOptions());

    expect(invoke).toHaveBeenCalledWith("vnc/start", {
      connectionId: undefined,
      workbenchId: "workbench-1",
      host: "10.0.0.7",
      port: 5900,
      runtimeHost: "10.0.0.7",
      runtimePort: 5900,
      scaleMode: "fit",
      readOnly: false,
      batchFrames: true,
      acceptNeedsCredentials: true,
    });
    scope.stop();
  });

  it("connect failure: reports through showError and leaves idle state", async () => {
    const { api, invoke, showError, scope } = createHarness();
    const cause = new Error("connection refused");
    invoke.mockRejectedValueOnce(cause);

    const ok = await api.startVncSession(connectOptions());

    expect(ok).toBe(false);
    expect(showError).toHaveBeenCalledWith(cause, "terminal");
    expect(api.vncSession.value).toBeNull();
    expect(api.vncState.value).toBe("idle");
  });

  it("connect race with unmount: closes the newly created sidecar session and stays idle", async () => {
    const { api, invoke, setDisposed, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());

    setDisposed(true);
    const ok = await api.startVncSession(connectOptions());

    expect(ok).toBe(false);
    expect(api.vncSession.value).toBeNull();
    expect(api.vncState.value).toBe("idle");
    expect(invoke).toHaveBeenCalledWith("vnc/close", { sessionId: "vnc-1" });
    scope.stop();
  });

  it("replaces a live session before reconnecting (implicit close of the previous session)", async () => {
    const { api, invoke, scope } = createHarness();
    invoke
      .mockResolvedValueOnce(startResult())
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...startResult(), sessionId: "vnc-2" });

    await api.startVncSession(connectOptions());
    const ok = await api.startVncSession(connectOptions({ host: "10.0.0.8" }));

    expect(ok).toBe(true);
    expect(invoke).toHaveBeenNthCalledWith(2, "vnc/close", { sessionId: "vnc-1" });
    expect(api.vncSession.value?.sessionId).toBe("vnc-2");
    expect(api.vncState.value).toBe("connecting");
    scope.stop();
  });
});

describe("useVncSession close and cleanup", () => {
  it("reconnect restarts with the last options and falls back to the dialog without them", async () => {
    const { api, invoke, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions({ password: "secret" }));
    api.markVncClosed("server hung up");
    invoke.mockClear();
    invoke.mockResolvedValueOnce({ sessionId: "vnc-2", host: "10.0.0.7", port: 5900 });

    await api.reconnectVncSession();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("vnc/start", expect.objectContaining({
      host: "10.0.0.7",
      port: 5900,
      scaleMode: "fit",
      password: "secret",
    }));
    expect(api.vncSession.value?.sessionId).toBe("vnc-2");
    expect(api.vncDialogOpen.value).toBe(false);

    // 显式关闭清空参数后，重连回落到连接弹窗（不再发 RPC）。
    invoke.mockClear();
    invoke.mockResolvedValue({ success: true });
    await api.closeVncSession();
    await api.reconnectVncSession();
    expect(invoke).not.toHaveBeenCalledWith("vnc/start", expect.anything());
    expect(api.vncDialogOpen.value).toBe(true);
    scope.stop();
  });

  it("reconnect without an in-memory password asks the backend (vault) and opens the dialog only when needed", async () => {
    const { api, invoke, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions({ username: "111" }));
    api.markVncClosed("Apple Remote Desktop authentication failed");
    expect(api.vncDialogOpen.value).toBe(true);

    invoke.mockClear();
    api.vncDialogOpen.value = false;
    invoke.mockResolvedValueOnce({ needsCredentials: true, host: "10.0.0.7", port: 5900, username: "111" });
    await api.reconnectVncSession();
    expect(invoke).toHaveBeenCalledWith("vnc/start", expect.objectContaining({ host: "10.0.0.7" }));
    expect(api.vncDialogOpen.value).toBe(true);
    scope.stop();
  });

  it("close: clears session/state/error, sends vnc/close and returns focus to the terminal", async () => {
    const { api, invoke, terminalFocus, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult()).mockResolvedValueOnce(undefined);
    await api.startVncSession(connectOptions());
    api.markVncClosed("auth failed");

    await api.closeVncSession();

    expect(invoke).toHaveBeenNthCalledWith(2, "vnc/close", { sessionId: "vnc-1" });
    expect(api.vncSession.value).toBeNull();
    expect(api.vncState.value).toBe("idle");
    expect(api.vncError.value).toBe("");
    expect(api.isVncMode.value).toBe(false);
    expect(terminalFocus).toHaveBeenCalledTimes(1);
    scope.stop();
  });

  it("close without a session: no RPC and no focus change (matches the original early return)", async () => {
    const { api, invoke, terminalFocus, scope } = createHarness();
    await api.closeVncSession();
    expect(invoke).not.toHaveBeenCalled();
    expect(terminalFocus).not.toHaveBeenCalled();
    scope.stop();
  });

  it("markVncClosed: closed is sticky and keeps the first error text", async () => {
    const { api, invoke, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());

    api.markVncClosed("tight-only server");
    expect(api.vncState.value).toBe("closed");
    expect(api.vncError.value).toBe("tight-only server");

    api.markVncClosed("second reason");
    expect(api.vncError.value).toBe("tight-only server");

    api.markVncClosed(null);
    expect(api.vncError.value).toBe("tight-only server");
    scope.stop();
  });

  it("markVncClosed: ignored when no session is bound", () => {
    const { api, scope } = createHarness();
    api.markVncClosed("orphan error");
    expect(api.vncState.value).toBe("idle");
    expect(api.vncError.value).toBe("");
    scope.stop();
  });

  it("unmount cleanup releases the surface handle", async () => {
    const { api, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    scope.stop();
    expect(api.vncSurface.value).toBeNull();
  });
});

describe("useVncSession without the host bridge", () => {
  const bridgeWindow = window as unknown as { dbxPlugin?: unknown };

  it("close: tears the session down and restores terminal focus without a sync TypeError", async () => {
    const { api, invoke, terminalFocus, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    delete bridgeWindow.dbxPlugin;

    await expect(api.closeVncSession()).resolves.toBeUndefined();

    expect(api.vncSession.value).toBeNull();
    expect(api.vncState.value).toBe("idle");
    expect(terminalFocus).toHaveBeenCalledTimes(1);
    scope.stop();
  });

  it("input/clipboard: input rejection is swallowed and clipboard failure is surfaced", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    delete bridgeWindow.dbxPlugin;

    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();
    const nativeClipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      expect(() => api.sendVncInput({ kind: "key", keysym: 65, pressed: true })).not.toThrow();
      // No read path: the paste key is still forwarded to the remote.
      await expect(api.pasteVncClipboard()).resolves.toBe(true);
    } finally {
      Object.defineProperty(navigator, "clipboard", { value: nativeClipboard, configurable: true });
    }
    // An unavailable read path is reported as the actionable access notice.
    expect(showNotice).toHaveBeenCalledWith("vnc.clipboardAccessDenied");
    scope.stop();
  });
});

describe("useVncSession frames, reattach and input", () => {
  it("frame hook: ignores frames from other sessions and promotes the matching session to running", async () => {
    const { api, invoke, scope } = createHarness();
    const surface = buildSurface();
    api.vncSurface.value = surface;
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    expect(api.vncState.value).toBe("connecting");

    const payload = new Uint8Array([1, 2, 3]);
    api.handleVncFrame("vnc-other", payload);
    expect(api.vncState.value).toBe("connecting");
    expect(surface.acceptFrame).not.toHaveBeenCalled();

    api.handleVncFrame("vnc-1", payload);
    expect(api.vncState.value).toBe("running");
    expect(surface.acceptFrame).toHaveBeenCalledWith(payload);
    scope.stop();
  });

  it("auto-fit: negotiates the pane CSS size after the first frame reaches running", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      invoke.mockClear();

      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      await vi.advanceTimersByTimeAsync(400);

      expect(invoke).toHaveBeenCalledWith("vnc/resize", {
        sessionId: "vnc-1",
        width: 1200,
        height: 800,
        requestId: expect.any(Number),
      });
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-fit: stretch/actual never renegotiate the remote desktop", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions({ scaleMode: "stretch" }));
      invoke.mockClear();

      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      await vi.advanceTimersByTimeAsync(600);

      expect(invoke).not.toHaveBeenCalledWith("vnc/resize", expect.anything());
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-fit: cover fills the pane locally and never renegotiates the remote desktop", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions({ scaleMode: "cover" }));
      invoke.mockClear();

      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      await vi.advanceTimersByTimeAsync(600);

      expect(api.vncScaleMode.value).toBe("cover");
      expect(invoke).not.toHaveBeenCalledWith("vnc/resize", expect.anything());
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resize result: unsupported stops auto-fit, disables the menu and notifies once", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, showNotice, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      invoke.mockClear();

      api.handleVncResizeResult({ sessionId: "vnc-1", success: false, supported: false, reason: "unsupported" });
      expect(api.vncResizeSupported.value).toBe(false);
      expect(api.vncAutoFit.value).toBe(false);
      expect(api.vncCanResize.value).toBe(false);
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(showNotice).toHaveBeenCalledWith("vnc.resizeUnsupported");

      // Repeated outcomes never re-notify and never renegotiate.
      api.handleVncResizeResult({ sessionId: "vnc-1", success: false, supported: false });
      api.onVncSurfaceResize({ width: 1400, height: 900 });
      await vi.advanceTimersByTimeAsync(600);
      expect(showNotice).toHaveBeenCalledTimes(1);
      expect(invoke).not.toHaveBeenCalledWith("vnc/resize", expect.anything());
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resize result: transient failures stay retryable and manual failures are surfaced", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();

    await api.applyVncResolution(1280, 800);
    api.handleVncResizeResult({ sessionId: "vnc-1", success: false, supported: null, width: 1280, height: 800, reason: "timeout" });
    expect(api.vncResizeSupported.value).toBeNull();
    expect(api.vncCanResize.value).toBe(true);
    expect(showNotice).toHaveBeenCalledWith("vnc.resizeFailed");

    api.handleVncResizeResult({ sessionId: "vnc-1", success: true, supported: true, width: 1280, height: 800 });
    expect(api.vncResizeSupported.value).toBe(true);
    scope.stop();
  });

  it("auto-fit: switching to a non-fit scale mode stops auto renegotiation", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      invoke.mockClear();

      // Picking cover/actual/stretch must turn auto-fit off, otherwise the next
      // container resize (or a later fit click) would renegotiate needlessly.
      api.vncScaleMode.value = "cover";
      await nextTick();
      expect(api.vncAutoFit.value).toBe(false);
      api.onVncSurfaceResize({ width: 1400, height: 900 });
      await vi.advanceTimersByTimeAsync(600);
      expect(invoke).not.toHaveBeenCalledWith("vnc/resize", expect.anything());

      api.vncScaleMode.value = "actual";
      await nextTick();
      api.onVncSurfaceResize({ width: 1500, height: 1000 });
      await vi.advanceTimersByTimeAsync(600);
      expect(invoke).not.toHaveBeenCalledWith("vnc/resize", expect.anything());
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resize result: an event arriving before the RPC reply is still attributed to the manual request", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();

    let resolveResize: ((value: unknown) => void) | undefined;
    invoke.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveResize = resolve;
      }),
    );
    const pending = api.applyVncResolution(1280, 800);
    const manualRequestId = invoke.mock.calls.find(([method]) => method === "vnc/resize")?.[1].requestId as number;
    // The sidecar event races ahead of the RPC reply.
    api.handleVncResizeResult({
      sessionId: "vnc-1",
      success: false,
      supported: null,
      width: 1280,
      height: 800,
      reason: "timeout",
      requestId: manualRequestId,
    });
    expect(showNotice).toHaveBeenCalledWith("vnc.resizeFailed");
    resolveResize?.(undefined);
    await pending;
    scope.stop();
  });

  it("resize result: outcomes are attributed by request id, not by size", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();

    await api.applyVncResolution(1280, 800);
    const manualRequestId = invoke.mock.calls.find(([method]) => method === "vnc/resize")?.[1].requestId as number;
    expect(manualRequestId).toBeGreaterThan(0);

    // An automatic request for the same dimensions fails first: its id does not
    // match, so it must not be reported as the user's manual failure.
    api.handleVncResizeResult({
      sessionId: "vnc-1",
      success: false,
      supported: null,
      width: 1280,
      height: 800,
      reason: "busy",
      requestId: manualRequestId - 1,
    });
    expect(showNotice).not.toHaveBeenCalledWith("vnc.resizeFailed");

    // The manual request's own outcome still surfaces.
    api.handleVncResizeResult({
      sessionId: "vnc-1",
      success: false,
      supported: null,
      width: 1280,
      height: 800,
      reason: "timeout",
      requestId: manualRequestId,
    });
    expect(showNotice).toHaveBeenCalledWith("vnc.resizeFailed");
    scope.stop();
  });

  it("resize result: an expired manual request is no longer attributed", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, showNotice, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();

      await api.applyVncResolution(1280, 800);
      const resizeCall = invoke.mock.calls.find(([method]) => method === "vnc/resize");
      const manualRequestId = (resizeCall?.[1] as { requestId: number }).requestId;

      // A lost outcome must not keep the request pending forever.
      await vi.advanceTimersByTimeAsync(60_001);
      api.handleVncResizeResult({
        sessionId: "vnc-1",
        success: false,
        supported: null,
        width: 1280,
        height: 800,
        reason: "timeout",
        requestId: manualRequestId,
      });
      expect(showNotice).not.toHaveBeenCalledWith("vnc.resizeFailed");
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resize result: an automatic event with a different request id never consumes the manual request", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();

    await api.applyVncResolution(1280, 800);
    const manual = invoke.mock.calls.find((call) => call[0] === "vnc/resize")?.[1] as { requestId: number };

    // Same dimensions, different request id: an in-flight auto resize result
    // must not be attributed to the manual request.
    api.handleVncResizeResult({
      sessionId: "vnc-1",
      success: false,
      supported: null,
      width: 1280,
      height: 800,
      reason: "timeout",
      requestId: manual.requestId + 1,
    });
    expect(showNotice).not.toHaveBeenCalledWith("vnc.resizeFailed");

    // The real manual outcome still surfaces its failure.
    api.handleVncResizeResult({
      sessionId: "vnc-1",
      success: false,
      supported: null,
      width: 1280,
      height: 800,
      reason: "denied",
      requestId: manual.requestId,
    });
    expect(showNotice).toHaveBeenCalledWith("vnc.resizeFailed");
    scope.stop();
  });

  it("resize result: live=false is surfaced instead of leaving a pending request", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();

    invoke.mockResolvedValueOnce({ live: false });
    await api.applyVncResolution(1280, 800);
    expect(showNotice).toHaveBeenCalledWith("vnc.resizeFailed");
    expect(api.vncResizing.value).toBe(false);
    scope.stop();
  });

  it("auto-fit: a timeout stops further automatic renegotiation", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      invoke.mockClear();

      api.onVncSurfaceResize({ width: 1400, height: 900 });
      await vi.advanceTimersByTimeAsync(400);
      expect(invoke).toHaveBeenCalledWith("vnc/resize", expect.objectContaining({ width: 1400, height: 900 }));
      api.handleVncResizeResult({ sessionId: "vnc-1", success: false, supported: null, reason: "timeout" });
      expect(api.vncAutoFit.value).toBe(false);

      api.onVncSurfaceResize({ width: 1500, height: 1000 });
      await vi.advanceTimersByTimeAsync(600);
      expect(invoke).toHaveBeenCalledTimes(1);
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resize result: an unsupported layout stops auto-fit but keeps manual resize available", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      invoke.mockClear();

      api.onVncSurfaceResize({ width: 1400, height: 900 });
      await vi.advanceTimersByTimeAsync(400);
      api.handleVncResizeResult({
        sessionId: "vnc-1",
        success: false,
        supported: true,
        reason: "unsupported-layout",
      });

      expect(api.vncAutoFit.value).toBe(false);
      // The server understands SetDesktopSize; only this layout is unsupported.
      expect(api.vncResizeSupported.value).toBe(true);
      expect(api.vncCanResize.value).toBe(true);

      api.onVncSurfaceResize({ width: 1500, height: 1000 });
      await vi.advanceTimersByTimeAsync(600);
      expect(invoke).toHaveBeenCalledTimes(1);
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-fit: a denied outcome stops further automatic renegotiation", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      invoke.mockClear();

      api.onVncSurfaceResize({ width: 1400, height: 900 });
      await vi.advanceTimersByTimeAsync(400);
      api.handleVncResizeResult({ sessionId: "vnc-1", success: false, supported: true, reason: "denied" });
      expect(api.vncAutoFit.value).toBe(false);
      expect(api.vncCanResize.value).toBe(true);

      api.onVncSurfaceResize({ width: 1500, height: 1000 });
      await vi.advanceTimersByTimeAsync(600);
      expect(invoke).toHaveBeenCalledTimes(1);
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-fit: surface resizes are debounced and renegotiated", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      invoke.mockClear();

      api.onVncSurfaceResize({ width: 1400, height: 900 });
      await vi.advanceTimersByTimeAsync(399);
      expect(invoke).not.toHaveBeenCalledWith("vnc/resize", expect.anything());
      await vi.advanceTimersByTimeAsync(1);
      expect(invoke).toHaveBeenCalledWith("vnc/resize", {
        sessionId: "vnc-1",
        width: 1400,
        height: 900,
        requestId: expect.any(Number),
      });
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("manual resolution disables auto-fit and match-window re-enables it", async () => {
    const { api, invoke, showError, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions({ scaleMode: "stretch" }));
    expect(api.vncCanResize.value).toBe(false);
    await api.applyVncResolution(1280, 800);
    expect(invoke).not.toHaveBeenCalledWith("vnc/resize", expect.anything());

    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();
    expect(api.vncCanResize.value).toBe(true);
    invoke.mockClear();

    await api.applyVncResolution(1280, 800);
    expect(invoke).toHaveBeenCalledWith("vnc/resize", {
      sessionId: "vnc-1",
      width: 1280,
      height: 800,
      requestId: expect.any(Number),
    });
    expect(api.vncAutoFit.value).toBe(false);
    expect(showError).not.toHaveBeenCalled();

    api.enableVncAutoFit();
    expect(api.vncAutoFit.value).toBe(true);
    expect(api.vncScaleMode.value).toBe("fit");

    await api.applyVncResolution(100, 100);
    expect(showError).toHaveBeenCalled();
    scope.stop();
  });

  it("does not read the host clipboard in the background; explicit paste reads on demand", async () => {
    vi.useFakeTimers();
    try {
      const { api, invoke, scope } = createHarness();
      api.vncSurface.value = buildSurface();
      invoke.mockResolvedValueOnce(startResult());
      await api.startVncSession(connectOptions());
      const bridge = (window as unknown as { dbxPlugin: { clipboard?: unknown } }).dbxPlugin;
      const readText = vi.fn(async () => "initial clipboard");
      bridge.clipboard = { readText, writeText: vi.fn(async () => undefined) };
      invoke.mockClear();

      api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
      await nextTick();
      await vi.advanceTimersByTimeAsync(3000);
      expect(readText).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalledWith("vnc/set-clipboard", expect.anything());

      const paste = api.pasteVncClipboard();
      await vi.advanceTimersByTimeAsync(100);
      await paste;
      expect(readText).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledWith("vnc/set-clipboard", {
        sessionId: "vnc-1",
        text: "initial clipboard",
      });
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes remote clipboard text to the host without a background read-back", async () => {
    const { api, invoke, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    const bridge = (window as unknown as { dbxPlugin: { clipboard?: unknown } }).dbxPlugin;
    const readText = vi.fn(async () => "remote text");
    const writeText = vi.fn(async () => undefined);
    bridge.clipboard = { readText, writeText };

    await api.receiveVncClipboard("remote text");
    expect(writeText).toHaveBeenCalledWith("remote text");

    invoke.mockClear();
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();
    // VNC does not poll the host clipboard in the background; remote→host
    // writes must not echo back to the remote.
    expect(readText).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalledWith("vnc/set-clipboard", expect.anything());
    scope.stop();
  });

  it("tiny remote framebuffer: notifies once and sends a pointer wake", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    api.vncSurface.value = buildSurface();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    invoke.mockClear();

    api.handleVncFrame("vnc-1", frameHeader(1, 1));
    await nextTick();
    expect(showNotice).toHaveBeenCalledWith("vnc.tinyDesktop");
    expect(invoke).toHaveBeenCalledWith("vnc/input", {
      sessionId: "vnc-1",
      kind: "pointer",
      x: 0,
      y: 0,
      buttonMask: 0,
    });

    invoke.mockClear();
    api.handleVncFrame("vnc-1", frameHeader(1, 1));
    await nextTick();
    expect(showNotice).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalledWith("vnc/input", expect.anything());
    scope.stop();
  });

  it("reattach: restores the live sidecar session and requests replay", async () => {
    const { api, invoke, scope } = createHarness();
    invoke.mockResolvedValueOnce(undefined);

    await api.reattachVncSession({ sessionId: "vnc-live" });

    expect(api.vncSession.value).toEqual({ sessionId: "vnc-live", host: "", port: 5900 });
    expect(api.vncState.value).toBe("running");
    expect(invoke).toHaveBeenCalledWith("vnc/replay", { sessionId: "vnc-live", batchFrames: true });
    scope.stop();
  });

  it("reattach keeps live host/port when provided", async () => {
    const { api, invoke, scope } = createHarness();
    invoke.mockResolvedValueOnce(undefined);
    await api.reattachVncSession({ sessionId: "vnc-live", host: "10.0.0.9", port: 5902 });
    expect(api.vncSession.value).toEqual({ sessionId: "vnc-live", host: "10.0.0.9", port: 5902 });
    scope.stop();
  });

  it("input/clipboard: forwards the exact VncInputEvent and reports clipboard sends", async () => {
    const { api, invoke, showNotice, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult()).mockResolvedValue(undefined);
    await api.startVncSession(connectOptions());
    api.handleVncFrame("vnc-1", frameHeader(1920, 1080));
    await nextTick();

    const event = { kind: "pointer" as const, x: 12, y: 34, buttonMask: 1 };
    api.sendVncInput(event);
    expect(invoke).toHaveBeenNthCalledWith(2, "vnc/input", { sessionId: "vnc-1", ...event });

    await expect(api.sendVncClipboard("hello")).resolves.toBe(true);
    expect(invoke).toHaveBeenNthCalledWith(3, "vnc/set-clipboard", { sessionId: "vnc-1", text: "hello" });

    await expect(api.sendVncClipboard("")).resolves.toBe(false);
    expect(invoke).toHaveBeenCalledTimes(3);
    scope.stop();
  });

  it("input/clipboard without a session stays a no-op", () => {
    const { api, invoke, showNotice, scope } = createHarness();
    api.sendVncInput({ kind: "key", keysym: 65, pressed: true });
    api.sendVncClipboard("hello");
    expect(invoke).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
    scope.stop();
  });

  it("connect sends readOnly and mirrors the backend flag", async () => {
    const { api, invoke, scope } = createHarness();
    invoke.mockResolvedValueOnce({ ...startResult(), readOnly: true });
    await api.startVncSession(connectOptions({ readOnly: true }));
    expect(invoke).toHaveBeenCalledWith("vnc/start", expect.objectContaining({ readOnly: true }));
    expect(api.vncReadOnly.value).toBe(true);

    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    expect(invoke).toHaveBeenLastCalledWith("vnc/start", expect.objectContaining({ readOnly: false }));
    expect(api.vncReadOnly.value).toBe(false);
    scope.stop();
  });

  it("toggleVncReadOnly calls vnc/set-read-only and reports the new state", async () => {
    const { api, invoke, showNotice, showError, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    invoke.mockResolvedValueOnce({ sessionId: "vnc-1", readOnly: true });

    await api.toggleVncReadOnly();
    expect(invoke).toHaveBeenLastCalledWith("vnc/set-read-only", { sessionId: "vnc-1", readOnly: true });
    expect(api.vncReadOnly.value).toBe(true);
    expect(showNotice).toHaveBeenCalledWith("vnc.readOnlyOn");

    invoke.mockResolvedValueOnce({ sessionId: "vnc-1", readOnly: false });
    await api.toggleVncReadOnly();
    expect(invoke).toHaveBeenLastCalledWith("vnc/set-read-only", { sessionId: "vnc-1", readOnly: false });
    expect(api.vncReadOnly.value).toBe(false);
    expect(showNotice).toHaveBeenLastCalledWith("vnc.readOnlyOff");
    expect(showError).not.toHaveBeenCalled();
    scope.stop();
  });

  it("toggleVncReadOnly rolls back and reports the error when the RPC fails", async () => {
    const { api, invoke, showError, scope } = createHarness();
    invoke.mockResolvedValueOnce(startResult());
    await api.startVncSession(connectOptions());
    const cause = new Error("boom");
    invoke.mockRejectedValueOnce(cause);

    await api.toggleVncReadOnly();
    expect(api.vncReadOnly.value).toBe(false);
    expect(showError).toHaveBeenCalledWith(cause, "terminal");
    scope.stop();
  });

  it("toggleVncReadOnly without a session is a no-op", async () => {
    const { api, invoke, scope } = createHarness();
    await api.toggleVncReadOnly();
    expect(invoke).not.toHaveBeenCalled();
    expect(api.vncReadOnly.value).toBe(false);
    scope.stop();
  });

  it("reattach restores and close resets the view-only flag", async () => {
    const { api, invoke, scope } = createHarness();
    invoke.mockResolvedValueOnce(undefined);
    await api.reattachVncSession({ sessionId: "vnc-live", readOnly: true });
    expect(api.vncReadOnly.value).toBe(true);

    invoke.mockResolvedValueOnce({ success: true });
    await api.closeVncSession();
    expect(api.vncReadOnly.value).toBe(false);
    scope.stop();
  });
});
