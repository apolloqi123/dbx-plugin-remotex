// 工具条图标拖动排序 + 键盘移动 + 顺序持久化。
// 使用指针事件而非原生 HTML5 DnD：拖动过程中实时重排，兼容桌面 WebView，
// 且不会把按钮点击误当成拖放失败。顺序仅在 pointerup 时写盘。

import { computed, onBeforeUnmount, ref } from "vue";
import { loadToolbarOrder, moveToolbarKey, saveToolbarOrder } from "../../lib/toolbarOrder";

interface PointerDrag {
  key: string;
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  markup: string;
  initialOrder: string[];
  active: boolean;
  changed: boolean;
  ghost: HTMLElement | null;
}

export function useToolbarDrag(isVisible: (key: string) => boolean) {
  const toolbarOrder = ref<string[]>(loadToolbarOrder());
  const visibleToolbarKeys = computed(() => toolbarOrder.value.filter(isVisible));
  const dragKey = ref<string | null>(null);
  const toolbarActionsEl = ref<HTMLElement | null>(null);
  let pointerDrag: PointerDrag | null = null;
  let suppressClick = false;

  function reorderAt(drag: PointerDrag, clientX: number) {
    const items = Array.from(
      toolbarActionsEl.value?.querySelectorAll<HTMLElement>(".toolbar-item[data-toolbar-key]") ?? [],
    ).filter((el) => el.dataset.toolbarKey !== drag.key);
    if (!items.length) return;
    let target = "";
    let after = false;
    for (const el of items) {
      const rect = el.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) {
        target = el.dataset.toolbarKey ?? "";
        break;
      }
    }
    if (!target) {
      target = items[items.length - 1].dataset.toolbarKey ?? "";
      after = true;
    }
    if (!target) return;
    const next = moveToolbarKey(toolbarOrder.value, drag.key, target, after);
    if (next.join("|") !== toolbarOrder.value.join("|")) {
      toolbarOrder.value = next;
      drag.changed = true;
    }
  }

  function onDragClick(event: MouseEvent) {
    if (!suppressClick) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onItemPointerDown(event: PointerEvent, key: string) {
    if ((event.target as HTMLElement | null)?.closest?.(".ai-entry")) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!event.isPrimary || visibleToolbarKeys.value.length < 2) return;
    const source = event.currentTarget as HTMLElement;
    const rect = source.getBoundingClientRect();
    pointerDrag = {
      key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      markup: source.innerHTML,
      initialOrder: toolbarOrder.value.slice(),
      active: false,
      changed: false,
      ghost: null,
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
  }

  function onPointerMove(event: PointerEvent) {
    const drag = pointerDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
      drag.active = true;
      dragKey.value = drag.key;
    }
    event.preventDefault();
    if (!drag.ghost) {
      const ghost = document.createElement("div");
      ghost.className = "toolbar-item toolbar-drag-ghost";
      ghost.style.width = `${drag.width}px`;
      ghost.style.height = `${drag.height}px`;
      ghost.innerHTML = drag.markup;
      document.body.appendChild(ghost);
      drag.ghost = ghost;
    }
    drag.ghost.style.left = `${event.clientX - drag.offsetX}px`;
    drag.ghost.style.top = `${event.clientY - drag.offsetY}px`;
    reorderAt(drag, event.clientX);
  }

  function onPointerUp(event: PointerEvent) {
    if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
    finishDrag(true);
  }

  function onPointerCancel(event: PointerEvent) {
    if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
    finishDrag(false);
  }

  function finishDrag(commit: boolean) {
    const drag = pointerDrag;
    if (!drag) return;
    if (drag.active) {
      if (drag.changed) {
        if (commit) saveToolbarOrder(toolbarOrder.value);
        else toolbarOrder.value = drag.initialOrder;
        // 只有真正改变了顺序才吞掉拖拽结束后紧跟的那一次 click。
        suppressClick = true;
        window.addEventListener("click", onDragClick, true);
        window.setTimeout(() => {
          suppressClick = false;
          window.removeEventListener("click", onDragClick, true);
        }, 0);
      }
      drag.ghost?.remove();
      dragKey.value = null;
    }
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    pointerDrag = null;
  }

  onBeforeUnmount(() => finishDrag(false));

  /** 键盘替代：聚焦工具条按钮后 Alt+←/→ 在当前可见项中移动。 */
  function onToolbarKeydown(event: KeyboardEvent, key: string) {
    if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    if ((event.target as HTMLElement | null)?.closest("input, textarea, [contenteditable='true']")) return;
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const visible = visibleToolbarKeys.value;
    const index = visible.indexOf(key);
    const target = visible[index + delta];
    if (index < 0 || !target) return;
    event.preventDefault();
    const next = moveToolbarKey(toolbarOrder.value, key, target, delta > 0);
    toolbarOrder.value = next;
    saveToolbarOrder(next);
  }

  return { dragKey, toolbarActionsEl, visibleToolbarKeys, onItemPointerDown, onToolbarKeydown };
}
