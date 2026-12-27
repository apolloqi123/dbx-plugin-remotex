<script setup lang="ts">
// AI 助手空对话欢迎页：顶部品牌区（标记 + kicker + 标题 + 说明）+ 建议卡片网格。
// 整块靠上排布（不再悬在大片空白正中）；卡片带语义色图标、标题、描述与箭头，
// 颜色全部取自宿主桥接令牌，深浅主题共用同一套规则。
import { computed } from "vue";
import { ArrowUpRight, Bot, HardDrive, Network, ServerCrash, Sparkles } from "@lucide/vue";

const props = defineProps<{
  t: (key: string) => string;
  /** 无模型 / 无会话 / 忙碌时禁用建议卡片。 */
  disabled: boolean;
}>();

const emit = defineEmits<{ (e: "pick", text: string): void }>();

const suggestions = computed(() => [
  {
    id: "disk",
    icon: HardDrive,
    title: props.t("aiPanel.suggestion.diskTitle"),
    desc: props.t("aiPanel.suggestion.diskDesc"),
    text: props.t("aiPanel.suggestion.disk"),
  },
  {
    id: "services",
    icon: ServerCrash,
    title: props.t("aiPanel.suggestion.servicesTitle"),
    desc: props.t("aiPanel.suggestion.servicesDesc"),
    text: props.t("aiPanel.suggestion.services"),
  },
  {
    id: "ports",
    icon: Network,
    title: props.t("aiPanel.suggestion.portsTitle"),
    desc: props.t("aiPanel.suggestion.portsDesc"),
    text: props.t("aiPanel.suggestion.ports"),
  },
]);
</script>

<template>
  <div class="ai-empty">
    <div class="ai-empty-hero">
      <span class="ai-empty-emblem">
        <Bot :size="20" />
        <Sparkles class="ai-empty-spark" :size="9" />
      </span>
      <div class="ai-empty-copy">
        <p class="ai-empty-kicker">{{ t("aiPanel.emptyKicker") }}</p>
        <p class="ai-empty-lead">{{ t("aiPanel.emptyTitle") }}</p>
        <p class="ai-empty-sub">{{ t("aiPanel.emptyBody") }}</p>
      </div>
    </div>
    <div class="ai-suggestions">
      <p class="ai-suggestions-label">{{ t("aiPanel.suggestionsLabel") }}</p>
      <button
        v-for="suggestion in suggestions"
        :key="suggestion.id"
        class="ai-suggestion"
        :class="`is-${suggestion.id}`"
        :disabled="disabled"
        @click="emit('pick', suggestion.text)"
      >
        <span class="ai-suggestion-icon">
          <component :is="suggestion.icon" :size="14" />
        </span>
        <span class="ai-suggestion-copy">
          <span class="ai-suggestion-title">{{ suggestion.title }}</span>
          <span class="ai-suggestion-desc">{{ suggestion.desc }}</span>
        </span>
        <ArrowUpRight class="ai-suggestion-arrow" :size="13" />
      </button>
    </div>
  </div>
</template>

<style scoped src="./aiEmptyState.css"></style>
