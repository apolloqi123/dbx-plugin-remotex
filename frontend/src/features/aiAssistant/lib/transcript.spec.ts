import { describe, expect, it } from "vitest";
import type { AiMessage, AiToolState } from "./types";
import {
  DEFAULT_TRANSCRIPT_LIMITS,
  buildTranscript,
  clip,
  formatToolObservation,
} from "./transcript";

function tool(patch: Partial<AiToolState> = {}): AiToolState {
  return { command: "df -h", status: "ok", ...patch };
}

function message(patch: Partial<AiMessage>): AiMessage {
  return { id: "m", role: "assistant", text: "", at: 0, ...patch };
}

describe("AI transcript", () => {
  it("renders a successful tool observation with exit code and output", () => {
    const text = formatToolObservation(
      tool({
        result: {
          exitCode: 0,
          stdout: "Filesystem 95% /",
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 3,
        },
      }),
    );
    expect(text).toContain("TOOL run_command: df -h");
    expect(text).toContain("exit code 0");
    expect(text).toContain("stdout:\nFilesystem 95% /");
    expect(text).not.toContain("stderr:");
  });

  it("explains denials, approvals and errors to the model", () => {
    expect(formatToolObservation(tool({ status: "denied", denial: { code: "read-only-mode", reason: "read-only" } }))).toContain(
      "denied (read-only-mode) — read-only",
    );
    expect(formatToolObservation(tool({ status: "awaiting-approval" }))).toContain("waiting for the user's approval");
    expect(formatToolObservation(tool({ status: "error", error: "boom" }))).toContain("error — boom");
  });

  it("flags truncation and timeouts", () => {
    const text = formatToolObservation(
      tool({
        result: {
          exitCode: null,
          stdout: "",
          stderr: "",
          truncated: true,
          timedOut: true,
          durationMs: 1,
        },
      }),
    );
    expect(text).toContain("timed out");
    expect(text).toContain("output truncated");
    expect(text).toContain("(no output)");
  });

  it("drops note messages and keeps the conversation order", () => {
    const transcript = buildTranscript([
      message({ role: "user", text: "check disk" }),
      message({ role: "note", text: "aiPanel.notes.done" }),
      message({ role: "assistant", text: "Disk is full." }),
    ]);
    expect(transcript).toBe("USER: check disk\n\nASSISTANT: Disk is full.");
  });

  it("clips single messages and observations", () => {
    const limits = { maxChars: 10_000, maxMessageChars: 60, maxAttachmentChars: 60, maxObservationChars: 60 };
    const clipped = clip("x".repeat(100), 40);
    expect(clipped.length).toBeLessThanOrEqual(40);
    expect(clipped).toContain("more characters truncated");
    expect(clip("short", 40)).toBe("short");
    const transcript = buildTranscript(
      [message({ role: "user", text: "x".repeat(200) }), message({ tool: tool() })],
      limits,
    );
    expect(transcript.length).toBeLessThan(400);
    expect(transcript).toContain("truncated");
  });

  it("drops the oldest parts when the budget is exceeded", () => {
    const limits = { maxChars: 60, maxMessageChars: 100, maxAttachmentChars: 100, maxObservationChars: 100 };
    const messages = [
      message({ role: "user", text: "first".repeat(40) }),
      message({ role: "user", text: "second".repeat(40) }),
      message({ role: "user", text: "third" }),
    ];
    const transcript = buildTranscript(messages, limits);
    expect(transcript).not.toContain("first");
    expect(transcript).not.toContain("second");
    expect(transcript).toContain("third");
  });

  it("injects file attachments and leaves skills to the system prompt", () => {
    const transcript = buildTranscript([
      message({
        role: "user",
        text: "why did deploy fail?",
        attachments: [
          { kind: "file", name: "deploy.sh", path: "/home/demo/deploy.sh", content: "set -e\necho hi" },
          { kind: "skill", name: "dogfood", path: "/home/demo/.agents/skills/dogfood/SKILL.md", content: "# dogfood" },
        ],
      }),
    ]);
    expect(transcript).toContain("USER: why did deploy fail?");
    expect(transcript).toContain("ATTACHED FILE: /home/demo/deploy.sh");
    expect(transcript).toContain("set -e");
    expect(transcript).not.toContain("dogfood");
  });

  it("clips attachment bodies to the attachment budget", () => {
    const limits = { maxChars: 100_000, maxMessageChars: 1_000, maxAttachmentChars: 60, maxObservationChars: 100 };
    const transcript = buildTranscript(
      [
        message({
          role: "user",
          text: "look",
          attachments: [{ kind: "file", name: "a.log", path: "/tmp/a.log", content: "x".repeat(200) }],
        }),
      ],
      limits,
    );
    expect(transcript).toContain("ATTACHED FILE: /tmp/a.log");
    expect(transcript).toContain("more characters truncated");
    expect(transcript.length).toBeLessThan(300);
  });

  it("has a default budget well inside the host prompt limit", () => {
    expect(DEFAULT_TRANSCRIPT_LIMITS.maxChars).toBeLessThan(100_000);
    expect(DEFAULT_TRANSCRIPT_LIMITS.maxObservationChars).toBeGreaterThan(0);
  });

  it("keeps a single attachment-heavy message inside the whole budget", () => {
    const limits = { maxChars: 300, maxMessageChars: 200, maxAttachmentChars: 100, maxObservationChars: 100 };
    const transcript = buildTranscript(
      [
        message({
          role: "user",
          text: "look",
          attachments: Array.from({ length: 16 }, (_, index) => ({
            kind: "file" as const,
            name: `f${index}.log`,
            path: `/tmp/f${index}.log`,
            content: "y".repeat(100),
          })),
        }),
      ],
      limits,
    );
    expect(transcript.length).toBeLessThanOrEqual(limits.maxChars);
    expect(transcript.startsWith("USER: look")).toBe(true);
  });

  it("never splits a UTF-16 surrogate pair when clipping", () => {
    const text = "a".repeat(9) + "😀" + "b".repeat(100);
    const head = clip(text, 10);
    expect(head.length).toBeLessThanOrEqual(10);
    // Every code unit in the result must survive a JSON round trip.
    for (let index = 0; index < head.length; index += 1) {
      const code = head.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = head.charCodeAt(index + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
      }
    }
  });
});
