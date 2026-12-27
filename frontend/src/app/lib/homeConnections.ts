import { randomUUID } from "../../shared/lib/uuid";
import { CONNECTION_PROVIDER_ID } from "../../shared/lib/pluginIds";

/** Protocols offered by the no-session home quick-connect form. */
export type HomeProtocol = "ssh" | "rdp" | "vnc" | "telnet";

export interface HomeProtocolDefaults {
  port: number;
  /** Whether the protocol form takes a login user name. */
  username: boolean;
  /** Default user name pre-filled for a fresh form. */
  defaultUsername: string;
}

export const HOME_PROTOCOLS: readonly HomeProtocol[] = ["ssh", "rdp", "vnc", "telnet"] as const;

export const HOME_PROTOCOL_DEFAULTS: Record<HomeProtocol, HomeProtocolDefaults> = {
  ssh: { port: 22, username: true, defaultUsername: "root" },
  rdp: { port: 3389, username: true, defaultUsername: "" },
  vnc: { port: 5900, username: false, defaultUsername: "" },
  telnet: { port: 23, username: true, defaultUsername: "" },
};

/** Read-only host connection summary rendered on the home page. */
export interface HomeConnection {
  id: string;
  name: string;
  providerId: string;
  connectionType?: string;
  readOnly: boolean;
  connected: boolean;
}

/** Accepts both the real host `PluginConnectionSummary[]` and the mock `{ connections }` shape. */
export function normalizeHomeConnections(raw: unknown): HomeConnection[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { connections?: unknown }).connections)
      ? (raw as { connections: unknown[] }).connections
      : [];
  const seen = new Set<string>();
  const rows: HomeConnection[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof record.name === "string" && record.name.trim() ? record.name.trim() : id;
    const providerId = typeof record.providerId === "string" && record.providerId.trim() ? record.providerId : CONNECTION_PROVIDER_ID;
    const connectionType = typeof record.connectionType === "string" && record.connectionType.trim()
      ? record.connectionType.trim()
      : typeof record.dbType === "string" && record.dbType.trim()
        ? record.dbType.trim()
        : undefined;
    rows.push({
      id,
      name,
      providerId,
      connectionType,
      readOnly: record.readOnly === true,
      connected: record.connected === true || record.isConnected === true,
    });
  }
  return rows;
}

export const HOME_RECENT_KEY = "remotex-home-recent";
export const HOME_RECENT_LIMIT = 8;
export const HOME_CONNECTION_PREVIEW_LIMIT = 8;

export function parseHomeRecents(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const value of parsed) {
      if (typeof value !== "string") continue;
      const id = value.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= HOME_RECENT_LIMIT) break;
    }
    return ids;
  } catch {
    return [];
  }
}

export function rememberHomeRecent(ids: readonly string[], id: string): string[] {
  const trimmed = id.trim();
  if (!trimmed) return [...ids];
  return [trimmed, ...ids.filter((value) => value !== trimmed)].slice(0, HOME_RECENT_LIMIT);
}

/** Recents first (newest first), then live connections, then name order. */
export function sortHomeConnections(list: readonly HomeConnection[], recentIds: readonly string[]): HomeConnection[] {
  const rank = new Map(recentIds.map((id, index) => [id, index]));
  return list
    .map((connection, index) => ({ connection, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.connection.id);
      const rightRank = rank.get(right.connection.id);
      if (leftRank !== undefined || rightRank !== undefined) {
        if (leftRank === undefined) return 1;
        if (rightRank === undefined) return -1;
        if (leftRank !== rightRank) return leftRank - rightRank;
      }
      if (left.connection.connected !== right.connection.connected) return left.connection.connected ? -1 : 1;
      const byName = left.connection.name.localeCompare(right.connection.name, undefined, { sensitivity: "base" });
      return byName || left.index - right.index;
    })
    .map((row) => row.connection);
}

export interface QuickConnectInput {
  protocol: HomeProtocol;
  host: string;
  port: number;
  username: string;
  password: string;
  name?: string;
}

export function parseQuickConnectPort(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

export function quickConnectHostValid(host: string): boolean {
  const trimmed = host.trim();
  return trimmed.length > 0 && !/\s/.test(trimmed);
}

export function quickConnectName(input: Pick<QuickConnectInput, "name" | "username" | "host">): string {
  const explicit = input.name?.trim();
  if (explicit) return explicit;
  const host = input.host.trim();
  const username = input.username.trim();
  return username ? `${username}@${host}` : host;
}

export function createQuickConnectionId(): string {
  return `remotex-quick-${randomUUID()}`;
}

/** Sidecar lifecycle `connection/connect` payload for an ad-hoc quick connection. */
export function buildQuickConnectConnectParams(input: QuickConnectInput, connectionId: string): Record<string, unknown> {
  const host = input.host.trim();
  const username = input.username.trim();
  const password = input.password;
  const protocol = input.protocol;
  const name = quickConnectName(input);
  const externalConfig: Record<string, unknown> = { protocol };
  if (protocol === "ssh") {
    // With no password, fall back to Auto (tries key/agent/keyboard-interactive).
    externalConfig.authentication = password ? "password" : "auto";
  }
  const connection: Record<string, unknown> = {
    id: connectionId,
    name,
    host,
    port: input.port,
    username,
    external_config: externalConfig,
  };
  if (password) connection.password = password;
  return {
    connection,
    runtime: { host, port: input.port },
  };
}

/** Workbench context payload opened by the host for a quick connection. */
export function buildQuickConnectPluginPayload(input: QuickConnectInput, connectionId: string): Record<string, unknown> {
  const host = input.host.trim();
  const username = input.username.trim();
  const protocol = input.protocol;
  const name = quickConnectName(input);
  const connection: Record<string, unknown> = {
    id: connectionId,
    name,
    host,
    port: input.port,
    username,
    protocol,
    external_config: { protocol },
    readOnly: false,
  };
  return {
    plugin: {
      mode: "quick-connect",
      connectionId,
      connection,
    },
  };
}

export interface QuickConnectContext {
  connectionId: string;
  connection: Record<string, unknown>;
  title: string;
}

/** Reads the plugin payload emitted by `buildQuickConnectPluginPayload` in a new workbench tab. */
export function readQuickConnectContext(context: Record<string, unknown> | undefined | null): QuickConnectContext | null {
  const plugin = context?.plugin;
  if (!plugin || typeof plugin !== "object" || Array.isArray(plugin)) return null;
  const payload = plugin as Record<string, unknown>;
  if (payload.mode !== "quick-connect") return null;
  const connectionId = typeof payload.connectionId === "string" ? payload.connectionId.trim() : "";
  const connection = payload.connection && typeof payload.connection === "object" && !Array.isArray(payload.connection)
    ? (payload.connection as Record<string, unknown>)
    : null;
  if (!connectionId || !connection) return null;
  const rawTitle = typeof connection.name === "string" ? connection.name.trim() : "";
  return { connectionId, connection, title: rawTitle || connectionId };
}

/** Converts the promoted quick-connect context into the host-context shape the session state reads. */
export function promoteQuickConnectHostContext(context: Record<string, unknown>): Record<string, unknown> | null {
  const quick = readQuickConnectContext(context);
  if (!quick) return null;
  const host = typeof quick.connection.host === "string" ? quick.connection.host : "";
  const port = typeof quick.connection.port === "number" ? quick.connection.port : undefined;
  const runtime = host ? { host, ...(port ? { port } : {}) } : undefined;
  return {
    ...context,
    connectionId: quick.connectionId,
    connection: quick.connection,
    ...(runtime ? { runtime } : {}),
  };
}
