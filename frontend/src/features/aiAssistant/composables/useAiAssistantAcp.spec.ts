// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { useAiAssistantPanel } from "./useAiAssistantPanel";

interface Harness {
  calls: Array<{ method: string; params: Record<string, unknown> }>;
  promptTexts: string[];
  toolResponse: () => unknown;
  acpError: string | null;
}

function doneSnapshot(text: string) {
  return {
    turnId: "turn-1",
    status: "done",
    text,
    tools: [],
    pending: null,
    error: null,
    stopReason: "end_turn",
    title: null,
  };
}

function install(replyForRound: (round: number, prompt: string) => string): Harness {
  const harness: Harness = { calls: [], promptTexts: [], toolResponse: () => null, acpError: null };
  let turn = 0;
  let currentPrompt = "";
  let currentRound = 0;
  window.dbxPlugin = {
    capabilities: { aiCompletion: true },
    request: async () => null,
    invoke: async (method: string, params: Record<string, unknown>) => {
      harness.calls.push({ method, params });
      if (method === "ai/acp/reset" || method === "ai/acp/cancel") return { ok: true };
      if (method === "ai/acp/prompt") {
        turn += 1;
        currentPrompt = String(params.text ?? "");
        harness.promptTexts.push(currentPrompt);
        currentRound = turn;
        return { turnId: `turn-${turn}` };
      }
      if (method === "ai/acp/poll") {
        if (harness.acpError) {
          return { ...doneSnapshot(""), status: "error", error: harness.acpError };
        }
        return doneSnapshot(replyForRound(currentRound, currentPrompt));
      }
      if (method === "ai/tool/exec") return harness.toolResponse();
      if (method === "ai/tool/resolve") {
        return {
          status: "ok",
          exitCode: 0,
          stdout: "restarted",
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 2,
        };
      }
      return null;
    },
  } as never;
  return harness;
}

function panel(model?: string) {
  return useAiAssistantPanel({
    getTarget: () => ({ sessionId: "s1", target: "ssh", readOnly: false, connectionId: "server-a" }),
    getMode: () => "restricted",
    // No host model on purpose: the local agent engine must not require one.
    getModel: () => null,
    getEnvironment: () => ({ os: "remote" }),
    getAcpEngine: () => ({
      agentId: "opencode",
      label: "OpenCode",
      ...(model ? { model } : {}),
    }),
    getServerKey: () => "server-a",
  });
}

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
});

describe("AI assistant panel with local ACP agent as planner", () => {
  it("uses the local agent for planning and runs proposed commands on the target server", async () => {
    const harness = install((round) =>
      round === 1
        ? '```json\n{"tool":"run_command","command":"df -h"}\n```'
        : '```json\n{"tool":"done","summary":"Disk is 95% full."}\n```',
    );
    harness.toolResponse = () => ({
      status: "ok",
      exitCode: 0,
      stdout: "/dev/vda1 95% /",
      stderr: "",
      truncated: false,
      timedOut: false,
      durationMs: 5,
    });
    const ai = panel();
    await ai.send("check disk");
    await nextTick();

    const prompt = harness.calls.find((call) => call.method === "ai/acp/prompt");
    expect(prompt?.params).toMatchObject({
      key: "server-a",
      agentId: "opencode",
      textOnly: true,
      mode: "restricted",
    });
    expect(String(prompt?.params.text)).toContain("--- conversation ---");
    const exec = harness.calls.find((call) => call.method === "ai/tool/exec");
    expect(exec?.params).toMatchObject({
      sessionId: "s1",
      target: "ssh",
      command: "df -h",
    });
    expect(harness.promptTexts[1]).toContain("TOOL run_command: df -h");
    const toolMessage = ai.messages.value.find((message) => message.tool);
    expect(toolMessage?.tool?.status).toBe("ok");
    expect(toolMessage?.tool?.result?.stdout).toBe("/dev/vda1 95% /");
    expect(ai.messages.value.at(-1)?.text).toBe("Disk is 95% full.");
    expect(ai.busy.value).toBe(false);
  });

  it("routes restricted commands through the existing host approval card", async () => {
    const harness = install((round) =>
      round === 1
        ? '```json\n{"tool":"run_command","command":"systemctl restart api"}\n```'
        : '```json\n{"tool":"done","summary":"api restarted."}\n```',
    );
    harness.toolResponse = () => ({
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
    await ai.send("restart api");
    await nextTick();
    expect(ai.awaitingApproval.value?.tool?.challengeId).toBe("ch-1");
    expect(ai.busy.value).toBe(false);

    await ai.approve();
    await nextTick();
    expect(
      harness.calls.some(
        (call) => call.method === "ai/tool/resolve" && call.params.decision === "approve",
      ),
    ).toBe(true);
    const toolMessage = ai.messages.value.find((message) => message.tool);
    expect(toolMessage?.tool?.status).toBe("ok");
    expect(toolMessage?.tool?.command).toBe("systemctl restart api");
    expect(ai.messages.value.at(-1)?.text).toBe("api restarted.");
  });

  it("passes the selected local agent model on each prompt", async () => {
    const harness = install(() => "plain answer");
    const ai = panel("deepseek/deepseek-v4-pro");
    await ai.send("hello");
    await nextTick();
    const prompt = harness.calls.find((call) => call.method === "ai/acp/prompt");
    expect(prompt?.params.model).toBe("deepseek/deepseek-v4-pro");
    expect(ai.messages.value.at(-1)?.text).toBe("plain answer");
  });

  it("retries a user or assistant message by regenerating from that point", async () => {
    let n = 0;
    const harness = install(() => `answer ${++n}`);
    const ai = panel();
    await ai.send("first question");
    await nextTick();
    expect(ai.messages.value.map((message) => message.text)).toEqual([
      "first question",
      "answer 1",
    ]);

    const assistantId = ai.messages.value.at(-1)!.id;
    await ai.retry(assistantId);
    await nextTick();
    expect(ai.messages.value.map((message) => message.text)).toEqual([
      "first question",
      "answer 2",
    ]);

    const userId = ai.messages.value[0].id;
    await ai.retry(userId);
    await nextTick();
    expect(ai.messages.value.map((message) => message.text)).toEqual([
      "first question",
      "answer 3",
    ]);
    expect(harness.promptTexts).toHaveLength(3);
    expect(harness.promptTexts[2]).not.toContain("answer 2");
  });

  it("surfaces local-agent errors without leaving the panel busy", async () => {
    const harness = install(() => "");
    harness.acpError = "agent exploded";
    const ai = panel();
    await ai.send("boom");
    await nextTick();
    expect(ai.error.value).toBe("generation-failed");
    expect(ai.errorDetail.value).toBe("agent exploded");
    expect(ai.busy.value).toBe(false);
  });
});
