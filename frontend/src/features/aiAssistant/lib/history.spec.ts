import { describe, expect, it } from "vitest";
import {
  clampMessagesForHistory,
  deriveHistoryTitle,
  sanitizeHistoryMeta,
  sanitizeHistorySession,
  sanitizeStoredMessages,
} from "./history";
import type { AiMessage } from "./types";

describe("AI history sanitization", () => {
  it("restores valid messages and drops malformed entries", () => {
    const messages = sanitizeStoredMessages([
      { id: "m1", role: "user", text: "check disk", at: 10 },
      { id: "m2", role: "assistant", text: "", at: 11, tool: { command: "df -h", status: "ok", result: { exitCode: 0, stdout: "x", stderr: "", truncated: false, timedOut: false, durationMs: 3 } } },
      { role: "assistant", text: "no id" },
      { id: "m3", role: "system", text: "bad role" },
      null,
      "nope",
    ]);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ id: "m1", role: "user", text: "check disk" });
    expect(messages[1].tool).toMatchObject({ command: "df -h", status: "ok" });
    expect(messages[1].tool?.result?.exitCode).toBe(0);
  });

  it("restores context attachments and drops malformed ones", () => {
    const [message] = sanitizeStoredMessages([
      {
        id: "m1",
        role: "user",
        text: "check deploy",
        at: 1,
        attachments: [
          { kind: "file", name: "deploy.sh", path: "/home/demo/deploy.sh", content: "echo hi", size: 7 },
          { kind: "skill", path: "/home/demo/.agents/skills/dogfood/SKILL.md", content: "# dogfood" },
          { kind: "file", path: "/home/demo/bad.sh" },
          { kind: "other", path: "/x", content: "y" },
        ],
      },
    ]);
    expect(message.attachments).toHaveLength(2);
    expect(message.attachments?.[0]).toMatchObject({ kind: "file", name: "deploy.sh", size: 7 });
    expect(message.attachments?.[1]).toMatchObject({ kind: "skill", name: "/home/demo/.agents/skills/dogfood/SKILL.md" });
  });

  it("turns stale approvals into expired denials and running tools into errors", () => {
    const [approval, running] = sanitizeStoredMessages([
      {
        id: "m1",
        role: "assistant",
        text: "",
        at: 1,
        tool: {
          command: "systemctl restart api",
          status: "awaiting-approval",
          challengeId: "ch-1",
          reason: "needs approval",
          risk: "unknown",
          rememberable: true,
        },
      },
      {
        id: "m2",
        role: "assistant",
        text: "",
        at: 2,
        tool: { command: "sleep 99", status: "running" },
      },
    ]);
    expect(approval.tool?.status).toBe("denied");
    expect(approval.tool?.denial).toEqual({ code: "expired", reason: "" });
    expect(approval.tool?.challengeId).toBeUndefined();
    expect(running.tool?.status).toBe("error");
  });

  it("sanitizes list metadata and session payloads", () => {
    const meta = sanitizeHistoryMeta([
      { id: "s1", title: "Disk", preview: "df -h", createdAt: 1, updatedAt: 2, messageCount: 3 },
      { id: "", title: "bad" },
      { title: "no id" },
    ]);
    expect(meta).toEqual([
      { id: "s1", title: "Disk", preview: "df -h", createdAt: 1, updatedAt: 2, messageCount: 3 },
    ]);
    const session = sanitizeHistorySession({
      id: "s1",
      title: "Disk",
      createdAt: 1,
      updatedAt: 2,
      messages: [{ id: "m1", role: "user", text: "hi", at: 1 }],
    });
    expect(session?.messages).toHaveLength(1);
    expect(sanitizeHistorySession({ title: "missing id" })).toBeNull();
    expect(sanitizeHistorySession(null)).toBeNull();
  });

  it("derives titles from the first user message, falling back to the assistant", () => {
    const user: AiMessage[] = [
      { id: "1", role: "user", text: "  check   the disk  ", at: 1 },
    ];
    expect(deriveHistoryTitle(user)).toBe("check the disk");
    expect(
      deriveHistoryTitle([{ id: "2", role: "assistant", text: "Done scanning", at: 2 }]),
    ).toBe("Done scanning");
    const long = deriveHistoryTitle([
      { id: "3", role: "user", text: "x".repeat(200), at: 3 },
    ]);
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith("…")).toBe(true);
    expect(deriveHistoryTitle([])).toBe("");
  });

  it("clamps attachment bodies before history persistence", () => {
    const messages: AiMessage[] = [
      {
        id: "m1",
        role: "user",
        text: "big",
        at: 1,
        attachments: Array.from({ length: 16 }, (_, index) => ({
          kind: "file" as const,
          name: `f${index}.txt`,
          path: `/tmp/f${index}.txt`,
          content: "字".repeat(16_000),
        })),
      },
    ];
    const clamped = clampMessagesForHistory(messages);
    const attachments = clamped[0].attachments ?? [];
    expect(attachments).toHaveLength(16);
    expect(attachments.every((item) => item.content.length <= 2_000)).toBe(true);
    expect(attachments.every((item) => item.truncated === true)).toBe(true);
    expect(JSON.stringify(clamped).length).toBeLessThan(128 * 1024);
    // The live messages keep the full attachment text.
    expect(messages[0].attachments?.[0].content.length).toBe(16_000);
  });

  it("bounds large tool outputs even without attachments", () => {
    const messages: AiMessage[] = Array.from({ length: 8 }, (_, index) => ({
      id: `m${index}`,
      role: "assistant",
      text: "",
      at: index,
      tool: {
        command: `curl ${index}`,
        status: "ok",
        result: {
          exitCode: 0,
          stdout: "x".repeat(16_000),
          stderr: "y".repeat(16_000),
          truncated: false,
          timedOut: false,
          durationMs: 1,
        },
      },
    }));
    const clamped = clampMessagesForHistory(messages);
    const bytes = new TextEncoder().encode(JSON.stringify(clamped)).length;
    expect(bytes).toBeLessThanOrEqual(96_000);
    expect(clamped.length).toBeGreaterThanOrEqual(1);
    expect(clamped.at(-1)?.tool?.command).toBe("curl 7");
  });

  it("bounds oversized tool cwd and error fields on a single message", () => {
    const messages: AiMessage[] = [
      {
        id: "m1",
        role: "assistant",
        text: "kept",
        at: 1,
        tool: {
          command: "ls",
          status: "error",
          cwd: "c".repeat(120_000),
          error: "e".repeat(120_000),
          reason: "r".repeat(120_000),
          denial: { code: "x".repeat(5_000), reason: "d".repeat(120_000) },
        },
      },
    ];
    const clamped = clampMessagesForHistory(messages);
    expect(clamped).toHaveLength(1);
    expect(clamped[0].text).toBe("kept");
    expect(clamped[0].tool?.cwd?.length).toBeLessThanOrEqual(500);
    expect(clamped[0].tool?.error?.length).toBeLessThanOrEqual(2_000);
    expect(clamped[0].tool?.denial?.reason.length).toBeLessThanOrEqual(1_000);
    const bytes = new TextEncoder().encode(JSON.stringify(clamped)).length;
    expect(bytes).toBeLessThanOrEqual(96_000);
  });

  it("keeps only the newest 200 messages for persistence", () => {
    const messages: AiMessage[] = Array.from({ length: 205 }, (_, index) => ({
      id: `m${index}`,
      role: "user",
      text: `msg ${index}`,
      at: index,
    }));
    const clamped = clampMessagesForHistory(messages);
    expect(clamped).toHaveLength(200);
    expect(clamped[0].id).toBe("m5");
    expect(clamped.at(-1)?.id).toBe("m204");
  });

  it("keeps derived titles on a surrogate boundary", () => {
    const title = deriveHistoryTitle([
      { id: "m", role: "user", text: `${"a".repeat(78)}😀 tail`, at: 1 },
    ]);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
    // Must survive JSON.stringify without an unpaired surrogate.
    expect(() => JSON.parse(JSON.stringify({ title }))).not.toThrow();
    expect(JSON.stringify({ title })).not.toContain("\\ud83d\\u");
  });
});
