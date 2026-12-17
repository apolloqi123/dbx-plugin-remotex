<script setup lang="ts">
// 上下文附件芯片：输入区（可移除）与用户消息（只读）共用。
import { FileText, Sparkles, X } from "@lucide/vue";
import type { AiAttachment } from "../lib/types";

defineProps<{
  t: (key: string, values?: Record<string, string | number>) => string;
  attachments: AiAttachment[];
  removable?: boolean;
}>();

const emit = defineEmits<{ (e: "remove", attachment: AiAttachment): void }>();
</script>

<template>
  <div class="ai-attachment-chips">
    <span
      v-for="attachment in attachments"
      :key="`${attachment.kind}:${attachment.path}`"
      class="ai-attachment-chip"
      :class="`is-${attachment.kind}`"
      :title="attachment.path"
    >
      <Sparkles v-if="attachment.kind === 'skill'" :size="10" />
      <FileText v-else :size="10" />
      <span class="ai-attachment-name">{{ attachment.name }}</span>
      <button
        v-if="removable"
        class="ai-attachment-remove"
        :title="t('aiComposer.attachments.remove')"
        :aria-label="t('aiComposer.attachments.remove')"
        @click="emit('remove', attachment)"
      >
        <X :size="9" />
      </button>
    </span>
  </div>
</template>

<style scoped>
.ai-attachment-chips {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  gap: 4px;
}
.ai-attachment-chip {
  display: inline-flex;
  max-width: 100%;
  min-width: 0;
  align-items: center;
  gap: 4px;
  border: 1px solid color-mix(in srgb, var(--border) 85%, transparent);
  border-radius: 5px;
  background: color-mix(in srgb, var(--foreground) 4%, transparent);
  color: var(--muted-foreground);
  padding: 2px 5px;
  font-size: 10px;
  line-height: 1.4;
}
.ai-attachment-chip.is-skill {
  border-color: color-mix(in srgb, var(--primary) 35%, var(--border));
  color: color-mix(in srgb, var(--primary) 80%, var(--foreground));
}
.ai-attachment-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-attachment-remove {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: inherit;
}
.ai-attachment-remove:hover {
  background: color-mix(in srgb, var(--foreground) 10%, transparent);
  color: var(--foreground);
}
</style>
