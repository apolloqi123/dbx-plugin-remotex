import { describe, expect, it } from "vitest";
import aiPanel from "../../../shared/lib/i18n/messages/supplemental/aiPanel";
import aiPanelEmpty from "../../../shared/lib/i18n/messages/supplemental/aiPanelEmpty";
import aiAgent from "../../../shared/lib/i18n/messages/supplemental/aiAgent";
import aiHistory from "../../../shared/lib/i18n/messages/supplemental/aiHistory";

describe.each([
  ["aiPanel", aiPanel, 50],
  ["aiPanelEmpty", aiPanelEmpty, 10],
  ["aiAgent", aiAgent, 30],
  ["aiHistory", aiHistory, 10],
])("%s translations", (_name, table, minimumKeys) => {
  const messages = table as Record<string, Record<string, string>>;
  const locales = Object.keys(messages);
  const baseKeys = Object.keys(messages.en ?? {}).sort();

  it("covers the seven shipped locales", () => {
    expect([...locales].sort()).toEqual(["en", "es", "it", "ja", "pt-BR", "zh-CN", "zh-TW"]);
  });

  it("has the same non-empty key set in every locale", () => {
    expect(baseKeys.length).toBeGreaterThan(minimumKeys);
    for (const locale of locales) {
      const keys = Object.keys(messages[locale]).sort();
      expect(keys, locale).toEqual(baseKeys);
      for (const key of baseKeys) {
        expect(messages[locale][key]?.trim(), `${locale}:${key}`).not.toBe("");
      }
    }
  });
});
