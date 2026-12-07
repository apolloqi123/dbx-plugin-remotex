/**
 * Local viewport scrolling for the "cover" / "actual" VNC scale modes.
 *
 * In those modes the remote desktop can be larger than the pane, so part of
 * the canvas is clipped. The wheel and a few key chords pan the local holder
 * first; once an edge is reached the same input is forwarded to the remote.
 * Keeping the decision pure makes it testable without a DOM layout (happy-dom
 * reports zero sizes and cannot prove a scroll happened).
 */

/** Minimal scroll metrics read from the holder element. */
export interface ScrollViewport {
  scrollTop: number;
  scrollLeft: number;
  clientHeight: number;
  clientWidth: number;
  scrollHeight: number;
  scrollWidth: number;
}

export interface ScrollAxes {
  x: boolean;
  y: boolean;
}

/** 1px slack absorbs sub-pixel rounding in zoomed layouts. */
const EDGE_SLACK = 1;

/** Which axes the wheel should pan locally for this delta. */
export function localWheelAxes(viewport: ScrollViewport, deltaX: number, deltaY: number): ScrollAxes {
  const canScrollY = viewport.scrollHeight > viewport.clientHeight + EDGE_SLACK;
  const canScrollX = viewport.scrollWidth > viewport.clientWidth + EDGE_SLACK;
  const y =
    canScrollY &&
    ((deltaY < 0 && viewport.scrollTop > 0) ||
      (deltaY > 0 && viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - EDGE_SLACK));
  const x =
    canScrollX &&
    ((deltaX < 0 && viewport.scrollLeft > 0) ||
      (deltaX > 0 && viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - EDGE_SLACK));
  return { x, y };
}

/**
 * Local pan delta for an explicit pan chord (Alt + arrow / PageUp / PageDown /
 * Home / End). Returns null when the key is not a pan chord or the holder
 * cannot scroll that way, so the caller forwards it to the remote instead.
 *
 * Plain arrows are deliberately left to the remote desktop: a remote editor
 * uses them constantly, so panning is opt-in via Alt.
 */
export function localKeyPan(viewport: ScrollViewport, key: string, altKey: boolean): { x: number; y: number } | null {
  if (!altKey) return null;
  const pageY = Math.max(40, Math.round(viewport.clientHeight * 0.9));
  const pageX = Math.max(40, Math.round(viewport.clientWidth * 0.9));
  switch (key) {
    case "ArrowUp":
      return canScroll(viewport, 0, -1) ? { x: 0, y: -40 } : null;
    case "ArrowDown":
      return canScroll(viewport, 0, 1) ? { x: 0, y: 40 } : null;
    case "ArrowLeft":
      return canScroll(viewport, -1, 0) ? { x: -40, y: 0 } : null;
    case "ArrowRight":
      return canScroll(viewport, 1, 0) ? { x: 40, y: 0 } : null;
    case "PageUp":
      return canScroll(viewport, 0, -1) ? { x: 0, y: -pageY } : null;
    case "PageDown":
      return canScroll(viewport, 0, 1) ? { x: 0, y: pageY } : null;
    case "Home":
      return canScroll(viewport, 0, -1) ? { x: 0, y: -viewport.scrollTop } : null;
    case "End": {
      const remaining = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      return canScroll(viewport, 0, 1) ? { x: 0, y: Math.max(0, remaining) } : null;
    }
    default:
      return null;
  }
}

function canScroll(viewport: ScrollViewport, x: -1 | 0 | 1, y: -1 | 0 | 1): boolean {
  const axes = localWheelAxes(viewport, x, y);
  return axes.x || axes.y;
}
