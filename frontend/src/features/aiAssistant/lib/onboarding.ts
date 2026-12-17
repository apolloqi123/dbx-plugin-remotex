// AI 助手首次使用引导的跨组件状态（工具条入口提示 → 面板功能引导）。
// 仅内存态：是否已读由 panelStore 的 ssh-ai-panel-guide 持久化。
import { ref } from "vue";
import { markAiGuideSeen, shouldShowAiGuide } from "./panelStore";

/** 连接建立后工具条上的「AI 助手入口」提示是否正在显示。 */
export const aiEntryIntroOpen = ref(false);
/** 入口步骤是否已完成（面板功能引导据此显示 2/4–4/4）。 */
export const aiEntryIntroDone = ref(false);

export function openAiEntryIntro(): void {
  if (aiEntryIntroDone.value || !shouldShowAiGuide()) return;
  aiEntryIntroOpen.value = true;
}

/** 点击入口或面板自行打开：进入面板功能引导（不标记已读）。 */
export function finishAiEntryIntro(): void {
  if (aiEntryIntroOpen.value) aiEntryIntroDone.value = true;
  aiEntryIntroOpen.value = false;
}

/** 连接断开/不可用时暂时隐藏，保留待展示状态。 */
export function hideAiEntryIntro(): void {
  aiEntryIntroOpen.value = false;
}

/** 跳过入口提示：整段首次引导视为已读。 */
export function dismissAiEntryIntro(): void {
  aiEntryIntroOpen.value = false;
  aiEntryIntroDone.value = false;
  markAiGuideSeen();
}

export function resetAiEntryIntro(): void {
  aiEntryIntroOpen.value = false;
  aiEntryIntroDone.value = false;
}
