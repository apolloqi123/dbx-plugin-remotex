// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  aiEntryIntroDone,
  aiEntryIntroOpen,
  dismissAiEntryIntro,
  finishAiEntryIntro,
  hideAiEntryIntro,
  openAiEntryIntro,
  resetAiEntryIntro,
} from "./onboarding";
import { AI_GUIDE_STORE_KEY, AI_GUIDE_VERSION, shouldShowAiGuide } from "./panelStore";
import { pluginStore } from "../../../shared/lib/pluginStore";

beforeEach(() => {
  pluginStore.removeItem(AI_GUIDE_STORE_KEY);
  resetAiEntryIntro();
});

afterEach(() => {
  pluginStore.removeItem(AI_GUIDE_STORE_KEY);
  resetAiEntryIntro();
});

describe("AI assistant onboarding flow", () => {
  it("tracks the toolbar entry step before handing off to the panel guide", () => {
    openAiEntryIntro();
    expect(aiEntryIntroOpen.value).toBe(true);
    expect(aiEntryIntroDone.value).toBe(false);
    finishAiEntryIntro();
    expect(aiEntryIntroOpen.value).toBe(false);
    expect(aiEntryIntroDone.value).toBe(true);
    // Not marked seen yet: panel feature steps still need to be completed.
    expect(shouldShowAiGuide()).toBe(true);
    openAiEntryIntro();
    expect(aiEntryIntroOpen.value).toBe(false);
  });

  it("hides temporarily without consuming the guide", () => {
    openAiEntryIntro();
    hideAiEntryIntro();
    expect(aiEntryIntroOpen.value).toBe(false);
    expect(aiEntryIntroDone.value).toBe(false);
    expect(shouldShowAiGuide()).toBe(true);
    openAiEntryIntro();
    expect(aiEntryIntroOpen.value).toBe(true);
  });

  it("dismissing the entry step skips the whole onboarding", () => {
    openAiEntryIntro();
    dismissAiEntryIntro();
    expect(aiEntryIntroOpen.value).toBe(false);
    expect(aiEntryIntroDone.value).toBe(false);
    expect(pluginStore.getItem(AI_GUIDE_STORE_KEY)).toBe(String(AI_GUIDE_VERSION));
    expect(shouldShowAiGuide()).toBe(false);
    openAiEntryIntro();
    expect(aiEntryIntroOpen.value).toBe(false);
  });
});
