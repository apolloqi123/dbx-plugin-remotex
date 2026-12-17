// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { useAiAssistantPanel } from "./useAiAssistantPanel";
import type { AiPermissionMode } from "../lib/types";

interface Harness {
  replies: string[];
  invokes: Array<{ method: string; params: Record<string, unknown> }>;
  exec: (params: Record<string, unknown>) => unknown;
  resolve: (params: Record<string, unknown>) => unknown;
}

let harness: Harness;

function install(replies: string[]): Harness {
  const state: Harness = {
    replies: [...replies],
    invokes: [],
    exec: () => ({
      status: "ok",
      exitCode: 0,
      stdout: "/dev/vda1 64G 58G 3.2G 95% /",
      stderr: "",
      truncated: false,
      timedOut: false,
      durationMs: 5,
    }),
    resolve: () => ({
      status: "ok",
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      truncated: false,
      timedOut: false,
      durationMs: 5,
    }),
  };
  window.dbxPlugin = {
    capabilities: { aiCompletion: true },
    request: async (method: string) => {
      if (method === "host.ai.generateText") return state.replies.shift() ?? "";
      return null;
    },
    invoke: async (method: string, params: Record<string, unknown>) => {
      state.invokes.push({ method, params });
      if (method === "ai/tool/exec") return state.exec(params);
      if (method === "ai/tool/resolve") return state.resolve(params);
      return null;
    },
  } as never;
  return state;
}

function panel(mode: AiPermissionMode = "restricted") {
  return useAiAssistantPanel({
    getTarget: () => ({ sessionId: "s1", target: "ssh", readOnly: false }),
    getMode: () => mode,
    getModel: () => ({ configId: "cfg", model: "model" }),
    getEnvironment: () => ({ os: "remote", hostLabel: "srv" }),
  });
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
});

describe("AI assistant panel loop", () => {
  it("runs a tool call, feeds the observation back, and finishes with a summary", async () => {
    harness = install([
      '```json\n{"tool":"run_command","command":"df -h"}\n```',
      '```json\n{"tool":"done","summary":"Disk is 95% full."}\n```',
    ]);
    const ai = panel();
    await ai.send("check disk");
    await nextTick();

    expect(harness.invokes.map((call) => call.method)).toEqual(["ai/tool/exec"]);
    expect(harness.invokes[0].params).toMatchObject({
      sessionId: "s1",
      target: "ssh",
      mode: "restricted",
      command: "df -h",
    });
    const roles = ai.messages.value.map((message) => message.role);
    expect(roles).toEqual(["user", "assistant", "assistant"]);
    expect(ai.messages.value[1].tool?.status).toBe("ok");
    expect(ai.messages.value[1].tool?.result?.exitCode).toBe(0);
    expect(ai.messages.value[2].text).toBe("Disk is 95% full.");
    expect(ai.busy.value).toBe(false);
  });

  it("pauses on approval and continues after the user approves", async () => {
    harness = install([
      '{"tool":"run_command","command":"systemctl restart api"}',
      '{"tool":"done","summary":"restarted"}',
    ]);
    harness.exec = () => ({
      status: "approval-required",
      challengeId: "ch-1",
      sessionId: "s1",
      command: "systemctl restart api",
      risk: "unknown",
      mode: "restricted",
      reason: "needs approval",
      rememberable: true,
    });
    const ai = panel();
    await ai.send("restart the api");
    await nextTick();

    expect(ai.awaitingApproval.value?.tool?.challengeId).toBe("ch-1");
    expect(ai.busy.value).toBe(false);
    expect(harness.replies).toHaveLength(1);

    await ai.approve();
    await nextTick();
    expect(harness.invokes.at(-1)).toMatchObject({
      method: "ai/tool/resolve",
      params: { challengeId: "ch-1", sessionId: "s1", decision: "approve", remember: false },
    });
    expect(ai.awaitingApproval.value).toBeNull();
    expect(ai.messages.value.at(-1)?.text).toBe("restarted");
  });

  it("sends an edited command and the remember flag on approval", async () => {
    harness = install(["{\"tool\":\"run_command\",\"command\":\"service api restart\"}", '{"tool":"done","summary":"ok"}']);
    harness.exec = (params) => ({
      status: "approval-required",
      challengeId: "ch-2",
      sessionId: "s1",
      command: String(params.command),
      risk: "unknown",
      mode: "restricted",
      reason: "needs approval",
      rememberable: true,
    });
    const ai = panel();
    await ai.send("restart");
    await ai.approve("systemctl restart api", true);
    const resolve = harness.invokes.find((call) => call.method === "ai/tool/resolve");
    expect(resolve?.params.command).toBe("systemctl restart api");
    expect(resolve?.params.remember).toBe(true);
    // The card and the transcript observation must show what actually ran.
    expect(ai.messages.value[1].tool?.command).toBe("systemctl restart api");
  });

  it("shows a running state immediately after approving while execution is in flight", async () => {
    harness = install([
      '{"tool":"run_command","command":"systemctl restart api"}',
      '{"tool":"done","summary":"restarted"}',
    ]);
    harness.exec = () => ({
      status: "approval-required",
      challengeId: "ch-running",
      sessionId: "s1",
      command: "systemctl restart api",
      risk: "unknown",
      mode: "restricted",
      reason: "needs approval",
      rememberable: true,
    });
    let release!: (value: unknown) => void;
    harness.resolve = () => new Promise((resolve) => { release = resolve; });
    const ai = panel();
    await ai.send("restart api");
    await nextTick();
    const pending = ai.approve();
    await nextTick();
    const toolMessage = ai.messages.value.find((message) => message.tool);
    expect(toolMessage?.tool?.status).toBe("running");
    expect(ai.busy.value).toBe(true);
    expect(ai.awaitingApproval.value).toBeNull();
    release({ status: "ok", exitCode: 0, stdout: "restarted", stderr: "", truncated: false, timedOut: false, durationMs: 2 });
    await pending;
    expect(toolMessage?.tool?.status).toBe("ok");
    expect(ai.messages.value.at(-1)?.text).toBe("restarted");
  });

  it("clears the conversation when the session changes mid-run", async () => {
    harness = install([]);
    let release: ((value: string) => void) | undefined;
    window.dbxPlugin = {
      capabilities: { aiCompletion: true },
      request: () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
      invoke: async () => null,
    } as never;
    const ai = panel();
    const pending = ai.send("check disk");
    await nextTick();
    expect(ai.busy.value).toBe(true);
    ai.handleSessionChange();
    release?.('{"tool":"run_command","command":"df -h"}');
    await pending;
    expect(ai.messages.value).toEqual([]);
    expect(ai.busy.value).toBe(false);
    expect(ai.error.value).toBeNull();
  });

  it("clears immediately on session change when idle", async () => {
    harness = install(['{"tool":"done","summary":"ok"}']);
    const ai = panel();
    await ai.send("hello");
    expect(ai.messages.value).toHaveLength(2);
    ai.handleSessionChange();
    expect(ai.messages.value).toEqual([]);
  });

  it("feeds a denial back to the model instead of stopping", async () => {
    harness = install([
      '{"tool":"run_command","command":"rm -rf /srv/cache"}',
      '{"tool":"done","summary":"I will not touch that."}',
    ]);
    harness.exec = () => ({
      status: "denied",
      code: "read-only-mode",
      reason: "read-only connection",
      risk: "unknown",
    });
    const ai = panel("readonly");
    await ai.send("clear the cache");
    await nextTick();
    expect(ai.messages.value[1].tool?.status).toBe("denied");
    expect(ai.messages.value[1].tool?.denial).toMatchObject({ code: "read-only-mode" });
    expect(ai.messages.value.at(-1)?.text).toBe("I will not touch that.");
  });

  it("reports a missing session or model before calling the host", async () => {
    harness = install([]);
    const noSession = useAiAssistantPanel({
      getTarget: () => null,
      getMode: () => "restricted",
      getModel: () => ({ configId: "cfg", model: "m" }),
      getEnvironment: () => ({ os: "remote" }),
    });
    await noSession.send("hi");
    expect(noSession.error.value).toBe("no-session");
    expect(harness.invokes).toHaveLength(0);

    const noModel = useAiAssistantPanel({
      getTarget: () => ({ sessionId: "s1", target: "ssh", readOnly: false }),
      getMode: () => "restricted",
      getModel: () => null,
      getEnvironment: () => ({ os: "remote" }),
    });
    await noModel.send("hi");
    expect(noModel.error.value).toBe("no-model");
  });

  it("surfaces a generation failure and stays usable", async () => {
    harness = install([]);
    window.dbxPlugin = {
      capabilities: { aiCompletion: true },
      request: async () => {
        throw new Error("provider exploded");
      },
      invoke: async () => null,
    } as never;
    const ai = panel();
    await ai.send("hi");
    expect(ai.error.value).toBe("generation-failed");
    expect(ai.errorDetail.value).toBe("provider exploded");
    expect(ai.busy.value).toBe(false);
  });

  it("stops at the round limit instead of looping forever", async () => {
    harness = install(Array.from({ length: 12 }, () => '{"tool":"run_command","command":"true"}'));
    const ai = panel("full");
    await ai.send("loop");
    await nextTick();
    expect(harness.invokes).toHaveLength(8);
    expect(ai.messages.value.at(-1)?.text).toBe("aiPanel.notes.roundLimit");
  });
});
