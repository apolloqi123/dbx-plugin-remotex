// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { ACP_STALL_TIMEOUT_MS, useAiAcpRuntime } from "./useAiAcp";
import type { AcpSnapshot } from "../lib/types";

function snapshot(overrides: Partial<AcpSnapshot> = {}): AcpSnapshot {
  return {
    turnId: "turn-1",
    status: "running",
    text: "",
    tools: [],
    pending: null,
    error: null,
    stopReason: null,
    title: null,
    ...overrides,
  };
}

function installPoll(poll: (call: number) => AcpSnapshot) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let polls = 0;
  window.dbxPlugin = {
    invoke: vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "ai/acp/reset" || method === "ai/acp/cancel") return { ok: true };
      if (method === "ai/acp/prompt") return { turnId: "turn-1" };
      if (method === "ai/acp/poll") {
        polls += 1;
        return poll(polls);
      }
      return null;
    }),
  } as never;
  return calls;
}

function runtime(stallTimeoutMs: number, pollIntervalMs = 100) {
  return useAiAcpRuntime({
    stopping: ref(false),
    getTarget: () => ({ sessionId: "s1", target: "ssh", readOnly: false }),
    getMode: () => "restricted",
    getServerKey: () => "server-a",
    stallTimeoutMs,
    pollIntervalMs,
  });
}

async function advance(ms: number, steps: number) {
  for (let i = 0; i < steps; i += 1) {
    await vi.advanceTimersByTimeAsync(ms);
  }
}

afterEach(() => {
  vi.useRealTimers();
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
});

describe("useAiAcpRuntime inactivity timeout", () => {
  it("allows long replies well past the old 3-minute hard cap", () => {
    expect(ACP_STALL_TIMEOUT_MS).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it("resets the stall timer whenever streamed text makes progress", async () => {
    vi.useFakeTimers();
    // 300ms stall window, 100ms poll interval: a total-time cap would fire
    // after 3 polls, while a progress-based timer keeps resetting.
    installPoll((n) =>
      n < 8
        ? snapshot({ text: "x".repeat(n) })
        : snapshot({ status: "done", text: "finished after slow stream" }),
    );
    const result = runtime(300).generate("hello", { agentId: "opencode", label: "OpenCode" });
    await advance(100, 12);
    await expect(result).resolves.toBe("finished after slow stream");
  });

  it("times out with an explicit timeout error only after no progress", async () => {
    vi.useFakeTimers();
    const calls = installPoll(() => snapshot());
    const result = runtime(300).generate("hello", { agentId: "opencode", label: "OpenCode" });
    const outcome = result.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await advance(100, 10);
    const settled = await outcome;
    expect(settled.ok).toBe(false);
    const error = (settled as { ok: false; error: Error }).error;
    expect(error.message).toContain("timed out");
    expect(error.message).toContain("no progress");
    expect(calls.some((call) => call.method === "ai/acp/cancel")).toBe(true);
  });

  it("treats a new pending approval or changing tool state as progress", async () => {
    vi.useFakeTimers();
    const calls = installPoll((n) => {
      if (n <= 2) return snapshot();
      if (n <= 5) {
        return snapshot({
          status: "awaiting-approval",
          pending: {
            challengeId: "c1",
            toolCallId: "t1",
            command: "rm -rf /tmp/x",
            title: "rm",
            risk: "destructive",
            reason: "denied",
            rememberable: false,
          },
        });
      }
      if (n <= 8) {
        return snapshot({
          text: "partial",
          tools: [
            { id: "t1", title: "shell", command: "ls", status: "running", exitCode: null, output: "", kind: "execute" },
          ],
        });
      }
      return snapshot({ status: "done", text: "ok" });
    });
    const result = runtime(300).generate("hello", { agentId: "opencode", label: "OpenCode" });
    await advance(100, 12);
    await expect(result).resolves.toBe("ok");
    expect(calls.some((call) => call.method === "ai/acp/resolve")).toBe(true);
  });

  it("does not treat a repeated identical snapshot as progress", async () => {
    vi.useFakeTimers();
    installPoll(() => snapshot({ text: "stalled" }));
    const result = runtime(300).generate("hello", { agentId: "opencode", label: "OpenCode" });
    const outcome = result.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await advance(100, 10);
    const settled = await outcome;
    expect(settled.ok).toBe(false);
    expect((settled as { ok: false; error: Error }).error.message).toContain("timed out");
  });
});
