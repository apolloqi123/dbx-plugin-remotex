// 宿主 AI 通道薄封装（Warp AI 对齐批，IMPL_PLAN_WARP_AI_TERMINAL §2）：
// 能力探测（桥 capabilities.ai，旧宿主缺省 = 不支持）+ host.ai.openConversation
// 调用。插件不持有任何 AI 配置——provider/密钥/模型全在宿主 Settings → AI；
// 调用失败按结构化错误上抛，由调用方降级为可见提示（不静默吞）。

export interface DbxPluginApiLike {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  readonly capabilities?: { ai?: boolean; aiCompletion?: boolean; aiCompletionStream?: boolean } & Record<string, unknown>;
  /** Desktop host AI streaming namespace (present when the host bridge exposes it). */
  readonly ai?: {
    generateTextStream?: (options: { configId: string; model: string; prompt: string; requestId: string }) => Promise<string>;
    cancelGeneration?: (requestId: string) => Promise<boolean>;
  };
  // Host event union varies across bridges; the generator only narrows chunk events.
  onEvent?: (listener: (event: any) => void) => () => void;
}

/** 宿主 AI 面板可用：capabilities.ai 为 true（桥广播位 = openAiConversation 在位）。 */
export function aiBridgeAvailable(api: DbxPluginApiLike | undefined | null): boolean {
  return api?.capabilities?.ai === true;
}

/** 发起宿主 AI 会话。返回 true = 宿主已接收（面板打开）；false/异常由调用方处理。 */
export async function openAiConversation(api: DbxPluginApiLike | undefined | null, request: unknown): Promise<boolean> {
  if (!api || !aiBridgeAvailable(api)) return false;
  await api.request("host.ai.openConversation", request);
  return true;
}

// —— 直连文本生成（宿主 t8y2/dbx#10629，桌面 Tauri 运行时独有）：web 面板
// capabilities.aiCompletion 缺省，消费方回退面板会话路径。凭据全程宿主管理，
// 每次发送宿主原生确认（插件名 + 模型）。

/** 直连生成能力位（host.ai.listModels/generateText 可调）。 */
export function aiCompletionAvailable(api: DbxPluginApiLike | undefined | null): boolean {
  return api?.capabilities?.aiCompletion === true;
}

/** 模型发现能力位（host.ai.listProviders / host.ai.discoverModels 可调）。 */
export function aiModelDiscoveryAvailable(api: DbxPluginApiLike | undefined | null): boolean {
  return api?.capabilities?.aiModelDiscovery === true;
}

/** 推荐位能力位（host.ai.setRecommendations/clearRecommendations 可调）。 */
export function aiRecommendationsAvailable(api: DbxPluginApiLike | undefined | null): boolean {
  return api?.capabilities?.aiRecommendations === true;
}

export interface AiModelRow {
  configId: string;
  name: string;
  model: string;
  isDefault: boolean;
}

/** 一个 API 提供商配置（`host.ai.listProviders`，含尚未配置模型/手动输入的）。 */
export interface AiProviderRow {
  configId: string;
  name: string;
}

function projectModelRows(rows: unknown): AiModelRow[] {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
    .filter((row) => typeof row.configId === "string" && typeof row.model === "string")
    .map((row) => ({
      configId: row.configId as string,
      name: typeof row.name === "string" ? row.name : "",
      model: row.model as string,
      isDefault: row.isDefault === true,
    }));
}

/** 已配置的 API 模型列表：宿主桥已白名单过滤，这里再投影一次（纵深防御，
 *  防适配器泄漏 config 对象的 endpoint/headers 等字段）。 */
export async function listAiModels(api: DbxPluginApiLike): Promise<AiModelRow[]> {
  return projectModelRows(await api.request<unknown>("host.ai.listModels"));
}

/** API 提供商配置列表（模型发现入口；要求 capabilities.aiModelDiscovery）。 */
export async function listAiProviders(api: DbxPluginApiLike): Promise<AiProviderRow[]> {
  const rows = await api.request<unknown>("host.ai.listProviders");
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row): row is Record<string, unknown> => !!row && typeof row === "object")
    .filter((row) => typeof row.configId === "string" && row.configId.trim().length > 0)
    .map((row) => ({
      configId: row.configId as string,
      name: typeof row.name === "string" && row.name ? row.name : (row.configId as string),
    }));
}

/** 按提供商配置发现可用模型（凭据由宿主持有；失败原样上抛由调用方降级）。 */
export async function discoverAiModels(api: DbxPluginApiLike, configId: string): Promise<AiModelRow[]> {
  return projectModelRows(await api.request<unknown>("host.ai.discoverModels", { configId }));
}

/** 挑默认模型：isDefault 优先，否则首个；空表 null（调用方回退面板）。 */
export function pickDefaultAiModel(models: readonly AiModelRow[]): AiModelRow | null {
  return models.find((row) => row.isDefault) ?? models[0] ?? null;
}

/**
 * Host AI channel inactivity timeout (front/back ACP sessions use the same
 * 15-minute stall window). Continuous streaming chunks reset the timer; only
 * a long silent gap (or a non-streaming request with no answer at all) fails.
 */
export const HOST_AI_STALL_TIMEOUT_MS = 15 * 60_000;

function aiStallError(stallMs: number, streaming: boolean): Error {
  const seconds = Math.max(1, Math.round(stallMs / 1000));
  return new Error(
    streaming
      ? `AI request timed out: no progress from the model for ${seconds}s`
      : `AI request timed out: no response from the model for ${seconds}s`,
  );
}

function requestIdForStream(): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (cryptoApi?.randomUUID) return `ai-${cryptoApi.randomUUID()}`;
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * 直连文本生成：prompt ≤100k、返回纯文本 ≤16k（宿主裁剪）。
 *
 * 旧宿主走 host.ai.generateText（无进度信号，整次响应受 inactivity 计时保护）；
 * 支持流式（capabilities.aiCompletionStream）的宿主改走 generateTextStream，
 * 每收到 host.ai.generationChunk 进度事件就重置 inactivity 计时——模型持续输出
 * 就不会被总时长误杀，长时间无任何进展才以明确的超时错误失败并取消生成。
 */
export async function generateAiText(
  api: DbxPluginApiLike,
  input: { configId: string; model: string; prompt: string },
  options: { stallTimeoutMs?: number } = {},
): Promise<string> {
  const stallMs = Math.max(1, options.stallTimeoutMs ?? HOST_AI_STALL_TIMEOUT_MS);
  const streamFn = api.ai?.generateTextStream;
  const streaming = api.capabilities?.aiCompletionStream === true
    && typeof streamFn === "function"
    && typeof api.onEvent === "function";

  if (streaming) {
    const requestId = requestIdForStream();
    return await new Promise<string>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: (() => void) | undefined;
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        try {
          unsubscribe?.();
        } catch {
          // ignore unsubscribe failures from legacy bridges
        }
        unsubscribe = undefined;
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const finish = (text: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(text);
      };
      const touch = () => {
        if (settled) return;
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          // Cancel the host-side generation so it does not keep the model busy.
          void Promise.resolve(api.ai?.cancelGeneration?.(requestId)).catch(() => false);
          fail(aiStallError(stallMs, true));
        }, stallMs);
      };
      unsubscribe = api.onEvent!((event) => {
        if (event?.method !== "host.ai.generationChunk") return;
        const params = event.params;
        if (!params || params.requestId !== requestId) return;
        touch();
      });
      touch();
      Promise.resolve()
        .then(() => streamFn!({ ...input, requestId }))
        .then(finish, (cause) => fail(cause instanceof Error ? cause : new Error(String(cause))));
    });
  }

  return await new Promise<string>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(aiStallError(stallMs, false));
    }, stallMs);
    Promise.resolve()
      .then(() => api.request<string>("host.ai.generateText", input))
      .then(
        (text) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(text);
        },
        (cause) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(cause);
        },
      );
  });
}

/** 推送 AI 面板推荐卡（≤5 张，随工作台存续不持久化）。best-effort 由调用方容错。 */
export async function setAiRecommendations(api: DbxPluginApiLike, update: { context: Record<string, unknown>; items: Array<{ id: string; label: string; prompt: string; order?: number }> }): Promise<void> {
  await api.request("host.ai.setRecommendations", update);
}

/** 清空本工作台的插件推荐卡。 */
export async function clearAiRecommendations(api: DbxPluginApiLike): Promise<void> {
  await api.request("host.ai.clearRecommendations");
}
