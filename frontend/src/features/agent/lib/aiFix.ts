// 失败命令 AI 修复的触发判定（Warp AI 对齐批，IMPL_PLAN_WARP_AI_TERMINAL §4）：
// 任意非零退出都应提供 AI 排查入口（包括 grep/rg 等检索失败——用户需要诊断
// 「为什么没有匹配/路径不存在」）。仅 `kill -0` 探活语义的非零不弹。纯函数，
// 可完整单测。

/** 取命令首词：剥掉环境变量前缀（FOO=bar cmd）与 sudo/nohup 等包装。 */
export function firstCommandWord(command: string): string {
  const words = command.trim().split(/\s+/);
  let rest = words;
  while (rest.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) rest = rest.slice(1);
  for (const wrapper of ["sudo", "nohup", "env", "nice", "stdbuf", "timeout"]) {
    if (rest[0] === wrapper) rest = rest.slice(1);
  }
  return rest[0] ?? "";
}

/** 该失败是否为预期语义（true = 不出修复条）。仅 kill -0 探活特判。 */
export function isExpectedNonZeroExit(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  return /^kill\s+-0(\s|$)/.test(trimmed);
}

/** 修复条触发门（纯函数）：调用方逐项传入运行时状态。 */
export interface AiFixGates {
  bridgeAvailable: boolean;
  fixEnabled: boolean;
  alternateActive: boolean;
}

export function shouldOfferAiFix(gates: AiFixGates, exitCode: number | null | undefined, command: string): boolean {
  if (typeof exitCode !== "number" || exitCode === 0) return false;
  if (!gates.bridgeAvailable || !gates.fixEnabled || gates.alternateActive) return false;
  return !isExpectedNonZeroExit(command);
}
