// 历史会话 RPC 薄封装（ai/history/*）：列表、读取、保存、删除。
// 数据按 serverKey（SSH 连接 id / 本地 "local"）隔离，后端持久化到 sidecar
// 数据目录；本 composable 只做校验投影与错误码归一。

import { ref } from "vue";
import {
  sanitizeHistoryMeta,
  sanitizeHistorySession,
} from "../lib/history";
import type { AiHistoryError, AiHistoryMeta, AiHistorySession } from "../lib/types";

function bridge() {
  return typeof window !== "undefined" ? window.dbxPlugin : undefined;
}

export function useAiHistory() {
  const sessions = ref<AiHistoryMeta[]>([]);
  const loading = ref(false);
  const error = ref<AiHistoryError | null>(null);

  async function list(serverKey: string): Promise<void> {
    const api = bridge();
    if (!api || !serverKey) {
      sessions.value = [];
      return;
    }
    loading.value = true;
    error.value = null;
    try {
      const result = await api.invoke<{ sessions?: unknown }>("ai/history/list", { serverKey });
      sessions.value = sanitizeHistoryMeta(result?.sessions);
    } catch {
      error.value = "listFailed";
      sessions.value = [];
    } finally {
      loading.value = false;
    }
  }

  async function get(serverKey: string, id: string): Promise<AiHistorySession | null> {
    const api = bridge();
    if (!api || !serverKey) return null;
    error.value = null;
    try {
      const result = await api.invoke<{ session?: unknown }>("ai/history/get", {
        serverKey,
        id,
      });
      return sanitizeHistorySession(result?.session);
    } catch {
      error.value = "loadFailed";
      return null;
    }
  }

  async function save(serverKey: string, session: AiHistorySession): Promise<boolean> {
    const api = bridge();
    if (!api || !serverKey) return false;
    try {
      await api.invoke("ai/history/save", { serverKey, session });
      return true;
    } catch {
      error.value = "saveFailed";
      return false;
    }
  }

  async function remove(serverKey: string, id: string): Promise<boolean> {
    const api = bridge();
    if (!api || !serverKey) return false;
    try {
      await api.invoke("ai/history/delete", { serverKey, id });
      return true;
    } catch {
      error.value = "deleteFailed";
      return false;
    }
  }

  return { sessions, loading, error, list, get, save, remove };
}
