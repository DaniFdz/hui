/**
 * HUI-styled tooltips for any element with `data-hui-tooltip`.
 *
 * One delegated controller, reusing the badge hovercard lifecycle: it opens on
 * pointer hover or keyboard focus, shows the card in the top layer so scrolling
 * table containers cannot clip it, and closes on leave, Escape or click. Touch
 * pointers never open it. Disabled buttons receive no pointer events, so wrap
 * them in an element that carries the attribute.
 *
 * Which controller draws the card depends on the browser: one above the
 * Popover API floor (`ui-sdk/support.ts`) hands the placement and the dismissal
 * to the UI SDK's one shared `<ui-tooltip>` provider (`ui-sdk/tooltip.ts`),
 * and one below it keeps today's card, which promotes itself into the top layer
 * (`openclaw/menu-surface.ts`). Both draw the same `.hui-tooltip` box with the
 * same delays, and Node and jsdom take the second path, so no test imports the
 * library.
 */
import { html } from "lit";

import { BadgeHovercardController } from "./badge-hovercard.ts";
import { supportsUiSdkOverlays } from "./ui-sdk/support.ts";
import { UiTooltipOverlay } from "./ui-sdk/tooltip.ts";

export const TOOLTIP_SELECTOR = "[data-hui-tooltip]";

let installed = false;
export function installTooltips(root: Document = document) {
  if (installed) return;
  installed = true;
  if (supportsUiSdkOverlays()) {
    new UiTooltipOverlay({ selector: TOOLTIP_SELECTOR }).install(root);
    return;
  }
  new BadgeHovercardController<string>({
    selector: TOOLTIP_SELECTOR,
    cardClass: "hui-tooltip",
    data: (anchor) => anchor.dataset["huiTooltip"] || undefined,
    render: (text) => html`${text}`,
  }).install(root);
}
