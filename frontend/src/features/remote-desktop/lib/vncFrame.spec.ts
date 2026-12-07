import { describe, expect, it } from "vitest";
import { zlibSync } from "fflate";
import {
  buildVncCompositionKeyEvents,
  checkBatchInflateBudget,
  MAX_BATCH_INFLATE_BYTES,
  decodeVncFramePatch,
  decodeVncFramePatches,
  mapKeyboardEventToVncKeysym,
  pointerButtonMask,
  unicodeCodePointToVncKeysym,
  VNC_POINTER_BUTTON,
  type VncFramePatch,
} from "./vncFrame";

/** 按 sidecar 的 44 字节 patch 头编码（LE），构造线制帧。 */
function encodePatch(patch: Omit<VncFramePatch, "pixelFormat" | "payload"> & { payload?: Uint8Array }): Uint8Array {
  const payload = patch.payload ?? new Uint8Array(patch.stride * patch.height);
  const frame = new Uint8Array(44 + payload.length);
  const view = new DataView(frame.buffer);
  view.setBigUint64(0, BigInt(patch.sequence), true);
  view.setUint32(8, patch.desktopWidth, true);
  view.setUint32(12, patch.desktopHeight, true);
  view.setUint32(16, patch.x, true);
  view.setUint32(20, patch.y, true);
  view.setUint32(24, patch.width, true);
  view.setUint32(28, patch.height, true);
  view.setUint32(32, patch.stride, true);
  view.setUint32(36, 2, true); // RGBA8888
  view.setUint32(40, payload.length, true);
  frame.set(payload, 44);
  return frame;
}

describe("decodeVncFramePatch", () => {
  it("roundtrips a valid patch with every header field", () => {
    const payload = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 7]);
    const frame = encodePatch({
      sequence: 7,
      desktopWidth: 10,
      desktopHeight: 10,
      x: 2,
      y: 3,
      width: 1,
      height: 2,
      stride: 4,
      payload,
    });
    const patch = decodeVncFramePatch(frame);
    expect(patch.sequence).toBe(7);
    expect(patch.desktopWidth).toBe(10);
    expect(patch.desktopHeight).toBe(10);
    expect(patch.x).toBe(2);
    expect(patch.y).toBe(3);
    expect(patch.width).toBe(1);
    expect(patch.height).toBe(2);
    expect(patch.stride).toBe(4);
    expect(patch.pixelFormat).toBe("RGBA8888");
    expect(Array.from(patch.payload)).toEqual([1, 2, 3, 255, 4, 5, 6, 7]);
  });

  it("accepts an ArrayBuffer view with a byte offset", () => {
    const frame = encodePatch({ sequence: 1, desktopWidth: 4, desktopHeight: 4, x: 0, y: 0, width: 1, height: 1, stride: 4 });
    // 桥接层给的是带 byteOffset 的视图：解码必须按视图而非底层 buffer。
    const view = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
    expect(decodeVncFramePatch(view).width).toBe(1);
    expect(decodeVncFramePatch(new Uint8Array(frame).buffer as ArrayBuffer).sequence).toBe(1);
  });

  it("rejects short frames and payload length mismatches", () => {
    expect(() => decodeVncFramePatch(new Uint8Array(43))).toThrow("too short");
    const frame = encodePatch({ sequence: 1, desktopWidth: 4, desktopHeight: 4, x: 0, y: 0, width: 1, height: 1, stride: 4 });
    const truncated = frame.slice(0, frame.length - 1);
    expect(() => decodeVncFramePatch(truncated)).toThrow("mismatch");
  });

  it("rejects empty desktop or rectangle and bounds violations", () => {
    const bad = (mutate: (view: DataView) => void) => {
      const frame = encodePatch({ sequence: 1, desktopWidth: 10, desktopHeight: 10, x: 0, y: 0, width: 2, height: 2, stride: 8 });
      mutate(new DataView(frame.buffer));
      return () => decodeVncFramePatch(frame);
    };
    expect(bad((v) => v.setUint32(8, 0, true))).toThrow("desktop size");
    expect(bad((v) => v.setUint32(24, 0, true))).toThrow("rectangle is empty");
    expect(bad((v) => v.setUint32(32, 4, true))).toThrow("stride is too small");
    // stride 加大后 required payload 超过声明长度（帧总长不变，先过长度校验）。
    expect(bad((v) => v.setUint32(32, 12, true))).toThrow("payload is too small");
    expect(bad((v) => v.setUint32(16, 9, true))).toThrow("exceeds desktop bounds");
    expect(bad((v) => v.setUint32(36, 1, true))).toThrow("Unsupported VNC pixel format 1");
  });

  // —— 跨端 golden 向量 ————————————————————————————————————————
  // 与 backend/src/vnc_session.rs 的 patch_frame_golden_vector_matches_frontend
  // 断言硬编码同一 hex 字符串（互指）；字段序/字节序/stride 语义的权威契约见
  // docs/architecture/PROTOCOL.zh-CN.md「VNC 帧补丁」小节。
  //
  // 向量定义：desktop 8x8，patch 位于 (2,1) 尺寸 4x4，sequence=42，
  // stride=16（紧排 width*4），payload = 0x00..=0x3F（64 字节 RGBA）。
  // 改协议字段序/字节序时两侧同步更新，任何一侧单独变化即测试失败。
  const GOLDEN_FRAME_HEX = "2a00000000000000080000000800000002000000010000000400000004000000100000000200000040000000000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f";

  it("decodes the sidecar's cross-side golden vector field by field", () => {
    const frame = new Uint8Array((GOLDEN_FRAME_HEX.match(/.{2}/g) ?? []).map((byte) => Number.parseInt(byte, 16)));
    expect(frame.byteLength).toBe(108); // 44 header + 64 payload
    const patch = decodeVncFramePatch(frame);
    expect(patch.sequence).toBe(42);
    expect(patch.desktopWidth).toBe(8);
    expect(patch.desktopHeight).toBe(8);
    expect(patch.x).toBe(2);
    expect(patch.y).toBe(1);
    expect(patch.width).toBe(4);
    expect(patch.height).toBe(4);
    expect(patch.stride).toBe(16);
    expect(patch.pixelFormat).toBe("RGBA8888");
    expect(Array.from(patch.payload)).toEqual(Array.from({ length: 0x40 }, (_, i) => i));
  });
});

describe("keysym mapping", () => {
  it("maps special keys and modifiers", () => {
    expect(mapKeyboardEventToVncKeysym({ key: "Enter", code: "Enter" })).toBe(0xff0d);
    expect(mapKeyboardEventToVncKeysym({ key: "Escape", code: "Escape" })).toBe(0xff1b);
    expect(mapKeyboardEventToVncKeysym({ key: "ArrowLeft", code: "ArrowLeft" })).toBe(0xff51);
    expect(mapKeyboardEventToVncKeysym({ key: "Delete", code: "Delete" })).toBe(0xffff);
    // 修饰键按物理键位区分左右。
    expect(mapKeyboardEventToVncKeysym({ key: "Shift", code: "ShiftLeft" })).toBe(0xffe1);
    expect(mapKeyboardEventToVncKeysym({ key: "Shift", code: "ShiftRight" })).toBe(0xffe2);
  });

  it("maps F1-F12 and printable characters", () => {
    expect(mapKeyboardEventToVncKeysym({ key: "F1", code: "F1" })).toBe(0xffbe);
    expect(mapKeyboardEventToVncKeysym({ key: "F12", code: "F12" })).toBe(0xffc9);
    expect(mapKeyboardEventToVncKeysym({ key: "a", code: "KeyA" })).toBe(0x61);
    expect(mapKeyboardEventToVncKeysym({ key: " ", code: "Space" })).toBe(0x20);
  });

  it("maps non-Latin unicode via the 0x01000000 offset", () => {
    expect(unicodeCodePointToVncKeysym(0x4e2d)).toBe(0x01004e2d);
    expect(mapKeyboardEventToVncKeysym({ key: "中", code: "KeyZ" })).toBe(0x01004e2d);
    expect(unicodeCodePointToVncKeysym(0x1f)).toBeNull();
    expect(mapKeyboardEventToVncKeysym({ key: "Dead", code: "Dead" })).toBeNull();
  });

  it("expands composition text into press/release pairs", () => {
    const events = buildVncCompositionKeyEvents("a中");
    expect(events).toEqual([
      { kind: "key", keysym: 0x61, pressed: true },
      { kind: "key", keysym: 0x61, pressed: false },
      { kind: "key", keysym: 0x01004e2d, pressed: true },
      { kind: "key", keysym: 0x01004e2d, pressed: false },
    ]);
  });
});

describe("decodeVncFramePatch compressed", () => {
  it("inflates a zlib single patch and a compressed batch rect", () => {
    const raw = new Uint8Array([1, 2, 3, 255]);
    const compressed = zlibSync(raw);
    const single = new Uint8Array(44 + compressed.length);
    const sv = new DataView(single.buffer);
    sv.setBigUint64(0, 1n, true);
    sv.setUint32(8, 4, true);
    sv.setUint32(12, 4, true);
    sv.setUint32(24, 1, true);
    sv.setUint32(28, 1, true);
    sv.setUint32(32, 4, true);
    sv.setUint32(36, 5, true);
    sv.setUint32(40, compressed.length, true);
    single.set(compressed, 44);
    expect(Array.from(decodeVncFramePatch(single).payload)).toEqual(Array.from(raw));

    const batch = new Uint8Array(44 + 24 + compressed.length);
    const bv = new DataView(batch.buffer);
    bv.setBigUint64(0, 2n, true);
    bv.setUint32(8, 4, true);
    bv.setUint32(12, 4, true);
    bv.setUint32(36, 3, true);
    bv.setUint32(40, 1, true);
    bv.setUint32(44, 0, true);
    bv.setUint32(48, 0, true);
    bv.setUint32(52, 1, true);
    bv.setUint32(56, 1, true);
    bv.setUint32(60, 4, true);
    bv.setUint32(64, (compressed.length | 0x80000000) >>> 0, true);
    batch.set(compressed, 68);
    expect(Array.from(decodeVncFramePatches(batch)[0].payload)).toEqual(Array.from(raw));
  });

  it("rejects a stream that inflates past the declared rect size", () => {
    // Two pixels declared (8 bytes needed) but the stream expands to 16 bytes.
    const compressed = zlibSync(new Uint8Array(16));
    const frame = new Uint8Array(44 + compressed.length);
    const view = new DataView(frame.buffer);
    view.setBigUint64(0, 3n, true);
    view.setUint32(8, 4, true);
    view.setUint32(12, 4, true);
    view.setUint32(24, 2, true);
    view.setUint32(28, 1, true);
    view.setUint32(32, 8, true);
    view.setUint32(36, 5, true);
    view.setUint32(40, compressed.length, true);
    frame.set(compressed, 44);
    expect(() => decodeVncFramePatch(frame)).toThrow(/size mismatch/);
  });

  it("rejects a truncated compressed stream", () => {
    const compressed = zlibSync(new Uint8Array(8));
    const frame = new Uint8Array(44 + compressed.length);
    const view = new DataView(frame.buffer);
    view.setBigUint64(0, 4n, true);
    view.setUint32(8, 4, true);
    view.setUint32(12, 4, true);
    view.setUint32(24, 2, true);
    view.setUint32(28, 1, true);
    view.setUint32(32, 16, true); // declares 16 bytes, stream has 8
    view.setUint32(36, 5, true);
    view.setUint32(40, compressed.length, true);
    frame.set(compressed, 44);
    expect(() => decodeVncFramePatch(frame)).toThrow(/size mismatch/);
  });

  it("rejects a rect whose declared size exceeds the per-patch cap", () => {
    const compressed = zlibSync(new Uint8Array(8));
    const frame = new Uint8Array(44 + compressed.length);
    const view = new DataView(frame.buffer);
    view.setBigUint64(0, 5n, true);
    view.setUint32(8, 4096, true);
    view.setUint32(12, 4097, true);
    view.setUint32(24, 4096, true);
    view.setUint32(28, 4097, true);
    view.setUint32(32, 16384, true); // 4096 × 4097 × 4 > 64 MiB
    view.setUint32(36, 5, true);
    view.setUint32(40, compressed.length, true);
    frame.set(compressed, 44);
    expect(() => decodeVncFramePatch(frame)).toThrow(/inflate cap/);
  });
});

describe("checkBatchInflateBudget", () => {
  it("allows the batch up to 128 MiB and rejects the next rect", () => {
    const cap = MAX_BATCH_INFLATE_BYTES;
    expect(() => checkBatchInflateBudget(cap - 4, 4)).not.toThrow();
    expect(() => checkBatchInflateBudget(cap, 1)).toThrow(/batch inflate cap/);
  });
});

describe("decodeVncFramePatches (batch)", () => {
  function encodeBatch(sequence: number, desktop: number, rects: Array<{ x: number; y: number; width: number; height: number; payload: Uint8Array }>): Uint8Array {
    const strideOf = (rect: { width: number }) => rect.width * 4;
    const total = rects.reduce((sum, rect) => sum + 24 + rect.payload.length, 0);
    const frame = new Uint8Array(44 + total);
    const view = new DataView(frame.buffer);
    view.setBigUint64(0, BigInt(sequence), true);
    view.setUint32(8, desktop, true);
    view.setUint32(12, desktop, true);
    view.setUint32(24, desktop, true);
    view.setUint32(28, desktop, true);
    view.setUint32(36, 3, true); // batch marker
    view.setUint32(40, rects.length, true);
    let offset = 44;
    for (const rect of rects) {
      view.setUint32(offset, rect.x, true);
      view.setUint32(offset + 4, rect.y, true);
      view.setUint32(offset + 8, rect.width, true);
      view.setUint32(offset + 12, rect.height, true);
      view.setUint32(offset + 16, strideOf(rect), true);
      view.setUint32(offset + 20, rect.payload.length, true);
      offset += 24;
      frame.set(rect.payload, offset);
      offset += rect.payload.length;
    }
    return frame;
  }

  it("decodes every rect with the shared sequence and desktop size", () => {
    const first = new Uint8Array([1, 1, 1, 255]);
    const second = new Uint8Array([2, 2, 2, 255, 3, 3, 3, 255]);
    const frame = encodeBatch(11, 32, [
      { x: 0, y: 0, width: 1, height: 1, payload: first },
      { x: 4, y: 4, width: 1, height: 2, payload: second },
    ]);
    const patches = decodeVncFramePatches(frame);
    expect(patches).toHaveLength(2);
    expect(patches[0]).toMatchObject({ sequence: 11, desktopWidth: 32, desktopHeight: 32, x: 0, y: 0, width: 1, height: 1, stride: 4 });
    expect(Array.from(patches[0].payload)).toEqual(Array.from(first));
    expect(patches[1]).toMatchObject({ x: 4, y: 4, width: 1, height: 2, stride: 4 });
    expect(Array.from(patches[1].payload)).toEqual(Array.from(second));
  });

  it("keeps decoding single-patch frames", () => {
    const frame = encodePatch({ sequence: 3, desktopWidth: 8, desktopHeight: 8, x: 1, y: 1, width: 2, height: 2, stride: 8 });
    const patches = decodeVncFramePatches(frame);
    expect(patches).toHaveLength(1);
    expect(patches[0].sequence).toBe(3);
  });

  it("rejects truncated or out-of-bounds batch rects", () => {
    const good = encodeBatch(1, 8, [{ x: 0, y: 0, width: 1, height: 1, payload: new Uint8Array(4) }]);
    expect(() => decodeVncFramePatches(good.subarray(0, good.length - 1))).toThrow();
    const bad = encodeBatch(1, 8, [{ x: 7, y: 0, width: 2, height: 1, payload: new Uint8Array(8) }]);
    expect(() => decodeVncFramePatches(bad)).toThrow();
  });
});

describe("pointerButtonMask", () => {
  it("maps DOM buttons onto RFB bits", () => {
    expect(pointerButtonMask(0)).toBe(0);
    expect(pointerButtonMask(1)).toBe(VNC_POINTER_BUTTON.left);
    expect(pointerButtonMask(2)).toBe(VNC_POINTER_BUTTON.right);
    expect(pointerButtonMask(4)).toBe(VNC_POINTER_BUTTON.middle);
    expect(pointerButtonMask(3)).toBe(VNC_POINTER_BUTTON.left | VNC_POINTER_BUTTON.right);
  });
});
