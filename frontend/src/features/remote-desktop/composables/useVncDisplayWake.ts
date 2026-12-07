import type { VncInputEvent } from "../lib/vncFrame";

/**
 * VNC display wake + no-frame diagnostics.
 *
 * macOS Screen Sharing can present a connected-but-black desktop when the
 * remote display is asleep/headless or the session is still at the login
 * window. A harmless pointer move wakes a sleeping display; a no-frame notice
 * tells the user what to do when nothing ever arrives.
 */
export function useVncDisplayWake(options: {
  active: () => boolean;
  hasFrame: () => boolean;
  sendInput: (event: VncInputEvent) => void;
  showNotice: (message: string) => void;
  tinyNotice: (width: number, height: number) => string;
  noFrameNotice: () => string;
}) {
  let wakeSent = false;
  let tinyNotified = false;
  let wakeTimer: ReturnType<typeof setTimeout> | undefined;
  let noFrameTimer: ReturnType<typeof setTimeout> | undefined;

  function clearTimers() {
    if (wakeTimer !== undefined) {
      clearTimeout(wakeTimer);
      wakeTimer = undefined;
    }
    if (noFrameTimer !== undefined) {
      clearTimeout(noFrameTimer);
      noFrameTimer = undefined;
    }
  }

  function wake() {
    if (!options.active()) return;
    options.sendInput({ kind: "pointer", x: 0, y: 0, buttonMask: 0 });
  }

  function start() {
    clearTimers();
    wakeSent = false;
    tinyNotified = false;
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined;
      if (wakeSent || options.hasFrame()) return;
      wakeSent = true;
      wake();
    }, 2500);
    noFrameTimer = setTimeout(() => {
      noFrameTimer = undefined;
      if (!options.hasFrame()) options.showNotice(options.noFrameNotice());
    }, 6000);
  }

  function onFrame(width: number, height: number) {
    if (noFrameTimer !== undefined) {
      clearTimeout(noFrameTimer);
      noFrameTimer = undefined;
    }
    if ((width <= 64 || height <= 64) && !tinyNotified) {
      tinyNotified = true;
      options.showNotice(options.tinyNotice(width, height));
      wake();
    }
  }

  return { start, onFrame, stop: clearTimers, reset: clearTimers };
}
