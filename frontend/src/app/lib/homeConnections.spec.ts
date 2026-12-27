import { describe, expect, it } from "vitest";
import {
  HOME_PROTOCOL_DEFAULTS,
  buildQuickConnectConnectParams,
  buildQuickConnectPluginPayload,
  normalizeHomeConnections,
  parseHomeRecents,
  parseQuickConnectPort,
  promoteQuickConnectHostContext,
  quickConnectHostValid,
  quickConnectName,
  readQuickConnectContext,
  rememberHomeRecent,
  sortHomeConnections,
  type HomeConnection,
} from "./homeConnections";
import { CONNECTION_PROVIDER_ID } from "../../shared/lib/pluginIds";

describe("home connection helpers", () => {
  it("normalizes both real-host arrays and mock {connections} payloads", () => {
    const fromHost = normalizeHomeConnections([
      { id: "a", name: "Alpha", providerId: "p", connectionType: "ssh", connected: true, readOnly: true },
      { id: "a", name: "Duplicate" },
      { id: "", name: "Missing id" },
      null,
    ]);
    expect(fromHost).toEqual([
      { id: "a", name: "Alpha", providerId: "p", connectionType: "ssh", connected: true, readOnly: true },
    ]);

    const fromMock = normalizeHomeConnections({
      connections: [
        { id: "b", name: "  ", dbType: "rdp", isConnected: true },
        { id: "c", name: "Gamma" },
      ],
    });
    expect(fromMock).toEqual([
      { id: "b", name: "b", providerId: CONNECTION_PROVIDER_ID, connectionType: "rdp", connected: true, readOnly: false },
      { id: "c", name: "Gamma", providerId: CONNECTION_PROVIDER_ID, connectionType: undefined, connected: false, readOnly: false },
    ]);
    expect(normalizeHomeConnections(null)).toEqual([]);
    expect(normalizeHomeConnections("nope")).toEqual([]);
  });

  it("parses, dedupes and caps recent connection ids", () => {
    expect(parseHomeRecents(null)).toEqual([]);
    expect(parseHomeRecents("not json")).toEqual([]);
    expect(parseHomeRecents(JSON.stringify(["a", "a", 12, " b ", ""]))).toEqual(["a", "b"]);
    expect(rememberHomeRecent(["a", "b"], "b")).toEqual(["b", "a"]);
    expect(rememberHomeRecent(["a", "b"], "c")).toEqual(["c", "a", "b"]);
    expect(rememberHomeRecent(["a"], "  ")).toEqual(["a"]);
    const many = Array.from({ length: 12 }, (_, index) => `id-${index}`);
    expect(rememberHomeRecent(many, "new")).toHaveLength(8);
  });

  it("sorts recents first, then connected connections, then name", () => {
    const list: HomeConnection[] = [
      { id: "z", name: "Zulu", providerId: CONNECTION_PROVIDER_ID, readOnly: false, connected: false },
      { id: "a", name: "Alpha", providerId: CONNECTION_PROVIDER_ID, readOnly: false, connected: true },
      { id: "m", name: "Mike", providerId: CONNECTION_PROVIDER_ID, readOnly: false, connected: false },
    ];
    expect(sortHomeConnections(list, []).map((row) => row.id)).toEqual(["a", "m", "z"]);
    expect(sortHomeConnections(list, ["z"]).map((row) => row.id)).toEqual(["z", "a", "m"]);
    expect(sortHomeConnections(list, ["m", "z"]).map((row) => row.id)).toEqual(["m", "z", "a"]);
  });

  it("validates quick-connect input and builds the lifecycle payload", () => {
    expect(parseQuickConnectPort("22")).toBe(22);
    expect(parseQuickConnectPort(" 65535 ")).toBe(65535);
    expect(parseQuickConnectPort("0")).toBeNull();
    expect(parseQuickConnectPort("65536")).toBeNull();
    expect(parseQuickConnectPort("22a")).toBeNull();
    expect(quickConnectHostValid("example.com")).toBe(true);
    expect(quickConnectHostValid("  ")).toBe(false);
    expect(quickConnectHostValid("bad host")).toBe(false);
    expect(quickConnectName({ host: "host", username: "root" })).toBe("root@host");
    expect(quickConnectName({ host: "host", username: "", name: " Named " })).toBe("Named");

    const sshPassword = buildQuickConnectConnectParams(
      { protocol: "ssh", host: " host ", port: 2222, username: " root ", password: "secret" },
      "quick-1",
    );
    expect(sshPassword).toEqual({
      connection: {
        id: "quick-1",
        name: "root@host",
        host: "host",
        port: 2222,
        username: "root",
        external_config: { protocol: "ssh", authentication: "password" },
        password: "secret",
      },
      runtime: { host: "host", port: 2222 },
    });

    const sshAuto = buildQuickConnectConnectParams(
      { protocol: "ssh", host: "host", port: 22, username: "root", password: "" },
      "quick-2",
    );
    const sshAutoConnection = sshAuto.connection as Record<string, unknown>;
    expect((sshAutoConnection.external_config as Record<string, unknown>).authentication).toBe("auto");
    expect(sshAutoConnection.password).toBeUndefined();

    const rdp = buildQuickConnectConnectParams(
      { protocol: "rdp", host: "rdp.local", port: 3389, username: "admin", password: "pw" },
      "quick-3",
    );
    expect((rdp.connection as Record<string, unknown>).external_config).toEqual({ protocol: "rdp" });
    expect(HOME_PROTOCOL_DEFAULTS.vnc.port).toBe(5900);
  });

  it("builds and promotes the workbench context for a quick connection", () => {
    const input = { protocol: "rdp" as const, host: "rdp.local", port: 3389, username: "admin", password: "pw" };
    const payload = buildQuickConnectPluginPayload(input, "quick-9");
    const plugin = payload.plugin as Record<string, unknown>;
    expect(plugin.mode).toBe("quick-connect");
    expect(plugin.connection).toMatchObject({
      id: "quick-9",
      name: "admin@rdp.local",
      host: "rdp.local",
      port: 3389,
      username: "admin",
      protocol: "rdp",
      external_config: { protocol: "rdp" },
      readOnly: false,
    });
    expect(readQuickConnectContext(payload)).toEqual({
      connectionId: "quick-9",
      connection: plugin.connection,
      title: "admin@rdp.local",
    });

    const promoted = promoteQuickConnectHostContext({
      ...payload,
      workbenchId: "wb-1",
      restored: false,
      surface: "tab",
    });
    expect(promoted).toMatchObject({
      connectionId: "quick-9",
      connection: plugin.connection,
      runtime: { host: "rdp.local", port: 3389 },
      workbenchId: "wb-1",
    });
    expect(promoteQuickConnectHostContext({ plugin: { mode: "local-terminal" }, workbenchId: "x" })).toBeNull();
    expect(promoteQuickConnectHostContext({ plugin: { mode: "quick-connect" }, workbenchId: "x" })).toBeNull();
  });
});
