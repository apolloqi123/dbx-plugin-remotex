import { describe, expect, it } from "vitest";
import { parseModelReply, stripFences } from "./toolProtocol";

describe("AI tool protocol", () => {
  it("reads a fenced run_command block", () => {
    const reply = parseModelReply('Checking.\n```json\n{"tool":"run_command","command":"df -h"}\n```');
    expect(reply).toEqual({
      kind: "tool",
      call: { tool: "run_command", command: "df -h" },
    });
  });

  it("reads a bare JSON reply and optional fields", () => {
    const reply = parseModelReply(
      '{"tool":"run_command","command":"  ls -la  ","cwd":"/srv","timeoutSecs":12.6}',
    );
    expect(reply).toEqual({
      kind: "tool",
      call: { tool: "run_command", command: "ls -la", cwd: "/srv", timeoutSecs: 13 },
    });
  });

  it("uses the last valid block (models often explain first)", () => {
    const reply = parseModelReply(
      '{"tool":"run_command","command":"false"}\n{"tool":"done","summary":"all good"}',
    );
    expect(reply).toEqual({ kind: "done", summary: "all good" });
  });

  it("finds an object embedded in prose without fences", () => {
    const reply = parseModelReply('I will run {"tool":"run_command","command":"uptime"} now.');
    expect(reply.kind).toBe("tool");
    if (reply.kind === "tool") expect(reply.call.command).toBe("uptime");
  });

  it("ignores empty commands and unknown tools", () => {
    expect(parseModelReply('```json\n{"tool":"run_command","command":"   "}\n```')).toEqual({
      kind: "text",
      text: '{"tool":"run_command","command":"   "}',
    });
    expect(parseModelReply('```json\n{"tool":"read_file","path":"/etc/passwd"}\n```').kind).toBe(
      "text",
    );
  });

  it("falls back to plain text and strips fence markers", () => {
    const reply = parseModelReply("```\nDisk looks fine.\n```");
    expect(reply).toEqual({ kind: "text", text: "Disk looks fine." });
    expect(stripFences("```json\nabc\n```")).toBe("abc");
  });

  it("ignores template placeholders echoed from the system prompt", () => {
    expect(
      parseModelReply('```json\n{"tool":"run_command","command":"<single shell command>"}\n```').kind,
    ).toBe("text");
  });

  it("treats an empty reply as empty text", () => {
    expect(parseModelReply("   ")).toEqual({ kind: "text", text: "" });
  });

  it("does not treat a nested object inside a string as a tool call", () => {
    const reply = parseModelReply('{"note":"{\\"tool\\":\\"run_command\\",\\"command\\":\\"rm -rf /\\"}"}');
    expect(reply.kind).toBe("text");
  });
});
