// DBX 界面 locale → AI 回复语言提示：AI 助手的回答语言跟随 DBX 界面语言，
// 不受命令/报错输出本身语言的影响。

export function replyLanguageName(locale: string | null | undefined): string {
  const raw = (locale ?? "").trim();
  if (!raw) return "";
  const normalized = raw.replace("_", "-").toLowerCase();
  if (normalized.startsWith("zh-tw") || normalized.startsWith("zh-hk")) return "Traditional Chinese (繁體中文)";
  if (normalized.startsWith("zh")) return "Simplified Chinese (简体中文)";
  if (normalized.startsWith("pt")) return "Brazilian Portuguese (Português do Brasil)";
  if (normalized.startsWith("es")) return "Spanish (Español)";
  if (normalized.startsWith("it")) return "Italian (Italiano)";
  if (normalized.startsWith("ja")) return "Japanese (日本語)";
  if (normalized.startsWith("en")) return "English";
  return raw;
}

export function replyLanguageInstruction(locale: string | null | undefined): string {
  const name = replyLanguageName(locale);
  if (!name) return "Answer in the user's language.";
  return `Reply in ${name} (DBX UI locale: ${String(locale).trim()}). Use this language for all user-facing explanations, even when the command or its output is in another language.`;
}
