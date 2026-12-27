<script setup lang="ts">
// 无会话首页（参考 motty new-tab）：欢迎区、快捷操作、快速连接表单与最近/已保存连接列表。
// 纯展示 + 首页本地表单；会话建立仍走宿主 openWorkbench + sidecar lifecycle，
// 不在本组件里直接开 PTY。新建已保存连接由 DBX 宿主连接面板负责（插件无该桥）。
import { computed, onMounted, reactive, ref, watch, type Component } from "vue";
import {
  ArrowRight, ChevronRight, Globe, Loader2, Lock, Monitor, Network, Plus, RefreshCw,
  Server, Settings, Sparkles, Terminal, TriangleAlert,
} from "@lucide/vue";
import { pluginStore } from "../../shared/lib/pluginStore";
import { WORKBENCH_ID } from "../../shared/lib/pluginIds";
import {
  HOME_CONNECTION_PREVIEW_LIMIT,
  HOME_PROTOCOLS,
  HOME_PROTOCOL_DEFAULTS,
  HOME_RECENT_KEY,
  buildQuickConnectConnectParams,
  buildQuickConnectPluginPayload,
  createQuickConnectionId,
  normalizeHomeConnections,
  parseHomeRecents,
  parseQuickConnectPort,
  quickConnectHostValid,
  rememberHomeRecent,
  sortHomeConnections,
  type HomeConnection,
  type HomeProtocol,
  type QuickConnectInput,
} from "../lib/homeConnections";

interface Props {
  locale: string;
  t: (key: string, values?: Record<string, string | number>) => string;
  openConnection: (connection: HomeConnection) => void;
  openLocalTerminal: () => void;
  openSettings: () => void;
}

const props = defineProps<Props>();

const PROTOCOL_ICON: Record<HomeProtocol, Component> = {
  ssh: Terminal,
  rdp: Monitor,
  vnc: Globe,
  telnet: Network,
};

const TYPE_ICON: Record<string, Component> = {
  ssh: Terminal,
  rdp: Monitor,
  vnc: Globe,
  telnet: Network,
  serial: Network,
  local: Terminal,
};

function typeKey(connection: HomeConnection): string {
  return (connection.connectionType || "ssh").trim().toLowerCase() || "ssh";
}

function typeIcon(connection: HomeConnection): Component {
  const key = typeKey(connection);
  return TYPE_ICON[key] ?? Server;
}

function typeTone(connection: HomeConnection): string {
  const key = typeKey(connection);
  if (key === "rdp") return "ui-tone-blue";
  if (key === "vnc") return "ui-tone-violet";
  if (key === "telnet" || key === "serial") return "ui-tone-amber";
  if (key === "local") return "ui-tone-cyan";
  return "ui-tone-emerald";
}

function typeLabel(connection: HomeConnection): string {
  return typeKey(connection).toUpperCase();
}

const form = reactive({
  protocol: "ssh" as HomeProtocol,
  host: "",
  port: String(HOME_PROTOCOL_DEFAULTS.ssh.port),
  username: HOME_PROTOCOL_DEFAULTS.ssh.defaultUsername,
  password: "",
});

const protocolDefaults = computed(() => HOME_PROTOCOL_DEFAULTS[form.protocol]);
const connecting = ref(false);
const formError = ref("");

watch(
  () => form.protocol,
  (next, prev) => {
    const prevDefaults = HOME_PROTOCOL_DEFAULTS[prev];
    const nextDefaults = HOME_PROTOCOL_DEFAULTS[next];
    if (!form.port.trim() || form.port.trim() === String(prevDefaults.port)) form.port = String(nextDefaults.port);
    if (!nextDefaults.username || form.username === prevDefaults.defaultUsername) form.username = nextDefaults.defaultUsername;
    formError.value = "";
  },
);

function loadHomeRecents(): string[] {
  try {
    return parseHomeRecents(pluginStore.getItem(HOME_RECENT_KEY));
  } catch {
    return [];
  }
}

const recentIds = ref<string[]>(loadHomeRecents());
const recentSet = computed(() => new Set(recentIds.value));
const connections = ref<HomeConnection[]>([]);
const loadingConnections = ref(false);
const connectionsError = ref(false);

const orderedConnections = computed(() => sortHomeConnections(connections.value, recentIds.value));
const visibleConnections = computed(() => orderedConnections.value.slice(0, HOME_CONNECTION_PREVIEW_LIMIT));

async function refreshConnections() {
  if (loadingConnections.value) return;
  loadingConnections.value = true;
  connectionsError.value = false;
  try {
    const api = window.dbxPlugin;
    const raw = api?.request ? await api.request("host.listConnections") : [];
    connections.value = normalizeHomeConnections(raw);
  } catch {
    connectionsError.value = true;
  } finally {
    loadingConnections.value = false;
  }
}

onMounted(() => {
  void refreshConnections();
});

function persistRecents() {
  try {
    pluginStore.setItem(HOME_RECENT_KEY, JSON.stringify(recentIds.value));
  } catch {
    // 存储不可用（opaque origin 等）：只保留当次会话的内存顺序。
  }
}

function openSavedConnection(connection: HomeConnection) {
  recentIds.value = rememberHomeRecent(recentIds.value, connection.id);
  persistRecents();
  props.openConnection(connection);
}

function applyProtocol(protocol: HomeProtocol) {
  form.protocol = protocol;
}

function focusHostInput() {
  const el = document.getElementById("home-quick-host");
  if (el instanceof HTMLInputElement) el.focus();
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message) return cause.message;
  if (typeof cause === "string" && cause) return cause;
  return "Unknown error";
}

async function connectQuick() {
  if (connecting.value) return;
  formError.value = "";
  const host = form.host.trim();
  if (!quickConnectHostValid(host)) {
    formError.value = props.t("home.quickConnect.hostRequired");
    return;
  }
  const port = parseQuickConnectPort(form.port);
  if (port === null) {
    formError.value = props.t("home.quickConnect.portInvalid");
    return;
  }
  const api = window.dbxPlugin;
  if (!api?.openWorkbench) {
    formError.value = props.t("home.quickConnect.bridgeUnavailable");
    return;
  }
  const defaults = HOME_PROTOCOL_DEFAULTS[form.protocol];
  const input: QuickConnectInput = {
    protocol: form.protocol,
    host,
    port,
    username: defaults.username ? form.username.trim() : "",
    password: form.password,
  };
  const connectionId = createQuickConnectionId();
  connecting.value = true;
  try {
    await api.invoke("connection/connect", buildQuickConnectConnectParams(input, connectionId), { timeoutMs: 15_000 });
    await api.openWorkbench(WORKBENCH_ID, buildQuickConnectPluginPayload(input, connectionId), { forceNew: true });
    form.password = "";
  } catch (cause) {
    formError.value = props.t("home.quickConnect.failed", { message: errorMessage(cause) });
  } finally {
    connecting.value = false;
  }
}

const newConnectionOpen = ref(false);

function toggleNewConnection() {
  newConnectionOpen.value = !newConnectionOpen.value;
  if (newConnectionOpen.value) focusHostInput();
}
</script>

<template>
  <section class="workbench-home" :data-locale="locale">
    <div class="home-shell">
      <header class="home-hero">
        <span class="home-hero-mark ui-icon-tile" aria-hidden="true"><Terminal /></span>
        <div class="home-hero-copy">
          <h1 class="home-title">{{ t("home.welcomeTitle") }}</h1>
          <p class="home-subtitle">{{ t("home.welcomeSubtitle") }}</p>
        </div>
      </header>

      <div class="home-actions">
        <button type="button" class="home-action" :title="t('home.actions.localTerminalHint')" @click="openLocalTerminal()">
          <span class="ui-icon-tile ui-tone-emerald" aria-hidden="true"><Terminal /></span>
          <span class="home-action-copy">
            <span class="home-action-title">{{ t("home.actions.localTerminal") }}</span>
            <span class="home-action-hint">{{ t("home.actions.localTerminalHint") }}</span>
          </span>
          <ArrowRight class="home-action-chevron" aria-hidden="true" />
        </button>
        <button type="button" class="home-action" :title="t('home.actions.newConnectionHint')" @click="toggleNewConnection">
          <span class="ui-icon-tile ui-tone-blue" aria-hidden="true"><Plus /></span>
          <span class="home-action-copy">
            <span class="home-action-title">{{ t("home.actions.newConnection") }}</span>
            <span class="home-action-hint">{{ t("home.actions.newConnectionHint") }}</span>
          </span>
          <ArrowRight class="home-action-chevron" aria-hidden="true" />
        </button>
        <button type="button" class="home-action" :title="t('home.actions.settingsHint')" @click="openSettings()">
          <span class="ui-icon-tile ui-tone-violet" aria-hidden="true"><Settings /></span>
          <span class="home-action-copy">
            <span class="home-action-title">{{ t("home.actions.settings") }}</span>
            <span class="home-action-hint">{{ t("home.actions.settingsHint") }}</span>
          </span>
          <ArrowRight class="home-action-chevron" aria-hidden="true" />
        </button>
      </div>

      <div v-if="newConnectionOpen" class="home-note" role="status">
        <Sparkles class="ui-tone-blue" aria-hidden="true" />
        <div class="home-note-copy">
          <h2 class="home-note-title">{{ t("home.newConnection.title") }}</h2>
          <p class="home-note-body">{{ t("home.newConnection.body") }}</p>
        </div>
        <button type="button" class="home-note-close" @click="newConnectionOpen = false">{{ t("home.newConnection.close") }}</button>
      </div>

      <section class="home-panel" :aria-label="t('home.quickConnect.title')">
        <div class="home-panel-head">
          <div class="home-panel-heading">
            <h2 class="home-panel-title">{{ t("home.quickConnect.title") }}</h2>
            <p class="home-panel-subtitle">{{ t("home.quickConnect.subtitle") }}</p>
          </div>
        </div>

        <div class="home-proto-row" role="tablist" :aria-label="t('home.quickConnect.protocol')">
          <button
            v-for="protocol in HOME_PROTOCOLS"
            :key="protocol"
            type="button"
            role="tab"
            class="home-proto"
            :class="{ active: form.protocol === protocol }"
            :aria-selected="form.protocol === protocol"
            @click="applyProtocol(protocol)"
          >
            <component :is="PROTOCOL_ICON[protocol]" aria-hidden="true" />
            <span>{{ protocol.toUpperCase() }}</span>
          </button>
        </div>

        <form class="home-quick-form" novalidate @submit.prevent="connectQuick">
          <div class="home-form-row" :class="{ single: !protocolDefaults.username }">
            <label class="home-field">
              <span class="home-field-label">{{ t("home.quickConnect.host") }}</span>
              <input
                id="home-quick-host"
                v-model="form.host"
                class="home-input mono"
                type="text"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                :placeholder="t('home.quickConnect.hostPlaceholder')"
              />
            </label>
            <label class="home-field">
              <span class="home-field-label">{{ t("home.quickConnect.port") }}</span>
              <input
                v-model="form.port"
                class="home-input mono"
                type="text"
                inputmode="numeric"
                autocomplete="off"
                :placeholder="String(protocolDefaults.port)"
              />
            </label>
          </div>

          <div class="home-form-row credentials" :class="{ single: !protocolDefaults.username }">
            <label v-if="protocolDefaults.username" class="home-field">
              <span class="home-field-label">{{ t("home.quickConnect.username") }}</span>
              <input
                v-model="form.username"
                class="home-input"
                type="text"
                autocomplete="username"
                autocapitalize="off"
                spellcheck="false"
                :placeholder="t('home.quickConnect.usernamePlaceholder')"
              />
            </label>
            <label class="home-field">
              <span class="home-field-label">{{ t("home.quickConnect.password") }}</span>
              <input
                v-model="form.password"
                class="home-input"
                type="password"
                autocomplete="off"
                :placeholder="t('home.quickConnect.passwordPlaceholder')"
              />
            </label>
          </div>

          <div v-if="formError" class="home-alert" role="alert">
            <TriangleAlert aria-hidden="true" />
            <span>{{ formError }}</span>
          </div>

          <div class="home-form-footer">
            <span class="home-privacy"><Lock aria-hidden="true" />{{ t("home.quickConnect.privacy") }}</span>
            <button type="submit" class="home-submit" :disabled="connecting">
              <Loader2 v-if="connecting" class="spinning" aria-hidden="true" />
              <component :is="PROTOCOL_ICON[form.protocol]" v-else aria-hidden="true" />
              <span>{{ connecting ? t("home.quickConnect.connecting") : t("home.quickConnect.connect") }}</span>
            </button>
          </div>
        </form>
      </section>

      <section class="home-panel" :aria-label="t('home.recent.title')">
        <div class="home-panel-head">
          <div class="home-panel-heading">
            <h2 class="home-panel-title">{{ t("home.recent.title") }}</h2>
          </div>
          <button
            type="button"
            class="home-refresh"
            :title="t('home.recent.refresh')"
            :aria-label="t('home.recent.refresh')"
            :disabled="loadingConnections"
            @click="refreshConnections"
          >
            <RefreshCw :class="{ spinning: loadingConnections }" aria-hidden="true" />
          </button>
        </div>

        <div class="home-recent-body">
          <div v-if="connectionsError" class="home-recent-state" role="alert">
            <TriangleAlert aria-hidden="true" />
            <span>{{ t("home.recent.loadFailed") }}</span>
            <button type="button" class="home-retry" @click="refreshConnections">{{ t("home.recent.retry") }}</button>
          </div>
          <div v-else-if="loadingConnections && !connections.length" class="home-recent-state" role="status">
            <Loader2 class="spinning" aria-hidden="true" />
            <span>{{ t("home.recent.loading") }}</span>
          </div>
          <div v-else-if="!visibleConnections.length" class="home-recent-state empty">
            <span class="home-empty-title">{{ t("home.recent.empty") }}</span>
            <span class="home-empty-hint">{{ t("home.recent.emptyHint") }}</span>
          </div>
          <div v-else class="home-connection-list">
            <button
              v-for="connection in visibleConnections"
              :key="connection.id"
              type="button"
              class="home-row"
              :title="t('home.recent.open')"
              @click="openSavedConnection(connection)"
            >
              <span class="ui-icon-tile" :class="typeTone(connection)" aria-hidden="true">
                <component :is="typeIcon(connection)" />
              </span>
              <span class="home-row-copy">
                <span class="home-row-name">{{ connection.name }}</span>
                <span class="home-row-meta">
                  <span class="home-row-type">{{ typeLabel(connection) }}</span>
                  <span v-if="connection.connected" class="home-row-badge connected">{{ t("home.recent.connected") }}</span>
                  <span v-if="recentSet.has(connection.id)" class="home-row-badge recent">{{ t("home.recent.recentBadge") }}</span>
                  <span v-if="connection.readOnly" class="home-row-badge readonly"><Lock aria-hidden="true" />{{ t("home.recent.readOnly") }}</span>
                </span>
              </span>
              <ChevronRight class="home-row-chevron" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>
