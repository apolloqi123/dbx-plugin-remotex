import { afterEach, describe, expect, it } from "vitest";
import { pluginStore } from "../../../shared/lib/pluginStore";
import {
  CONNECTION_PROTOCOLS_KEY,
  cacheConnectionProtocol,
  readCachedConnectionProtocol,
} from "./connectionProtocolCache";

afterEach(() => {
  pluginStore.removeItem(CONNECTION_PROTOCOLS_KEY);
});

describe("connection protocol cache", () => {
  it("returns an empty string for an unknown connection", () => {
    expect(readCachedConnectionProtocol("conn-1")).toBe("");
  });

  it("remembers each connection's protocol independently", () => {
    cacheConnectionProtocol("conn-1", "vnc");
    cacheConnectionProtocol("conn-2", "ssh");
    expect(readCachedConnectionProtocol("conn-1")).toBe("vnc");
    expect(readCachedConnectionProtocol("conn-2")).toBe("ssh");
  });

  it("ignores empty ids/protocols and corrupt storage", () => {
    cacheConnectionProtocol("", "vnc");
    cacheConnectionProtocol("conn-1", "");
    expect(readCachedConnectionProtocol("")).toBe("");
    expect(readCachedConnectionProtocol("conn-1")).toBe("");

    pluginStore.setItem(CONNECTION_PROTOCOLS_KEY, "{not json");
    expect(readCachedConnectionProtocol("conn-1")).toBe("");
  });
});
