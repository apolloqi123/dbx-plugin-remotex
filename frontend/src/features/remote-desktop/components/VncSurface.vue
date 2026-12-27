<script setup lang="ts">
// VNC 画布表面（nyaterm-parity P2 2d）：接收 App.vue 解码好的帧补丁做
// putImageData 增量绘制（rAF 合帧），fit/cover/stretch/actual 四种前端缩放，
// 键鼠事件经 keysym 映射后交给父组件发送（vnc/input）。状态覆盖层
// （connecting/closed）由 App.vue 的 terminal-overlay 分支承担，本组件
// 只负责活的桌面画面与输入采集。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { buildVncCompositionKeyEvents, decodeVncFramePatches, mapKeyboardEventToVncKeysym, pointerButtonMask, type VncFramePatch, type VncInputEvent } from "../lib/vncFrame";
import {
  isCompositionConfirmKey,
  isImeComposing,
  isLocalOnlyShortcut,
  isMacPlatform,
  isMetaCode,
  isPasteShortcut,
  metaMapsToControl,
} from "../lib/remoteKeyboard";
import { cursorFromPointer } from "../lib/remoteCursor";
import { localKeyPan, localWheelAxes } from "../lib/vncScroll";
import type { RdpPointerEvent } from "../lib/rdpFrame";
import { coalesceRdpPatches } from "../lib/rdpFrame";
import type { VncScaleMode } from "../lib/vncFrame";

interface Props {
  scaleMode: VncScaleMode;
  /** Read-only (view only): pointer, wheel, keyboard, paste and clipboard
   *  events are all dropped; the framebuffer still renders. */
  readOnly?: boolean;
  /** Optional badge text shown while readOnly (i18n supplied by the parent). */
  readOnlyLabel?: string;
}
const props = withDefaults(defineProps<Props>(), { readOnly: false, readOnlyLabel: "" });
const emit = defineEmits<{
  input: [VncInputEvent];
  "clipboard-out": [string];
  /** Ctrl/Cmd+V：父组件读取宿主剪贴板并同步到远端。 */
  "paste-request": [];
  /** Ctrl/Cmd+C：父组件探测远端 X11 文件剪贴板（RFB 本身只传文本）。 */
  "copy-request": [];
  /** 画布 CSS 尺寸变化（侧栏开合/窗口缩放）：匹配窗口模式据此重协商远端分辨率。 */
  "container-resize": [size: { width: number; height: number }];
}>();

const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.userAgent, navigator.platform ?? "");
const CONTROL_KEY = { key: "Control", code: "ControlLeft" } as const;

const canvasRef = ref<HTMLCanvasElement | null>(null);
const holderRef = ref<HTMLDivElement | null>(null);
const desktopSize = ref<{ width: number; height: number } | null>(null);
const holderSize = ref<{ width: number; height: number }>({ width: 0, height: 0 });
const focused = ref(false);
const cursorStyle = ref("");
let resizeObserver: ResizeObserver | null = null;
/** Panes below this are collapsed/transitional, not a real drawing area. */
const MIN_HOLDER_MEASURE = 32;

function measureHolder(): void {
  const holder = holderRef.value;
  if (!holder) return;
  const rect = holder.getBoundingClientRect();
  if (rect.width < MIN_HOLDER_MEASURE || rect.height < MIN_HOLDER_MEASURE) return;
  if (Math.abs(rect.width - holderSize.value.width) < 1 && Math.abs(rect.height - holderSize.value.height) < 1) return;
  holderSize.value = { width: rect.width, height: rect.height };
  emit("container-resize", { width: rect.width, height: rect.height });
}

onMounted(() => {
  const holder = holderRef.value;
  if (!holder || typeof ResizeObserver === "undefined") return;
  let lastWidth = 0;
  let lastHeight = 0;
  resizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect || rect.width < MIN_HOLDER_MEASURE || rect.height < MIN_HOLDER_MEASURE) return;
    if (Math.abs(rect.width - lastWidth) < 1 && Math.abs(rect.height - lastHeight) < 1) return;
    lastWidth = rect.width;
    lastHeight = rect.height;
    holderSize.value = { width: rect.width, height: rect.height };
    emit("container-resize", { width: rect.width, height: rect.height });
  });
  resizeObserver.observe(holder);
  // Webview restore can mount the surface before the observer's first entry;
  // measure once so fit/cover do not stay at the 0×0 initial value.
  measureHolder();
  window.addEventListener("focus", measureHolder);
  document.addEventListener("visibilitychange", measureHolder);
});

// rAF 合帧队列：同一帧内的多个补丁一次绘制，避免高频 update 撕裂。
let pendingPatches: VncFramePatch[] = [];
let drawScheduled = false;
let lastSequence = -1;
// Reused ImageData (RdpSurface parity): a steady 30fps desktop otherwise
// allocates a fresh pixel buffer per patch.
let reusableImage: { width: number; height: number; image: ImageData } | null = null;

const scaleClass = computed(() => `vnc-scale-${props.scaleMode}`);
// Switching fit/cover must re-measure: a stale holder size would leave cover
// at the natural bitmap size (looks like 1:1 and never fills the pane).
watch(
  () => props.scaleMode,
  () => {
    void nextTick(measureHolder);
  },
);
/** Fit mode fills the pane in both directions (up- and downscaling); the
 * explicit size keeps pointer mapping in sync because the canvas element
 * itself is the displayed bitmap, not a letterboxed box. */
const fitCanvasStyle = computed(() => {
  if (props.scaleMode !== "fit" || !desktopSize.value) return undefined;
  const { width, height } = holderSize.value;
  // A collapsed/transitional holder measurement must not collapse the canvas
  // to a few pixels; falling back to the natural bitmap + max-width keeps it
  // visible until the pane settles.
  if (width < MIN_HOLDER_MEASURE || height < MIN_HOLDER_MEASURE) return undefined;
  const scale = Math.min(width / desktopSize.value.width, height / desktopSize.value.height);
  return {
    width: `${Math.max(1, Math.round(desktopSize.value.width * scale))}px`,
    height: `${Math.max(1, Math.round(desktopSize.value.height * scale))}px`,
  };
});
/** Cover mode keeps the aspect ratio but zooms until both axes are covered;
 * the overflowing axis scrolls. This is the useful fallback when the server
 * refuses SetDesktopSize (macOS Screen Sharing) and fit would leave bars. */
const coverCanvasStyle = computed(() => {
  if (props.scaleMode !== "cover" || !desktopSize.value) return undefined;
  const { width, height } = holderSize.value;
  if (width < MIN_HOLDER_MEASURE || height < MIN_HOLDER_MEASURE) return undefined;
  const scale = Math.max(width / desktopSize.value.width, height / desktopSize.value.height);
  return {
    width: `${Math.max(1, Math.round(desktopSize.value.width * scale))}px`,
    height: `${Math.max(1, Math.round(desktopSize.value.height * scale))}px`,
  };
});

function scheduleDraw() {
  if (drawScheduled) return;
  drawScheduled = true;
  requestAnimationFrame(() => {
    drawScheduled = false;
    const queued = pendingPatches.length <= 256 ? coalesceRdpPatches(pendingPatches) : pendingPatches;
    pendingPatches = [];
    for (const patch of queued) drawPatch(patch);
  });
}

function drawPatch(patch: VncFramePatch) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  if (canvas.width !== patch.desktopWidth || canvas.height !== patch.desktopHeight) {
    canvas.width = patch.desktopWidth;
    canvas.height = patch.desktopHeight;
    desktopSize.value = { width: patch.desktopWidth, height: patch.desktopHeight };
    reusableImage = null;
    // Late first frame after a webview restore: recover a missed observer size.
    if (holderSize.value.width < MIN_HOLDER_MEASURE || holderSize.value.height < MIN_HOLDER_MEASURE) {
      measureHolder();
    }
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  if (!reusableImage || reusableImage.width !== patch.width || reusableImage.height !== patch.height) {
    reusableImage = { width: patch.width, height: patch.height, image: context.createImageData(patch.width, patch.height) };
  }
  const image = reusableImage.image;
  const rowBytes = patch.width * 4;
  if (patch.stride === rowBytes) {
    image.data.set(patch.payload.subarray(0, rowBytes * patch.height));
  } else {
    for (let row = 0; row < patch.height; row += 1) {
      const sourceStart = row * patch.stride;
      image.data.set(patch.payload.subarray(sourceStart, sourceStart + rowBytes), row * rowBytes);
    }
  }
  context.putImageData(image, patch.x, patch.y);
}

/** App.vue 帧通道入口：原始二进制帧在这里解码、乱序丢弃后入绘制队列。 */
function acceptFrame(frame: Uint8Array): boolean {
  let patches: VncFramePatch[];
  try {
    patches = decodeVncFramePatches(frame, { zeroCopy: true });
  } catch {
    // 非法帧直接丢弃（sidecar 侧同样的校验不该让坏帧走到这里）。
    return false;
  }
  const sequence = patches[0]?.sequence ?? -1;
  if (sequence <= lastSequence) return false;
  lastSequence = sequence;
  for (const patch of patches) pendingPatches.push(patch);
  scheduleDraw();
  return true;
}

/** 重连整幅重绘/新会话：清空本地绘制状态，等下一帧。 */
function reset() {
  pendingPatches = [];
  lastSequence = -1;
  desktopSize.value = null;
  reusableImage = null;
  cursorStyle.value = "";
  const canvas = canvasRef.value;
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** vnc/pointer（CursorPseudo）：与 RDP 共用 CSS cursor 转换。 */
function applyPointer(pointer: RdpPointerEvent) {
  const next = cursorFromPointer(pointer);
  if (next.changed) cursorStyle.value = next.cursor;
}

defineExpose({ acceptFrame, reset, applyPointer, sendPasteShortcut });

// —— 指针事件 → vnc/input ——

function desktopPoint(event: PointerEvent | MouseEvent): { x: number; y: number } | null {
  const canvas = canvasRef.value;
  const size = desktopSize.value;
  if (!canvas || !size || size.width === 0 || size.height === 0) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const x = Math.min(size.width - 1, Math.max(0, Math.floor(((event.clientX - rect.left) * size.width) / rect.width)));
  const y = Math.min(size.height - 1, Math.max(0, Math.floor(((event.clientY - rect.top) * size.height) / rect.height)));
  return { x, y };
}

function sendPointer(event: PointerEvent | MouseEvent, extraMask = 0) {
  const point = desktopPoint(event);
  if (!point) return;
  emit("input", { kind: "pointer", x: point.x, y: point.y, buttonMask: pointerButtonMask(event.buttons) | extraMask });
}

function capturePointer(event: PointerEvent) {
  try {
    canvasRef.value?.setPointerCapture(event.pointerId);
  } catch {
    // 鼠标捕获在部分 WebView 会抛 InvalidPointerId：不影响普通事件路径。
  }
}

function releasePointer(event: PointerEvent) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  try {
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  } catch {
    // Ignore host-specific capture failures.
  }
}

function onPointerDown(event: PointerEvent) {
  event.preventDefault();
  if (props.readOnly) return;
  canvasRef.value?.focus();
  capturePointer(event);
  sendPointer(event);
}

function onPointerMove(event: PointerEvent) {
  if (props.readOnly) return;
  sendPointer(event);
}

function onPointerUp(event: PointerEvent) {
  if (props.readOnly) {
    releasePointer(event);
    return;
  }
  sendPointer(event);
  releasePointer(event);
}

function onPointerCancel(event: PointerEvent) {
  // 系统取消指针（触控/窗口切换）：补 release-all，避免远端粘键。
  releasePointer(event);
  if (props.readOnly) return;
  releaseAllKeys();
  emit("input", { kind: "release-all" });
}

function onPointerLeave(event: PointerEvent) {
  if (props.readOnly) return;
  // 未捕获时拖拽移出画布补发释放；捕获期间 leave 不触发，由 pointerup/cancel 收口。
  if (canvasRef.value?.hasPointerCapture?.(event.pointerId)) return;
  sendPointer(event);
}

function onContextMenu(event: MouseEvent) {
  event.preventDefault();
}

function onWheel(event: WheelEvent) {
  // cover/actual 下画布可能超出视口：先让滚轮滚动本地容器，到达对应边缘后
  // 再把滚轮转发给远端，避免“铺满窗口”后超出部分只能拖滚动条查看。
  const holder = holderRef.value;
  const shift = event.shiftKey && event.deltaX === 0;
  const deltaY = shift ? 0 : event.deltaY;
  const deltaX = shift ? event.deltaY : event.deltaX;
  if (holder && (props.scaleMode === "cover" || props.scaleMode === "actual")) {
    const axes = localWheelAxes(holder, deltaX, deltaY);
    if (axes.x || axes.y) return;
  }
  // Read-only still allows local panning above but never forwards the wheel.
  if (props.readOnly) return;
  // RFB buttons 4/5 scroll vertically, 6/7 horizontally.
  const wheelMask =
    deltaY < 0 ? 8 : deltaY > 0 ? 16 : deltaX < 0 ? 32 : deltaX > 0 ? 64 : 0;
  if (!wheelMask) return;
  event.preventDefault();
  const point = desktopPoint(event);
  if (!point) return;
  // 滚轮是瞬时脉冲：按下 + 释放两个指针事件；保留当前按住的鼠标键，
  // 否则拖拽中滚动会把远端拖拽状态打断。
  const held = pointerButtonMask(event.buttons);
  emit("input", { kind: "pointer", x: point.x, y: point.y, buttonMask: held | wheelMask });
  emit("input", { kind: "pointer", x: point.x, y: point.y, buttonMask: held });
}

// —— 键盘事件 → vnc/input ——

const pressedKeysyms = new Set<number>();
const pressedCodes = new Set<string>();

function releaseAllKeys() {
  for (const keysym of pressedKeysyms) {
    emit("input", { kind: "key", keysym, pressed: false });
  }
  pressedKeysyms.clear();
  pressedCodes.clear();
}

/** Alt 已经作为普通键转发给远端；本地平移抢走方向键时先补发 Alt 释放，
 *  避免远端一直处于 Alt 按下状态（后续按键被当成组合键）。keyup 因
 *  pressedCodes 已移除而不会再发一次。 */
function releaseHeldAlt() {
  for (const code of ["AltLeft", "AltRight"]) {
    if (!pressedCodes.has(code)) continue;
    emitMappedKey("Alt", code, false);
  }
}

function emitMappedKey(key: string, code: string, pressed: boolean): boolean {
  const keysym = mapKeyboardEventToVncKeysym({ key, code });
  if (keysym === null) return false;
  if (pressed) {
    pressedKeysyms.add(keysym);
    pressedCodes.add(code);
  } else {
    pressedKeysyms.delete(keysym);
    pressedCodes.delete(code);
  }
  emit("input", { kind: "key", keysym, pressed });
  return true;
}

/** 宿主 → 远端剪贴板写入后补发 Ctrl+V：用户只按一次粘贴键。
 *  macOS 也发送 Control（远端是 Windows/Linux 语义）。 */
function sendPasteShortcut() {
  if (props.readOnly) return;
  // If the user is already holding Control (e.g. Ctrl+V), reuse it instead of
  // releasing it early.
  const syntheticControl = !pressedKeysyms.has(0xffe3);
  if (syntheticControl) emitMappedKey(CONTROL_KEY.key, CONTROL_KEY.code, true);
  emitMappedKey("v", "KeyV", true);
  emitMappedKey("v", "KeyV", false);
  if (syntheticControl) emitMappedKey(CONTROL_KEY.key, CONTROL_KEY.code, false);
}

// IME 组合态：组合期间按键只归输入法，compositionend 提交的文本逐字走 keysym 事件。
let imeComposing = false;
let lastCompositionEndAt = 0;

// Read-only: turning it on drops any held remote keys so nothing stays stuck.
watch(
  () => props.readOnly,
  (readOnly, previous) => {
    if (readOnly && !previous) releaseAllKeys();
    if (readOnly) {
      imeComposing = false;
      lastCompositionEndAt = 0;
    }
  },
);

function onCompositionStart() {
  if (props.readOnly) return;
  imeComposing = true;
}

function onCompositionEnd(event: CompositionEvent) {
  if (props.readOnly) return;
  imeComposing = false;
  lastCompositionEndAt = performance.now();
  const text = event.data ?? "";
  if (!text) return;
  for (const input of buildVncCompositionKeyEvents(text)) emit("input", input);
}

function onKeyDown(event: KeyboardEvent) {
  if (props.readOnly) return;
  // 中文/日文/韩文输入法：组合中的候选键、确认键都不发往远端；
  // 提交后的文本由 compositionend 逐字发送。
  if (isImeComposing(event, imeComposing)) return;
  if (isCompositionConfirmKey(event, lastCompositionEndAt, performance.now())) {
    event.preventDefault();
    return;
  }
  // Ctrl/Cmd+V：交给父组件同步（读取失败也会补发 Ctrl+V，不会吞键）。
  if (isPasteShortcut(event)) {
    event.preventDefault();
    emit("paste-request");
    return;
  }
  // cover/actual 溢出时 Alt+方向键/翻页键先平移本地视口（普通方向键仍归远端，
  // 避免抢走远端编辑器/终端的常规按键）。
  const holder = holderRef.value;
  if (holder && (props.scaleMode === "cover" || props.scaleMode === "actual")) {
    const pan = localKeyPan(holder, event.key, event.altKey);
    if (pan) {
      event.preventDefault();
      // Alt 已转发给远端：抢走方向键前先释放，避免远端菜单/组合键状态。
      releaseHeldAlt();
      holder.scrollLeft += pan.x;
      holder.scrollTop += pan.y;
      return;
    }
  }
  // A remote file copy is invisible over RFB; probe the SSH-side X selection
  // while still forwarding the key (macOS maps Cmd → Control below).
  if ((isMac ? event.metaKey : event.ctrlKey) && event.code === "KeyC") {
    emit("copy-request");
  }
  // 只保留能帮用户离开远端的宿主快捷键（Cmd+W/Q、F5、DevTools 等）。
  if (isLocalOnlyShortcut(event, isMac)) return;
  // macOS：Cmd 映射成 Control（含 Meta 键本身），Cmd+C/A/Z 才能在远端生效。
  if (metaMapsToControl(isMac, event.code) && isMetaCode(event.code)) {
    event.preventDefault();
    emitMappedKey(CONTROL_KEY.key, CONTROL_KEY.code, true);
    // Track the physical Meta code too: keyup checks MetaLeft/MetaRight, so
    // without this entry the synthetic Control would stay down until blur.
    pressedCodes.add(event.code);
    return;
  }
  if (emitMappedKey(event.key, event.code, true)) event.preventDefault();
}

function onKeyUp(event: KeyboardEvent) {
  if (props.readOnly) return;
  if (isMac && isMetaCode(event.code) && pressedCodes.has(event.code)) {
    event.preventDefault();
    emitMappedKey(CONTROL_KEY.key, CONTROL_KEY.code, false);
    pressedCodes.delete(event.code);
    return;
  }
  // 只对真正发给远端的键发 release（粘贴/宿主快捷键的 keyup 不能漏成孤儿按键）。
  if (!pressedCodes.has(event.code)) return;
  if (emitMappedKey(event.key, event.code, false)) event.preventDefault();
}

function onBlur() {
  focused.value = false;
  imeComposing = false;
  // 焦点丢失（切窗/切面板）释放全部按下的键，避免远端粘键。
  releaseAllKeys();
}

function onPaste(event: ClipboardEvent) {
  if (props.readOnly) return;
  const text = event.clipboardData?.getData("text");
  if (text) {
    event.preventDefault();
    emit("clipboard-out", text);
  }
}

onBeforeUnmount(() => {
  pendingPatches = [];
  resizeObserver?.disconnect();
  resizeObserver = null;
  window.removeEventListener("focus", measureHolder);
  document.removeEventListener("visibilitychange", measureHolder);
  releaseAllKeys();
});
</script>

<template>
  <div ref="holderRef" class="vnc-surface-holder" :class="[scaleClass, { 'is-focused': focused, 'is-read-only': readOnly }]">
    <canvas
      ref="canvasRef"
      class="vnc-canvas"
      tabindex="0"
      :style="[fitCanvasStyle, coverCanvasStyle, cursorStyle ? { cursor: cursorStyle } : undefined]"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @pointerleave="onPointerLeave"
      @contextmenu="onContextMenu"
      @wheel="onWheel"
      @keydown="onKeyDown"
      @keyup="onKeyUp"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @focus="focused = true"
      @blur="onBlur"
      @paste="onPaste"
    ></canvas>
    <span v-if="readOnly && readOnlyLabel" class="vnc-read-only-pill" role="status">{{ readOnlyLabel }}</span>
  </div>
</template>

<style scoped>
.vnc-surface-holder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--background);
  z-index: 2;
}
.vnc-canvas {
  image-rendering: auto;
  outline: none;
  cursor: default;
  touch-action: none;
  user-select: none;
  /* 帧到来前 canvas 尺寸为 0，给画布一个可点击聚焦的最小区域。 */
  min-width: 320px;
  min-height: 200px;
}
.vnc-surface-holder.is-focused .vnc-canvas {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary, #2563eb) 35%, transparent);
}
.vnc-surface-holder.is-read-only .vnc-canvas {
  cursor: default;
}
.vnc-read-only-pill {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  pointer-events: none;
  padding: 3px 10px;
  border: 1px solid color-mix(in srgb, var(--primary, #2563eb) 45%, var(--border));
  border-radius: 999px;
  background: color-mix(in srgb, var(--background) 82%, transparent);
  color: var(--foreground);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .02em;
  box-shadow: 0 2px 10px color-mix(in srgb, #000 18%, transparent);
}
/* fit：等比缩放到视图内（默认）。 */
.vnc-scale-fit .vnc-canvas {
  max-width: 100%;
  max-height: 100%;
}
/* cover：等比放大到铺满视图，超出部分滚动查看（不变形）。 */
.vnc-scale-cover {
  justify-content: flex-start;
  align-items: flex-start;
  overflow: auto;
}
.vnc-scale-cover .vnc-canvas {
  max-width: none;
  max-height: none;
  /* A flex item would otherwise shrink back to the pane on the overflow axis,
     leaving black bars instead of a cover-sized canvas. */
  flex: 0 0 auto;
}
/* stretch：铺满视图（不保比例）。 */
.vnc-scale-stretch .vnc-canvas {
  width: 100%;
  height: 100%;
}
/* actual：1:1 原始像素，超出滚动。 */
.vnc-scale-actual {
  justify-content: flex-start;
  align-items: flex-start;
  overflow: auto;
}
.vnc-scale-actual .vnc-canvas {
  max-width: none;
  max-height: none;
  flex: 0 0 auto;
  /* 1:1 显示在 Retina/HiDPI 上由设备像素放大，pixelated 保持像素锐利。 */
  image-rendering: pixelated;
}
</style>
