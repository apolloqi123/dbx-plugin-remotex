import { describe, expect, it } from "vitest";
import {
  buildTransferRows,
  countTransferFilters,
  displayTransferFileName,
  filterTransferRows,
  formatTransferStamp,
  isFolderArchiveName,
  type BuildTransferRowsInput,
} from "./transferPanelRows";
import type { TransferTask } from "./transferQueue";

const formatBytes = (value = 0) => `${value} B`;

const liveTask = (overrides: Partial<TransferTask> = {}): TransferTask => ({
  taskId: "live-1",
  direction: "upload",
  fileName: "report.pdf",
  size: 1000,
  transferred: 500,
  status: "running",
  joinedAt: new Date(2026, 8, 30, 9, 52).getTime(),
  ...overrides,
});

function input(overrides: Partial<BuildTransferRowsInput> = {}): BuildTransferRowsInput {
  return {
    transferList: [],
    history: [],
    resumableTasks: [],
    pausedTaskIds: new Set<string>(),
    speeds: {},
    formatBytes,
    transferPercent: (task) => (task.size > 0 ? (task.transferred / task.size) * 100 : 0),
    transferShownBytes: (task) => task.transferred,
    transferPausable: (status) => status === "running" || status === "queued",
    folderLabel: "Folder upload",
    ...overrides,
  };
}

describe("transfer panel rows", () => {
  it("formats compact timestamps and rejects missing values", () => {
    expect(formatTransferStamp(new Date(2026, 8, 30, 9, 52).getTime())).toBe("09-30 09:52");
    expect(formatTransferStamp(undefined)).toBe("");
    expect(formatTransferStamp(Number.NaN)).toBe("");
  });

  it("merges live, history and resumable rows, deduping live ids", () => {
    const rows = buildTransferRows(
      input({
        transferList: [liveTask(), liveTask({ taskId: "live-2", direction: "download", fileName: "server.log", status: "queued", transferred: 0 })],
        history: [
          // Same task id as the live row: the live row wins.
          { taskId: "live-1", direction: "upload", fileName: "report.pdf", size: 1000, transferred: 1000, status: "completed" },
          { taskId: "hist-old", direction: "download", fileName: "old.bin", size: 200, transferred: 200, status: "completed", finishedAt: 1000 },
          { taskId: "hist-new", direction: "download", fileName: "new.bin", size: 300, transferred: 300, status: "completed", finishedAt: 3000 },
        ],
        resumableTasks: [{ taskId: "resume-1", remotePath: "/tmp/big.iso", fileName: "big.iso", size: 400, resumableBytes: 100 }],
      }),
    );

    expect(rows.map((row) => row.key)).toEqual([
      "live:live-1",
      "live:live-2",
      "history:hist-new",
      "history:hist-old",
      "resumable:resume-1",
    ]);
    expect(rows[0].percent).toBe(50);
    expect(rows[0].paused).toBe(false);
    expect(rows[1].status).toBe("queued");
    expect(rows[2].timeLabel).toBe(formatTransferStamp(3000));
    expect(rows[4].status).toBe("resumable");
    expect(rows[4].percent).toBe(25);
    expect(rows[4].canResume).toBe(true);
    expect(rows[4].direction).toBe("upload");
  });

  it("restores a readable folder name from the internal archive name", () => {
    expect(displayTransferFileName(".sshx-upload-rancher-images-mvqp06x4-twmbkb.tar", "Folder upload")).toBe("rancher-images");
    // Legacy names without a stem fall back to the generic label.
    expect(displayTransferFileName(".sshx-upload-mvqp06x4-twmbkb.tar", "Folder upload")).toBe("Folder upload");
    expect(displayTransferFileName("report.pdf", "Folder upload")).toBe("report.pdf");
    expect(isFolderArchiveName(".sshx-upload-rancher-images-mvqp06x4-twmbkb.tar")).toBe(true);
    expect(isFolderArchiveName("report.pdf")).toBe(false);
  });

  it("prefers an explicit display name and folder kind over the internal file name", () => {
    const rows = buildTransferRows(
      input({
        transferList: [
          liveTask({
            fileName: ".sshx-upload-photos-a1b2c3-d4e5f6.tar",
            displayName: "photos",
            displayFolder: true,
          }),
        ],
      }),
    );
    expect(rows[0].fileName).toBe("photos");
    expect(rows[0].isFolder).toBe(true);
  });

  it("maps legacy folder archive history entries to the generic folder label", () => {
    const rows = buildTransferRows(
      input({
        history: [
          {
            taskId: "archive-1",
            direction: "upload",
            fileName: ".sshx-upload-mvqp06x4-twmbkb.tar",
            size: 100,
            transferred: 100,
            status: "completed",
          },
        ],
      }),
    );
    expect(rows[0].fileName).toBe("Folder upload");
    expect(rows[0].isFolder).toBe(true);
  });

  it("orders running tasks before queued regardless of ledger order", () => {
    const rows = buildTransferRows(
      input({
        transferList: [
          liveTask({ taskId: "queued", status: "queued", joinedAt: 2000 }),
          liveTask({ taskId: "running", status: "running", joinedAt: 1000 }),
        ],
      }),
    );
    expect(rows.map((row) => row.taskId)).toEqual(["running", "queued"]);
  });

  it("carries the transfer phase so local stages can be labelled", () => {
    const rows = buildTransferRows(
      input({
        transferList: [
          liveTask({ taskId: "staging", phase: "staging", transferred: 0, staged: 1000 }),
          liveTask({ taskId: "pushing", phase: "uploading", transferred: 400 }),
        ],
      }),
    );
    expect(rows[0].phase).toBe("staging");
    expect(rows[1].phase).toBe("uploading");
    // 本地阶段不再把 staged 当传输进度：字节行停在网络计数上，进度条只跑一遍。
    expect(rows[0].detailLabel).toBe("0 B / 1000 B");
    expect(rows[1].detailLabel).toBe("400 B / 1000 B");
  });

  it("marks paused rows and action affordances", () => {
    const rows = buildTransferRows(
      input({
        transferList: [liveTask()],
        pausedTaskIds: new Set(["live-1"]),
        speeds: { "live-1": 2048 },
      }),
    );
    expect(rows[0].paused).toBe(true);
    expect(rows[0].canPause).toBe(true);
    expect(rows[0].canCancel).toBe(true);
    expect(rows[0].speedLabel).toBe("2048 B/s");
    expect(rows[0].canReveal).toBe(false);
  });

  it("counts and filters by direction, pause and completion", () => {
    const rows = buildTransferRows(
      input({
        transferList: [
          liveTask(),
          liveTask({ taskId: "live-2", direction: "download", fileName: "dl.bin", status: "running" }),
        ],
        pausedTaskIds: new Set(["live-2"]),
        history: [{ taskId: "hist-1", direction: "upload", fileName: "done.zip", size: 10, transferred: 10, status: "completed" }],
        resumableTasks: [{ taskId: "resume-1", remotePath: "/tmp/big.iso", fileName: "big.iso", size: 100, resumableBytes: 10 }],
      }),
    );

    expect(countTransferFilters(rows)).toEqual({ all: 4, upload: 3, download: 1, paused: 1, completed: 1 });
    expect(filterTransferRows(rows, "upload").map((row) => row.taskId)).toEqual(["live-1", "hist-1", "resume-1"]);
    expect(filterTransferRows(rows, "download").map((row) => row.taskId)).toEqual(["live-2"]);
    expect(filterTransferRows(rows, "paused").map((row) => row.taskId)).toEqual(["live-2"]);
    expect(filterTransferRows(rows, "completed").map((row) => row.taskId)).toEqual(["hist-1"]);
    expect(filterTransferRows(rows, "all")).toHaveLength(4);
  });
});
