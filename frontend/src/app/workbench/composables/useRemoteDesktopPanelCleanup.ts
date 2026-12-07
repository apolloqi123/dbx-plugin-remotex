import { watch, type Ref } from "vue";

/**
 * RDP/VNC 都是纯画布会话：不渲染 SFTP/指标右栏、SSH 批量发送栏与容器分屏。
 *
 * 收起动作同时监听多个来源，避免只依赖协议状态翻转的时序：
 * - `isRemoteDesktopConnection` 变 true（协议查询/会话激活）；
 * - `sftpPaneOpen` / `batchBarOpen` / `dockerPaneOpen` 被恢复态或同 tab 的
 *   SSH 状态重新打开。
 *
 * 25% 的右栏让宽由 `sftpPaneOpen` 驱动，单靠模板隐藏面板仍会留下空白分栏，
 * 所以必须真正调用 `closeRightPanel()`（它同时停掉指标轮询并落盘）。
 */
export function useRemoteDesktopPanelCleanup(options: {
  isRemoteDesktopConnection: Ref<boolean>;
  sftpPaneOpen: Ref<boolean>;
  batchBarOpen: Ref<boolean>;
  dockerPaneOpen: Ref<boolean>;
  closeRightPanel: () => void;
  closeDockerPane: () => void;
}) {
  const {
    isRemoteDesktopConnection, sftpPaneOpen, batchBarOpen, dockerPaneOpen,
    closeRightPanel, closeDockerPane,
  } = options;

  watch(
    [isRemoteDesktopConnection, sftpPaneOpen, batchBarOpen, dockerPaneOpen],
    ([remoteDesktop, panel, batch, docker]) => {
      if (!remoteDesktop) return;
      if (panel) closeRightPanel();
      if (batch) batchBarOpen.value = false;
      if (docker) closeDockerPane();
    },
    { immediate: true },
  );
}
