// 面板历史会话编排：按 serverKey 自动保存当前对话（防抖 400ms）、服务器切换
// 时先落盘旧服务器再切换历史列表、查看/加载/删除旧会话与新建会话。
// 从 AiAssistantPanel.vue 拆出，保持组件文件在源文件行数预算内。

import { nextTick, onBeforeUnmount, ref, watch, type Ref } from "vue";
import { randomUUID } from "../../../shared/lib/uuid";
import { clampMessagesForHistory, deriveHistoryTitle } from "../lib/history";
import type { AiHistoryMeta, AiHistorySession, AiMessage } from "../lib/types";
import { useAiHistory } from "./useAiHistory";

export interface AiPanelHandle {
  messages: Ref<AiMessage[]>;
  busy: Ref<boolean>;
  snapshot(): AiMessage[];
  loadMessages(next: AiMessage[]): void;
  clear(): void;
  handleSessionChange(): void;
}

export function useAiPanelHistory(options: {
  serverKey: Ref<string>;
  panel: AiPanelHandle;
  /** 取得当前对外展示的翻译函数（错误文案由 history 视图渲染）。 */
}) {
  const { serverKey, panel } = options;
  const history = useAiHistory();
  const historyOpen = ref(false);
  const activeSessionId = ref<string | null>(null);
  let sessionCreatedAt = 0;
  let saveTimer: number | null = null;
  let dirty = false;
  let skipSave = false;
  let pendingSave: Promise<void> | null = null;

  function clearSaveTimer() {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  async function persistCurrent(key: string) {
    if (!key) return;
    const messages = panel.snapshot();
    if (!messages.length) return;
    let id = activeSessionId.value;
    if (!id) {
      id = randomUUID();
      activeSessionId.value = id;
      sessionCreatedAt = messages[0]?.at || Date.now();
    }
    const session: AiHistorySession = {
      id,
      title: deriveHistoryTitle(messages),
      createdAt: sessionCreatedAt || messages[0]?.at || Date.now(),
      updatedAt: Date.now(),
      messages: clampMessagesForHistory(messages),
    };
    let failed = false;
    const run = (async () => {
      const ok = await history.save(key, session);
      if (!ok) {
        failed = true;
        return;
      }
      if (serverKey.value === key) {
        if (history.error.value === "saveFailed") history.error.value = null;
        await history.list(key);
      }
    })();
    pendingSave = run;
    try {
      await run;
    } finally {
      if (pendingSave === run) pendingSave = null;
      if (failed) {
        // 保存失败不静默丢数据：恢复 dirty，下一次变更/打开发历史时重试。
        dirty = true;
        history.error.value = "saveFailed";
      }
    }
  }

  async function waitPendingSave() {
    if (!pendingSave) return;
    await pendingSave.catch(() => undefined);
  }

  function scheduleSave() {
    if (!serverKey.value) return;
    if (historyOpen.value) {
      dirty = true;
      return;
    }
    dirty = true;
    clearSaveTimer();
    const key = serverKey.value;
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      if (!dirty) return;
      dirty = false;
      void persistCurrent(key);
    }, 400);
  }

  async function flushSave(key: string) {
    clearSaveTimer();
    await waitPendingSave();
    if (!key || !dirty) return;
    dirty = false;
    await persistCurrent(key);
  }

  async function toggleHistory() {
    if (panel.busy.value) return;
    if (!historyOpen.value) {
      if (serverKey.value && dirty) await flushSave(serverKey.value);
      history.error.value = null;
      historyOpen.value = true;
      if (serverKey.value) await history.list(serverKey.value);
      return;
    }
    historyOpen.value = false;
    if (serverKey.value && dirty) await flushSave(serverKey.value);
  }

  async function selectSession(meta: AiHistoryMeta) {
    const key = serverKey.value;
    if (!key || panel.busy.value) return;
    if (dirty) await flushSave(key);
    await waitPendingSave();
    const session = await history.get(key, meta.id);
    if (!session || serverKey.value !== key || panel.busy.value) return;
    clearSaveTimer();
    dirty = false;
    activeSessionId.value = session.id;
    sessionCreatedAt = session.createdAt;
    skipSave = true;
    panel.loadMessages(session.messages);
    void nextTick(() => {
      skipSave = false;
    });
    historyOpen.value = false;
  }

  async function deleteSession(meta: AiHistoryMeta) {
    const key = serverKey.value;
    if (!key || panel.busy.value) return;
    await waitPendingSave();
    const ok = await history.remove(key, meta.id);
    if (!ok) return;
    if (activeSessionId.value === meta.id) {
      clearSaveTimer();
      dirty = false;
      activeSessionId.value = null;
      sessionCreatedAt = 0;
      if (!panel.busy.value) panel.clear();
    }
    if (serverKey.value === key) await history.list(key);
  }

  async function newChat() {
    if (panel.busy.value) return;
    const key = serverKey.value;
    if (key && dirty) await flushSave(key);
    await waitPendingSave();
    clearSaveTimer();
    dirty = false;
    activeSessionId.value = null;
    sessionCreatedAt = 0;
    panel.clear();
    historyOpen.value = false;
    history.error.value = null;
  }

  watch(
    () => panel.messages.value,
    () => {
      if (skipSave || historyOpen.value) return;
      scheduleSave();
    },
    { deep: true },
  );

  watch(
    serverKey,
    async (next, previous) => {
      if (previous === undefined) {
        // 首次挂载：直接载入当前服务器的历史列表（不触碰消息状态）。
        if (next) await history.list(next);
        return;
      }
      clearSaveTimer();
      if (previous) await flushSave(previous);
      await waitPendingSave();
      activeSessionId.value = null;
      sessionCreatedAt = 0;
      dirty = false;
      // 同一服务器重连（sessionId 变化但 serverKey 不变）保留当前对话；
      // 换服务器才清空当前对话并切换到该服务器的历史列表。
      panel.handleSessionChange();
      history.error.value = null;
      if (next) await history.list(next);
      else history.sessions.value = [];
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    clearSaveTimer();
    if (dirty && serverKey.value) {
      dirty = false;
      void persistCurrent(serverKey.value);
    }
  });

  return { history, historyOpen, activeSessionId, toggleHistory, selectSession, deleteSession, newChat };
}
