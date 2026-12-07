import { describe, expect, it } from "vitest";
import { localKeyPan, localWheelAxes } from "./vncScroll";

const metrics = {
  scrollTop: 100,
  scrollLeft: 0,
  clientWidth: 400,
  clientHeight: 200,
  scrollWidth: 400,
  scrollHeight: 400,
};

describe("localWheelAxes", () => {
  it("pans locally while the wheel is inside the overflow range", () => {
    expect(localWheelAxes(metrics, 0, 100)).toEqual({ x: false, y: true });
    expect(localWheelAxes(metrics, 0, -100)).toEqual({ x: false, y: true });
  });

  it("returns no axis at the corresponding edge so the wheel reaches the remote", () => {
    expect(localWheelAxes({ ...metrics, scrollTop: 0 }, 0, -100)).toEqual({ x: false, y: false });
    expect(localWheelAxes({ ...metrics, scrollTop: 200 }, 0, 100)).toEqual({ x: false, y: false });
  });

  it("pans horizontally when the canvas overflows sideways", () => {
    const wide = { ...metrics, scrollWidth: 800, clientWidth: 400, scrollLeft: 100 };
    expect(localWheelAxes(wide, 50, 0)).toEqual({ x: true, y: false });
    expect(localWheelAxes({ ...wide, scrollLeft: 400 }, 50, 0)).toEqual({ x: false, y: false });
  });

  it("never pans locally without overflow", () => {
    expect(localWheelAxes({ ...metrics, scrollWidth: 400, scrollHeight: 200 }, 0, 100)).toEqual({
      x: false,
      y: false,
    });
  });
});

describe("localKeyPan", () => {
  it("ignores plain arrows so the remote desktop still receives them", () => {
    expect(localKeyPan(metrics, "ArrowDown", false)).toBeNull();
    expect(localKeyPan(metrics, "PageDown", false)).toBeNull();
  });

  it("pans with Alt + arrows / page keys", () => {
    const wide = { ...metrics, scrollWidth: 800, clientWidth: 400, scrollLeft: 100 };
    expect(localKeyPan(metrics, "ArrowDown", true)).toEqual({ x: 0, y: 40 });
    expect(localKeyPan(metrics, "ArrowUp", true)).toEqual({ x: 0, y: -40 });
    expect(localKeyPan(wide, "ArrowRight", true)).toEqual({ x: 40, y: 0 });
    expect(localKeyPan(wide, "ArrowLeft", true)).toEqual({ x: -40, y: 0 });
    expect(localKeyPan(metrics, "PageDown", true)).toEqual({ x: 0, y: 180 });
    expect(localKeyPan(metrics, "PageUp", true)).toEqual({ x: 0, y: -180 });
  });

  it("jumps to the edges with Alt + Home/End", () => {
    expect(localKeyPan(metrics, "Home", true)).toEqual({ x: 0, y: -100 });
    expect(localKeyPan(metrics, "End", true)).toEqual({ x: 0, y: 100 });
  });

  it("returns null at an edge or for non-pan keys", () => {
    expect(localKeyPan({ ...metrics, scrollTop: 0 }, "ArrowUp", true)).toBeNull();
    expect(localKeyPan({ ...metrics, scrollTop: 200 }, "ArrowDown", true)).toBeNull();
    expect(localKeyPan(metrics, "KeyA", true)).toBeNull();
  });
});
