// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginStore } from "../../../shared/lib/pluginStore";
import { CONNECTION_PROTOCOLS_KEY, cacheConnectionProtocol } from "../../../features/connections/lib/connectionProtocolCache";
import {
  resolveRestoredConnectionProtocol,
  retryRestoredConnectionProtocol,
} from "./restoredProtocolRetry";

afterEach(() => {
  pluginStore.removeItem(CONNECTION_PROTOCOLS_KEY);
  vi.useRealTimers();
});

describe("restored connection protocol", () => {
  it("uses the local cache before querying the sidecar", async () => {
    vi.useFakeTimers();
    cacheConnectionProtocol("conn-1", "vnc");
    const resolve = vi.fn(async () => ({ protocol: "" }));
    const apply = vi.fn();
    await resolveRestoredConnectionProtocol({ connectionId: "conn-1", isDisposed: () => false, resolve, apply });
    expect(apply).toHaveBeenCalledWith("vnc");
    expect(resolve).not.toHaveBeenCalled();
    // Cache is revalidated in the background in case the host changed protocols.
    await vi.advanceTimersByTimeAsync(1000);
    expect(resolve).toHaveBeenCalled();
  });

  it("applies a successful cold query", async () => {
    const resolve = vi.fn(async () => ({ protocol: "rdp" }));
    const apply = vi.fn();
    await resolveRestoredConnectionProtocol({ connectionId: "conn-2", isDisposed: () => false, resolve, apply });
    expect(apply).toHaveBeenCalledWith("rdp");
  });

  it("retries in the background when the cold query misses", async () => {
    vi.useFakeTimers();
    const resolve = vi.fn()
      .mockResolvedValueOnce({ protocol: "" })
      .mockResolvedValueOnce({ protocol: "" })
      .mockResolvedValueOnce({ protocol: "vnc" });
    const apply = vi.fn();
    await resolveRestoredConnectionProtocol({ connectionId: "conn-3", isDisposed: () => false, resolve, apply });
    expect(apply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(apply).toHaveBeenCalledWith("vnc");
  });

  it("stops retrying after the workbench is disposed", async () => {
    vi.useFakeTimers();
    const resolve = vi.fn(async () => ({ protocol: "" }));
    const apply = vi.fn();
    void retryRestoredConnectionProtocol({
      connectionId: "conn-4",
      isDisposed: () => true,
      resolve,
      apply,
      attempts: 2,
      delayMs: 10,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(resolve).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("drops the result when the connection changes while resolve is in flight", async () => {
    vi.useFakeTimers();
    let current = true;
    let finish: ((value: { protocol: string }) => void) | undefined;
    const resolve = vi.fn(() => new Promise<{ protocol: string }>((done) => { finish = done; }));
    const apply = vi.fn();
    void retryRestoredConnectionProtocol({
      connectionId: "conn-6",
      isDisposed: () => false,
      isCurrent: () => current,
      resolve,
      apply,
      attempts: 1,
      delayMs: 10,
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(resolve).toHaveBeenCalledTimes(1);
    current = false;
    finish?.({ protocol: "vnc" });
    await Promise.resolve();
    expect(apply).not.toHaveBeenCalled();
  });

  it("does not write the protocol after the connection changed", async () => {
    vi.useFakeTimers();
    const resolve = vi.fn(async () => ({ protocol: "vnc" }));
    const apply = vi.fn();
    let current = false;
    void retryRestoredConnectionProtocol({
      connectionId: "conn-5",
      isDisposed: () => false,
      isCurrent: () => current,
      resolve,
      apply,
      attempts: 2,
      delayMs: 10,
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(resolve).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });
});
