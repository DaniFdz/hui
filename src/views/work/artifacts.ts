/**
 * The Artifacts kind of Work view: what the Work pane needs to launch, name and render the conversation's live
 * Artifacts dashboard (PRs, Mermaid diagrams, interactive HTML POCs, screenshots, videos, Markdown and links). At most
 * one Artifacts tab exists per conversation (`single: true`); `<hui-artifacts-view>` loads lazily on first render.
 */
import { html } from "lit";
import type { WorkViewKind } from "../../lib/work-pane.ts";
import { WORK_SHORTCUTS } from "../../lib/work-shortcuts.ts";

export type ArtifactsWorkViewRef = { kind: "artifacts" };

/** Lucide layers, sized for the Work pane launcher and tab. */
export const artifactsIcon = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>`;

let loading: Promise<unknown> | undefined;
function loadArtifactsView(): void {
  if (typeof customElements === "undefined" || customElements.get("hui-artifacts-view")) return;
  loading ??= import("../../components/artifacts-view.ts").catch((error: unknown) => { loading = undefined; throw error; });
}

export const ARTIFACTS_WORK_VIEW_SHORTCUT = WORK_SHORTCUTS.artifacts;

export const artifactsWorkViewKind: WorkViewKind<ArtifactsWorkViewRef> = {
  kind: "artifacts",
  label: "Artifacts",
  icon: artifactsIcon,
  shortcut: ARTIFACTS_WORK_VIEW_SHORTCUT,
  single: true,
  create: () => ({ kind: "artifacts" }),
  key: () => "artifacts",
  title: () => "Artifacts",
  render(_ref, ctx) {
    loadArtifactsView();
    return html`<hui-artifacts-view .sessionId=${ctx.sessionId} .visible=${ctx.visible} .narrow=${ctx.narrow}></hui-artifacts-view>`;
  },
};
