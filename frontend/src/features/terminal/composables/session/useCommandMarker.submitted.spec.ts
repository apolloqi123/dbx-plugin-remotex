// @vitest-environment happy-dom
// SSH remote prompt hook only reports D/A (exit code), not E/C (command start).
// The frontend records the submitted command on Enter and keeps output capture
// active until the D exit-code frame arrives.
import { describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { useCommandMarker } from "./useCommandMarker";
import { Osc633CommandParser } from "../../lib/panels/terminalCommandMarkers";
import { PromptNewlineTransformer } from "../../lib/emulator/terminalPromptNewline";

function harness() {
  const callbacks = { beginAiCommand: vi.fn(), resetAiFixForSession: vi.fn() };
  const api = useCommandMarker({
    t: (key) => key,
    commandMarkerParser: new Osc633CommandParser(),
    promptNewline: new PromptNewlineTransformer(),
    aiSearch: { reset: vi.fn() },
    setUserVarCwdEvent: vi.fn(),
    resetSuggestionsForSession: vi.fn(),
    closeSuggestions: vi.fn(),
    closeHistoryPanel: vi.fn(),
    resetGhostSuggestion: vi.fn(),
    resetPromptHintsQuiet: vi.fn(),
    resetAiFixForSession: callbacks.resetAiFixForSession,
    beginAiCommand: callbacks.beginAiCommand,
    lastTerminalCommand: ref<string | null>(null),
    localRecentCommands: ref<string[]>([]),
    terminalCwd: ref(""),
    localLastCwd: ref(""),
    isLocalMode: ref(false),
    pushTerminalCommandHistory: vi.fn(),
    recordCommandExecutionMeta: vi.fn(),
  });
  return { api, callbacks };
}

describe("useCommandMarker submitted-command fallback (SSH D/A only)", () => {
  it("records submitted command and keeps it until the D frame clears the fallback flag", () => {
    const { api, callbacks } = harness();
    api.applyCommandMarker({ shellIntegrationInstalled: true, commandActive: false, lastExitCode: 0 });
    expect(api.commandMarker.installed).toBe(true);

    api.beginSubmittedCommand("  grep -rn 8032 /etc/nginx  ");
    expect(api.commandMarker.command).toBe("grep -rn 8032 /etc/nginx");
    expect(api.commandMarker.submitted).toBe(true);
    expect(api.commandMarker.exitCode).toBeNull();
    expect(callbacks.beginAiCommand).toHaveBeenCalledTimes(1);

    api.applyCommandMarker({ commandActive: false, lastExitCode: 2, shellIntegrationInstalled: true });
    expect(api.commandMarker.command).toBe("grep -rn 8032 /etc/nginx");
    expect(api.commandMarker.submitted).toBe(false);
    expect(api.commandMarker.exitCode).toBe(2);
    expect(api.commandMarker.active).toBe(false);
    api.resetCommandMarker();
  });

  it("ignores an unsolicited D prompt frame when no command boundary is active", () => {
    const { api } = harness();
    api.applyCommandMarker({ shellIntegrationInstalled: true, commandActive: false, lastExitCode: 2 });
    expect(api.commandMarker.installed).toBe(true);
    expect(api.commandMarker.exitCode).toBeNull();
    api.resetCommandMarker();
  });

  it("handles a D/A-only prompt hook chunk through the parser", () => {
    // The real parser emits D then A in one chunk; A must not clear exit code.
    const updates = new Osc633CommandParser().push(
      new TextEncoder().encode("\u001b]633;D;2\u0007\u001b]633;A\u0007"),
    );
    expect(updates.lastExitCode).toBe(2);
    expect(updates.commandActive).toBe(false);
    expect(updates.shellIntegrationInstalled).toBe(true);
  });
});
