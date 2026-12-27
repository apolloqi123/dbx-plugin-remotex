// @vitest-environment happy-dom
import { ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { isLockKeyEvent, useTerminalKeys } from "./useTerminalKeys";

function makeKeyboardEvent(overrides: Partial<KeyboardEvent> & { key?: string; code?: string; keyCode?: number }) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    type: "keydown",
    key: "a",
    code: "KeyA",
    keyCode: 65,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    preventDefault,
    stopPropagation,
    ...overrides,
  } as unknown as KeyboardEvent;
  return { event, preventDefault, stopPropagation };
}

function createKeys() {
  const hideGhostSuggestion = vi.fn();
  const terminal = ref<Terminal | undefined>(undefined);
  const base = {
    terminalMenuOpen: ref(false),
    hideGhostSuggestion,
    ghostMatch: ref(null),
    ghostKeycapMenuOpen: ref(false),
    suggestionOpen: ref(false),
    completionOpen: ref(false),
    commandRunning: ref(false),
    terminalTransferBusy: ref(false),
    acceptGhostSuggestionWord: vi.fn(),
    acceptGhostSuggestion: vi.fn(),
    dismissPromptHints: vi.fn(),
    ghostTabAccept: ref(false),
    openTerminalSearch: vi.fn(),
    closeTerminalSearch: vi.fn(),
    handleCompletionKey: vi.fn(() => false),
    handleSuggestionKey: vi.fn(() => false),
    historyPanelOpen: ref(false),
    handleHistoryPanelKey: vi.fn(() => false),
    openHistoryPanel: vi.fn(),
    closeHistoryPanel: vi.fn(),
    historyPanelGateOpen: () => false,
    historyPanelEnabled: ref(false),
    searchOpen: ref(false),
    quickSelectOpen: ref(false),
    handleQuickSelectKey: vi.fn(() => false),
    openQuickSelect: vi.fn(),
    closeQuickSelect: vi.fn(),
    closeGhostKeycapMenu: vi.fn(),
    toggleTerminalDiag: vi.fn(),
    terminalHotkeys: ref({}),
    openCompletionsManually: vi.fn(),
    hasAiFixBar: () => false,
    aiFixFromBar: vi.fn(),
    aiBridgeOk: () => false,
    isAiAssistEnabled: () => false,
    aiAssistFromTerminal: vi.fn(),
    showNotice: vi.fn(),
    t: (key: string) => key,
    terminal: () => terminal.value,
    copyTerminalSelection: vi.fn(),
    selectAllTerminal: vi.fn(),
    clearTerminal: vi.fn(),
    adjustTerminalZoom: vi.fn(),
    resetTerminalZoom: vi.fn(),
    isPromptHintsVisible: () => false,
  };
  const keys = useTerminalKeys(base as never);
  return { keys, hideGhostSuggestion };
}

describe("terminal key handler lock keys (Caps Lock mid-composition)", () => {
  it("recognizes Caps Lock, Num Lock and Scroll Lock events", () => {
    expect(isLockKeyEvent({ key: "CapsLock", keyCode: 20 })).toBe(true);
    expect(isLockKeyEvent({ key: "NumLock", keyCode: 144 })).toBe(true);
    expect(isLockKeyEvent({ key: "ScrollLock", keyCode: 145 })).toBe(true);
    expect(isLockKeyEvent({ key: "Unidentified", keyCode: 0, code: "CapsLock" })).toBe(true);
    // WKWebView reports Caps Lock with the macOS virtual key code 57.
    expect(isLockKeyEvent({ key: "Unidentified", keyCode: 57 })).toBe(true);
    expect(isLockKeyEvent({ key: "Process", keyCode: 57 })).toBe(true);
    // DOM keyCode 57 is also the printable digit 9: only the digit key itself
    // must stay a normal key.
    expect(isLockKeyEvent({ key: "9", keyCode: 57 })).toBe(false);
    expect(isLockKeyEvent({ key: "Process", keyCode: 229 })).toBe(false);
    expect(isLockKeyEvent({ key: "a", keyCode: 65, code: "KeyA" })).toBe(false);
  });

  it("skips xterm for Caps Lock during composition without preventing the OS toggle", () => {
    const { keys, hideGhostSuggestion } = createKeys();
    const { event, preventDefault, stopPropagation } = makeKeyboardEvent({
      key: "CapsLock",
      code: "CapsLock",
      keyCode: 20,
      isComposing: true,
    });

    // Returning false tells xterm not to run its keydown path — otherwise its
    // CompositionHelper finalizes the active pinyin pre-edit synchronously and
    // sends the unfinished text to the PTY.
    expect(keys.handleTerminalKey(event)).toBe(false);
    // Caps Lock must still toggle the OS state and the IME must receive it.
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    // Ghost suggestion is hidden because we're mid-composition.
    expect(hideGhostSuggestion).toHaveBeenCalled();
  });

  it("skips xterm even when macOS reports Caps Lock without a CapsLock key name", () => {
    const { keys } = createKeys();
    const { event } = makeKeyboardEvent({
      key: "Unidentified",
      code: "CapsLock",
      keyCode: 0,
      isComposing: false,
    });
    expect(keys.handleTerminalKey(event)).toBe(false);
  });

  it("skips xterm for the real WKWebView Caps Lock shape (keyCode 57, empty code)", () => {
    const { keys } = createKeys();
    const { event, preventDefault, stopPropagation } = makeKeyboardEvent({
      key: "Unidentified",
      code: "",
      keyCode: 57,
      isComposing: true,
    });
    expect(keys.handleTerminalKey(event)).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();

    const process = makeKeyboardEvent({ key: "Process", code: "", keyCode: 57, isComposing: true });
    expect(keys.handleTerminalKey(process.event)).toBe(false);
  });

  it("keeps the printable digit 9 routing normally (keyCode 57 collision)", () => {
    const { keys } = createKeys();
    // Outside composition / not IME plumbing: handleTerminalKey must not
    // special-case it as a lock key. It falls through to the normal path.
    expect(isLockKeyEvent({ key: "9", keyCode: 57 })).toBe(false);
    const { event } = makeKeyboardEvent({ key: "9", code: "Digit9", keyCode: 57 });
    // Normal key: handleTerminalKey returns true (let xterm handle) — not the
    // false lock-key shortcut. A no-match shortcut returns true.
    expect(keys.handleTerminalKey(event)).toBe(true);
  });
});
