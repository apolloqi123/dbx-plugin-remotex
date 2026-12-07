// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { useRemoteDesktopPanelCleanup } from "./useRemoteDesktopPanelCleanup";

function harness() {
  const isRemoteDesktopConnection = ref(false);
  const sftpPaneOpen = ref(false);
  const batchBarOpen = ref(false);
  const dockerPaneOpen = ref(false);
  const closeRightPanel = vi.fn(() => {
    sftpPaneOpen.value = false;
  });
  const closeDockerPane = vi.fn(() => {
    dockerPaneOpen.value = false;
  });
  useRemoteDesktopPanelCleanup({
    isRemoteDesktopConnection, sftpPaneOpen, batchBarOpen, dockerPaneOpen,
    closeRightPanel, closeDockerPane,
  });
  return { isRemoteDesktopConnection, sftpPaneOpen, batchBarOpen, dockerPaneOpen, closeRightPanel, closeDockerPane };
}

describe("remote desktop panel cleanup", () => {
  it("closes a restored right panel once the remote protocol is known", async () => {
    const state = harness();
    state.sftpPaneOpen.value = true;
    await nextTick();
    expect(state.closeRightPanel).not.toHaveBeenCalled();

    state.isRemoteDesktopConnection.value = true;
    await nextTick();
    expect(state.closeRightPanel).toHaveBeenCalledTimes(1);
    expect(state.sftpPaneOpen.value).toBe(false);
  });

  it("closes the panel when a restore reopens it after the protocol is known", async () => {
    const state = harness();
    state.isRemoteDesktopConnection.value = true;
    await nextTick();
    expect(state.closeRightPanel).not.toHaveBeenCalled();

    state.sftpPaneOpen.value = true;
    await nextTick();
    expect(state.closeRightPanel).toHaveBeenCalledTimes(1);
  });

  it("closes a residual container split", async () => {
    const state = harness();
    state.isRemoteDesktopConnection.value = true;
    state.dockerPaneOpen.value = true;
    await nextTick();
    expect(state.closeDockerPane).toHaveBeenCalledTimes(1);
    expect(state.dockerPaneOpen.value).toBe(false);
  });

  it("leaves SSH panels and the batch bar alone", async () => {
    const ssh = harness();
    ssh.sftpPaneOpen.value = true;
    ssh.batchBarOpen.value = true;
    ssh.dockerPaneOpen.value = true;
    await nextTick();
    expect(ssh.closeRightPanel).not.toHaveBeenCalled();
    expect(ssh.closeDockerPane).not.toHaveBeenCalled();
    expect(ssh.batchBarOpen.value).toBe(true);
  });

  it("closes the batch bar and container split for a remote desktop", async () => {
    const state = harness();
    state.isRemoteDesktopConnection.value = true;
    state.batchBarOpen.value = true;
    state.dockerPaneOpen.value = true;
    await nextTick();
    expect(state.batchBarOpen.value).toBe(false);
    expect(state.closeDockerPane).toHaveBeenCalledTimes(1);
  });
});
