// 连接协议按 connectionId 缓存（本机持久层）。
//
// 真实宿主推给 webview 的连接上下文缺 external_config.protocol，权威协议
// 只能向 sidecar 的 `connection/protocol` 查询；恢复态标签在宿主重启后不
// 重开会话，sidecar 可能还没重新暂存协议，查询窗口（约 1s）内为空。
// 这里把每次成功解析出的协议记下来，恢复时先读缓存，保证 VNC/RDP 的
// 连接级门控（右栏/SSH 入口）在重启后仍然成立。
import { pluginStore } from "../../../shared/lib/pluginStore";

export const CONNECTION_PROTOCOLS_KEY = "remotex-connection-protocols";

type ProtocolMap = Record<string, string>;

function readMap(): ProtocolMap {
  try {
    const raw = pluginStore.getItem(CONNECTION_PROTOCOLS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: ProtocolMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function readCachedConnectionProtocol(connectionId: string): string {
  if (!connectionId) return "";
  return readMap()[connectionId] ?? "";
}

export function cacheConnectionProtocol(connectionId: string, protocol: string): void {
  if (!connectionId || !protocol) return;
  try {
    const map = readMap();
    if (map[connectionId] === protocol) return;
    map[connectionId] = protocol;
    pluginStore.setItem(CONNECTION_PROTOCOLS_KEY, JSON.stringify(map));
  } catch {
    // 缓存失败不影响本次路由：只是下次恢复少一条线索。
  }
}
