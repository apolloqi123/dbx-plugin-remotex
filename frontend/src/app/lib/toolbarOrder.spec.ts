import { afterEach, describe, expect, it } from "vitest";
import { pluginStore } from "../../shared/lib/pluginStore";
import {
  DEFAULT_TOOLBAR_ORDER,
  TOOLBAR_ORDER_KEY,
  loadToolbarOrder,
  moveToolbarKey,
  normalizeToolbarOrder,
  saveToolbarOrder,
  toolbarKeyVisible,
} from "./toolbarOrder";

describe("toolbar icon order", () => {
  afterEach(() => {
    pluginStore.removeItem(TOOLBAR_ORDER_KEY);
  });

  it("normalizes saved order by dropping unknown/duplicate entries and appending missing keys", () => {
    expect(normalizeToolbarOrder(null)).toEqual([...DEFAULT_TOOLBAR_ORDER]);
    expect(normalizeToolbarOrder("not json")).toEqual([...DEFAULT_TOOLBAR_ORDER]);
    const normalized = normalizeToolbarOrder(
      JSON.stringify(["ai", "unknown", "ai", 42, "settings"]),
    );
    expect(normalized.slice(0, 2)).toEqual(["ai", "settings"]);
    expect(normalized).toHaveLength(DEFAULT_TOOLBAR_ORDER.length);
    expect(new Set(normalized).size).toBe(DEFAULT_TOOLBAR_ORDER.length);
  });

  it("moves a key before or after the drop target", () => {
    const order = ["a", "b", "c", "d"];
    expect(moveToolbarKey(order, "a", "c", false)).toEqual(["b", "a", "c", "d"]);
    expect(moveToolbarKey(order, "a", "c", true)).toEqual(["b", "c", "a", "d"]);
    expect(moveToolbarKey(order, "d", "b", false)).toEqual(["a", "d", "b", "c"]);
    expect(moveToolbarKey(order, "a", "a", true)).toEqual(order);
    expect(moveToolbarKey(order, "missing", "a", true)).toEqual(order);
    expect(order).toEqual(["a", "b", "c", "d"]);
  });

  it("matches per-mode visibility rules for every toolbar key", () => {
    const keys = [...DEFAULT_TOOLBAR_ORDER];
    const ssh = keys.filter((key) => toolbarKeyVisible(key, { rdpOrVnc: false, serial: false, local: false, telnet: false, vnc: false }));
    expect(ssh).toEqual(keys.filter((key) => key !== "serial-upload"));
    const local = keys.filter((key) => toolbarKeyVisible(key, { rdpOrVnc: false, serial: false, local: true, telnet: false, vnc: false }));
    expect(local).toContain("session");
    expect(local).toContain("ai");
    for (const hidden of ["reconnect", "sudo", "forwards", "batch-send", "sftp", "serial-upload"]) {
      expect(local).not.toContain(hidden);
    }
    const serial = keys.filter((key) => toolbarKeyVisible(key, { rdpOrVnc: false, serial: true, local: false, telnet: false, vnc: false }));
    expect(serial).toContain("serial-upload");
    expect(serial).not.toContain("forwards");
    const telnet = keys.filter((key) => toolbarKeyVisible(key, { rdpOrVnc: false, serial: false, local: false, telnet: true, vnc: false }));
    expect(telnet).not.toContain("forwards");
    const rdp = keys.filter((key) => toolbarKeyVisible(key, { rdpOrVnc: true, serial: false, local: false, telnet: false, vnc: false }));
    expect(rdp).toEqual(["session"]);
  });

  it("persists and reloads the custom order through pluginStore", () => {
    const custom = ["settings", "ai", ...DEFAULT_TOOLBAR_ORDER];
    saveToolbarOrder(custom);
    expect(loadToolbarOrder()[0]).toBe("settings");
    expect(loadToolbarOrder()[1]).toBe("ai");
    expect(loadToolbarOrder()).toHaveLength(DEFAULT_TOOLBAR_ORDER.length);
  });
});
