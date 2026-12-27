import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { pluginStore } from "../../../shared/lib/pluginStore";
import { useVncWorkbench } from "./useVncWorkbench";

const KEY = "vnc-connect-last";

afterEach(() => {
  pluginStore.removeItem(KEY);
});

function lastScaleMode(mode: string): string {
  pluginStore.setItem(KEY, JSON.stringify({ scaleMode: mode }));
  return mode;
}

describe("useVncWorkbench", () => {
  it.each(["fit", "cover", "stretch", "actual"])("keeps the persisted %s scale mode", async (scaleMode) => {
    lastScaleMode(scaleMode);
    const startVncSession = vi.fn(async () => true);
    const api = useVncWorkbench({
      connection: ref({ host: "10.0.0.7", port: 5901 }),
      startVncSession,
    });

    await api.startVncFromConnection();
    expect(startVncSession).toHaveBeenCalledWith({
      host: "10.0.0.7",
      port: 5901,
      scaleMode,
      readOnly: false,
    });
  });

  it("falls back to fit for an unknown or missing mode", async () => {
    lastScaleMode("bogus");
    const startVncSession = vi.fn(async () => true);
    const api = useVncWorkbench({
      connection: ref({ host: "10.0.0.7" }),
      startVncSession,
    });

    await api.startVncFromConnection();
    expect(startVncSession).toHaveBeenCalledWith({
      host: "10.0.0.7",
      port: 5900,
      scaleMode: "fit",
      readOnly: false,
    });
  });

  it("passes the connection username so Apple Screen Sharing can use ARD auth", async () => {
    const startVncSession = vi.fn(async () => true);
    const api = useVncWorkbench({
      connection: ref({ host: "10.0.0.7", port: 5900, username: "111" }),
      startVncSession,
    });

    await api.startVncFromConnection();
    expect(startVncSession).toHaveBeenCalledWith({
      host: "10.0.0.7",
      port: 5900,
      username: "111",
      scaleMode: "fit",
      readOnly: false,
    });
  });

  it("does not start without a host", async () => {
    const startVncSession = vi.fn(async () => true);
    const api = useVncWorkbench({ connection: ref({}), startVncSession });
    expect(await api.startVncFromConnection()).toBe(false);
    expect(startVncSession).not.toHaveBeenCalled();
  });
});
