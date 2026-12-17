// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pluginStore } from "../../../shared/lib/pluginStore";
import { AI_PANEL_STORE_KEY } from "../lib/panelStore";
import { sanitizeAgents, useAiAgentOptions } from "./useAiAgentOptions";

function mockBridge(
  handlers: Record<string, (params: Record<string, unknown>) => unknown>,
  options: {
    request?: (method: string, params: Record<string, unknown>) => unknown;
    capabilities?: Record<string, boolean>;
  } = {},
) {
  (window as { dbxPlugin?: unknown }).dbxPlugin = {
    capabilities: { aiCompletion: true, ...(options.capabilities ?? {}) },
    request: async (method: string, params: Record<string, unknown>) => {
      if (options.request) return options.request(method, params);
      return method === "host.ai.listModels" ? [] : null;
    },
    invoke: async (method: string, params: Record<string, unknown>) => {
      const handler = handlers[method];
      if (!handler) throw new Error(`unexpected ${method}`);
      return handler(params);
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  pluginStore.removeItem(AI_PANEL_STORE_KEY);
});

afterEach(() => {
  delete (window as { dbxPlugin?: unknown }).dbxPlugin;
});

describe("sanitizeAgents", () => {
  it("maps the catalog wire shape (status/installCommand/custom/cliPath)", () => {
    const agents = sanitizeAgents([
      {
        id: "opencode",
        label: "OpenCode",
        command: "/opt/homebrew/bin/opencode acp",
        path: "/opt/homebrew/bin/opencode",
        cliPath: "",
        version: "2.5.1",
        status: "ready",
        adapter: true,
        installCommand: "npm install -g opencode-ai@latest",
        custom: false,
      },
      {
        id: "claude",
        label: "Claude Code",
        command: "/opt/homebrew/bin/claude",
        cliPath: "/opt/homebrew/bin/claude",
        status: "missing-adapter",
        installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
      },
    ]);
    expect(agents).toHaveLength(2);
    expect(agents[0]).toMatchObject({
      id: "opencode",
      status: "ready",
      adapter: true,
      installCommand: "npm install -g opencode-ai@latest",
      custom: false,
    });
    expect(agents[1]).toMatchObject({
      id: "claude",
      label: "Claude Code",
      status: "missing-adapter",
      adapter: false,
      cliPath: "/opt/homebrew/bin/claude",
      installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
      custom: false,
    });
  });

  it("derives a status for legacy entries without one", () => {
    const [ready, missing, adapterMissing] = sanitizeAgents([
      { id: "a", adapter: true },
      { id: "b", reason: "not-installed" },
      { id: "c", reason: "adapter-missing" },
    ]);
    expect(ready.status).toBe("ready");
    expect(missing.status).toBe("missing");
    expect(adapterMissing.status).toBe("missing-adapter");
  });

  it("drops malformed rows and falls back to path for the command", () => {
    const agents = sanitizeAgents([
      null,
      "nope",
      { label: "no id" },
      { id: "custom-1", path: "/usr/local/bin/agent", status: "ready", custom: true },
    ]);
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ command: "/usr/local/bin/agent", custom: true });
  });
});

describe("useAiAgentOptions", () => {
  const readyAgent = {
    id: "opencode",
    label: "OpenCode",
    command: "/opt/homebrew/bin/opencode acp",
    path: "/opt/homebrew/bin/opencode",
    cliPath: "",
    version: "2.5.1",
    status: "ready",
    adapter: true,
    reason: null,
    installCommand: "npm install -g opencode-ai@latest",
    custom: false,
  };
  const missingAgent = {
    id: "claude",
    label: "Claude Code",
    command: "/opt/homebrew/bin/claude",
    path: "/opt/homebrew/bin/claude",
    cliPath: "/opt/homebrew/bin/claude",
    version: "2.1.332",
    status: "missing-adapter",
    adapter: false,
    reason: "adapter-missing",
    installCommand: "npm install -g @agentclientprotocol/claude-agent-acp",
    custom: false,
  };

  it("detects agents and persists a selectable ready local agent", async () => {
    mockBridge({
      "ai/agents/detect": () => ({ agents: [readyAgent, missingAgent] }),
    });
    const options = useAiAgentOptions();
    await options.detectAgents();
    expect(options.agents.value).toHaveLength(2);
    expect(options.readyAgents.value.map((entry) => entry.id)).toEqual(["opencode"]);
    options.setAgentId("opencode");
    expect(options.selectedAgent.value?.label).toBe("OpenCode");
    expect(JSON.parse(pluginStore.getItem(AI_PANEL_STORE_KEY) ?? "{}").agentId).toBe("opencode");
  });

  it("falls back to the built-in agent when the selected local agent stops being ready", async () => {
    pluginStore.setItem(
      AI_PANEL_STORE_KEY,
      JSON.stringify({ agentId: "opencode", mode: "restricted", modelKey: "" }),
    );
    mockBridge({
      "ai/agents/detect": () => ({ agents: [missingAgent] }),
    });
    const options = useAiAgentOptions();
    expect(options.selectedAgentId.value).toBe("opencode");
    await options.detectAgents(true);
    expect(options.selectedAgentId.value).toBe("builtin");
    expect(options.selectedAgent.value).toBeNull();
  });

  it("merges discovered models per provider and keeps configured ones first", async () => {
    const requests: string[] = [];
    mockBridge(
      { "ai/agents/detect": () => ({ agents: [] }) },
      {
        capabilities: { aiModelDiscovery: true },
        request: (method, params) => {
          requests.push(method);
          if (method === "host.ai.listModels") {
            return [{ configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: true }];
          }
          if (method === "host.ai.listProviders") {
            return [
              { configId: "deepseek", name: "DeepSeek" },
              { configId: "openrouter", name: "OpenRouter" },
            ];
          }
          if (method === "host.ai.discoverModels") {
            if (params.configId === "deepseek") {
              return [
                { configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: true },
                { configId: "deepseek", name: "DeepSeek", model: "deepseek-reasoner", isDefault: false },
              ];
            }
            return [
              { configId: "openrouter", name: "OpenRouter", model: "anthropic/claude", isDefault: false },
            ];
          }
          return null;
        },
      },
    );
    const options = useAiAgentOptions();
    await options.ensureModels();
    await vi.waitFor(() => {
      expect(options.models.value.some((row) => row.model === "anthropic/claude")).toBe(true);
    });
    expect(options.models.value.map((row) => `${row.configId}:${row.model}`)).toEqual([
      "deepseek:deepseek-v4-flash",
      "deepseek:deepseek-reasoner",
      "openrouter:anthropic/claude",
    ]);
    expect(requests).toContain("host.ai.discoverModels");
    expect(options.modelKey.value).toBe("deepseek::deepseek-v4-flash");
  });

  it("keeps provider groups and error state when configured models fail to load", async () => {
    mockBridge(
      { "ai/agents/detect": () => ({ agents: [] }) },
      {
        capabilities: { aiModelDiscovery: true },
        request: (method) => {
          if (method === "host.ai.listModels") throw new Error("boom");
          if (method === "host.ai.listProviders") return [{ configId: "deepseek", name: "DeepSeek" }];
          if (method === "host.ai.discoverModels") return [];
          return null;
        },
      },
    );
    const options = useAiAgentOptions();
    await options.ensureModels();
    expect(options.providers.value).toEqual([{ configId: "deepseek", name: "DeepSeek" }]);
    expect(options.modelsError.value).toBe("models-failed");
    // 手动模型 ID 仍可绑定到已知提供商配置。
    options.setManualModel("deepseek", "manual-model");
    expect(options.selectedModel.value).toMatchObject({
      configId: "deepseek",
      model: "manual-model",
      manual: true,
    });
  });

  it("accepts a manually entered model ID for a provider and persists it", async () => {
    mockBridge(
      {
        "ai/agents/detect": () => ({ agents: [] }),
      },
      {
        request: (method) =>
          method === "host.ai.listProviders"
            ? [{ configId: "deepseek", name: "DeepSeek" }]
            : method === "host.ai.listModels"
              ? []
              : null,
      },
    );
    const options = useAiAgentOptions();
    await options.ensureModels();
    options.setManualModel("deepseek", " my-custom-model ");
    expect(options.modelKey.value).toBe("deepseek::my-custom-model");
    expect(options.selectedModel.value).toMatchObject({
      configId: "deepseek",
      model: "my-custom-model",
      manual: true,
    });
    expect(JSON.parse(pluginStore.getItem(AI_PANEL_STORE_KEY) ?? "{}").modelKey).toBe(
      "deepseek::my-custom-model",
    );
  });

  it("restores a persisted manual model ID even when it is not in the host list", async () => {
    pluginStore.setItem(
      AI_PANEL_STORE_KEY,
      JSON.stringify({ agentId: "builtin", mode: "restricted", modelKey: "deepseek::custom-x" }),
    );
    mockBridge(
      { "ai/agents/detect": () => ({ agents: [] }) },
      {
        request: (method) =>
          method === "host.ai.listModels"
            ? [{ configId: "deepseek", name: "DeepSeek", model: "deepseek-v4-flash", isDefault: true }]
            : null,
      },
    );
    const options = useAiAgentOptions();
    await options.ensureModels();
    expect(options.modelKey.value).toBe("deepseek::custom-x");
    expect(options.selectedModel.value).toMatchObject({
      configId: "deepseek",
      model: "custom-x",
      name: "DeepSeek",
      manual: true,
    });
  });

  it("returns to the built-in agent when a model is picked", async () => {
    mockBridge({
      "ai/agents/detect": () => ({ agents: [readyAgent, missingAgent] }),
    });
    const options = useAiAgentOptions();
    await options.detectAgents();
    options.setAgentId("opencode");
    expect(options.selectedAgentId.value).toBe("opencode");
    options.setModel("cfg::model");
    expect(options.selectedAgentId.value).toBe("builtin");
    expect(options.selectedAgent.value).toBeNull();
    expect(options.modelKey.value).toBe("cfg::model");
  });

  it("verifies a connection through ai/agents/verify", async () => {
    mockBridge({
      "ai/agents/verify": () => ({
        ok: true,
        code: "ok",
        detail: "",
        name: "OpenCode",
        version: "2.5.1",
        latencyMs: 42,
      }),
    });
    const options = useAiAgentOptions();
    const result = await options.verifyAgent("opencode");
    expect(result).toMatchObject({ ok: true, name: "OpenCode", latencyMs: 42 });
  });

  it("adds and deletes custom agents through the RPCs and refreshes the list", async () => {
    const custom = { ...readyAgent, id: "custom-1", label: "My Agent", custom: true };
    mockBridge({
      "ai/agents/custom/save": (params) => {
        expect(params).toMatchObject({ name: "My Agent", command: "my-agent", args: "acp" });
        return { agents: [readyAgent, custom] };
      },
      "ai/agents/custom/delete": (params) => {
        expect(params).toEqual({ id: "custom-1" });
        return { agents: [readyAgent] };
      },
    });
    const options = useAiAgentOptions();
    const saved = await options.saveCustomAgent({ name: "My Agent", command: "my-agent", args: "acp" });
    expect(saved.ok).toBe(true);
    expect(options.agents.value.map((entry) => entry.id)).toEqual(["opencode", "custom-1"]);
    const deleted = await options.deleteCustomAgent("custom-1");
    expect(deleted.ok).toBe(true);
    expect(options.agents.value.map((entry) => entry.id)).toEqual(["opencode"]);
  });

  it("loads, persists and restores the selected local agent model", async () => {
    mockBridge({
      "ai/acp/models": () => ({
        current: "p/m1",
        models: [
          { id: "p/m1", name: "Provider / M1" },
          { id: "p/m2", name: "Provider / M2" },
        ],
      }),
    });
    const options = useAiAgentOptions();
    options.setAgentId("opencode");
    await options.ensureAgentModels();
    expect(options.agentModels.value).toEqual([
      { id: "p/m1", name: "Provider / M1" },
      { id: "p/m2", name: "Provider / M2" },
    ]);
    expect(options.selectedAgentModelId.value).toBe("p/m1");
    options.setAgentModel("p/m2");
    expect(options.selectedAgentModelId.value).toBe("p/m2");
    expect(JSON.parse(pluginStore.getItem(AI_PANEL_STORE_KEY) ?? "{}").agentModels).toEqual({
      opencode: "p/m2",
    });

    // A persisted model that the agent no longer offers falls back to current.
    pluginStore.setItem(
      AI_PANEL_STORE_KEY,
      JSON.stringify({
        agentId: "opencode",
        mode: "restricted",
        modelKey: "",
        agentModels: { opencode: "p/gone" },
      }),
    );
    const restored = useAiAgentOptions();
    await restored.ensureAgentModels();
    expect(restored.selectedAgentModelId.value).toBe("p/m1");
  });

  it("surfaces RPC failures from custom agent operations", async () => {
    mockBridge({
      "ai/agents/custom/save": () => {
        throw new Error("ai: name is required");
      },
    });
    const options = useAiAgentOptions();
    const result = await options.saveCustomAgent({ name: "", command: "cmd" });
    expect(result).toEqual({ ok: false, error: "ai: name is required" });
  });
});
