import { computed, nextTick, onScopeDispose, ref, watch, type Ref } from "vue";
import { rpc } from "../../../shared/lib/rpc";
import type { VncConnectOptions } from "../components/VncConnectDialog.vue";
import { matchWindowDesktopSize } from "../lib/desktopAutoSize";
import type { VncInputEvent } from "../lib/vncFrame";
import type { RdpPointerEvent } from "../lib/rdpFrame";
import { useDesktopClipboard } from "./useDesktopClipboard";
import { useVncDisplayWake } from "./useVncDisplayWake";

/** VNC 会话状态机（与 sidecar vnc/session/state 事件一一对应）。 */
export type VncSessionPhase = "idle" | "connecting" | "running" | "closed";

export interface VncSessionInfo {
  sessionId: string;
  host: string;
  port: number;
}

/** VncSurface 暴露的会话侧句柄（acceptFrame/reset + 组件 $el 用于首帧前聚焦）。 */
export interface VncSurfaceHandle {
  acceptFrame(frame: Uint8Array): boolean;
  reset(): void;
  /** vnc/pointer（CursorPseudo）：与 RDP 共用服务端光标形状。 */
  applyPointer(pointer: RdpPointerEvent): void;
  /** 剪贴板同步完成后向远端补发 Ctrl+V（宿主粘贴一次即生效）。 */
  sendPasteShortcut?(): void;
  $el?: any;
}

/** VNC 会话生命周期域：连接/关闭/输入/剪贴板/帧入口/事件态收口。
 *
 * 与 useRdpSession 同构：App.vue 只做装配（模板同名绑定经解构透出），
 * vnc/start、vnc/close、vnc/input、vnc/set-clipboard、vnc/replay 的 RPC
 * 字符串与载荷保持原样；连接失败仍走 showError(cause, "terminal")。VNC 无
 * 证书/认证挑战弹窗（classic 密码由连接表单透传，认证结果经
 * vnc/session/state 事件回落退出覆盖层）。 */
export function useVncSession(options: {
  t: (key: string, values?: Record<string, string | number>) => string;
  showError: (cause: unknown, target?: "terminal" | "sftp") => void;
  showNotice: (message: string) => void;
  connectionId: Ref<string>;
  workbenchId: Ref<string>;
  runtimeEndpoint: Ref<{ host?: string; port?: number }>;
  isDisposed: () => boolean;
  getTerminal: () => { focus(): void } | undefined;
}) {
  const {
    t,
    showError,
    showNotice,
    connectionId,
    workbenchId,
    runtimeEndpoint,
    isDisposed,
    getTerminal,
  } = options;

  // VNC 会话（nyaterm-parity P2 2d）：与 SSH/本地/Telnet/串口同款互斥展示，
  // 并入 localUiMode。与终端会话不同，VNC 画面走 VncSurface 画布（xterm
  // 仍然挂着但被画布盖住），帧从 vnc/frame/{id} 二进制通道解码成 patch。
  const vncSession = ref<VncSessionInfo | null>(null);
  const vncDialogOpen = ref(false);
  const vncState = ref<VncSessionPhase>("idle");
  const vncError = ref("");
  const vncScaleMode = ref<VncConnectOptions["scaleMode"]>("fit");
  /** View-only mode (mirrors backend read-only flag): surface drops input. */
  const vncReadOnly = ref(false);
  const vncSurface = ref<VncSurfaceHandle | null>(null);
  /** 最近一次连接参数：仅存活于本次 webview 内存，用于退出覆盖层的重连。 */
  const lastVncOptions = ref<VncConnectOptions | null>(null);
  /** 远端当前桌面尺寸（帧头回读）：自动匹配窗口据此去重，工具栏显示当前档位。 */
  const vncDesktopSize = ref<{ width: number; height: number } | null>(null);
  /** 分辨率菜单 / 自动匹配开关（会话内有效；VNC 桌面属于服务端共享状态，不持久化）。 */
  const VNC_RESOLUTION_PRESETS: ReadonlyArray<{ width: number; height: number }> = [
    { width: 1280, height: 800 },
    { width: 1600, height: 900 },
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ];
  const vncAutoFit = ref(true);
  const vncResizing = ref(false);
  /** Tri-state SetDesktopSize capability: null = not probed yet, false =
   *  server refuses live resizes (macOS Screen Sharing). A false value stops
   *  auto renegotiation and disables the menu; unsupported layouts keep the
   *  capability true but stop automatic retries. */
  const vncResizeSupported = ref<boolean | null>(null);
  const vncResolutionOpen = ref(false);
  const vncCustomWidth = ref("");
  const vncCustomHeight = ref("");
  let vncReconnectInFlight = false;
  let vncResizeUnsupportedNotified = false;
  /** Monotonic id sent with every `vnc/resize`; the sidecar echoes it on
   *  `vnc/desktop/resize` so an outcome is attributed to the exact request that
   *  produced it (automatic and manual requests can target the same size). */
  let vncResizeRequestSeq = Math.floor(Math.random() * 1_000_000_000);
  function nextVncResizeRequestId(): number {
    vncResizeRequestSeq += 1;
    return vncResizeRequestSeq;
  }
  /** 最近一次手动 SetDesktopSize 的请求；事件按 requestId 匹配，避免把在途的
   *  自动 resize 结果误判为手动失败。过期时间兜底：事件丢失时不至于长期残留
   *  （旧 sidecar 不带 requestId 时只能按尺寸归因，过期更必要）。 */
  let vncManualResizePending: { requestId: number; width: number; height: number; expiresAt: number } | null = null;
  /** 后端 Busy 重试最多约 6s，vnc-rs 自身还有两次 5s 超时窗口；TTL 取上界之上，
   *  避免真实结果晚到却被当成“已过期”而静默。 */
  const VNC_MANUAL_RESIZE_TTL_MS = 60_000;
  let autoResizeTimer: ReturnType<typeof setTimeout> | undefined;
  let autoResizeInFlight = false;
  let pendingAutoSize: { width: number; height: number } | null = null;
  let vncDropUnsubscribe: (() => void) | null = null;
  let vncDropNoticeAt = 0;
  const vncClipboard = useDesktopClipboard({
    t,
    showError,
    showNotice,
    sessionId: computed(() => vncSession.value?.sessionId ?? null),
    active: () => vncState.value === "running" && vncSession.value !== null,
    setRemoteText: async (sessionId, text) => {
      await rpc("vnc/set-clipboard", { sessionId, text });
    },
    sendPasteShortcut: () => vncSurface.value?.sendPasteShortcut?.(),
    receivedNoticeKey: "vnc.clipboardReceived",
    accessDeniedNoticeKey: "vnc.clipboardAccessDenied",
    backgroundRead: false,
  });
  const vncDisplayWake = useVncDisplayWake({
    active: () => vncSession.value !== null,
    hasFrame: () => vncDesktopSize.value !== null,
    sendInput: sendVncInput,
    showNotice,
    tinyNotice: (width, height) => t("vnc.tinyDesktop", { width, height }),
    noFrameNotice: () => t("vnc.noFrames"),
  });
  const isVncMode = computed(() => vncSession.value !== null);
  const vncTarget = computed(() => (vncSession.value ? `${vncSession.value.host}:${vncSession.value.port}` : ""));

  function clearAutoResizeTimer() {
    if (autoResizeTimer !== undefined) {
      clearTimeout(autoResizeTimer);
      autoResizeTimer = undefined;
    }
  }

  /** 自动匹配窗口：请求 RFB SetDesktopSize，由服务端确认后重绘。
   * 仅 fit 缩放生效；服务端明确不支持（supported=false）后不再重试，
   * 前端保留当前缩放模式（fit 有黑边，可切“铺满窗口”）。 */
  async function applyVncAutoSize(width: number, height: number) {
    const sessionId = vncSession.value?.sessionId;
    if (vncResizeSupported.value === false) return;
    if (!vncAutoFit.value || !sessionId || vncScaleMode.value !== "fit" || vncState.value !== "running") return;
    if (autoResizeInFlight) {
      // Keep only the newest target while the previous request is in flight.
      pendingAutoSize = { width, height };
      return;
    }
    const target = matchWindowDesktopSize(width, height);
    const current = vncDesktopSize.value;
    if (current && Math.abs(current.width - target.width) <= 8 && Math.abs(current.height - target.height) <= 8) return;
    autoResizeInFlight = true;
    const requestId = nextVncResizeRequestId();
    try {
      await rpc("vnc/resize", { sessionId, width: target.width, height: target.height, requestId });
    } catch {
      // Automatic renegotiation is best-effort; keep the current desktop.
    } finally {
      autoResizeInFlight = false;
      const next = pendingAutoSize;
      pendingAutoSize = null;
      if (next) void applyVncAutoSize(next.width, next.height);
    }
  }

  function scheduleVncAutoSize(cssWidth: number, cssHeight: number) {
    if (vncResizeSupported.value === false) return;
    if (!vncAutoFit.value || vncScaleMode.value !== "fit") return;
    clearAutoResizeTimer();
    const target = matchWindowDesktopSize(cssWidth, cssHeight);
    autoResizeTimer = setTimeout(() => {
      autoResizeTimer = undefined;
      void applyVncAutoSize(target.width, target.height);
    }, 400);
  }

  /** VncSurface 画布尺寸变化（侧栏开合/窗口缩放）。 */
  function onVncSurfaceResize(size: { width: number; height: number }) {
    scheduleVncAutoSize(size.width, size.height);
  }

  // cover/actual/stretch 都在客户端完成缩放：切到这些模式时关闭远端自动匹配，
  // 避免之后容器变化（或再点“适应窗口”前的状态残留）误触发 SetDesktopSize。
  watch(vncScaleMode, (mode) => {
    if (mode === "fit") return;
    vncAutoFit.value = false;
    clearAutoResizeTimer();
    pendingAutoSize = null;
  });

  /** RFB has no file clipboard: surface a clear notice instead of silently
   *  swallowing an OS drop while a VNC desktop is active. */
  function startVncDropGuard() {
    if (vncDropUnsubscribe) return;
    const transfer = (window as unknown as {
      dbxPlugin?: { fileTransfer?: { onDrop?: (listener: (files: unknown[]) => void) => () => void } };
    }).dbxPlugin?.fileTransfer;
    if (!transfer?.onDrop) return;
    const unsubscribe = transfer.onDrop((files) => {
      if (!files.length || vncState.value !== "running") return;
      if (Date.now() - vncDropNoticeAt <= 8000) return;
      vncDropNoticeAt = Date.now();
      showNotice(t("vnc.clipboardFilesUnsupported"));
    });
    vncDropUnsubscribe = typeof unsubscribe === "function" ? unsubscribe : null;
  }

  function stopVncDropGuard() {
    const unsubscribe = vncDropUnsubscribe;
    vncDropUnsubscribe = null;
    unsubscribe?.();
  }

  function vncResolutionLabel(width: number, height: number): string {
    return `${width}×${height}`;
  }

  function isVncResolutionActive(width: number, height: number): boolean {
    return vncDesktopSize.value?.width === width && vncDesktopSize.value?.height === height;
  }

  const vncCanResize = computed(
    () => vncSession.value !== null && vncState.value === "running" && vncResizeSupported.value !== false,
  );

  /** sidecar `vnc/desktop/resize` 结果：成功确认能力；Unsupported 停止自动
   *  重协商并一次性提示（macOS 屏幕共享）；超时/未知保留重试可能。 */
  function handleVncResizeResult(params: Record<string, unknown>) {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    if (!vncSession.value || vncState.value !== "running" || sessionId !== vncSession.value.sessionId) return;
    const supported = typeof params.supported === "boolean" ? params.supported : null;
    const requestId = typeof params.requestId === "number" ? params.requestId : null;
    let pending = vncManualResizePending;
    if (pending && Date.now() > pending.expiresAt) {
      vncManualResizePending = null;
      pending = null;
    }
    // Attribute by request id when the sidecar echoes one; fall back to the
    // exact target size for older sidecars. An in-flight automatic resize uses
    // a different request id (or size), so it is never reported as manual.
    const manual =
      pending !== null &&
      (requestId !== null
        ? requestId === pending.requestId
        : params.width === pending.width && params.height === pending.height);
    if (manual || supported === false) {
      vncManualResizePending = null;
    }
    if (supported !== null) vncResizeSupported.value = supported;
    if (supported === false) {
      vncAutoFit.value = false;
      clearAutoResizeTimer();
      pendingAutoSize = null;
      if (!vncResizeUnsupportedNotified) {
        vncResizeUnsupportedNotified = true;
        showNotice(t("vnc.resizeUnsupported"));
      }
      return;
    }
    // vnc-rs marks the resize state `uncertain` after a timeout/uncertain
    // outcome; every later request fails until the session reconnects. A denied
    // layout or unsupported layout also will not succeed for the current
    // desktop, so stop automatic retries (the menu stays available).
    if (
      params.reason === "uncertain" ||
      params.reason === "timeout" ||
      params.reason === "unsupported-layout" ||
      params.reason === "denied"
    ) {
      vncAutoFit.value = false;
      clearAutoResizeTimer();
      pendingAutoSize = null;
    }
    if (manual && params.success !== true) showNotice(t("vnc.resizeFailed"));
  }

  /** 手动分辨率：关闭自动匹配，直接向服务器请求 SetDesktopSize。 */
  async function applyVncResolution(width: number, height: number) {
    const sessionId = vncSession.value?.sessionId;
    if (!sessionId || vncResizing.value || vncState.value !== "running" || vncResizeSupported.value === false) return;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 640 || width > 3840 || height < 480 || height > 2160) {
      showError(new Error(t("vnc.sizeError")), "terminal");
      return;
    }
    vncAutoFit.value = false;
    clearAutoResizeTimer();
    vncResizing.value = true;
    // 先置位再发 RPC：sidecar 的 `vnc/desktop/resize` 事件与 RPC 应答是两条
    // 通道，事件可能先到；先置位才能把这次失败归因为手动请求并提示。用请求号
    // 归因，避免自动 resize 恰好同尺寸时被误判。
    const requestId = nextVncResizeRequestId();
    vncManualResizePending = {
      requestId,
      width,
      height,
      expiresAt: Date.now() + VNC_MANUAL_RESIZE_TTL_MS,
    };
    try {
      const result = await rpc<{ live?: boolean } | undefined>("vnc/resize", {
        sessionId,
        width,
        height,
        requestId,
      });
      // No engine is attached (live=false): the backend accepted the call but
      // no event will follow, so tell the user instead of leaving a pending
      // request or silently pretending the resize applied.
      if (result && result.live === false) {
        if (vncManualResizePending?.requestId === requestId) vncManualResizePending = null;
        showNotice(t("vnc.resizeFailed"));
        return;
      }
      vncResolutionOpen.value = false;
    } catch (cause) {
      if (vncManualResizePending?.requestId === requestId) vncManualResizePending = null;
      showError(cause, "terminal");
    } finally {
      vncResizing.value = false;
    }
  }

  async function applyVncCustomResolution() {
    const width = Number.parseInt(vncCustomWidth.value, 10);
    const height = Number.parseInt(vncCustomHeight.value, 10);
    await applyVncResolution(width, height);
  }

  /** “匹配窗口”：恢复自动模式，并立即按当前画布协商一次。
   *  服务端不支持动态分辨率时只切回 fit 缩放（不重试、不误报已匹配）。 */
  function enableVncAutoFit() {
    vncScaleMode.value = "fit";
    vncResolutionOpen.value = false;
    clearAutoResizeTimer();
    if (vncResizeSupported.value === false) {
      vncAutoFit.value = false;
      return;
    }
    vncAutoFit.value = true;
    const rect = (vncSurface.value?.$el as HTMLElement | undefined)?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      scheduleVncAutoSize(rect.width, rect.height);
    }
  }

  // 首次画面到达后按画布尺寸协商一次远端分辨率（服务端支持时）。
  watch(
    () => [vncSession.value?.sessionId ?? null, vncState.value] as const,
    ([sessionId, state], previous) => {
      if (previous?.[0] !== sessionId) {
        vncClipboard.reset();
        vncDropNoticeAt = 0;
        vncDesktopSize.value = null;
      }
      if (!sessionId || state !== "running") {
        vncClipboard.stop();
        stopVncDropGuard();
        vncDisplayWake.stop();
        return;
      }
      vncClipboard.start();
      if (previous?.[1] !== "running" && !vncDesktopSize.value) vncDisplayWake.start();
      startVncDropGuard();
      const rect = (vncSurface.value?.$el as HTMLElement | undefined)?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) scheduleVncAutoSize(rect.width, rect.height);
    },
    { immediate: true },
  );

  // 退出态统一入口：error 为 null 表示 sidecar 未带原因（主动关闭），
  // 非空时在退出覆盖层展示（认证失败/服务端强制 Tight 等）。
  function markVncClosed(error: string | null) {
    if (!vncSession.value || vncState.value === "closed") return;
    vncState.value = "closed";
    vncResolutionOpen.value = false;
    vncClipboard.stop();
    vncDisplayWake.stop();
    clearAutoResizeTimer();
    pendingAutoSize = null;
    if (error !== null) vncError.value = error;
    // macOS ARD rejects an empty/incorrect password asynchronously (vnc/start
    // has already returned); open the credential dialog instead of leaving a
    // dead "reconnect" button that would retry the same empty secret.
    if (error !== null && /authentication|authorization|password/i.test(error)) {
      vncDialogOpen.value = true;
    }
  }

  async function startVncSession(connectOptions: VncConnectOptions): Promise<boolean> {
    // 同一终端视图互斥：残留的 closed 会话先清场再开新连接。
    if (vncSession.value && vncState.value !== "closed") await closeVncSession();
    try {
      const info = await rpc<{ sessionId?: string; needsCredentials?: boolean; host: string; port: number; readOnly?: boolean }>("vnc/start", {
        connectionId: connectionId.value || undefined,
        workbenchId: workbenchId.value,
        host: connectOptions.host,
        port: connectOptions.port,
        runtimeHost: runtimeEndpoint.value.host || connectOptions.host,
        runtimePort: runtimeEndpoint.value.port || connectOptions.port,
        scaleMode: connectOptions.scaleMode,
        readOnly: connectOptions.readOnly === true,
        batchFrames: true,
        acceptNeedsCredentials: true,
        ...(connectOptions.username ? { username: connectOptions.username } : {}),
        ...(connectOptions.password ? { password: connectOptions.password } : {}),
        ...(connectOptions.useStoredCredentials === undefined
          ? {}
          : { useStoredCredentials: connectOptions.useStoredCredentials }),
      });
      if (info.needsCredentials || !info.sessionId) {
        vncDialogOpen.value = true;
        return false;
      }
      if (isDisposed()) {
        void rpc("vnc/close", { sessionId: info.sessionId }).catch(() => undefined);
        return false;
      }
      vncSession.value = { sessionId: info.sessionId, host: info.host, port: info.port };
      vncScaleMode.value = connectOptions.scaleMode;
      vncReadOnly.value = typeof info.readOnly === "boolean" ? info.readOnly : connectOptions.readOnly === true;
      lastVncOptions.value = { ...connectOptions, readOnly: vncReadOnly.value };
      vncState.value = "connecting";
      vncError.value = "";
      vncDesktopSize.value = null;
      vncAutoFit.value = connectOptions.scaleMode === "fit";
      vncResizeSupported.value = null;
      vncResizeUnsupportedNotified = false;
      vncManualResizePending = null;
      vncResizing.value = false;
      vncResolutionOpen.value = false;
      pendingAutoSize = null;
      vncClipboard.reset();
      vncClipboard.stop();
      clearAutoResizeTimer();
      vncSurface.value?.reset();
      await nextTick();
      vncSurface.value?.$el?.querySelector("canvas")?.focus();
      return true;
    } catch (cause) {
      showError(cause, "terminal");
      return false;
    }
  }

  async function closeVncSession() {
    const sessionId = vncSession.value?.sessionId;
    vncSession.value = null;
    vncState.value = "idle";
    vncError.value = "";
    vncReadOnly.value = false;
    lastVncOptions.value = null;
    vncDesktopSize.value = null;
    vncAutoFit.value = true;
    vncResizeSupported.value = null;
    vncResizeUnsupportedNotified = false;
    vncManualResizePending = null;
    vncResizing.value = false;
    vncResolutionOpen.value = false;
    pendingAutoSize = null;
    vncClipboard.reset();
    vncClipboard.stop();
    clearAutoResizeTimer();
    if (!sessionId) return;
    await rpc("vnc/close", { sessionId }).catch(() => undefined);
    getTerminal()?.focus();
  }

  /** 退出覆盖层重连：用最近一次参数重新 vnc/start。webview 重建后没有参数
   * 时回落到连接弹窗（host/port 由弹窗的 last-params 记忆预填）。 */
  async function reconnectVncSession() {
    if (vncReconnectInFlight) return;
    const options = lastVncOptions.value;
    if (!options) {
      vncDialogOpen.value = true;
      return;
    }
    vncReconnectInFlight = true;
    try {
      vncError.value = "";
      await startVncSession(options);
    } finally {
      vncReconnectInFlight = false;
    }
  }

  function sendVncInput(event: VncInputEvent) {
    const sessionId = vncSession.value?.sessionId;
    if (!sessionId) return;
    void Promise.resolve(rpc("vnc/input", { sessionId, ...event })).catch(() => undefined);
  }

  /** 只写远端剪贴板（工具栏“粘贴到剪贴板”），由用户在远端自行 Ctrl+V。 */
  function sendVncClipboard(text: string): Promise<boolean> {
    return vncClipboard.setRemoteClipboard(text);
  }

  /** Ctrl/Cmd+V（或原生 paste 事件携带的文本）：同步后向远端补发一次 Ctrl+V。 */
  function pasteVncClipboard(nativeText?: string): Promise<boolean> {
    return vncClipboard.pasteToRemote(nativeText);
  }

  /** 远端 ServerCutText → 宿主剪贴板（写入失败会提示并在下次轮询重试）。 */
  function receiveVncClipboard(text: string) {
    void vncClipboard.receiveRemoteText(text);
  }

  /** 帧通道入口（App.vue handleBinary 的 vnc/frame 分支）：会话隔离校验后
   * 把解码好的 44 字节补丁交给画布，首个桌面帧把状态推到 running。 */
  function handleVncFrame(sessionId: string, payload: Uint8Array) {
    if (!vncSession.value || sessionId !== vncSession.value.sessionId) return;
    const accepted = vncSurface.value?.acceptFrame(payload) ?? true;
    if (accepted && payload.byteLength >= 16) {
      const view = new DataView(payload.buffer, payload.byteOffset, 16);
      const width = view.getUint32(8, true);
      const height = view.getUint32(12, true);
      vncDesktopSize.value = { width, height };
      vncDisplayWake.onFrame(width, height);
    }
    if (vncState.value !== "running") vncState.value = "running";
  }

  /** View-only toggle: optimistic flip, rolls back on RPC failure. */
  async function toggleVncReadOnly() {
    const sessionId = vncSession.value?.sessionId;
    if (!sessionId) return;
    const previous = vncReadOnly.value;
    const next = !previous;
    vncReadOnly.value = next;
    try {
      await rpc("vnc/set-read-only", { sessionId, readOnly: next });
      lastVncOptions.value = { ...(lastVncOptions.value ?? {}), readOnly: next } as VncConnectOptions | null;
      showNotice(t(next ? "vnc.readOnlyOn" : "vnc.readOnlyOff"));
    } catch (cause) {
      vncReadOnly.value = previous;
      showError(cause, "terminal");
    }
  }

  /** 宿主恢复 tab 时接管活会话（vnc/list 命中）：画布重放当前桌面。 */
  async function reattachVncSession(session: { sessionId: string; host?: string; port?: number; readOnly?: boolean }) {
    vncClipboard.reset();
    vncResizeSupported.value = null;
    vncResizeUnsupportedNotified = false;
    vncManualResizePending = null;
    vncDesktopSize.value = null;
    vncDisplayWake.reset();
    vncReadOnly.value = session.readOnly === true;
    vncSession.value = { sessionId: session.sessionId, host: session.host || "", port: session.port || 5900 };
    vncState.value = "running";
    await rpc("vnc/replay", { sessionId: session.sessionId, batchFrames: true });
  }

  // 卸载兜底：画布实例随组件销毁释放，阻断迟到帧对已卸载 surface 的写入
  // （会话 RPC 清理由 workbench/close 的 ownedSessions 契约统一负责）。
  onScopeDispose(() => {
    vncSurface.value = null;
    lastVncOptions.value = null;
    vncReadOnly.value = false;
    vncDisplayWake.stop();
    vncSession.value = null;
    vncClipboard.stop();
    stopVncDropGuard();
    clearAutoResizeTimer();
  });

  return {
    vncSession, vncDialogOpen, vncState,
    vncError, vncScaleMode, vncReadOnly,
    toggleVncReadOnly, vncSurface, isVncMode,
    vncTarget, markVncClosed, startVncSession,
    closeVncSession, reconnectVncSession, sendVncInput,
    sendVncClipboard, pasteVncClipboard, receiveVncClipboard,
    handleVncFrame, reattachVncSession, onVncSurfaceResize,
    vncDesktopSize, VNC_RESOLUTION_PRESETS, vncAutoFit,
    vncResizeSupported, vncResizing, vncCanResize,
    vncResolutionOpen, vncCustomWidth, vncCustomHeight,
    vncResolutionLabel, isVncResolutionActive, applyVncResolution,
    applyVncCustomResolution, enableVncAutoFit, handleVncResizeResult,
  };
}
