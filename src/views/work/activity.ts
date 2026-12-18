/**
 * The Activity kind of Work view: live Agent & Bot Tree, Run Trace Waterfall and Living Context Map for the focused
 * conversation, drawn by `<hui-activity-view>`. One per conversation; shortcut `Mod+Alt+Shift+KeyA`.
 */
import { html } from "lit";
import type { WorkViewKind } from "../../lib/work-pane.ts";
import { WORK_SHORTCUTS } from "../../lib/work-shortcuts.ts";

export type ActivityWorkViewRef = { kind: "activity" };

/** Lucide activity pulse at 16px, sized for the launcher and the tab. */
export const activityWorkViewIcon = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" /></svg>`;

export const activityWorkViewKind: WorkViewKind<ActivityWorkViewRef> = {
  kind: "activity",
  label: "Activity",
  icon: activityWorkViewIcon,
  shortcut: WORK_SHORTCUTS.activity,
  single: true,
  create: () => ({ kind: "activity" }),
  key: () => "activity",
  title: () => "Activity",
  render: (_ref, ctx) => html`<hui-activity-view .sessionId=${ctx.sessionId} .visible=${ctx.visible}></hui-activity-view>`,
};
