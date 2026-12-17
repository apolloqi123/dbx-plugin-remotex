// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { mount } from "@vue/test-utils";
import { useAiPanelHistory } from "./useAiPanelHistory";
import type { AiHistoryMeta, AiMessage } from "../lib/types";

function fakePanel() {
  const messages = ref<AiMessage[]>([]);
  const busy = ref(false);
  return {
    messages,
    busy,
    snapshot: () => JSON.parse(JSON.stringify(messages.value)) as AiMessage[],
    loadMessages: (next: AiMessage[]) => {
      messages.value = next;
    },
    clear: () => {
      messages.value = [];
    },
    handleSessionChange: vi.fn(() => {
      messages.value = [];
    }),
  };
}

function installHistory(handlers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  window.dbxPlugin = {
    capabilities: { aiCompletion: true },
    request: async () => null,
    invoke: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const handler = handlers[method];
      if (!handler) return null;
      return handler(params);
    },
  } as never;
  return calls;
}

function setup(serverKey: string) {
  const panel = fakePanel();
  const key = ref(serverKey);
  let api!: ReturnType<typeof useAiPanelHistory>;
  const Comp = defineComponent({
    setup() {
      api = useAiPanelHistory({ serverKey: key, panel });
      return () => h("div");
    },
  });
  const wrapper = mount(Comp);
  return { api, panel, key, wrapper };
}

function message(text: string): AiMessage {
  return { id: `m-${Math.random()}`, role: "user", text, at: Date.now() };
}

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
  vi.useRealTimers();
});

describe("useAiPanelHistory", () => {
  it("refuses to switch sessions while a generation is running", async () => {
    const calls = installHistory({
      "ai/history/list": () => ({ sessions: [] }),
      "ai/history/get": () => ({ session: null }),
    });
    const { api, panel, wrapper } = setup("server-a");
    await Promise.resolve();
    const before = calls.length;
    panel.busy.value = true;
    await api.selectSession({ id: "s1" } as AiHistoryMeta);
    await api.toggleHistory();
    expect(calls.slice(before).filter((call) => call.method === "ai/history/get")).toHaveLength(0);
    expect(api.historyOpen.value).toBe(false);
    wrapper.unmount();
  });

  it("saves changes after the debounce and retries after a failure", async () => {
    let failSave = true;
    const calls = installHistory({
      "ai/history/list": () => ({ sessions: [] }),
      "ai/history/save": () => {
        if (failSave) throw new Error("boom");
        return { ok: true };
      },
    });
    const { api, panel, wrapper } = setup("server-a");
    panel.messages.value.push(message("first"));
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(calls.filter((call) => call.method === "ai/history/save")).toHaveLength(1);
    expect(api.history.error.value).toBe("saveFailed");

    failSave = false;
    panel.messages.value.push(message("second"));
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(calls.filter((call) => call.method === "ai/history/save")).toHaveLength(2);
    expect(api.history.error.value).toBeNull();
    wrapper.unmount();
  });

  it("waits for an in-flight save before deleting the active session", async () => {
    const holder: { release: (() => void) | null } = { release: null };
    const events: string[] = [];
    installHistory({
      "ai/history/list": () => ({ sessions: [] }),
      "ai/history/save": () =>
        new Promise((resolve) => {
          events.push("save-start");
          holder.release = () => {
            events.push("save-end");
            resolve({ ok: true });
          };
        }),
      "ai/history/get": () => ({
        session: { id: "s1", title: "t", createdAt: 1, updatedAt: 2, messages: [message("saved")] },
      }),
      "ai/history/delete": () => {
        events.push("delete");
        return { deleted: true };
      },
    });
    const { api, panel, wrapper } = setup("server-a");
    panel.messages.value.push(message("first"));
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(events).toContain("save-start");
    const deleting = api.deleteSession({ id: "s1" } as AiHistoryMeta);
    await Promise.resolve();
    expect(events).not.toContain("delete");
    holder.release?.();
    await deleting;
    expect(events).toEqual(["save-start", "save-end", "delete"]);
    wrapper.unmount();
  });
});
