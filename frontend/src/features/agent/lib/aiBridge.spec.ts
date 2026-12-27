// AI 桥薄封装单测（Warp AI 对齐批）：能力探测与 host.ai.openConversation 调用。
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOST_AI_STALL_TIMEOUT_MS, aiBridgeAvailable, aiCompletionAvailable, aiRecommendationsAvailable, clearAiRecommendations, generateAiText, listAiModels, openAiConversation, pickDefaultAiModel, setAiRecommendations, type DbxPluginApiLike } from "./aiBridge";

const asApi = (request: (method: string, params?: unknown) => Promise<unknown>, capabilities: Record<string, unknown> = {}): DbxPluginApiLike => ({ capabilities, request: request as DbxPluginApiLike["request"] });

describe("aiBridgeAvailable", () => {
  it("capabilities.ai === true 才可用（旧宿主缺省即不支持）", () => {
    expect(aiBridgeAvailable(asApi(async () => null, { ai: true }))).toBe(true);
    expect(aiBridgeAvailable(asApi(async () => null))).toBe(false);
    expect(aiBridgeAvailable(undefined)).toBe(false);
    expect(aiBridgeAvailable(null)).toBe(false);
  });
});

describe("openAiConversation", () => {
  it("能力在位时经 request 调 host.ai.openConversation 并返回 true", async () => {
    const calls: Array<{ method: string; params?: unknown }> = [];
    const api = asApi(async (method, params) => {
      calls.push({ method, params });
      return null;
    }, { ai: true });
    const request = { title: "t", prompt: "p", context: {} };
    await expect(openAiConversation(api, request)).resolves.toBe(true);
    expect(calls).toEqual([{ method: "host.ai.openConversation", params: request }]);
  });

  it("能力缺失直接 false，不发请求", async () => {
    await expect(openAiConversation(asApi(async () => null), {})).resolves.toBe(false);
    await expect(openAiConversation(undefined, {})).resolves.toBe(false);
  });

  it("宿主异常按原样上抛（调用方降级为可见提示）", async () => {
    const api = asApi(async () => {
      throw new Error("bridge gone");
    }, { ai: true });
    await expect(openAiConversation(api, {})).rejects.toThrow("bridge gone");
  });
});

describe("直连生成 / 推荐位封装（宿主 #10629）", () => {
  const cap = { ai: true, aiCompletion: true, aiRecommendations: true };

  it("能力位探测：aiCompletion / aiRecommendations 缺省即不支持（web 运行时）", () => {
    expect(aiCompletionAvailable(asApi(async () => null, cap))).toBe(true);
    expect(aiCompletionAvailable(asApi(async () => null, { ai: true }))).toBe(false);
    expect(aiRecommendationsAvailable(asApi(async () => null, cap))).toBe(true);
    expect(aiRecommendationsAvailable(undefined)).toBe(false);
  });

  it("listAiModels 白名单过滤 + pickDefaultAiModel 默认优先、空表 null", async () => {
    const api = asApi(async () => [
      { configId: "c2", name: "n2", model: "m2", isDefault: false, endpoint: "http://leak" },
      { configId: "c1", name: "n1", model: "m1", isDefault: true },
      "junk",
      null,
    ], cap);
    const models = await listAiModels(api);
    expect(models).toEqual([{ configId: "c2", name: "n2", model: "m2", isDefault: false }, { configId: "c1", name: "n1", model: "m1", isDefault: true }]);
    expect(pickDefaultAiModel(models)?.model).toBe("m1");
    expect(pickDefaultAiModel([{ configId: "c", name: "n", model: "m", isDefault: false }])?.model).toBe("m");
    expect(pickDefaultAiModel([])).toBeNull();
  });

  it("generateText / setRecommendations / clearRecommendations 走 request 且参数原样", async () => {
    const calls: Array<{ method: string; params?: unknown }> = [];
    const api = asApi(async (method, params) => {
      calls.push({ method, params });
      return method === "host.ai.generateText" ? "df -h\nWhy: disk full" : null;
    }, cap);
    await expect(generateAiText(api, { configId: "c", model: "m", prompt: "p" })).resolves.toBe("df -h\nWhy: disk full");
    const update = { context: { a: 1 }, items: [{ id: "x", label: "l", prompt: "p", order: 0 }] };
    await setAiRecommendations(api, update);
    await clearAiRecommendations(api);
    expect(calls.map((c) => c.method)).toEqual(["host.ai.generateText", "host.ai.setRecommendations", "host.ai.clearRecommendations"]);
    expect(calls[1]!.params).toEqual(update);
  });
});


describe("host AI inactivity timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("uses a long 15-minute inactivity window by default", () => {
    expect(HOST_AI_STALL_TIMEOUT_MS).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it("fails a silent non-streaming host request with a clear timeout error", async () => {
    vi.useFakeTimers();
    const api = asApi(() => new Promise(() => undefined), { aiCompletion: true });
    const pending = generateAiText(api, { configId: "c", model: "m", prompt: "p" }, { stallTimeoutMs: 1200 });
    const rejection = pending.catch((error) => error as Error) as Promise<Error>;
    await vi.advanceTimersByTimeAsync(1199);
    let settled = false;
    void rejection.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await rejection;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("timed out");
    expect(error.message).toContain("no response");
    expect(error.message).toContain("1s");
  });

  it("resets the streaming inactivity timer on every generation chunk", async () => {
    vi.useFakeTimers();
    let listener: ((event: any) => void) | undefined;
    const unsubscribe = vi.fn();
    const cancelGeneration = vi.fn(async () => true);
    let resolveStream: ((value: string) => void) | undefined;
    const generateTextStream = vi.fn((_options: { requestId: string }) => new Promise<string>((resolve) => { resolveStream = resolve; }));
    const api: DbxPluginApiLike = {
      capabilities: { ai: true, aiCompletion: true, aiCompletionStream: true },
      request: vi.fn(async () => "fallback") as DbxPluginApiLike["request"],
      ai: { generateTextStream, cancelGeneration },
      onEvent: (next) => { listener = next; return unsubscribe; },
    };
    const pending = generateAiText(api, { configId: "c", model: "m", prompt: "p" }, { stallTimeoutMs: 1000 });
    await Promise.resolve();
    await Promise.resolve();
    expect(generateTextStream).toHaveBeenCalledTimes(1);
    const requestId = generateTextStream.mock.calls[0]![0].requestId as string;
    expect(requestId.length).toBeGreaterThan(3);
    expect(api.request).not.toHaveBeenCalled();

    // Chunks for other requests do not count as progress.
    listener?.({ method: "host.ai.generationChunk", params: { requestId: "other", delta: "x" } });
    await vi.advanceTimersByTimeAsync(900);
    listener?.({ method: "host.ai.generationChunk", params: { requestId, delta: "Hel" } });
    await vi.advanceTimersByTimeAsync(900);
    // Still alive because the matching chunk reset the window.
    expect(cancelGeneration).not.toHaveBeenCalled();
    listener?.({ method: "host.ai.generationChunk", params: { requestId, delta: "lo" } });
    if (resolveStream) resolveStream("Hello");
    await expect(pending).resolves.toBe("Hello");
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(cancelGeneration).not.toHaveBeenCalled();
  });

  it("cancels the host generation and reports timeout when streaming stalls", async () => {
    vi.useFakeTimers();
    let listener: ((event: any) => void) | undefined;
    const unsubscribe = vi.fn();
    const cancelGeneration = vi.fn(async () => true);
    const generateTextStream = vi.fn((_options: { requestId: string }) => new Promise<string>(() => undefined));
    const api: DbxPluginApiLike = {
      capabilities: { aiCompletionStream: true },
      request: vi.fn(async () => "") as DbxPluginApiLike["request"],
      ai: { generateTextStream, cancelGeneration },
      onEvent: (next) => { listener = next; return unsubscribe; },
    };
    const pending = generateAiText(api, { configId: "c", model: "m", prompt: "p" }, { stallTimeoutMs: 5000 });
    const rejection = pending.catch((error) => error as Error) as Promise<Error>;
    await Promise.resolve();
    await Promise.resolve();
    const requestId = generateTextStream.mock.calls[0]![0].requestId as string;
    listener?.({ method: "host.ai.generationChunk", params: { requestId, delta: "partial" } });
    await vi.advanceTimersByTimeAsync(4999);
    await vi.advanceTimersByTimeAsync(1);
    const error = await rejection;
    expect(error.message).toContain("timed out");
    expect(error.message).toContain("no progress");
    expect(error.message).toContain("5s");
    expect(cancelGeneration).toHaveBeenCalledWith(requestId);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
