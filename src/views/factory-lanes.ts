/**
 * The Control Room's sections: Agent Lanes (`<hui-factory-task-lanes>`, one row per lane in hand on a live 30m
 * rolling timeline with role hand-offs and inline waiting popovers), the Finished list (the lanes that ended and still
 * await a close, each row opening its Task View or asking to close it), Follow-ups (always-expanded, non-collapsible
 * shared followup card with `← 1 / N →` arrow navigation and "Start Factory task", where a follow-up the operator just
 * dismissed keeps its slot, dimmed, until they move on) and the Archive of the lanes
 * already closed, searched by title, group and pipeline, with each row opening its Task View or its archived leader
 * conversation.
 */
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import type { FactoryDecision, FactoryDecisionAnswerEntry, FactoryFollowup, FactoryLaneSummary } from "../api/schema/factory.ts";
import { decisionHeader, factoryFollowupCardItems, filterArchivedLanes, groupLabel, laneStatusLabel, laneStatusTone } from "../lib/factory/control-room.ts";
import { formatUsd } from "../lib/factory/task-lanes.ts";
import { renderExpandedFollowupNavigator, type ExpandedFollowupItem } from "./chat/task-suggestion-card.ts";
import "../components/factory-task-lanes.ts";

export type FactoryLanesProps = {
  lanes: readonly FactoryLaneSummary[];
  decisions: readonly FactoryDecision[];
  busyDecisionIds: ReadonlySet<string>;
  onOpenLane: (id: string) => void;
  onOpenNewLane: () => void;
  onAnswerDecision: (decisionId: string, answer: { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] }) => void;
};

/** The Agent Lanes section on the Factory main page. */
export function renderFactoryLanes(props: FactoryLanesProps): TemplateResult {
  return html`<hui-factory-task-lanes
    .lanes=${props.lanes}
    .decisions=${props.decisions}
    .busyDecisionIds=${props.busyDecisionIds}
    .onOpenLane=${props.onOpenLane}
    .onOpenNewLane=${props.onOpenNewLane}
    .onAnswerDecision=${props.onAnswerDecision}
  ></hui-factory-task-lanes>`;
}

export type FactoryFinishedProps = {
  /** The finished lanes the project filter keeps, newest first (already filtered by `filterFactoryFinishedLanes`). */
  lanes: readonly FactoryLaneSummary[];
  busyLaneIds: ReadonlySet<string>;
  onOpenLane: (id: string) => void;
  onRequestCloseLane: (id: string) => void;
};

/**
 * The Finished section: the lanes that ended (`completed` or `failed`) and have not been closed yet, newest first. A
 * row opens the lane's Task View and carries the Close control that asks the controller's one close dialog; nothing is
 * drawn while no finished lane awaits a close.
 */
export function renderFactoryFinished(props: FactoryFinishedProps): TemplateResult | typeof nothing {
  if (props.lanes.length === 0) return nothing;
  return html`<section class="factory-finished" data-testid="factory-finished">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Finished</h2>
      <span class="factory-section__count" data-testid="factory-finished-count">${props.lanes.length} to close</span>
    </header>
    <ul class="factory-finished__list">
      ${props.lanes.map((lane) => {
        const spend = formatUsd(lane.costUsd);
        return html`<li class="factory-finished__row" data-testid="factory-finished-row" data-lane-id=${lane.id}>
          <button type="button" class="factory-finished__open" @click=${() => props.onOpenLane(lane.id)}>
            <span class="factory-finished__title">${lane.title}</span>
            <span class="factory-finished__meta">${groupLabel(lane.group)} · ${lane.pipelineName}</span>
            <span class="factory-lane__status" data-tone=${laneStatusTone(lane.status)}>${laneStatusLabel(lane.status)}</span>
            ${spend ? html`<span class="factory-finished__cost">${spend}</span>` : nothing}
          </button>
          <button type="button" class="btn btn--sm" data-testid="factory-finished-close"
            aria-label=${`Close ${lane.title}`} ?disabled=${props.busyLaneIds.has(lane.id)}
            @click=${() => props.onRequestCloseLane(lane.id)}>Close</button>
        </li>`;
      })}
    </ul>
  </section>`;
}

export type FactoryArchiveProps = {
  /** Every closed lane the ledger holds, newest first (already ordered by `archivedLanes`), whatever project pill is
   * pressed: the search below is what narrows them. */
  lanes: readonly FactoryLaneSummary[];
  /** What the operator typed into the Archive's search box, narrowing the rows by title, group and pipeline. */
  query: string;
  onQuery: (query: string) => void;
  onOpenLane: (id: string) => void;
  onOpenSession: (sessionId: string) => void;
};

/**
 * The Archive section: every lane the ledger holds in status `closed`, newest first, under the heading `Archive` with
 * the count `<n> closed`. A search box narrows the rows by title, group label and pipeline name — it is bound with
 * `live()`, so a redraw the controller asked for keeps the caret where the operator is typing and only writes the
 * value back when the query really changed — and a search that matches nothing says so (`factory-archive-empty`)
 * instead of drawing an empty list. Each row opens the lane's Task View and carries **Open session** for its archived
 * leader conversation when the lane recorded one. Nothing is drawn while the ledger holds no closed lane.
 */
export function renderFactoryArchive(props: FactoryArchiveProps): TemplateResult | typeof nothing {
  if (props.lanes.length === 0) return nothing;
  const shown = filterArchivedLanes(props.lanes, props.query);
  return html`<section class="factory-archive" data-testid="factory-archive">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Archive</h2>
      <span class="factory-section__count" data-testid="factory-archive-count">${props.lanes.length} closed</span>
    </header>
    <input class="settings-input factory-archive__search" type="search" placeholder="Search archived lanes"
      aria-label="Search archived lanes" autocomplete="off" data-testid="factory-archive-search"
      .value=${live(props.query)} @input=${(event: Event) => props.onQuery((event.currentTarget as HTMLInputElement).value)} />
    ${shown.length === 0
      ? html`<p class="factory-archive__empty" role="status" data-testid="factory-archive-empty">No archived lane matches “${props.query.trim()}”.</p>`
      : html`<ul class="factory-archive__list">
          ${shown.map((lane) => {
            const spend = formatUsd(lane.costUsd);
            const closed = lane.closedAt?.slice(0, 10);
            const leader = lane.leaderSessionId?.trim();
            return html`<li class="factory-archive__row" data-testid="factory-archive-row" data-lane-id=${lane.id}>
              <button type="button" class="factory-archive__open" @click=${() => props.onOpenLane(lane.id)}>
                <span class="factory-archive__title">${lane.title}</span>
                <span class="factory-archive__meta">${groupLabel(lane.group)} · ${lane.pipelineName}</span>
                <span class="factory-lane__status" data-tone=${laneStatusTone(lane.status)}>${laneStatusLabel(lane.status)}</span>
                ${closed ? html`<span class="factory-archive__date">${closed}</span>` : nothing}
                ${spend ? html`<span class="factory-archive__cost">${spend}</span>` : nothing}
              </button>
              ${leader
                ? html`<button type="button" class="btn btn--sm" data-testid="factory-archive-session"
                    aria-label=${`Open the leader session for ${lane.title}`}
                    @click=${() => props.onOpenSession(leader)}>Open session</button>`
                : nothing}
            </li>`;
          })}
        </ul>`}
  </section>`;
}

export type FactoryFollowupHandlers = {
  onIndex: (index: number) => void;
  onStartFactoryTask: (item: ExpandedFollowupItem) => void;
  onCreateJira?: (item: ExpandedFollowupItem) => void;
  onCopy: (item: ExpandedFollowupItem) => void;
  onDismiss: (id: string) => void;
  onOpenLane: (id: string) => void;
};

export type FactoryFollowupsProps = {
  followups: readonly FactoryFollowup[];
  lanes: readonly FactoryLaneSummary[];
  index: number;
  /** The follow-up the operator just dismissed: it keeps its slot on the card, dimmed, until they move on. */
  dismissedId: string;
  copiedId: string;
  jiraConfigured: boolean;
  busyFollowupIds: ReadonlySet<string>;
  handlers: FactoryFollowupHandlers;
};

/**
 * The Follow-ups section: always expanded, non-collapsible, navigated with left/right arrows. The card draws one
 * follow-up at a time, so the one the operator just dismissed stays in its slot, dimmed (`factoryFollowupCardItems`),
 * rather than collapsing the card and shifting every section under it: the count reads only the ones still open.
 */
export function renderFactoryFollowups(props: FactoryFollowupsProps): TemplateResult {
  const laneById = new Map(props.lanes.map((lane) => [lane.id, lane] as const));
  const items: ExpandedFollowupItem[] = factoryFollowupCardItems(props.followups, props.dismissedId, props.index)
    .map((followup) => {
      const lane = laneById.get(followup.laneId);
      return {
        id: followup.id,
        title: followup.title,
        problem: followup.problem,
        ...(followup.fix ? { fix: followup.fix } : {}),
        ...(lane?.cwd ? { cwd: lane.cwd } : {}),
        group: followup.group,
        laneId: followup.laneId,
        ...(lane?.title ? { laneTitle: lane.title } : {}),
        severity: followup.severity,
        files: followup.files,
        status: followup.status,
      };
    });
  const openCount = items.filter((item) => item.status === "open").length;
  const pendingId = [...props.busyFollowupIds][0] ?? "";
  return html`<section class="factory-followups" data-testid="factory-followups">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Follow-ups</h2>
      <span class="factory-section__count" data-testid="factory-followups-count">${openCount} open</span>
    </header>
    ${renderExpandedFollowupNavigator({
      items,
      index: props.index,
      pendingId,
      copiedId: props.copiedId,
      jiraConfigured: props.jiraConfigured,
      onIndex: props.handlers.onIndex,
      onStartFactoryTask: props.handlers.onStartFactoryTask,
      ...(props.handlers.onCreateJira ? { onCreateJira: props.handlers.onCreateJira } : {}),
      onCopy: props.handlers.onCopy,
      onDismiss: (item) => props.handlers.onDismiss(item.id),
      onOpenLane: props.handlers.onOpenLane,
    })}
  </section>`;
}

/** A card's own short header, used where a page names the card a decision belongs to. */
export function decisionCardLabel(decision: { header: Parameters<typeof decisionHeader>[0]["header"] }): string {
  return decisionHeader(decision);
}
