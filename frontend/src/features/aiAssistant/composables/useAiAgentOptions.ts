// Agent / 模型 / 权限档三类设置：能力探测、拉取、选择与持久化。
//
// 模型来自宿主 `host.ai.listModels`（凭据由 DBX 持有）；本机 Agent 目录由
// sidecar `ai/agents/*` 在本机探测（含安装命令与 ACP 握手状态），支持手动添加
// 自定义 CLI 与实时“验证连接”。选中的本机 OpenCode 作为纯文本规划模型运行，
// 命令仍由 `ai/tool/exec` 在当前工作台会话中按权限门执行。

import { computed, ref } from "vue";
import {
  aiCompletionAvailable,
  aiModelDiscoveryAvailable,
  discoverAiModels,
  listAiModels,
  listAiProviders,
  type AiModelRow,
  type AiProviderRow,
} from "../../agent/lib/aiBridge";
import { loadAiPanelPrefs, modelKeyOf, parseModelKey, saveAiPanelPrefs } from "../lib/panelStore";
import {
  AI_BUILTIN_AGENT_ID,
  canPlanWithLocalAgent,
  type AiAgentEntry,
  type AiAgentModel,
  type AiAgentModelsResult,
  type AiTargetKind,
  type AiAgentStatus,
  type AiAgentVerifyResult,
  type AiCustomAgentInput,
  type AiModelChoice,
  type AiPermissionMode,
} from "../lib/types";

export type AiSetupError = "no-capability" | "models-failed" | "agents-failed";

export interface AiAgentTargetContext {
  target: AiTargetKind;
  sessionId: string;
}

export function useAiAgentOptions(
  options: { getTargetContext?: () => AiAgentTargetContext | null } = {},
) {
  const prefs = loadAiPanelPrefs();

  const permissionMode = ref<AiPermissionMode>(prefs.mode);
  const modelKey = ref(prefs.modelKey);
  const selectedAgentId = ref(prefs.agentId || AI_BUILTIN_AGENT_ID);

  const models = ref<AiModelChoice[]>([]);
  const providers = ref<AiProviderRow[]>([]);
  const modelsLoading = ref(false);
  const modelsError = ref<AiSetupError | null>(null);
  let modelsLoaded = false;
  let discoveryEpoch = 0;

  const agents = ref<AiAgentEntry[]>([]);
  const agentsLoading = ref(false);
  const agentsError = ref<AiSetupError | null>(null);

  // 本机 ACP Agent 的模型列表与选择（按 agentId 记忆）。
  const agentModelsByAgent = ref<Record<string, string>>({ ...prefs.agentModels });
  const agentModels = ref<AiAgentModel[]>([]);
  const agentModelsLoading = ref(false);
  const agentModelsError = ref<AiSetupError | null>(null);
  let agentModelsLoadedFor = "";
  let agentModelsEpoch = 0;

  function api() {
    return typeof window !== "undefined" ? window.dbxPlugin : undefined;
  }

  function persist() {
    saveAiPanelPrefs({
      agentId: selectedAgentId.value,
      mode: permissionMode.value,
      modelKey: modelKey.value,
      agentModels: agentModelsByAgent.value,
    });
  }

  function setPermissionMode(mode: AiPermissionMode) {
    permissionMode.value = mode;
    persist();
  }

  function setModel(key: string) {
    modelKey.value = key;
    // 模型属于内置 Agent（DBX 提供商）：选模型即回到内置 Agent，避免出现
    // 「本机 Agent 选中但不是对话引擎」的矛盾状态。
    if (selectedAgentId.value !== AI_BUILTIN_AGENT_ID) {
      selectedAgentId.value = AI_BUILTIN_AGENT_ID;
    }
    persist();
  }

  function setAgentId(id: string) {
    const next = id || AI_BUILTIN_AGENT_ID;
    if (next !== selectedAgentId.value) {
      agentModels.value = [];
      agentModelsError.value = null;
      agentModelsLoadedFor = "";
      agentModelsEpoch += 1;
    }
    selectedAgentId.value = next;
    persist();
  }

  /** 记录探测结果；若已选中的本机 Agent 不再就绪（卸载/删除），回退内置。 */
  function applyAgents(raw: unknown) {
    agents.value = sanitizeAgents(raw);
    if (
      selectedAgentId.value !== AI_BUILTIN_AGENT_ID &&
      !agents.value.some(
        (entry) => entry.id === selectedAgentId.value && canPlanWithLocalAgent(entry),
      )
    ) {
      selectedAgentId.value = AI_BUILTIN_AGENT_ID;
      persist();
    }
  }

  function providerNameFor(configId: string): string {
    return (
      providers.value.find((provider) => provider.configId === configId)?.name ||
      models.value.find((row) => row.configId === configId)?.name ||
      configId
    );
  }

  function applyInitialModel() {
    // 已有选择（含手动输入的模型 ID）保持不变；只在首次无选择时挑默认模型。
    if (modelKey.value.trim()) return;
    const fallback = models.value.find((row) => row.isDefault) ?? models.value[0];
    modelKey.value = fallback ? modelKeyOf(fallback.configId, fallback.model) : "";
    persist();
  }

  function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => reject(new Error("timeout")), ms);
      promise.then(
        (value) => {
          globalThis.clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          globalThis.clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /** 增量发现：各 provider `host.ai.discoverModels`（8s 超时），与已配置模型
   *  合并去重（失败静默保留已配置列表；过期代次的结果直接丢弃）。 */
  async function discoverExtraModels(
    bridge: NonNullable<ReturnType<typeof api>>,
    epoch: number,
  ) {
    const targets = providers.value.slice();
    if (!targets.length) return;
    try {
      const results = await Promise.allSettled(
        targets.map(async (provider) => ({
          provider,
          rows: await withTimeout(discoverAiModels(bridge, provider.configId), 8000),
        })),
      );
      if (epoch !== discoveryEpoch) return;
      const merged = new Map(models.value.map((row) => [modelKeyOf(row.configId, row.model), row]));
      for (const result of results) {
        if (result.status !== "fulfilled") continue;
        const { provider, rows } = result.value;
        for (const row of rows) {
          const key = modelKeyOf(row.configId, row.model);
          if (merged.has(key)) continue;
          merged.set(key, {
            configId: row.configId,
            model: row.model,
            name: row.name || provider.name,
            isDefault: row.isDefault,
            discovered: true,
          });
        }
      }
      for (const row of models.value) {
        if (row.manual) merged.set(modelKeyOf(row.configId, row.model), row);
      }
      models.value = [...merged.values()];
      if (models.value.length && modelsError.value === "models-failed") modelsError.value = null;
    } catch {
      // 模型发现是增量能力：失败时保留已配置模型列表。
    }
  }

  /** 模型能力位 + 列表；开关面板时常驻一次，失败保留错误码给 UI 渲染。 */
  async function ensureModels(force = false): Promise<void> {
    const bridge = api();
    if (!bridge || !aiCompletionAvailable(bridge)) {
      modelsError.value = "no-capability";
      return;
    }
    if (modelsLoaded && !force) return;
    discoveryEpoch += 1;
    const epoch = discoveryEpoch;
    modelsLoading.value = true;
    modelsError.value = null;
    try {
      let configured: AiModelChoice[] = [];
      try {
        const rows: AiModelRow[] = await listAiModels(bridge);
        configured = rows.map((row) => ({
          configId: row.configId,
          model: row.model,
          name: row.name,
          isDefault: row.isDefault,
        }));
      } catch {
        modelsError.value = "models-failed";
      }
      const providerMap = new Map<string, string>();
      for (const row of configured) providerMap.set(row.configId, row.name || row.configId);
      if (aiModelDiscoveryAvailable(bridge)) {
        try {
          const listed = await listAiProviders(bridge);
          for (const provider of listed) {
            providerMap.set(provider.configId, provider.name || provider.configId);
          }
        } catch {
          // 提供商列表失败：保留已配置模型推导出的分组。
        }
      }
      providers.value = [...providerMap.entries()].map(([configId, name]) => ({
        configId,
        name,
      }));
      const previousManual = models.value.filter((row) => row.manual);
      for (const manual of previousManual) {
        if (
          !configured.some(
            (row) =>
              modelKeyOf(row.configId, row.model) === modelKeyOf(manual.configId, manual.model),
          )
        ) {
          configured.push(manual);
        }
      }
      // 持久化的手动模型 ID（不在配置/发现列表里）也补进列表，菜单里可见且可点。
      const parsedSelection = parseModelKey(modelKey.value);
      if (
        parsedSelection &&
        !configured.some((row) => modelKeyOf(row.configId, row.model) === modelKey.value)
      ) {
        configured.push({
          configId: parsedSelection.configId,
          model: parsedSelection.model,
          name:
            providerMap.get(parsedSelection.configId) ||
            configured.find((row) => row.configId === parsedSelection.configId)?.name ||
            parsedSelection.configId,
          isDefault: false,
          manual: true,
        });
      }
      models.value = configured;
      modelsLoaded = true;
      modelsLoading.value = false;
      if (!modelsError.value || models.value.length) applyInitialModel();
      if (aiModelDiscoveryAvailable(bridge)) void discoverExtraModels(bridge, epoch);
    } catch {
      modelsError.value = "models-failed";
    } finally {
      modelsLoading.value = false;
    }
  }

  /** 手动输入模型 ID（DBX 模型选择器同款能力）：绑定到指定提供商配置。 */
  function setManualModel(configId: string, model: string) {
    const provider = configId.trim();
    const modelId = model.trim();
    if (!provider || !modelId || modelId.length > 256) return;
    const key = modelKeyOf(provider, modelId);
    if (!models.value.some((row) => modelKeyOf(row.configId, row.model) === key)) {
      models.value = [
        ...models.value,
        {
          configId: provider,
          model: modelId,
          name: providerNameFor(provider),
          isDefault: false,
          manual: true,
        },
      ];
    }
    setModel(key);
  }

  /** 本机 CLI agent 探测；`force` 对应“重新检测本机 Agent”。 */
  async function detectAgents(force = false): Promise<void> {
    const bridge = api();
    if (!bridge) {
      agentsError.value = "agents-failed";
      return;
    }
    agentsLoading.value = true;
    agentsError.value = null;
    try {
      const result = await bridge.invoke<{ agents?: unknown }>("ai/agents/detect", {
        refresh: force,
      });
      applyAgents(result?.agents);
    } catch {
      agentsError.value = "agents-failed";
    } finally {
      agentsLoading.value = false;
    }
  }

  /** 对单个 Agent 重新执行 ACP 握手验证（“验证连接”）。 */
  async function verifyAgent(id: string): Promise<AiAgentVerifyResult> {
    const bridge = api();
    if (!bridge) {
      return {
        ok: false,
        code: "error",
        detail: "bridge unavailable",
        name: "",
        version: "",
        latencyMs: 0,
      };
    }
    try {
      return await bridge.invoke<AiAgentVerifyResult>("ai/agents/verify", {
        id,
      });
    } catch (cause) {
      return {
        ok: false,
        code: "error",
        detail: errorText(cause),
        name: "",
        version: "",
        latencyMs: 0,
      };
    }
  }

  /** 新增自定义本机 Agent（重启探测、刷新列表）。 */
  async function saveCustomAgent(
    input: AiCustomAgentInput,
  ): Promise<{ ok: boolean; error?: string }> {
    const bridge = api();
    if (!bridge) return { ok: false, error: "bridge unavailable" };
    try {
      const result = await bridge.invoke<{ agents?: unknown }>("ai/agents/custom/save", {
        ...input,
      });
      applyAgents(result?.agents);
      return { ok: true };
    } catch (cause) {
      return { ok: false, error: errorText(cause) };
    }
  }

  /** 删除自定义本机 Agent。 */
  async function deleteCustomAgent(id: string): Promise<{ ok: boolean; error?: string }> {
    const bridge = api();
    if (!bridge) return { ok: false, error: "bridge unavailable" };
    try {
      const result = await bridge.invoke<{ agents?: unknown }>("ai/agents/custom/delete", {
        id,
      });
      applyAgents(result?.agents);
      return { ok: true };
    } catch (cause) {
      return { ok: false, error: errorText(cause) };
    }
  }

  /** 读取当前本机 Agent 提供的模型列表（优先使用已记忆的模型）。 */
  async function ensureAgentModels(force = false): Promise<void> {
    const agentId = selectedAgentId.value;
    const bridge = api();
    if (!bridge || agentId === AI_BUILTIN_AGENT_ID) return;
    if (!force && agentModelsLoadedFor === agentId) return;
    agentModelsEpoch += 1;
    const epoch = agentModelsEpoch;
    agentModelsLoading.value = true;
    agentModelsError.value = null;
    try {
      const result = await bridge.invoke<AiAgentModelsResult>("ai/acp/models", { agentId });
      if (epoch !== agentModelsEpoch || selectedAgentId.value !== agentId) return;
      const rows: AiAgentModel[] = [];
      const seen = new Set<string>();
      for (const row of Array.isArray(result?.models) ? result.models : []) {
        const id = typeof row?.id === "string" ? row.id.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const name = typeof row?.name === "string" && row.name.trim() ? row.name.trim() : id;
        rows.push({ id, name });
      }
      const current =
        typeof result?.current === "string" && result.current.trim() ? result.current.trim() : "";
      if (current && !seen.has(current)) rows.unshift({ id: current, name: current });
      agentModels.value = rows;
      agentModelsLoadedFor = agentId;
      const saved = agentModelsByAgent.value[agentId] ?? "";
      const valid = rows.some((row) => row.id === saved)
        ? saved
        : rows.find((row) => row.id === current)?.id ?? rows[0]?.id ?? "";
      if (valid && valid !== saved) {
        agentModelsByAgent.value = { ...agentModelsByAgent.value, [agentId]: valid };
        persist();
      }
    } catch {
      if (epoch === agentModelsEpoch && selectedAgentId.value === agentId) {
        agentModelsError.value = "agents-failed";
      }
    } finally {
      if (epoch === agentModelsEpoch) agentModelsLoading.value = false;
    }
  }

  function setAgentModel(modelId: string) {
    const agentId = selectedAgentId.value;
    if (agentId === AI_BUILTIN_AGENT_ID) return;
    const next = { ...agentModelsByAgent.value };
    if (modelId.trim()) next[agentId] = modelId.trim();
    else delete next[agentId];
    agentModelsByAgent.value = next;
    persist();
  }

  const selectedAgentModelId = computed(() => {
    const agentId = selectedAgentId.value;
    const saved = agentModelsByAgent.value[agentId] ?? "";
    if (!saved) return "";
    if (agentModels.value.length && !agentModels.value.some((row) => row.id === saved)) {
      return "";
    }
    return saved;
  });

  /** 已就绪的本机 Agent（含自定义）。 */
  const readyAgents = computed(() =>
    agents.value.filter((entry) => canPlanWithLocalAgent(entry)),
  );

  /** 已选中的本机规划 Agent（未选中/未就绪/不支持规划时为 null → 内置 Agent）。 */
  const selectedAgent = computed<AiAgentEntry | null>(() => {
    if (selectedAgentId.value === AI_BUILTIN_AGENT_ID) return null;
    return readyAgents.value.find((entry) => entry.id === selectedAgentId.value) ?? null;
  });

  const selectedModel = computed<AiModelChoice | null>(() => {
    const key = modelKey.value;
    const found = models.value.find((row) => modelKeyOf(row.configId, row.model) === key);
    if (found) return found;
    // 手动模型 ID（持久化在 prefs.modelKey 中）不在模型列表里也要能解析。
    const parsed = parseModelKey(key);
    if (!parsed) return null;
    const providerName =
      models.value.find((row) => row.configId === parsed.configId)?.name || parsed.configId;
    return { ...parsed, name: providerName, isDefault: false, manual: true };
  });

  const aiAvailable = computed(() => aiCompletionAvailable(api()));

  return {
    permissionMode,
    setPermissionMode,
    modelKey,
    setModel,
    setManualModel,
    models,
    providers,
    modelsLoading,
    modelsError,
    ensureModels,
    selectedModel,
    agents,
    agentsLoading,
    agentsError,
    detectAgents,
    readyAgents,
    selectedAgentId,
    setAgentId,
    selectedAgent,
    agentModels,
    agentModelsLoading,
    agentModelsError,
    selectedAgentModelId,
    ensureAgentModels,
    setAgentModel,
    verifyAgent,
    saveCustomAgent,
    deleteCustomAgent,
    aiAvailable,
  };
}

const AGENT_STATUSES: readonly AiAgentStatus[] = ["ready", "missing-adapter", "missing"];

/** 对 RPC 结果做形状净化：非对象/缺字段的条目整体丢弃（防御旧 sidecar）。 */
export function sanitizeAgents(raw: unknown): AiAgentEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AiAgentEntry[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id) continue;
    const status = AGENT_STATUSES.includes(record.status as AiAgentStatus)
      ? (record.status as AiAgentStatus)
      : record.adapter === true
        ? "ready"
        : record.reason === "not-installed"
          ? "missing"
          : "missing-adapter";
    const label = typeof record.label === "string" && record.label ? record.label : record.id;
    const path = typeof record.path === "string" ? record.path : "";
    const cliPath = typeof record.cliPath === "string" ? record.cliPath : "";
    const command =
      typeof record.command === "string" && record.command
        ? record.command
        : cliPath || path || label;
    out.push({
      id: record.id,
      label,
      command,
      path,
      cliPath,
      version: typeof record.version === "string" ? record.version : "",
      status,
      adapter: status === "ready",
      reason: typeof record.reason === "string" ? record.reason : null,
      installCommand: typeof record.installCommand === "string" ? record.installCommand : "",
      custom: record.custom === true,
    });
  }
  return out;
}

function errorText(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(cause);
}
