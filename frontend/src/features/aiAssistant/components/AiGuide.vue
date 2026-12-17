<script setup lang="ts">
// AI 助手首次使用指引：三步聚光引导（输入区 / Agent 与模型 / 权限档）。
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { X } from "@lucide/vue";
import "./aiGuide.css";

const props = withDefaults(defineProps<{ t: (key: string) => string; offset?: number }>(), { offset: 0 });
const emit = defineEmits<{ (e: "done"): void; (e: "skip"): void }>();

const STEPS = [
  ["[data-guide='composer']", "aiPanel.title", "aiPanel.guide.b1"],
  ["[data-guide='agent']", "aiPanel.agent.menuTitle", "aiPanel.guide.b2"],
  ["[data-guide='mode']", "aiPanel.modeLabel", "aiPanel.guide.b3"],
] as const;

const root = ref<HTMLElement | null>(null);
const step = ref(0);
const spot = ref({ left: 0, top: 0, width: 0, height: 0 });
const current = computed(() => STEPS[step.value] ?? STEPS[0]);

function place() {
  const host = root.value?.parentElement;
  if (!host) return;
  const h = host.getBoundingClientRect();
  const r = host.querySelector(current.value[0])?.getBoundingClientRect();
  spot.value =
    r && r.width > 0
      ? { left: r.left - h.left - 4, top: r.top - h.top - 4, width: r.width + 8, height: r.height + 8 }
      : { left: 0, top: 0, width: 0, height: 0 };
}

function next() {
  if (step.value < STEPS.length - 1) {
    step.value += 1;
    void nextTick(place);
    return;
  }
  emit("done");
}

function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    emit("skip");
  }
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
  void nextTick(place);
});
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
  <div ref="root" class="aig" role="dialog" aria-modal="true" :aria-label="t('aiPanel.title')">
    <div
      class="aig-s"
      :style="{
        left: `${spot.left}px`,
        top: `${spot.top}px`,
        width: `${spot.width}px`,
        height: `${spot.height}px`,
      }"
    />
    <div class="aig-c">
      <div class="aig-h">
        <span>{{ offset + step + 1 }} / {{ offset + STEPS.length }}</span>
        <button class="icon-button compact" :title="t('close')" :aria-label="t('close')" @click="emit('skip')">
          <X :size="12" />
        </button>
      </div>
      <strong>{{ t(current[1]) }}</strong>
      <p>{{ t(current[2]) }}</p>
      <button class="aig-b" @click="next">
        {{ t(step === STEPS.length - 1 ? "aiPanel.toolStatus.ok" : "aiPanel.guide.next") }}
      </button>
    </div>
  </div>
</template>
