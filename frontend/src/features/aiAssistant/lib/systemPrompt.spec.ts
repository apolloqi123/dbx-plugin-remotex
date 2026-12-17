import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "./systemPrompt";

describe("buildSystemPrompt reply language", () => {
  it("uses the DBX UI locale for all replies", () => {
    const prompt = buildSystemPrompt({
      mode: "restricted",
      target: "ssh",
      os: "remote",
      hostLabel: "Production SSH",
      locale: "zh-CN",
    });
    expect(prompt).toContain("locale=zh-CN");
    expect(prompt).toContain("Reply in Simplified Chinese");
    expect(prompt).toContain("DBX UI locale: zh-CN");
    expect(prompt).toContain("even when the command or its output is in another language");
  });

  it("maps all shipped locale families and falls back when absent", () => {
    const en = buildSystemPrompt({ mode: "readonly", target: "local", os: "macos", locale: "en" });
    expect(en).toContain("Reply in English");
    const ja = buildSystemPrompt({ mode: "readonly", target: "local", os: "macos", locale: "ja" });
    expect(ja).toContain("Japanese");
    const pt = buildSystemPrompt({ mode: "readonly", target: "local", os: "macos", locale: "pt-BR" });
    expect(pt).toContain("Brazilian Portuguese");
    const fallback = buildSystemPrompt({ mode: "readonly", target: "local", os: "macos" });
    expect(fallback).toContain("Answer in the user's language.");
  });
});
