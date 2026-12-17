// AI 修复触发判定单测（Warp AI 对齐批）：首词豁免表 + 触发门。
import { describe, expect, it } from "vitest";
import { firstCommandWord, isExpectedNonZeroExit, shouldOfferAiFix } from "./aiFix";

describe("firstCommandWord", () => {
  it("剥环境变量前缀与包装器", () => {
    expect(firstCommandWord("ls -la")).toBe("ls");
    expect(firstCommandWord("FOO=bar BAZ=qux grep -q x f")).toBe("grep");
    expect(firstCommandWord("sudo systemctl status nginx")).toBe("systemctl");
    expect(firstCommandWord("  ")).toBe("");
  });
});

describe("isExpectedNonZeroExit", () => {
  it("仅 kill -0 探活语义看作预期非零", () => {
    expect(isExpectedNonZeroExit("kill -0 123")).toBe(true);
    expect(isExpectedNonZeroExit("sudo kill -0 123")).toBe(false);
  });

  it("检索与普通命令失败都需要 AI 排查", () => {
    for (const command of ["grep -rn 8032 /etc/nginx", "rg missing .", "test -f /x", "diff a b", "curl -sf http://x", "systemctl restart nginx", "make"]) {
      expect(isExpectedNonZeroExit(command), command).toBe(false);
    }
    expect(isExpectedNonZeroExit("")).toBe(false);
  });
});

describe("shouldOfferAiFix", () => {
  const gates = { bridgeAvailable: true, fixEnabled: true, alternateActive: false };

  it("门任一关闭 / 零退出 / 探活命令不出条", () => {
    expect(shouldOfferAiFix(gates, 2, "curl -sf http://x")).toBe(true);
    expect(shouldOfferAiFix(gates, 2, "grep -rn 8032 /etc/nginx")).toBe(true);
    expect(shouldOfferAiFix({ ...gates, bridgeAvailable: false }, 2, "curl")).toBe(false);
    expect(shouldOfferAiFix({ ...gates, fixEnabled: false }, 2, "curl")).toBe(false);
    expect(shouldOfferAiFix({ ...gates, alternateActive: true }, 2, "curl")).toBe(false);
    expect(shouldOfferAiFix(gates, 0, "curl")).toBe(false);
    expect(shouldOfferAiFix(gates, null, "curl")).toBe(false);
    expect(shouldOfferAiFix(gates, 1, "kill -0 123")).toBe(false);
  });
});
