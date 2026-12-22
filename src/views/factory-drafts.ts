/**
 * The Control Room's Pending drafts section: one row per pending `factory_dispatch` draft waiting for the operator's
 * confirmation, with its title, clipped spec preview, group, optional pipeline, pool and source session, plus Review &
 * launch and Dismiss. Draws nothing when no pending draft is waiting so the Control Room stays quiet.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryDraftSummary } from "../api/schema/factory.ts";
import { groupLabel } from "../lib/factory/control-room.ts";

/** What a pending draft row asks its owner to do. */
export type FactoryDraftHandlers = {
  onReviewDraft: (id: string) => void;
  onDismissDraft: (id: string) => void;
};

export type FactoryDraftsProps = {
  drafts: readonly FactoryDraftSummary[];
  busyDraftIds: ReadonlySet<string>;
  /** The draft a Factory link named: its row carries the focused mark so the page scrolls the operator to it. */
  focusedDraftId?: string | null;
  handlers: FactoryDraftHandlers;
};

/** One pending draft row. */
function renderDraftRow(draft: FactoryDraftSummary, busy: boolean, focused: boolean, handlers: FactoryDraftHandlers): TemplateResult {
  return html`<li class="factory-draft ${focused ? "factory-draft--focused" : ""}" data-testid="factory-draft"
    data-draft-id=${draft.id} data-busy=${String(busy)} data-focused=${String(focused)}>
    <div class="factory-draft__main">
      <h3 class="factory-draft__title">${draft.title}</h3>
    </div>
    <p class="factory-draft__meta">
      <span>${groupLabel(draft.group)}</span>
      ${draft.pipeline ? html`<span>${draft.pipeline}</span>` : nothing}
      ${draft.pool ? html`<span>${draft.pool}</span>` : nothing}
      ${draft.sourceSessionId ? html`<span>Source session ${draft.sourceSessionId}</span>` : nothing}
    </p>
    ${draft.preview ? html`<p class="factory-draft__spec">${draft.preview}</p>` : nothing}
    <div class="factory-draft__actions">
      <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onReviewDraft(draft.id)}>Review &amp; launch</button>
      <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onDismissDraft(draft.id)}>Dismiss</button>
    </div>
  </li>`;
}

/** Pending drafts waiting for the operator's confirmation; draws nothing when none are waiting. */
export function renderPendingDrafts(props: FactoryDraftsProps): TemplateResult | typeof nothing {
  if (props.drafts.length === 0) return nothing;
  const count = props.drafts.length;
  return html`<section class="factory-drafts" data-testid="factory-drafts">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Pending drafts</h2>
      <span class="factory-section__count">${count} ${count === 1 ? "draft" : "drafts"}</span>
    </header>
    <ul class="factory-drafts__list">
      ${props.drafts.map((draft) => renderDraftRow(draft, props.busyDraftIds.has(draft.id), props.focusedDraftId === draft.id, props.handlers))}
    </ul>
  </section>`;
}
