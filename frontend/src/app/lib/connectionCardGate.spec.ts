import { describe, expect, it } from "vitest";
import { shouldShowConnectionCard, type ConnectionCardGate } from "./connectionCardGate";

function gate(overrides: Partial<ConnectionCardGate> = {}): ConnectionCardGate {
  return {
    panelSurface: false,
    terminalState: "disconnected",
    isLocalMode: false,
    localShellRestored: false,
    isSerialMode: false,
    isTelnetMode: false,
    isVncMode: false,
    isRdpMode: false,
    isRdpConnection: false,
    rdpIdle: true,
    reconnectPending: false,
    ...overrides,
  };
}

describe("connection card gate", () => {
  it("keeps the reconnect card on a restored VNC tab (protocol known, session inactive)", () => {
    expect(shouldShowConnectionCard(gate({ isVncMode: false }))).toBe(true);
  });

  it("hides the card while a VNC/RDP session is actually active", () => {
    expect(shouldShowConnectionCard(gate({ isVncMode: true }))).toBe(false);
    expect(shouldShowConnectionCard(gate({ isRdpMode: true }))).toBe(false);
  });

  it("keeps the reconnect card on a restored RDP tab (mode inactive)", () => {
    expect(shouldShowConnectionCard(gate({ isRdpConnection: true, isRdpMode: false }))).toBe(true);
  });

  it("leaves RDP failure/close to the RDP overlay instead of a generic card", () => {
    // startRdpSession/closeRdpSession leave terminalState behind; the RDP
    // state overlay owns connecting/closed.
    expect(shouldShowConnectionCard(gate({
      isRdpConnection: true,
      isRdpMode: false,
      rdpIdle: false,
      terminalState: "connecting",
    }))).toBe(false);
    expect(shouldShowConnectionCard(gate({
      isRdpConnection: true,
      isRdpMode: false,
      rdpIdle: false,
      terminalState: "disconnected",
    }))).toBe(false);
  });

  it("shows the card again after the user closes an RDP session", () => {
    expect(shouldShowConnectionCard(gate({
      isRdpConnection: true,
      isRdpMode: false,
      rdpIdle: true,
      terminalState: "connecting",
    }))).toBe(true);
  });

  it("hides the card for an established SSH session and pending reconnect", () => {
    expect(shouldShowConnectionCard(gate({ terminalState: "connected" }))).toBe(false);
    expect(shouldShowConnectionCard(gate({ reconnectPending: true }))).toBe(false);
  });

  it("shows the card at error/dead states even on a panel surface", () => {
    expect(shouldShowConnectionCard(gate({ panelSurface: true, terminalState: "error" }))).toBe(true);
    expect(shouldShowConnectionCard(gate({ panelSurface: true, terminalState: "connecting" }))).toBe(false);
  });

  it("never shows the SSH card for local/serial/telnet surfaces", () => {
    expect(shouldShowConnectionCard(gate({ isLocalMode: true }))).toBe(false);
    expect(shouldShowConnectionCard(gate({ isSerialMode: true }))).toBe(false);
    expect(shouldShowConnectionCard(gate({ isTelnetMode: true }))).toBe(false);
  });
});
