// Ported from OpenClaw v2026.9.5 components/anchored-overlay.ts (MIT).
import WaPopup from "@awesome.me/webawesome/dist/components/popup/popup.js";

type AnchoredOverlaySide = "top" | "bottom";
type AnchoredOverlayOptions = {
  alignment?: "start" | "end";
  anchor?: Element;
};

const VIEWPORT_MARGIN = 8;
const VIEWPORT_SIDE_MARGIN = 12;

export function syncAnchoredOverlay(
  details: HTMLDetailsElement,
  preferredSide: AnchoredOverlaySide,
  options: AnchoredOverlayOptions = {},
): void {
  const anchor = details.querySelector<HTMLElement>(":scope > summary");
  const popup = details.querySelector<WaPopup>(":scope > wa-popup[data-anchored-overlay]");
  if (!anchor || !popup) {
    return;
  }
  configureAnchoredPopup(popup, options.anchor ?? anchor, preferredSide, options.alignment);
  popup.active = details.open;
}

/** Keep a picker's reference inside the visible viewport when the real trigger moves below an IME.
 * Web Awesome shifts top/bottom popups horizontally only; an offscreen reference otherwise leaves the menu clipped. */
export function pickerAnchorInViewport(
  rect: Pick<DOMRect, "x" | "y" | "width" | "height">,
  viewport: { offsetTop: number; height: number },
): DOMRect {
  const minimum = viewport.offsetTop + VIEWPORT_MARGIN;
  const maximum = Math.max(minimum, viewport.offsetTop + viewport.height - VIEWPORT_MARGIN);
  const top = Math.max(minimum, Math.min(rect.y, maximum));
  const bottom = Math.max(top, Math.min(rect.y + rect.height, maximum));
  return { x: rect.x, y: top, width: rect.width, height: bottom - top,
    top, bottom, left: rect.x, right: rect.x + rect.width,
    toJSON: () => ({ x: rect.x, y: top, width: rect.width, height: bottom - top }) };
}

/** Preserve a real anchor's position-only movement for an open picker using a virtual reference.
 * Idle frames read one rect and do no popup work; the caller cancels on close and disconnect. */
export function observePickerAnchor(trigger: Element, reposition: () => void): () => void {
  let previous = trigger.getBoundingClientRect();
  let active = true;
  let frame = 0;
  const stop = () => { active = false; window.cancelAnimationFrame(frame); frame = 0; };
  const update = () => {
    frame = 0;
    if (!active) return;
    if (!trigger.isConnected) { stop(); return; }
    const rect = trigger.getBoundingClientRect();
    if (rect.x !== previous.x || rect.y !== previous.y || rect.width !== previous.width || rect.height !== previous.height) {
      previous = rect;
      reposition();
    }
    if (active) frame = window.requestAnimationFrame(update);
  };
  frame = window.requestAnimationFrame(update);
  return stop;
}

/**
 * The library's own placement box — `<ui-popover-content>` — as this module drives it: the props its placement reads, and
 * the anchor it hangs off. Only the props are named, so a Node test hands it a plain object and the geometry is proven
 * without the library.
 */
export type AnchoredPopoverContent = {
  anchor?: Element | string | null;
  side?: AnchoredOverlaySide;
  align?: "start" | "end";
  sideOffset?: number;
  alignOffset?: number;
  collisionPadding?: number;
};

/**
 * A measured box pinned where Web Awesome's `distance`/`skidding` put the Run status panel, in the library's own names.
 *
 * `overlap` is how much of the anchor the box covers along the main axis: the anchor's own height, so the panel's top
 * lands on the trigger's top as the pill did. `skid` is the cross-axis travel towards the alignment's edge — the gap
 * from the trigger's right edge to the actions group's fixed one — so the box's right edge travels to that group. The
 * library counts `align-offset` *inwards* from the edge it aligns to, so it is the negative of Web Awesome's skidding;
 * both are the same measured number, with their sign belonging to each overlay rather than to the caller.
 */
export function configureAnchoredPopover(
  content: AnchoredPopoverContent,
  options: {
    /** The element the panel hangs off: the trigger's own box, not a wrapper around it. */
    anchor: Element;
    preferredSide: AnchoredOverlaySide;
    alignment: "start" | "end";
    overlap: number;
    skid: number;
  },
): void {
  content.anchor = options.anchor;
  content.side = options.preferredSide;
  content.align = options.alignment;
  content.collisionPadding = VIEWPORT_MARGIN;
  // `0 - value` rather than `-value`: a zero measurement is the number zero, never a negative one no comparison expects.
  content.sideOffset = Number.isFinite(options.overlap) ? 0 - options.overlap : 0;
  content.alignOffset = Number.isFinite(options.skid) ? 0 - options.skid : 0;
}

/** Shared popup geometry; the caller owns opening, focus, and dismissal. */
export function configureAnchoredPopup(
  popup: WaPopup,
  anchor: Element | { getBoundingClientRect(): DOMRect },
  preferredSide: AnchoredOverlaySide,
  alignment: "start" | "end" = "start",
): void {
  popup.anchor = anchor;
  popup.placement = `${preferredSide}-${alignment}`;
  popup.boundary = "viewport";
  popup.distance = 6;
  popup.flip = true;
  popup.flipPadding = VIEWPORT_MARGIN;
  popup.shift = true;
  popup.shiftPadding = VIEWPORT_SIDE_MARGIN;
  popup.autoSize = "vertical";
  popup.autoSizePadding = VIEWPORT_MARGIN;
}
