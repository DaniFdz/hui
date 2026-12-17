/**
 * The Lane Detail: the breadcrumb back to the Control Room, the lane's header, the operator's controls (Pause, Resume,
 * Steer, Close with its force option, and Take over session), the Lit-native Agent State Machine built from the lane's
 * own ledger, and the bounded artifacts and attempts the selected work left behind — an artifact with a body drawing
 * through the shared Artifacts renderer (`components/artifact-content.ts`).
 *
 * The controls are the gateway's own: every press calls a callback the app answers with the lane route that owns it, and
 * a Close asks first because it may remove the lane's checkout. Lists are capped, so a lane with hundreds of artifacts
 * or attempts draws the same markup as one with a few.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryArtifact, FactoryDecision, FactoryLane, FactoryStageRun } from "../api/schema/factory.ts";
import { formatFactoryDuration, stageLabel } from "../lib/factory/state-machine-model.ts";
import { factoryArtifactBody, safeLinkHref } from "../lib/factory/artifacts.ts";
import { groupLabel, laneLoopCount, laneStatusLabel, laneStatusTone, laneWorktreeLabel } from "../lib/factory/control-room.ts";
import { renderFactoryStageTrack } from "./factory-lanes.ts";
// The shared Artifacts renderer: a PR embed, a rendered report, a link card or a zoomable screenshot, the same markup
// the Artifacts Work view and the chat's inline previews draw.
import { renderArtifactBody } from "../components/artifact-content.ts";
// Registers <hui-factory-state-machine> and <hui-factory-agent-lanes>; their models live in lib/factory.
import "../components/factory-state-machine.ts";
import "../components/factory-agent-lanes.ts";

/** How many artifacts and attempts the lane panel lists. */
export const FACTORY_DETAIL_LIMIT = 20;

export type FactoryLaneDetailHandlers = {
  onBack: () => void;
  onPauseLane: (id: string) => void;
  onResumeLane: (id: string) => void;
  onSteerLane: (id: string, text: string) => void;
  onCloseLane: (id: string, force: boolean) => void;
  onTakeoverLane: (id: string) => void;
  onAnswerDecision: (decisionId: string, answer: { optionId?: string; text?: string }) => void;
};

export type FactoryLaneDetailProps = {
  lane: FactoryLane | undefined;
  laneId: string;
  decisions: readonly FactoryDecision[];
  artifacts: readonly FactoryArtifact[];
  busyDecisionIds: ReadonlySet<string>;
  busyLaneIds: ReadonlySet<string>;
  loading: boolean;
  error: string;
  handlers: FactoryLaneDetailHandlers;
};

const canPause = (lane: FactoryLane) => lane.status === "running" || lane.status === "waiting_decision";

/** One attempt as the panel lists it. */
function renderAttempt(run: FactoryStageRun): TemplateResult {
  const duration = run.durationMs === undefined ? "" : ` · ${formatFactoryDuration(run.durationMs)}`;
  return html`<li class="factory-detail__attempt" data-attempt-id=${run.id} data-status=${run.status}>
    <span class="factory-detail__attempt-stage">${stageLabel(run.stageId)} · attempt ${run.attempt}</span>
    <span class="factory-detail__attempt-status">${run.status}${duration}</span>
    ${run.summary ? html`<span class="factory-detail__attempt-summary">${run.summary}</span>` : nothing}
    ${run.failure ? html`<span class="factory-detail__attempt-failure">${run.failure}</span>` : nothing}
  </li>`;
}

/**
 * One artifact as the panel lists it: its kind and label, the path or link the gateway recorded, and — when the lane
 * recorded a body worth drawing — the shared Artifacts body under the row, so a PR embeds, a report renders, a diff
 * shows its lines and a screenshot opens in the media viewer. Its plain Open anchor is only drawn for a link
 * `safeLinkHref` accepts, so a `javascript:` or `file:` href is never clickable; otherwise the row shows the path it
 * recorded, or nothing.
 */
function renderArtifact(artifact: FactoryArtifact): TemplateResult {
  const href = safeLinkHref(artifact.href);
  const body = factoryArtifactBody(artifact);
  return html`<li class="factory-detail__artifact" data-kind=${artifact.kind}>
    <span class="factory-detail__artifact-kind">${artifact.kind}</span>
    <span class="factory-detail__artifact-label">${artifact.label}</span>
    ${href
      ? html`<a class="factory-detail__artifact-link" href=${href} target="_blank" rel="noopener noreferrer">Open</a>`
      : artifact.path
        ? html`<code class="factory-detail__artifact-path">${artifact.path}</code>`
        : nothing}
    ${body ? html`<div class="factory-detail__artifact-body">${renderArtifactBody(body, { compactMedia: true })}</div>` : nothing}
  </li>`;
}

/** The lane's header, track and controls. */
function renderLaneHeader(props: FactoryLaneDetailProps, lane: FactoryLane): TemplateResult {
  const busy = props.busyLaneIds.has(lane.id);
  const loops = laneLoopCount(lane);
  const worktree = laneWorktreeLabel(lane);
  const openDecision = props.decisions.find((decision) => decision.status === "open" && decision.id === lane.waitingDecisionId);
  return html`<section class="factory-detail__head" data-testid="factory-lane-detail" data-lane-id=${lane.id} data-status=${lane.status}>
    <button type="button" class="factory-detail__back" data-testid="factory-lane-back" @click=${() => props.handlers.onBack()}>← Control Room</button>
    <div class="factory-detail__title-row">
      <h2 class="factory-detail__title">${lane.title}</h2>
      <span class="factory-lane__status" data-tone=${laneStatusTone(lane.status)}>${laneStatusLabel(lane.status)}</span>
    </div>
    <p class="factory-detail__meta">
      <span>${groupLabel(lane.group)}</span>
      <span>${lane.pipeline.name}</span>
      <span>${loops === 1 ? "1 loop" : `${loops} loops`}</span>
      ${worktree ? html`<span class="factory-detail__worktree">${worktree}</span>` : nothing}
      ${lane.worker || lane.workerPool ? html`<span>${lane.workerPool ?? ""}${lane.worker ? ` · ${lane.worker}` : ""}</span>` : nothing}
    </p>
    ${renderFactoryStageTrack(lane)}
    ${lane.failure ? html`<p class="factory-detail__failure" role="alert">${lane.failure}</p>` : nothing}
    <div class="factory-detail__actions">
      ${canPause(lane)
        ? html`<button type="button" class="btn btn--sm" data-testid="factory-lane-pause" ?disabled=${busy} @click=${() => props.handlers.onPauseLane(lane.id)}>Pause</button>`
        : lane.status === "paused"
          ? html`<button type="button" class="btn btn--sm" data-testid="factory-lane-resume" ?disabled=${busy} @click=${() => props.handlers.onResumeLane(lane.id)}>Resume</button>`
          : nothing}
      <button type="button" class="btn btn--sm" data-testid="factory-lane-takeover" @click=${() => props.handlers.onTakeoverLane(lane.id)}>Take over session</button>
      ${openDecision
        ? html`<span class="factory-detail__waiting" data-testid="factory-lane-waiting">Waiting on “${openDecision.impact.headline}”</span>`
        : nothing}
    </div>
    <details class="factory-detail__close-details" data-testid="factory-lane-close-details">
      <summary class="factory-detail__close-summary">Close this lane…</summary>
      <form class="factory-detail__close" @submit=${(event: SubmitEvent) => {
        event.preventDefault();
        const form = event.currentTarget as HTMLFormElement;
        const force = form.querySelector<HTMLInputElement>("input[name=force]")?.checked === true;
        props.handlers.onCloseLane(lane.id, force);
        form.closest("details")?.removeAttribute("open");
      }}>
        <p class="factory-detail__close-note">Closing stops the lane and removes its checkout when nothing would be lost.</p>
        <label class="factory-detail__close-force">
          <input type="checkbox" name="force" />
          <span>Force close even with uncommitted or unpushed work</span>
        </label>
        <div class="factory-detail__close-actions">
          <button type="submit" class="btn btn--sm primary">Confirm close</button>
        </div>
      </form>
    </details>
    <form class="factory-detail__steer" @submit=${(event: SubmitEvent) => {
      event.preventDefault();
      const field = (event.currentTarget as HTMLFormElement).querySelector<HTMLInputElement>("input[name=steer]");
      const text = field?.value.trim() ?? "";
      if (!text || busy) return;
      props.handlers.onSteerLane(lane.id, text);
      if (field) field.value = "";
    }}>
      <label class="factory-detail__steer-label">Steer the lane
        <input class="input factory-detail__steer-field" type="text" name="steer" placeholder="One message into the leader's conversation" autocomplete="off" ?disabled=${busy} />
      </label>
      <button type="submit" class="btn btn--sm" ?disabled=${busy}>Send steer</button>
    </form>
  </section>`;
}

/** The lane panel: the header and controls, the state machine, then the bounded artifacts and attempts. */
export function renderFactoryLaneDetail(props: FactoryLaneDetailProps): TemplateResult {
  const lane = props.lane;
  if (!lane) {
    return html`<section class="factory-detail" data-testid="factory-lane-detail">
      <button type="button" class="factory-detail__back" data-testid="factory-lane-back" @click=${() => props.handlers.onBack()}>← Control Room</button>
      ${props.error
        ? html`<p class="factory-error" role="alert" data-testid="factory-lane-error">${props.error}</p>`
        : html`<p class="factory-empty" role="status">${props.loading ? "Reading the lane…" : "That lane is not in the ledger."}</p>`}
    </section>`;
  }
  const artifacts = props.artifacts.slice(0, FACTORY_DETAIL_LIMIT);
  const attempts = [...lane.stageRuns].reverse().slice(0, FACTORY_DETAIL_LIMIT);
  const waiting = props.decisions.find((decision) => decision.status === "open" && decision.id === lane.waitingDecisionId);
  return html`<div class="factory-detail" data-testid="factory-lane-page" data-lane-id=${lane.id}>
    ${renderLaneHeader(props, lane)}
    ${props.error ? html`<p class="factory-error" role="alert" data-testid="factory-lane-error">${props.error}</p>` : nothing}
    <section class="factory-detail__lanes" data-testid="factory-lane-lanes">
      <hui-factory-agent-lanes
        .lane=${lane}
        .decisions=${props.decisions}
        .busyDecisionId=${waiting && props.busyDecisionIds.has(waiting.id) ? waiting.id : ""}
        .onAnswer=${(decisionId: string, optionId: string) => props.handlers.onAnswerDecision(decisionId, { optionId })}
      ></hui-factory-agent-lanes>
    </section>
    <section class="factory-detail__machine" data-testid="factory-lane-machine">
      <h3 class="factory-section__title">Agent State Machine</h3>
      <hui-factory-state-machine
        .lane=${lane}
        .decisions=${props.decisions}
        .artifacts=${props.artifacts}
        .busyDecisionId=${waiting && props.busyDecisionIds.has(waiting.id) ? waiting.id : ""}
        .onAnswer=${(decisionId: string, optionId: string) => props.handlers.onAnswerDecision(decisionId, { optionId })}
      ></hui-factory-state-machine>
    </section>
    <div class="factory-detail__panels">
      <section class="factory-detail__panel" data-testid="factory-lane-artifacts">
        <h3 class="factory-section__title">Artifacts</h3>
        ${artifacts.length
          ? html`<ul class="factory-detail__list">${artifacts.map(renderArtifact)}</ul>`
          : html`<p class="factory-empty">No artifacts recorded yet.</p>`}
      </section>
      <section class="factory-detail__panel" data-testid="factory-lane-attempts">
        <h3 class="factory-section__title">Attempts</h3>
        ${attempts.length
          ? html`<ol class="factory-detail__list">${attempts.map(renderAttempt)}</ol>`
          : html`<p class="factory-empty">No attempt recorded yet.</p>`}
      </section>
    </div>
  </div>`;
}
