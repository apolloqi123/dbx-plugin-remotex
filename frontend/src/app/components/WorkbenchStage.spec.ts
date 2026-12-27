// @vitest-environment happy-dom
// 终端底部遮挡回归：状态条与 AI 修复条必须是独立布局行（DOM 顺序在终端宿主
// 之后、非绝对定位），不再覆盖终端内容；AI 排查入口并入状态条。
import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import WorkbenchStage from "./WorkbenchStage.vue";
import stageSource from "./WorkbenchStage.vue?raw";

const baseProps = {
  t: (key: string) => key,
  terminalDragActive: false,
  commandMarker: { installed: true, active: false, command: "vsm", exitCode: 127, durationMs: 0, cwd: "/root" },
  gutterPaneVisible: false,
  wallpaperActive: false,
  terminalTransferBusy: false,
  gutterPaneStyle: {},
  wallpaperDataUrl: "",
  wallpaperOpacity: 50,
  gutterVisible: false,
  gutterRows: [],
  gutterWidth: 0,
  terminalBellFlash: false,
  actionLinkHint: null,
  terminalDiagVisible: false,
  terminalDiag: { keys: 0, sends: 0, acks: 0, errors: 0, swallowed: 0 },
  aiFixBar: { command: "vsm", exitCode: 127 },
  aiFixBarStyle: { bottom: "40px" },
  isRdpConnection: false,
  isVncConnection: false,
  localUiMode: false,
  dragActive: false,
  sftpViewVisible: false,
  commandMarkerDetails: "",
  commandMarkerElapsed: null,
  agentRunning: null,
  formatCommandDuration: () => "0ms",
  panelMetricsVisible: false,
  panelMetricsFailed: false,
  panelCpuPercent: null,
  panelMemPercent: null,
  panelNetRates: null,
  panelMetricsErrorTitle: "",
};

describe("WorkbenchStage bottom status rows", () => {
  it("renders the AI fix action inside the command marker row instead of a floating overlay", () => {
    const wrapper = mount(WorkbenchStage, { props: baseProps });
    expect(wrapper.find(".terminal-ai-fix").exists()).toBe(false);
    const marker = wrapper.find(".terminal-command-marker");
    expect(marker.exists()).toBe(true);
    expect(marker.find(".marker-ai-fix .terminal-ai-fix-btn").exists()).toBe(true);
    expect(marker.find(".marker-ai-fix .terminal-ai-fix-close").exists()).toBe(true);
    // 修复条不再携带锚点定位样式（状态条是布局行）。
    expect(marker.attributes("style")).toBeUndefined();
  });

  it("falls back to a static layout row when the session has no OSC 633 marker", () => {
    const wrapper = mount(WorkbenchStage, {
      props: { ...baseProps, commandMarker: { ...baseProps.commandMarker, installed: false } },
    });
    const row = wrapper.find(".terminal-ai-fix");
    expect(row.exists()).toBe(true);
    // 组件把修复条样式改为 relative 独立行：源码守卫确认不再 absolute 定位。
    expect(stageSource).toMatch(/\.terminal-ai-fix \{[^}]*position: relative;/);
  });

  it("emits fix and dismiss actions from the merged marker controls", async () => {
    const wrapper = mount(WorkbenchStage, { props: baseProps });
    await wrapper.find(".terminal-ai-fix-btn").trigger("click");
    await wrapper.find(".terminal-ai-fix-close").trigger("click");
    expect(wrapper.emitted("fix-with-ai")).toHaveLength(1);
    expect(wrapper.emitted("dismiss-fix")).toHaveLength(1);
  });
});
