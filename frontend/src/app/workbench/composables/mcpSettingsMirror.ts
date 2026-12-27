// MCP 设置镜像（存储迁移批 1，IMPL_PLAN_STORAGE_SYNC）：sidecar 在 MCP serve
// 时直接消费 mcp-settings.json，pluginStore 里只存「云同步载荷」。启动时：
// store 缺失 → 从 sidecar persisted 值播种；存在但与 sidecar 不一致（云同步
// 恢复后）→ 把 store 推回 sidecar。set 是部分更新，localTransferRoot 由
// sidecar 保留，不进镜像。保存侧的双写在 SettingsDialog.saveMcpSettings。
import {
  extractMcpSettingsMirror,
  loadMcpSettingsMirror,
  mcpSettingsMirrorEquals,
  persistMcpSettingsMirror,
} from "../../../features/settings/lib/settingsModel";

export async function syncMcpSettingsMirror() {
  const stored = loadMcpSettingsMirror();
  try {
    const remote = extractMcpSettingsMirror(await window.dbxPlugin.invoke<unknown>("mcp/settings/get", {}));
    if (stored === null) {
      persistMcpSettingsMirror(remote);
      return;
    }
    if (!mcpSettingsMirrorEquals(stored, remote)) {
      await window.dbxPlugin.invoke("mcp/settings/set", {
        maxReadBytes: stored.maxReadBytes,
        maxUploadBytes: stored.maxUploadBytes,
        maxDownloadBytes: stored.maxDownloadBytes,
        execPermissionMode: stored.execPermissionMode,
        connectionScope: stored.connectionScope,
      });
    }
  } catch {
    // sidecar 不可用（旧版/降级）：跳过，下次启动重试。
  }
}
