<script setup lang="ts">
// AI 助手空对话欢迎页：居中的细线显示器图标 + 标题 + 副标题 + 三条轻描边建议。
// 极简风：图标容器只有细边框与略深底色，建议条目无填充、常规字重、右侧细箭头；
// 颜色全部取自宿主桥接令牌，深浅主题共用同一套规则。
import { computed } from "vue";
import { ArrowRight, Monitor } from "@lucide/vue";

const props = defineProps<{
  t: (key: string) => string;
  /** 无模型 / 无会话 / 忙碌时禁用建议条目。 */
  disabled: boolean;
}>();

const emit = defineEmits<{ (e: "pick", text: string): void }>();

const suggestions = computed(() => [
  { id: "disk", text: props.t("aiPanel.suggestion.disk") },
  { id: "services", text: props.t("aiPanel.suggestion.services") },
  { id: "ports", text: props.t("aiPanel.suggestion.ports") },
]);
</script>

<template>
  <div class="ai-empty">
    <div class="ai-empty-hero">
      <span class="ai-empty-emblem">
        <Monitor :size="22" :stroke-width="1.5" />
      </span>
      <p class="ai-empty-lead">{{ t("aiPanel.emptyTitle") }}</p>
      <p class="ai-empty-sub">{{ t("aiPanel.emptyBody") }}</p>
    </div>
    <div class="ai-suggestions">
      <button
        v-for="suggestion in suggestions"
        :key="suggestion.id"
        class="ai-suggestion"
        :class="`is-${suggestion.id}`"
        :disabled="disabled"
        @click="emit('pick', suggestion.text)"
      >
        <span class="ai-suggestion-text">{{ suggestion.text }}</span>
        <ArrowRight class="ai-suggestion-arrow" :size="16" :stroke-width="1.5" />
      </button>
    </div>
  </div>
</template>

<style scoped src="./aiEmptyState.css"></style>
