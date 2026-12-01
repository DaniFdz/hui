/**
 * The overlay box an anchored panel is drawn in: the SDK's `<ui-popover>` with `<ui-popover-content>` inside it at or above
 * the overlay floor (`support.ts`), and Web Awesome's `<wa-popover>` below it.
 *
 * HUI keeps the panel and every behaviour it has: this module draws only the box around the caller's own panel, and names
 * the four points of an open the caller hangs its paint on. Below the floor those are Web Awesome's own events
 * (`wa-show`, `wa-after-show`, `wa-hide`, `wa-after-hide`), which report a whole open; above it the library reports an
 * open with `openchange`/`openchangecomplete`, and the caller opens it itself — a controlled `open` write reports nothing —
 * so `onShow` above the floor is the press the caller already handled, and these events carry the dismissals and the
 * landing.
 *
 * Two things the SDK box needs and Web Awesome's brings itself:
 *
 * - `final-focus="none"`: HUI owns the focus return, because its close folds the box back into the pill before the panel is
 *   taken off screen. The pill is not painted while the panel is out, and a box that focused it mid-fold would land on a
 *   hidden control — the library would then walk its focus chain past it to a neighbouring header control instead. HUI
 *   returns the focus once the fold has landed and the pill is painted again, which is where Web Awesome's own return
 *   lands today.
 * - no `hidden` and no `open` written from a render: the library mounts, unmounts and places the content, and a streamed
 *   frame must not write what it owns.
 *
 * The content carries the dialog role, so it is the box's accessible name: a caller whose panel is its own card passes
 * `label`, and the panel stops being a second dialog inside it.
 */
import { html, type TemplateResult } from "lit";

/** Which overlay draws the box: the library's above the overlay floor, Web Awesome's below it. */
export type PopoverMode = "wa" | "sdk";

/**
 * Marks the library's box, so a page can find the ones that are open. The library's popover is not a singleton the way Web
 * Awesome's is — two can be open at once — so a caller that had one closes the others itself, through their own dismissal.
 */
export const ANCHORED_POPOVER_ATTR = "data-anchored-popover";

/** The four points of an open either box reports, and the panel the caller drew inside it. */
export type PopoverBoxOptions = {
  /** The overlay's own id: a view names it to find the box again, and it names the panel it holds. */
  id: string;
  /** The pill's id: Web Awesome's `for`, and the element the library anchors on. */
  triggerId: string;
  /** The host's `class`, so the box is the one the caller's stylesheet draws. */
  className: string;
  /** The dialog's name above the floor, where the library's own content is the dialog. */
  label: string;
  /** The caller's panel, drawn inside the box on either path. */
  panel: TemplateResult;
  /** The panel is out, before the box has placed it: the caller pins the box and hides the panel here. */
  onShow: () => void;
  /** The box has placed and shown the panel. */
  onAfterShow: () => void;
  /** The box was asked to close; the event is cancelable, and a caller that draws the close itself cancels it. */
  onHide: (event: Event) => void;
  /** The box is done taking the panel off screen. */
  onAfterHide: () => void;
};

/**
 * The box around `options.panel`. The caller's class is the box's, so the same stylesheet draws either path's overlay, and
 * the panel inside keeps its own.
 */
export function popoverBox(mode: PopoverMode, options: PopoverBoxOptions): TemplateResult {
  if (mode === "wa") {
    return html`<wa-popover
      id=${options.id}
      class=${options.className}
      for=${options.triggerId}
      placement="bottom-end"
      without-arrow
      @wa-show=${options.onShow}
      @wa-after-show=${options.onAfterShow}
      @wa-hide=${options.onHide}
      @wa-after-hide=${options.onAfterHide}
    >
      ${options.panel}
    </wa-popover>`;
  }
  return html`<ui-popover
    id=${options.id}
    class=${options.className}
    ${ANCHORED_POPOVER_ATTR}
    @openchange=${(event: Event) => {
      // The library reports both directions of a change it is asked for; an open it was never asked for has no event.
      if ((event as CustomEvent<{ value?: unknown }>).detail?.value === true) options.onShow();
      else options.onHide(event);
    }}
    @openchangecomplete=${(event: Event) => {
      if ((event as CustomEvent<{ value?: unknown }>).detail?.value === false) options.onAfterHide();
      else options.onAfterShow();
    }}
  >
    <ui-popover-content class=${`${options.className}__content`} aria-label=${options.label} final-focus="none">
      ${options.panel}
    </ui-popover-content>
  </ui-popover>`;
}

/** The tag an element must be for a mode's box, so a view can tell which overlay a render drew before it has upgraded. */
export function popoverTag(mode: PopoverMode): string {
  return mode === "sdk" ? "ui-popover" : "wa-popover";
}

