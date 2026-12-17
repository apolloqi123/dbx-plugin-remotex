// 字符串截断工具：任何返回值都不超过上限，并且绝不切断 UTF-16 代理对。
// 后者很关键：孤立高代理项经 JSON.stringify 变成 `\ud83d`，后端
// serde_json 会以 lone leading surrogate 拒绝整条 RPC。

/** 头部裁剪，结果长度 <= max（按 UTF-16 单元计）。 */
export function clipHead(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let end = max;
  // 边界正好落在代理对中间时，退一格，避免留下孤立高代理项。
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** 头部裁剪 + 截断说明，总长度不超过 max。 */
export function clipWithNote(text: string, max: number): string {
  if (text.length <= max) return text;
  // 从可能的最大头部开始，按说明文字的实际长度收敛。
  let head = Math.max(0, max - 24);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const suffix = `\n… (${text.length - head} more characters truncated)`;
    if (head + suffix.length <= max) return `${clipHead(text, head)}${suffix}`;
    head = Math.max(0, max - suffix.length - 1);
  }
  return clipHead(text, max);
}
