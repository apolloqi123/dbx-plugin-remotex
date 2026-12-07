// @vitest-environment happy-dom
// 上传显示名（Task 11）：容器上传写入的是服务端消毒后的暂存文件名，任务卡
// 必须展示用户选中的原文件名；远端路径不受影响。另有 spool 窗口/超时收口
// 的行为锁：多片在途、累计 ack、超时状态兜底与失败时的一次性拒绝。
import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { TransferTask } from "../lib/transferQueue";
import { UPLOAD_SPOOL_WINDOW, resolveUploadAck } from "../lib/uploadAck";
import { useTransferOperations } from "./useTransferOperations";

const globalWindow = window as unknown as { dbxPlugin?: unknown };

function buildOps(options: {
  transferTasks?: Record<string, TransferTask>;
  resolveUploadDuplicateName?: (
    name: string,
    dir: string,
    options?: { forceAskDuplicates?: boolean },
  ) => Promise<{ proceed: boolean; name: string; prechecked?: boolean }>;
} = {}) {
  const transferTasks = options.transferTasks ?? {};
  const ops = useTransferOperations({
    t: (key) => key,
    session: ref({ sessionId: "s1" }),
    currentPath: ref("/srv/app"),
    resolveUploadDuplicateName:
      options.resolveUploadDuplicateName ?? (async () => ({ proceed: true, name: "unused" })),
    joinRemote: (dir, name) => `${dir}/${name}`,
    writeU64: (bytes, offset, value) => {
      new DataView(bytes.buffer).setBigUint64(offset, BigInt(value));
    },
    showError: vi.fn(),
    transferTasks,
    waitForTransferCompletion: async () => undefined,
    sudoUpload: () => false,
  });
  return { ops, transferTasks };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("useTransferOperations upload display name", () => {
  it("uses displayName for the task card while uploading to the sanitized path", async () => {
    const starts: Array<Record<string, unknown>> = [];
    const { ops, transferTasks } = buildOps();
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string, params?: unknown) => {
        if (method === "sftp/upload/start") {
          starts.push(params as Record<string, unknown>);
          return { taskId: "t1", chunkSize: 3 };
        }
        return {};
      }),
      sendBinary: vi.fn(async () => {
        resolveUploadAck(ops.uploadAckWaiters, "t1", 3);
      }),
    };

    await ops.uploadSource(
      "sanitized.bin",
      3,
      async () => new Uint8Array([1, 2, 3]),
      undefined,
      "/tmp/dbx-sshx.1",
      { duplicatePreCheckedAbsent: true, displayName: "report.log" },
    );

    // 暂存路径仍用消毒后的名字，任务卡展示用户选中的原文件名。
    expect(starts[0]).toMatchObject({ remotePath: "/tmp/dbx-sshx.1/sanitized.bin" });
    expect(transferTasks.t1?.fileName).toBe("report.log");
  });
});

describe("useTransferOperations batch name reservation", () => {
  it("reserves the remotely resolved name so two same-batch files cannot collide", async () => {
    const starts: string[] = [];
    // 远端已有 a.txt：两次解析都会得到 a (1).txt（对方尚未落地时也成立）。
    const { ops } = buildOps({
      resolveUploadDuplicateName: async (name) => ({
        proceed: true,
        name: name === "a.txt" ? "a (1).txt" : name,
      }),
    });
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string, params?: unknown) => {
        if (method === "sftp/upload/start") {
          starts.push((params as { remotePath: string }).remotePath);
          return { taskId: `t${starts.length}`, chunkSize: 1 };
        }
        return {};
      }),
      sendBinary: vi.fn(async () => undefined),
    };

    const reserved = new Set<string>();
    const upload = (name: string) =>
      ops.uploadSource(name, 0, async () => new Uint8Array(0), undefined, "/dir", { reserved });
    await Promise.all([upload("a.txt"), upload("a.txt")]);

    // 名字由 uploadSource 统一预留：第二个让位，不再写同一个远端路径。
    expect(starts.sort()).toEqual(["/dir/a (1) (1).txt", "/dir/a (1).txt"]);
  });
});

describe("useTransferOperations force-ask propagation", () => {
  it("keeps forceAskDuplicates when re-resolving a batch-renamed name", async () => {
    const calls: Array<{ name: string; options?: { forceAskDuplicates?: boolean } }> = [];
    const { ops } = buildOps({
      resolveUploadDuplicateName: async (name, _dir, options) => {
        calls.push({ name, options });
        return { proceed: true, name };
      },
    });
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string) =>
        method === "sftp/upload/start" ? { taskId: "t1", chunkSize: 1 } : {},
      ),
      sendBinary: vi.fn(async () => undefined),
    };

    const reserved = new Set(["a.txt"]);
    await ops.uploadSource("a.txt", 0, async () => new Uint8Array(0), undefined, "/dir", {
      duplicatePreCheckedAbsent: true,
      reserved,
      forceAskDuplicates: true,
    });

    // 原名已被同批占用 → 改名后仍按“强制询问”策略解析，不能被全局策略顶掉。
    expect(calls).toEqual([{ name: "a (1).txt", options: { forceAskDuplicates: true } }]);
  });

  it("forwards batchToken to the first remote resolution", async () => {
    const calls: Array<{ options?: { forceAskDuplicates?: boolean; batchToken?: number } }> = [];
    const { ops } = buildOps({
      resolveUploadDuplicateName: async (name, _dir, options) => {
        calls.push({ options });
        return { proceed: true, name };
      },
    });
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string) =>
        method === "sftp/upload/start" ? { taskId: "t1", chunkSize: 1 } : {},
      ),
      sendBinary: vi.fn(async () => undefined),
    };

    await ops.uploadSource("a.txt", 0, async () => new Uint8Array(0), undefined, "/dir", { batchToken: 7 });

    expect(calls).toEqual([{ options: { forceAskDuplicates: false, batchToken: 7 } }]);
  });

  it("passes forceAskDuplicates on the first remote resolution too", async () => {
    const calls: Array<{ options?: { forceAskDuplicates?: boolean } }> = [];
    const { ops } = buildOps({
      resolveUploadDuplicateName: async (name, _dir, options) => {
        calls.push({ options });
        return { proceed: true, name };
      },
    });
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string) =>
        method === "sftp/upload/start" ? { taskId: "t1", chunkSize: 1 } : {},
      ),
      sendBinary: vi.fn(async () => undefined),
    };

    await ops.uploadSource("a.txt", 0, async () => new Uint8Array(0), undefined, "/dir", {
      forceAskDuplicates: true,
    });

    expect(calls).toEqual([{ options: { forceAskDuplicates: true } }]);
  });
});

describe("useTransferOperations upload spool window", () => {
  it("keeps the spool window in flight instead of waiting for each ack", async () => {
    const { ops } = buildOps();
    const sendBinary = vi.fn(async () => undefined);
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string) => {
        if (method === "sftp/upload/start") return { taskId: "t1", chunkSize: 1 };
        return {};
      }),
      sendBinary,
    };

    const upload = ops.uploadSource(
      "a.bin",
      3,
      async (offset) => new Uint8Array([offset]),
      undefined,
      "/tmp",
      { duplicatePreCheckedAbsent: true },
    );

    // 窗口未满时三片都应先发出（不逐片等 ack）。
    await vi.waitFor(() => expect(sendBinary).toHaveBeenCalledTimes(UPLOAD_SPOOL_WINDOW));
    expect(ops.uploadAckWaiters.get("t1")?.map((waiter) => waiter.nextOffset)).toEqual([1, 2, 3]);

    for (const nextOffset of [1, 2, 3]) {
      expect(resolveUploadAck(ops.uploadAckWaiters, "t1", nextOffset)).toBe(true);
    }
    await upload;
    expect(ops.uploadAckWaiters.size).toBe(0);
  });

  it("rejects every in-flight waiter when a frame cannot be sent", async () => {
    const { ops } = buildOps();
    let sends = 0;
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string) => {
        if (method === "sftp/upload/start") return { taskId: "t1", chunkSize: 1 };
        return {};
      }),
      sendBinary: vi.fn(async () => {
        sends += 1;
        if (sends === 2) throw new Error("bridge down");
      }),
    };

    const upload = ops.uploadSource(
      "a.bin",
      3,
      async (offset) => new Uint8Array([offset]),
      undefined,
      "/tmp",
      { duplicatePreCheckedAbsent: true },
    );

    await expect(upload).rejects.toThrow("bridge down");
    expect(ops.uploadAckWaiters.size).toBe(0);
  });

  it("releases a chunk when the timeout probe confirms it already landed", async () => {
    vi.useFakeTimers();
    const { ops } = buildOps();
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string) => {
        if (method === "sftp/upload/start") return { taskId: "t1", chunkSize: 1 };
        if (method === "sftp/transfer/status") return { transferred: 1, status: "running" };
        return {};
      }),
      sendBinary: vi.fn(async () => undefined),
    };

    const upload = ops.uploadSource(
      "a.bin",
      1,
      async () => new Uint8Array([1]),
      undefined,
      "/tmp",
      { duplicatePreCheckedAbsent: true },
    );

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(upload).resolves.toBe(true);
    expect(ops.uploadAckWaiters.size).toBe(0);
  });

  it("fails the upload with upload-ack-timeout when the probe shows no progress", async () => {
    vi.useFakeTimers();
    const { ops } = buildOps();
    globalWindow.dbxPlugin = {
      invoke: vi.fn(async (method: string) => {
        if (method === "sftp/upload/start") return { taskId: "t1", chunkSize: 1 };
        if (method === "sftp/transfer/status") return { transferred: 0, status: "running" };
        return {};
      }),
      sendBinary: vi.fn(async () => undefined),
    };

    const upload = ops.uploadSource(
      "a.bin",
      1,
      async () => new Uint8Array([1]),
      undefined,
      "/tmp",
      { duplicatePreCheckedAbsent: true },
    );
    const rejection = expect(upload).rejects.toMatchObject({ code: "upload-ack-timeout" });

    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;
    expect(ops.uploadAckWaiters.size).toBe(0);
  });
});
