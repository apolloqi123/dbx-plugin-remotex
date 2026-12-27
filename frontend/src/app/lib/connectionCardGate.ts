/**
 * SSH/连接卡片可见性：恢复态标签（宿主重启后不重开会话）必须保留重连入口。
 *
 * 注意不要按“连接级协议”隐藏卡片：VNC/RDP 连接恢复后会话尚未激活
 * （isVncMode/isRdpMode=false），隐藏卡片会让标签变成空白且无法重连。
 * 只在对应会话真正激活时让位给画布/状态覆盖层。
 */
export interface ConnectionCardGate {
  panelSurface: boolean;
  /** No-session home page: never stack the connection card on the welcome screen. */
  homeMode?: boolean;
  terminalState: "connecting" | "connected" | "disconnected" | "error";
  isLocalMode: boolean;
  localShellRestored: boolean;
  isSerialMode: boolean;
  isTelnetMode: boolean;
  isVncMode: boolean;
  isRdpMode: boolean;
  /** RDP 有独立的状态覆盖层；只有它回到 idle（非激活/已关闭）时才借用通用卡。 */
  isRdpConnection: boolean;
  rdpIdle: boolean;
  reconnectPending: boolean;
}

export function shouldShowConnectionCard(gate: ConnectionCardGate): boolean {
  if (gate.homeMode) return false;
  const deadState = gate.terminalState === "error" || gate.terminalState === "disconnected";
  // Without a panel surface the card is always the connection status surface;
  // with a panel (dock) only dead states need it.
  if (!(!gate.panelSurface || deadState)) return false;
  if (gate.isLocalMode || gate.localShellRestored) return false;
  if (gate.isSerialMode || gate.isTelnetMode) return false;
  if (gate.isVncMode || gate.isRdpMode) return false;
  // RDP 的 connecting/closed 由 RDP 状态覆盖层负责（含失败重连）；只有它
  // 回到 idle（恢复态或用户主动关闭）才显示通用卡片。
  if (gate.isRdpConnection && !gate.rdpIdle) return false;
  if (gate.terminalState === "connected" || gate.reconnectPending) return false;
  return true;
}
