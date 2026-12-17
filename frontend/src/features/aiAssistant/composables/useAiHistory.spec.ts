// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { useAiHistory } from "./useAiHistory";

interface Call {
  method: string;
  params: Record<string, unknown>;
}

function install(handlers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const calls: Call[] = [];
  window.dbxPlugin = {
    capabilities: { aiCompletion: true },
    request: async () => null,
    invoke: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const handler = handlers[method];
      if (!handler) throw new Error(`unexpected ${method}`);
      return handler(params);
    },
  } as never;
  return calls;
}

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
});

describe("useAiHistory", () => {
  it("lists sanitized sessions for a server key", async () => {
    const calls = install({
      "ai/history/list": () => ({
        sessions: [
          { id: "s1", title: "Disk", preview: "df -h", createdAt: 1, updatedAt: 2, messageCount: 2 },
          { id: "" },
        ],
      }),
    });
    const history = useAiHistory();
    await history.list("server-a");
    expect(calls[0]).toEqual({ method: "ai/history/list", params: { serverKey: "server-a" } });
    expect(history.sessions.value).toEqual([
      { id: "s1", title: "Disk", preview: "df -h", createdAt: 1, updatedAt: 2, messageCount: 2 },
    ]);
    expect(history.error.value).toBeNull();
  });

  it("loads a session with sanitized messages and expires stale approvals", async () => {
    install({
      "ai/history/get": () => ({
        session: {
          id: "s1",
          title: "Restart",
          createdAt: 1,
          updatedAt: 2,
          messages: [
            { id: "m1", role: "user", text: "restart", at: 1 },
            {
              id: "m2",
              role: "assistant",
              text: "",
              at: 2,
              tool: { command: "systemctl restart api", status: "awaiting-approval" },
            },
          ],
        },
      }),
    });
    const history = useAiHistory();
    const session = await history.get("server-a", "s1");
    expect(session?.title).toBe("Restart");
    expect(session?.messages).toHaveLength(2);
    expect(session?.messages[1].tool?.status).toBe("denied");
    expect(session?.messages[1].tool?.denial?.code).toBe("expired");
  });

  it("saves and deletes through the RPCs", async () => {
    const calls = install({
      "ai/history/save": () => ({ ok: true }),
      "ai/history/delete": () => ({ deleted: true }),
    });
    const history = useAiHistory();
    const saved = await history.save("local", {
      id: "s1",
      title: "Disk",
      createdAt: 1,
      updatedAt: 2,
      messages: [{ id: "m1", role: "user", text: "hi", at: 1 }],
    });
    expect(saved).toBe(true);
    expect(calls[0].method).toBe("ai/history/save");
    expect(calls[0].params.serverKey).toBe("local");
    expect(await history.remove("local", "s1")).toBe(true);
    expect(calls[1]).toEqual({ method: "ai/history/delete", params: { serverKey: "local", id: "s1" } });
  });

  it("maps failures to error codes instead of throwing", async () => {
    install({
      "ai/history/list": () => {
        throw new Error("boom");
      },
      "ai/history/get": () => {
        throw new Error("boom");
      },
      "ai/history/save": () => {
        throw new Error("boom");
      },
      "ai/history/delete": () => {
        throw new Error("boom");
      },
    });
    const history = useAiHistory();
    await history.list("local");
    expect(history.error.value).toBe("listFailed");
    expect(history.sessions.value).toEqual([]);
    expect(await history.get("local", "s1")).toBeNull();
    expect(history.error.value).toBe("loadFailed");
    expect(await history.save("local", { id: "s1", title: "", createdAt: 0, updatedAt: 0, messages: [] })).toBe(false);
    expect(history.error.value).toBe("saveFailed");
    expect(await history.remove("local", "s1")).toBe(false);
    expect(history.error.value).toBe("deleteFailed");
  });
});
