import { type TransferTask } from "../lib/transferQueue";

/** 本机 CPU/磁盘阶段（staging/compressing/decompressing）与 prep 就绪标记
 * 走不定态进度条；网络阶段（uploading/fetching/transferring）用真实百分比
 * （压缩任务各阶段事件自带分母，切换自然衔接）。 */
const INDETERMINATE_BAR_PHASES: ReadonlySet<string> = new Set(["staging", "compressing", "decompressing", "ready"]);

/** 传输卡片展示助手（纯函数，无状态）：百分比/进度条值/阶段字节数/tooltip。 */
export function useTransferDisplay() {
  function transferPercent(task: TransferTask) {
    return task.size > 0 ? Math.min(100, Math.round((task.transferred / task.size) * 100)) : task.status === "completed" ? 100 : 0;
  }

  function transferBarValue(task: TransferTask): number | undefined {
    return task.phase !== undefined && INDETERMINATE_BAR_PHASES.has(task.phase) ? undefined : transferPercent(task);
  }

  /** 展示用字节数：始终取网络计数 `transferred`（上传 = 已推送，下载 = 已接收）。
   *
   * staging/compressing 是本地落盘/CPU 阶段的独立计数（`staged`），它会在推送
   * 开始前先跑到满值，随后网络计数从 0 重新爬升——同一行先「满了」再「重来」，
   * 读起来就是「上传了两遍、进度条跑了两次」。（issue #5）本地阶段改由阶段
   * 标签（缓冲中/压缩中）表达，进度条与字节行因此只跑一遍。 */
  function transferShownBytes(task: TransferTask): number {
    return task.transferred;
  }

  /** 精确字节数 tooltip：化解 5.9GB(十进制) vs 5.49GiB(二进制) 的口径困惑（issue #60）。 */
  function transferBytesTitle(task: TransferTask): string | undefined {
    if (!(task.size > 0)) return undefined;
    return `${transferShownBytes(task).toLocaleString()} / ${task.size.toLocaleString()} bytes`;
  }

  return {
    transferPercent,
    transferBarValue,
    transferShownBytes,
    transferBytesTitle,
  };
}
