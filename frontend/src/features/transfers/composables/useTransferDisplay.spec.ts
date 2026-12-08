import { describe, expect, it } from "vitest";
import { useTransferDisplay } from "./useTransferDisplay";
import type { TransferTask } from "../lib/transferQueue";

const task = (overrides: Partial<TransferTask> = {}): TransferTask => ({
  taskId: "t1",
  direction: "upload",
  fileName: "archive.bin",
  size: 1000,
  transferred: 0,
  status: "running",
  ...overrides,
});

describe("useTransferDisplay", () => {
  const { transferShownBytes, transferBarValue, transferPercent } = useTransferDisplay();

  it("never shows the local staging counter as transfer progress (issue #5)", () => {
    // staging 是本地 spool 字节：先跑到满值、推送再从 0 开始，展示它会读成
    // 「同一文件传了两遍」。字节行只跟网络计数，本机阶段靠状态标签表达。
    expect(transferShownBytes(task({ phase: "staging", transferred: 0, staged: 1000 }))).toBe(0);
    expect(transferShownBytes(task({ phase: "compressing", transferred: 0, staged: 640 }))).toBe(0);
    expect(transferShownBytes(task({ phase: "uploading", transferred: 400, staged: 1000 }))).toBe(400);
  });

  it("keeps the bar indeterminate for local phases and determinate while pushing", () => {
    expect(transferBarValue(task({ phase: "staging", transferred: 0 }))).toBeUndefined();
    expect(transferBarValue(task({ phase: "compressing", transferred: 0 }))).toBeUndefined();
    expect(transferBarValue(task({ phase: "uploading", transferred: 250 }))).toBe(25);
    expect(transferPercent(task({ phase: "uploading", transferred: 250 }))).toBe(25);
  });
});
