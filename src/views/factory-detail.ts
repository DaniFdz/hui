/**
 * The reworked Factory Task View (`/factory?lane=<id>`): a minimal header (Back button, task title, status pill, the
 * Pause lane control while the lane is running or waiting on a decision, Resume lane when it is paused, the Close lane
 * control for any lane that is not closed (a queued lane included), and group/branch subtitle), the Take over row of
 * the lane's conversations —
 * its leader's and each worker session it still has at work — followed by Task Decisions (the questionnaire-backed
 * Decisions card, rendered only when open decisions exist for this task), the non-wrapping Agent Loop state machine
 * (labelled hand-off and loop-back transitions, horizontal scroll on landscape/desktop, vertical scroll on
 * portrait/phone) with a full node/transition inspector and step-linked Artifacts + HUI rich artifact viewer directly
 * underneath, and an inline HUI-styled prompt bar to message the lane leader directly.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryAnswerOptions } from "../api/factory.ts";
import type { FactoryArtifact, FactoryDecision, FactoryDecisionAnswerEntry, FactoryLane, FactoryLaneWorker } from "../api/schema/factory.ts";
import { groupLabel, laneFinished, laneStageLabel, laneStatusLabel, laneStatusTone, laneWorktreeLabel } from "../lib/factory/control-room.ts";
import { restingLanePill } from "../lib/factory/agent-loop.ts";
import { formatUsd } from "../lib/factory/task-lanes.ts";
import "../components/factory-review-center.ts";
import "../components/factory-agent-loop.ts";

export type FactoryLaneDetailHandlers = {
  onBack: () => void;
  onSteerLane: (id: string, text: string) => Promise<boolean>;
  /** Takes one of the lane's conversations over: its leader's when no `sessionId` is named, else that worker's. */
  onTakeOver: (id: string, sessionId?: string) => void;
  /** Pauses a running or waiting lane, keeping its stage run and the card it waits on. */
  onPauseLane?: (id: string) => void;
  /** Resumes a paused lane and re-enters its leader conversation. */
  onResumeLane?: (id: string) => void;
  onAnswerDecision: (decisionId: string, answer: { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] }, options?: FactoryAnswerOptions) => void;
  /** Asks to close the lane: the controller's one close dialog says what that does and holds the guard's answer. */
  onRequestCloseLane: (id: string) => void;
};

export type FactoryLaneDetailProps = {
  lane: FactoryLane | undefined;
  laneId: string;
  decisions: readonly FactoryDecision[];
  artifacts: readonly FactoryArtifact[];
  /** The worker sessions the lane still has at work, as its takeover controls name them. */
  workers: readonly FactoryLaneWorker[];
  busyDecisionIds: ReadonlySet<string>;
  /** The decision a Factory link named: its card is selected and scrolled to when the lane draws. */
  focusedDecisionId: string | null;
  busyLaneIds: ReadonlySet<string>;
  loading: boolean;
  error: string;
  handlers: FactoryLaneDetailHandlers;
};

const sendIcon = html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>`;

/** Whether the lane ended for good — `completed`, `failed` or `closed` — the statuses the Leader Prompt composer rests
 * in, since the gateway refuses a steer into any terminal lane status. */
const laneEnded = (lane: FactoryLane): boolean => laneFinished(lane.status) || lane.status === "closed";

/** Whether the Task View offers Close lane: any lane that is not closed, a queued one included (the guard still rules). */
const laneClosable = (lane: FactoryLane): boolean => lane.status !== "closed";

/** Whether the Leader Prompt rests: a lane that finished or closed cannot be steered, and a queued lane has no leader
 * conversation to steer yet. */
const laneUnsteerable = (lane: FactoryLane): boolean => laneEnded(lane) || lane.status === "queued";

/** A worker session's live status as the takeover row writes it: the session statuses the gateway reports, named for an
 * operator, and anything else as it arrived. */
function workerStatusLabel(status: string): string {
  const known: Readonly<Record<string, string>> = {
    starting: "Starting",
    running: "Working",
    waiting: "Needs input",
    error: "Failed",
    reconnecting: "Reconnecting",
    disconnected: "Disconnected",
    idle: "Idle",
  };
  return known[status] ?? status;
}

/**
 * The lane's conversations the operator can take over: the leader's own, then each worker session the lane still has
 * at work. Taking one over pauses the lane and opens that conversation as an ordinary session, so the operator talks
 * to the agent that holds the work instead of only steering the leader.
 */
function renderTakeoverBar(props: FactoryLaneDetailProps, lane: FactoryLane): TemplateResult | typeof nothing {
  const leader = lane.leaderSessionId;
  const workers = props.workers;
  if (!leader && workers.length === 0) return nothing;
  const busy = props.busyLaneIds.has(lane.id);
  return html`<section class="factory-task__takeover" data-testid="factory-lane-takeover">
    <span class="factory-task__takeover-label">Take over</span>
    ${leader
      ? html`<button type="button" class="btn btn--sm factory-task__takeover-leader" data-testid="factory-takeover-session"
          ?disabled=${busy} data-hui-tooltip="Pause the lane and open its leader conversation"
          @click=${() => props.handlers.onTakeOver(lane.id)}>Take over session</button>`
      : nothing}
    ${workers.map((worker) => html`<span class="factory-task__worker" data-testid="factory-lane-worker"
      data-session-id=${worker.id} data-status=${worker.status}>
      <span class="factory-task__worker-title">${worker.title}</span>
      <span class="factory-task__worker-status">${workerStatusLabel(worker.status)}</span>
      <button type="button" class="btn btn--sm" data-testid="factory-takeover-worker" ?disabled=${busy}
        aria-label=${`Take over worker: ${worker.title}`} data-hui-tooltip="Pause the lane and open this worker's conversation"
        @click=${() => props.handlers.onTakeOver(lane.id, worker.id)}>Take over worker</button>
    </span>`)}
  </section>`;
}

/** Minimal Task View header: Back button, task title, status chip, total spend, Pause lane while running or waiting on
 * a decision, Resume lane when paused, Close lane for any lane not yet closed (queued included), and group/branch meta. */
function renderMinimalHeader(props: FactoryLaneDetailProps, lane: FactoryLane): TemplateResult {
  const worktree = laneWorktreeLabel(lane);
  const stageCost = lane.stageRuns.reduce((sum, run) => sum + (typeof run.costUsd === "number" && Number.isFinite(run.costUsd) ? run.costUsd : 0), 0);
  const totalCost = formatUsd(lane.costUsd ?? (stageCost > 0 ? stageCost : undefined));
  const costTip = [
    totalCost ? `Total spent: ${totalCost}` : "",
    lane.leaderCostUsd ? `Leader: ${formatUsd(lane.leaderCostUsd)}` : "",
    lane.subagentCostUsd ? `Workers & subagents: ${formatUsd(lane.subagentCostUsd)}` : "",
  ].filter(Boolean).join(" · ");
  const prArtifact = [...props.artifacts].reverse().find((artifact) => artifact.kind === "pr" && typeof artifact.href === "string" && /^https?:\/\//u.test(artifact.href));
  const resting = restingLanePill(lane, lane.currentStageId ? laneStageLabel(lane.currentStageId) : undefined);
  const statusLabel = resting?.label ?? laneStatusLabel(lane.status);
  const statusTone = resting?.tone ?? laneStatusTone(lane.status);
  return html`<header class="factory-task__head" data-testid="factory-lane-detail" data-lane-id=${lane.id} data-status=${lane.status}>
    <button type="button" class="factory-detail__back" data-testid="factory-lane-back" @click=${() => props.handlers.onBack()}>← Back to Factory</button>
    <div class="factory-task__title-row">
      <h2 class="factory-task__title">${lane.title}</h2>
      <span class="factory-lane__status" data-tone=${statusTone}>${statusLabel}</span>
      ${totalCost ? html`<span class="factory-task__cost" data-testid="factory-task-cost" data-hui-tooltip=${costTip}>${totalCost} spent</span>` : nothing}
      ${prArtifact?.href ? html`<a class="btn btn--sm" data-testid="factory-lane-pr" href=${prArtifact.href}
        target="_blank" rel="noopener noreferrer">${prArtifact.label || "Pull request"} ↗</a>` : nothing}
      ${lane.status === "running" || lane.status === "waiting_decision" ? html`<button type="button" class="btn btn--sm" data-testid="factory-lane-pause"
        ?disabled=${props.busyLaneIds.has(lane.id)}
        @click=${() => props.handlers.onPauseLane?.(lane.id)}>Pause lane</button>` : nothing}
      ${lane.status === "paused" && props.handlers.onResumeLane ? html`<button type="button" class="btn btn--sm btn--primary" data-testid="factory-lane-resume"
        ?disabled=${props.busyLaneIds.has(lane.id)}
        @click=${() => props.handlers.onResumeLane?.(lane.id)}>Resume lane</button>` : nothing}
      ${laneClosable(lane) ? html`<button type="button" class="btn btn--sm" data-testid="factory-lane-close"
        ?disabled=${props.busyLaneIds.has(lane.id)}
        @click=${() => props.handlers.onRequestCloseLane(lane.id)}>Close lane</button>` : nothing}
    </div>
    <p class="factory-task__meta">
      <span>${groupLabel(lane.group)}</span>
      <span>${lane.pipeline.name}</span>
      ${worktree ? html`<span class="factory-task__worktree">${worktree}</span>` : nothing}
      ${lane.worker ? html`<span>${lane.worker}</span>` : nothing}
    </p>
    ${lane.failure ? html`<p class="factory-detail__failure" role="alert">${lane.failure}</p>` : nothing}
  </header>`;
}

/**
 * The leader prompt bar's submit: the trimmed text goes to the gateway, and the box is emptied only once the gateway
 * took it — an idle leader runs it now, a busy one queues it behind its turn. A message the gateway refused keeps the
 * operator's text in the box, and the page's one action message (`actionError`) says why. The box is cleared only while
 * it still holds exactly the text that was sent: the composer is reused across tasks, so an answer that arrives after
 * the operator moved to another task or typed the next message must not wipe what is there now.
 */
export async function submitLeaderPrompt(props: FactoryLaneDetailProps, lane: FactoryLane, form: HTMLFormElement): Promise<void> {
  const field = form.querySelector<HTMLTextAreaElement>("textarea[name=leaderPrompt]");
  const text = field?.value.trim() ?? "";
  if (!text || props.busyLaneIds.has(lane.id) || laneUnsteerable(lane)) return;
  const taken = await props.handlers.onSteerLane(lane.id, text);
  if (!taken) return;
  const current = form.querySelector<HTMLTextAreaElement>("textarea[name=leaderPrompt]");
  if (current && current.value.trim() === text) current.value = "";
}

/** Compact inline HUI-styled composer bar for prompting the lane leader directly from Task View. */
function renderLeaderPromptBar(props: FactoryLaneDetailProps, lane: FactoryLane): TemplateResult {
  const busy = props.busyLaneIds.has(lane.id);
  const disabled = busy || laneUnsteerable(lane);
  const placeholder = lane.status === "queued"
    ? "This task is queued."
    : disabled && !busy ? "This task is finished." : "Prompt the lane leader… (Enter or ⌘↵ to send)";
  const submit = (form: HTMLFormElement) => void submitLeaderPrompt(props, lane, form);
  return html`<section class="factory-task__prompt" data-testid="factory-leader-prompt" aria-label="Prompt lane leader">
    <form class="agent-chat__composer-shell factory-task__composer" @submit=${(event: SubmitEvent) => {
      event.preventDefault();
      submit(event.currentTarget as HTMLFormElement);
    }}>
      <label class="sr-only" for="factory-leader-prompt-input">Prompt the lane leader</label>
      <textarea id="factory-leader-prompt-input" name="leaderPrompt" class="factory-task__composer-input" rows="2"
        placeholder=${placeholder}
        ?disabled=${disabled}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            const form = (event.currentTarget as HTMLTextAreaElement).closest("form");
            if (form) submit(form);
          }
        }}></textarea>
      <div class="factory-task__composer-actions">
        <span class="factory-task__composer-hint">Sends directly to the task leader</span>
        <button type="submit" class="btn btn--sm primary" data-testid="factory-leader-prompt-send" ?disabled=${disabled}>
          ${sendIcon}<span>${busy ? "Sending…" : "Send"}</span>
        </button>
      </div>
    </form>
  </section>`;
}

/** The reworked Task View: minimal header, optional Task Decisions, Agent Loop + Artifacts, and Leader Prompt bar. */
export function renderFactoryLaneDetail(props: FactoryLaneDetailProps): TemplateResult {
  const lane = props.lane;
  if (!lane) {
    return html`<section class="factory-detail factory-task" data-testid="factory-lane-detail">
      <button type="button" class="factory-detail__back" data-testid="factory-lane-back" @click=${() => props.handlers.onBack()}>← Back to Factory</button>
      ${props.error
        ? html`<p class="factory-error" role="alert" data-testid="factory-lane-error">${props.error}</p>`
        : html`<p class="factory-empty" role="status">${props.loading ? "Reading the task…" : "That task is not in the ledger."}</p>`}
    </section>`;
  }

  const openDecisions = props.decisions.filter((decision) => decision.status === "open");

  return html`<div class="factory-detail factory-task" data-testid="factory-lane-page" data-lane-id=${lane.id}>
    ${renderMinimalHeader(props, lane)}
    ${renderTakeoverBar(props, lane)}
    ${props.error ? html`<p class="factory-error" role="alert" data-testid="factory-lane-error">${props.error}</p>` : nothing}
    ${openDecisions.length > 0
      ? html`<section class="factory-task__decisions" data-testid="factory-task-decisions">
          <hui-factory-review-center
            .title=${openDecisions.length === 1 ? "Decision needed" : "Task decisions"}
            .single=${openDecisions.length <= 1}
            .decisions=${openDecisions}
            .busyIds=${props.busyDecisionIds}
            .focusId=${props.focusedDecisionId ?? ""}
            .onCommitAnswer=${(decisionId: string, answer: { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] }, options?: FactoryAnswerOptions) =>
              props.handlers.onAnswerDecision(decisionId, answer, options)}
          ></hui-factory-review-center>
        </section>`
      : nothing}
    <hui-factory-agent-loop
      .lane=${lane}
      .decisions=${props.decisions}
      .artifacts=${props.artifacts}
    ></hui-factory-agent-loop>
    ${renderLeaderPromptBar(props, lane)}
  </div>`;
}
