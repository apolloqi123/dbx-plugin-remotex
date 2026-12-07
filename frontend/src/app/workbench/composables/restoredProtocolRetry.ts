import { readCachedConnectionProtocol } from "../../../features/connections/lib/connectionProtocolCache";

/**
 * 恢复态标签不重开会话，但连接协议仍要解析：VNC/RDP 恢复标签的右栏与
 * SSH 入口门控依赖它。先读本机缓存（宿主重启后 sidecar 可能还没重新
 * 暂存协议），未命中再查询；仍为空则做有界后台重试。
 */
export interface RestoredProtocolRetry {
  connectionId: string;
  isDisposed: () => boolean;
  /** 重试是跨 await 的后台任务：写回前确认仍在同一连接上。 */
  isCurrent?: () => boolean;
  resolve: (connectionId: string, bootRestore: boolean) => Promise<{ protocol: string }>;
  apply: (protocol: string) => void;
  attempts?: number;
  delayMs?: number;
}

function stillActive(options: RestoredProtocolRetry): boolean {
  return !options.isDisposed() && (options.isCurrent?.() ?? true);
}

export async function resolveRestoredConnectionProtocol(options: RestoredProtocolRetry): Promise<void> {
  const cached = readCachedConnectionProtocol(options.connectionId);
  if (cached) {
    options.apply(cached);
    // 缓存可能过期（同一 connectionId 的协议可被宿主改掉）：命中后仍做一次
    // 短后台复核，权威答案不同时覆盖。
    void retryRestoredConnectionProtocol({ ...options, attempts: 4 });
    return;
  }
  const stored = await options.resolve(options.connectionId, true);
  if (!stillActive(options)) return;
  if (stored.protocol) {
    options.apply(stored.protocol);
    return;
  }
  void retryRestoredConnectionProtocol(options);
}

export async function retryRestoredConnectionProtocol(options: RestoredProtocolRetry): Promise<void> {
  const { connectionId, resolve, apply } = options;
  const attempts = options.attempts ?? 12;
  const delayMs = options.delayMs ?? 1000;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await new Promise((done) => setTimeout(done, delayMs));
    if (!stillActive(options)) return;
    const stored = await resolve(connectionId, false);
    if (!stillActive(options)) return;
    if (stored.protocol) {
      apply(stored.protocol);
      return;
    }
  }
}
