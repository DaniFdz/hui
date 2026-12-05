/**
 * The Screen Work view kind: the gateway host's own screen, drawn by `<hui-screen-pane>`. A screen belongs to the
 * device, not to a conversation, so every conversation's Screen view shows the same picture and one capture loop serves
 * them all. The capture itself belongs to the gateway (`server/screen/`).
 */
import { html, svg } from "lit";
import type { WorkViewKind } from "../../lib/work-pane.ts";
import { WORK_SHORTCUTS } from "../../lib/work-shortcuts.ts";
// The element registers itself; importing it here is what puts <hui-screen-pane> on the page.
import "../../components/screen-pane.ts";

export type ScreenWorkViewRef = { kind: "screen" };

export const SCREEN_WORK_VIEW_SHORTCUT = WORK_SHORTCUTS.screen;

/** Lucide monitor, at 16px. */
export const screenWorkViewIcon = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<rect width="20" height="14" x="2" y="3" rx="2" /><line x1="8" x2="16" y1="21" y2="21" /><line x1="12" x2="12" y1="17" y2="21" />`}</svg>`;

export const screenWorkViewKind: WorkViewKind<ScreenWorkViewRef> = {
  kind: "screen",
  label: "Screen",
  icon: screenWorkViewIcon,
  shortcut: SCREEN_WORK_VIEW_SHORTCUT,
  single: true,
  create: () => ({ kind: "screen" }),
  key: () => "screen",
  title: () => "Screen",
  render: (_ref, ctx) => html`<hui-screen-pane .visible=${ctx.visible}></hui-screen-pane>`,
};
