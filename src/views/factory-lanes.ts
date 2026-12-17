/**
 * The Control Room's Agent Lanes and the cross-lane Follow-ups: one row per lane with its status, project, pipeline and
 * current stage, its loop total, its checkout, a pull-request link when one of its artifacts carries it, and the
 * operator's Pause, Resume and Close; and one row per follow-up with Promote, Assign and Dismiss. Rows render from the
 * summaries and follow-ups the snapshot publishes, so neither list grows with a lane's history.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryFollowup, FactoryLaneSummary, FactoryWorktreeRef } from "../api/schema/factory.ts";
import {
  decisionHeader,
  followupAssignmentLabel,
  followupOpen,
  followupSeverityLabel,
  followupStatusLabel,
  groupLabel,
  laneCurrentStage,
  laneStageLabel,
  laneStatusLabel,
  laneStatusTone,
  laneWorktreeLabel,
} from "../lib/factory/control-room.ts";

/** What a lane row asks its owner to do. */
export type FactoryLaneHandlers = {
  onOpenLane: (id: string) => void;
  onPauseLane: (id: string) => void;
  onResumeLane: (id: string) => void;
  onCloseLane: (id: string, force: boolean) => void;
};

export type FactoryFollowupHandlers = {
  onPromoteFollowup: (id: string) => void;
  onDismissFollowup: (id: string) => void;
  onAssignFollowup: (id: string) => void;
  onOpenLane: (id: string) => void;
};

const canPause = (status: FactoryLaneSummary["status"]) => status === "running" || status === "waiting_decision";
const canClose = (status: FactoryLaneSummary["status"]) => status !== "closed";

/** A lane's worktree, named by branch and folder. */
function renderWorktree(worktree: FactoryWorktreeRef | undefined): TemplateResult | typeof nothing {
  const label = laneWorktreeLabel({ ...(worktree ? { worktree } : {}) });
  if (!label) return nothing;
  return html`<span class="factory-lane__worktree" data-hui-tooltip=${worktree?.path ?? label}>${label}</span>`;
}

/** One lane row. */
export function renderFactoryLaneRow(lane: FactoryLaneSummary, busy: boolean, handlers: FactoryLaneHandlers): TemplateResult {
  const stage = laneCurrentStage(lane);
  const loops = lane.loopCount;
  return html`<li class="factory-lane" data-testid="factory-lane-row" data-lane-id=${lane.id} data-status=${lane.status} data-busy=${String(busy)}>
    <div class="factory-lane__main">
      <button type="button" class="factory-lane__title" @click=${() => handlers.onOpenLane(lane.id)}>${lane.title}</button>
      <span class="factory-lane__status" data-tone=${laneStatusTone(lane.status)}>${laneStatusLabel(lane.status)}</span>
      <span class="factory-lane__group">${groupLabel(lane.group)}</span>
    </div>
    <p class="factory-lane__meta">
      <span class="factory-lane__pipeline">${lane.pipelineName}</span>
      <span class="factory-lane__stage">${stage ?? "No stage"}</span>
      <span class="factory-lane__loops">${loops === 1 ? "1 loop" : `${loops} loops`}</span>
      ${renderWorktree(lane.worktree)}
    </p>
    <div class="factory-lane__actions">
      ${canPause(lane.status)
        ? html`<button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onPauseLane(lane.id)}>Pause</button>`
        : lane.status === "paused"
          ? html`<button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onResumeLane(lane.id)}>Resume</button>`
          : nothing}
      ${canClose(lane.status)
        ? html`<button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onCloseLane(lane.id, false)}>Close</button>`
        : nothing}
      <button type="button" class="btn btn--sm" @click=${() => handlers.onOpenLane(lane.id)}>Open</button>
    </div>
  </li>`;
}

export type FactoryLanesProps = {
  lanes: readonly FactoryLaneSummary[];
  busyLaneIds: ReadonlySet<string>;
  handlers: FactoryLaneHandlers;
};

/** The Agent Lanes section. */
export function renderFactoryLanes(props: FactoryLanesProps): TemplateResult {
  const pipeline = props.lanes[0]?.pipelineName;
  return html`<section class="factory-lanes" data-testid="factory-lanes">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Agent Lanes</h2>
      <span class="factory-section__count">${props.lanes.length} ${props.lanes.length === 1 ? "lane" : "lanes"}${pipeline ? ` · ${pipeline}` : ""}</span>
    </header>
    ${props.lanes.length
      ? html`<ul class="factory-lanes__list">${props.lanes.map((lane) => renderFactoryLaneRow(lane, props.busyLaneIds.has(lane.id), props.handlers))}</ul>`
      : html`<p class="factory-empty" data-testid="factory-lanes-empty">No lanes yet. Send a session to Factory, or start a quick task from the sidebar.</p>`}
  </section>`;
}

/** One follow-up: what the lane saw, and the three ways to settle it. */
export function renderFactoryFollowupRow(followup: FactoryFollowup, laneTitle: string | undefined, busy: boolean, handlers: FactoryFollowupHandlers): TemplateResult {
  const open = followupOpen(followup);
  return html`<li class="factory-followup" data-testid="factory-followup" data-followup-id=${followup.id} data-status=${followup.status} data-busy=${String(busy)}>
    <div class="factory-followup__main">
      <h3 class="factory-followup__title">${followup.title}</h3>
      <span class="factory-followup__status">${followupStatusLabel(followup.status)}</span>
      <span class="factory-followup__severity" data-severity=${followup.severity}>${followupSeverityLabel(followup.severity)}</span>
    </div>
    <p class="factory-followup__problem">${followup.problem}</p>
    <p class="factory-followup__meta">
      <button type="button" class="factory-followup__lane" @click=${() => handlers.onOpenLane(followup.laneId)}>${laneTitle ?? followup.laneId}</button>
      <span class="factory-followup__group">${groupLabel(followup.group)}</span>
      <span>${followupAssignmentLabel(followup)}</span>
      ${followup.files.length ? html`<span class="factory-followup__files">${followup.files.slice(0, 6).join(", ")}${followup.files.length > 6 ? ` +${followup.files.length - 6}` : ""}</span>` : nothing}
    </p>
    ${open
      ? html`<div class="factory-followup__actions">
          <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onPromoteFollowup(followup.id)}>Promote</button>
          <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onAssignFollowup(followup.id)}>Assign</button>
          <button type="button" class="btn btn--sm" ?disabled=${busy} @click=${() => handlers.onDismissFollowup(followup.id)}>Dismiss</button>
        </div>`
      : nothing}
  </li>`;
}

export type FactoryFollowupsProps = {
  followups: readonly FactoryFollowup[];
  lanes: readonly FactoryLaneSummary[];
  busyFollowupIds: ReadonlySet<string>;
  handlers: FactoryFollowupHandlers;
};

/** The cross-lane Follow-ups section: the open ones first, then the settled ones. */
export function renderFactoryFollowups(props: FactoryFollowupsProps): TemplateResult {
  const lanes = new Map(props.lanes.map((lane) => [lane.id, lane.title] as const));
  const ordered = [...props.followups].sort((one, other) => (one.status === "open" ? 0 : 1) - (other.status === "open" ? 0 : 1));
  return html`<section class="factory-followups" data-testid="factory-followups">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Follow-ups</h2>
      <span class="factory-section__count">${props.followups.filter((followup) => followup.status === "open").length} open</span>
    </header>
    ${ordered.length
      ? html`<ul class="factory-followups__list">${ordered.map((followup) => renderFactoryFollowupRow(followup, lanes.get(followup.laneId), props.busyFollowupIds.has(followup.id), props.handlers))}</ul>`
      : html`<p class="factory-empty" data-testid="factory-followups-empty">No follow-ups yet. A lane's report or a suggested task lands here.</p>`}
  </section>`;
}

/** The stage track a lane detail draws: each pipeline stage named, the current one marked. */
export function renderFactoryStageTrack(lane: { currentStageId?: string; pipeline: { stages: readonly { id: string }[] } }): TemplateResult {
  return html`<ol class="factory-track" data-testid="factory-track">
    ${lane.pipeline.stages.map((stage) => html`<li class="factory-track__stage" data-current=${String(stage.id === lane.currentStageId)}>
      <span class="factory-track__label">${laneStageLabel(stage.id)}</span>
    </li>`)}
  </ol>`;
}

/** A card's own short header, used where a page names the card a decision belongs to. */
export function decisionCardLabel(decision: { header: Parameters<typeof decisionHeader>[0]["header"] }): string {
  return decisionHeader(decision);
}
