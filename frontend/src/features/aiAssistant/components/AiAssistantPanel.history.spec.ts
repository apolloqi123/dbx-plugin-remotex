// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import AiAssistantPanel from "./AiAssistantPanel.vue";
import type { AiIncomingPrompt, AiMessage, AiPanelTarget } from "../lib/types";

interface StoredSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: AiMessage[];
}

function installMock() {
  const historyByServer = new Map<string, StoredSession[]>();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let seq = 0;
  window.dbxPlugin = {
    capabilities: { aiCompletion: true },
    request: async (method: string) => {
      if (method === "host.ai.listModels") {
        return [{ configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: true }];
      }
      if (method === "host.ai.generateText") {
        return '```json\n{"tool":"done","summary":"all clear"}\n```';
      }
      return null;
    },
    invoke: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "ai/agents/detect") return { agents: [] };
      if (method === "ai/session/open") return { readOnly: false };
      if (method === "ai/history/save") {
        const key = String(params.serverKey);
        const session = params.session as StoredSession;
        const list = historyByServer.get(key) ?? [];
        const index = list.findIndex((item) => item.id === session.id);
        if (index >= 0) list[index] = session;
        else list.unshift(session);
        historyByServer.set(key, list);
        return { ok: true, session };
      }
      if (method === "ai/history/list") {
        const key = String(params.serverKey);
        return {
          sessions: (historyByServer.get(key) ?? []).map((session) => ({
            id: session.id,
            title: session.title,
            preview: session.messages[0]?.text ?? "",
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
            messageCount: session.messages.length,
          })),
        };
      }
      if (method === "ai/history/get") {
        const key = String(params.serverKey);
        const id = String(params.id);
        const session = (historyByServer.get(key) ?? []).find((item) => item.id === id) ?? null;
        return { session };
      }
      if (method === "ai/history/delete") {
        const key = String(params.serverKey);
        const id = String(params.id);
        const list = historyByServer.get(key) ?? [];
        const remaining = list.filter((item) => item.id !== id);
        historyByServer.set(key, remaining);
        return { deleted: remaining.length !== list.length };
      }
      if (method === "ai/tool/exec") {
        seq += 1;
        return {
          status: "ok",
          exitCode: 0,
          stdout: `ran ${seq}`,
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 1,
        };
      }
      return null;
    },
  } as never;
  return { calls, historyByServer };
}

function target(connectionId: string): AiPanelTarget {
  return { sessionId: `session-${connectionId}`, target: "ssh", readOnly: false, connectionId };
}

function mountPanel(initial: AiPanelTarget, incomingPrompt?: AiIncomingPrompt | null) {
  return mount(AiAssistantPanel, {
    props: {
      t: (key: string, values?: Record<string, string | number>) =>
        values ? `${key}:${JSON.stringify(values)}` : key,
      locale: "en",
      target: initial,
      incomingPrompt,
    },
    attachTo: document.body,
  });
}

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
  document.body.innerHTML = "";
});

describe("AiAssistantPanel history", () => {
  it("saves conversations per server, switches scope, and reloads a selected session", async () => {
    const { calls, historyByServer } = installMock();
    const wrapper = mountPanel(target("server-a"));
    await flushPromises();

    // Send a message via the first suggestion.
    await wrapper.find(".ai-suggestion").trigger("click");
    await flushPromises();
    await nextTick();
    expect(wrapper.findAll(".ai-bubble").length).toBeGreaterThanOrEqual(2);

    // Opening history flushes the debounced save and lists this server's chats.
    const headerButtons = wrapper.findAll(".side-panel-head-actions button");
    await headerButtons[0].trigger("click");
    await flushPromises();
    await nextTick();
    expect(calls.some((call) => call.method === "ai/history/save" && call.params.serverKey === "server-a")).toBe(true);
    expect(historyByServer.get("server-a")).toHaveLength(1);
    expect(wrapper.find(".ai-history-item").exists()).toBe(true);

    // Switching to another server shows that server's (empty) history.
    await wrapper.setProps({ target: target("server-b") });
    await flushPromises();
    await nextTick();
    expect(historyByServer.get("server-b")).toBeUndefined();
    expect(wrapper.find(".ai-history-item").exists()).toBe(false);
    expect(wrapper.text()).toContain("aiHistory.empty");

    // Back to server-a: the saved conversation is listed and can be restored.
    await wrapper.setProps({ target: target("server-a") });
    await flushPromises();
    await nextTick();
    expect(wrapper.findAll(".ai-history-item")).toHaveLength(1);
    await wrapper.find(".ai-history-item").trigger("click");
    await flushPromises();
    await nextTick();
    const bubbles = wrapper.findAll(".ai-bubble");
    expect(bubbles).toHaveLength(2);
    expect(wrapper.text()).toContain("all clear");
    wrapper.unmount();
  });

  it("auto-sends an incoming prompt after setup settles and consumes it once", async () => {
    installMock();
    const wrapper = mountPanel(target("server-a"), {
      id: 7,
      text: "fix failed grep command",
      targetKey: "ssh:session-server-a",
    });
    await flushPromises();
    await nextTick();
    await flushPromises();
    await nextTick();
    expect(wrapper.text()).toContain("fix failed grep command");
    expect(wrapper.emitted("incoming-prompt-consumed")).toEqual([[7]]);
    const bubbleCount = wrapper.findAll(".ai-bubble").length;
    expect(bubbleCount).toBeGreaterThanOrEqual(2);

    // Same id (e.g. panel remount/re-render) must not be sent twice.
    await wrapper.setProps({
      incomingPrompt: { id: 7, text: "fix failed grep command", targetKey: "ssh:session-server-a" },
    });
    await flushPromises();
    await nextTick();
    expect(wrapper.emitted("incoming-prompt-consumed")).toEqual([[7]]);
    expect(wrapper.findAll(".ai-bubble")).toHaveLength(bubbleCount);
    wrapper.unmount();
  });

  it("drops an incoming prompt bound to a different execution target", async () => {
    installMock();
    const wrapper = mountPanel(target("server-a"), {
      id: 8,
      text: "stale prompt from another session",
      targetKey: "ssh:session-server-b",
    });
    await flushPromises();
    await nextTick();
    expect(wrapper.text()).not.toContain("stale prompt from another session");
    expect(wrapper.emitted("incoming-prompt-consumed")).toEqual([[8]]);
    expect(wrapper.findAll(".ai-bubble")).toHaveLength(0);
    wrapper.unmount();
  });

  it("deletes a saved conversation and starts a fresh chat", async () => {
    const { historyByServer } = installMock();
    const wrapper = mountPanel(target("server-a"));
    await flushPromises();
    await wrapper.find(".ai-suggestion").trigger("click");
    await flushPromises();
    await nextTick();
    await wrapper.findAll(".side-panel-head-actions button")[0].trigger("click");
    await flushPromises();
    await nextTick();
    expect(wrapper.findAll(".ai-history-item")).toHaveLength(1);

    await wrapper.find(".ai-history-delete").trigger("click");
    await flushPromises();
    await nextTick();
    expect(historyByServer.get("server-a") ?? []).toHaveLength(0);
    expect(wrapper.find(".ai-history-item").exists()).toBe(false);
    wrapper.unmount();
  });
});
