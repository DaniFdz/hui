/**
 * The chat header's Run status: the compact trigger and the popover that holds a conversation's
 * goal (with its controls and editor), its Task progress plan, the latest batch of helpers, child
 * sessions and background watchers. The popover is HUI's only home for those surfaces, and it
 * opens only when the operator opens it: a run never opens or closes it, and neither does the
 * width of the window. The trigger stays out of the transcript so a phone keeps the whole
 * conversation. The pill morphs into the panel and back as one painted box: the panel's width and
 * height grow out of the trigger's box to the actions group's pinned top-right. The top stays
 * fixed while the right edge travels; the pill is not drawn at all while the panel is out — the
 * panel's first line is its own title and the close: one button carrying the pill's mark, its one
 * state word and count at the card's left padding, plus its chevron mark keeping the pill's slot
 * at the box's right edge, so a tap anywhere on that line closes the panel. Left-aligned copy
 * inside a box growing to the left would glide with that edge, so the title's copy is held while
 * the box grows and written once it has arrived; the rows inside it fade in behind the box, and a
 * close draws the same box back into the pill before the overlay hides the dialog, dropping the
 * title with its first frame and painting the pill once that close has landed. Escape and an
 * outside click close it too, and so does the phone header's session-list control, whose tap the
 * panel would otherwise take.
 *
 * The box that shows the panel is the UI SDK's `<ui-popover>` above the Popover API floor, and Web Awesome's `<wa-popover>`
 * below it or after an entry that never arrived (`RunStatusOverlaySeam`). HUI keeps the panel, its paint and its morph on
 * both: the library places and dismisses the box, and the two dismissals it reports alone — Escape and an outside press —
 * are the ones HUI has always honoured, because a `focus-out` dismissal would fold the panel when the operator clicked
 * anywhere else on the page.
 */
import { html, nothing, type TemplateResult } from "lit";
import { ref } from "lit/directives/ref.js";
import { keyed } from "lit/directives/keyed.js";
import type { SessionGoal, SessionView, SubagentTaskView } from "../../api/sessions.ts";
import { loadPopover } from "../../components/ui-sdk/loader.ts";
import { ANCHORED_POPOVER_ATTR, popoverBox, popoverTag } from "../../components/ui-sdk/popover.ts";
import { supportsUiSdkOverlays } from "../../components/ui-sdk/support.ts";
import { configureAnchoredPopover, type AnchoredPopoverContent } from "../../lib/anchored-overlay.ts";
import { sessionStatusLabel } from "../../lib/session/labels.ts";
import { runStatusChildRows } from "../../lib/session/sidebar-sessions.ts";
import { mountEditorAtEnd } from "../../lib/composer/textarea.ts";
import { formatChangePercent, formatMetricValue, formatSignedValue, goalMeasure } from "../../lib/goal-attempts.ts";
import {
  goalSectionStatus,
  runStatus,
  runStatusHeadCopyTiming,
  runStatusMorphBoxes,
  runStatusMorphPhase,
  runStatusMorphTiming,
  runStatusPanelChosen,
  runStatusPanelOpen,
  runStatusTriggerPainted,
  type RunStatusModel,
  type RunStatusMorphBox,
  type RunStatusMorphPhase,
  type RunStatusMorphRect,
  type RunStatusPanelState,
  type RunStatusTone,
} from "../../lib/chat/run-status.ts";
import { renderMarkdown } from "../../lib/markdown/markdown.ts";
import { relativeTime } from "../../lib/message-metadata.ts";
import { subagentElapsed, subagentVisualState, type SubagentVisualState } from "../../lib/subagent-activity.ts";
import { icons } from "../../lib/icons.ts";
import { renderWatcherRows, type WatcherActivityProps } from "./watcher-activity.ts";

/** The goal editor's transient state: whether the objective is being retyped and why a save was refused. */
export type GoalPanelState = { editing: boolean; error: string };

export type RunStatusProps = {
  /** Unique per pane; names the trigger and the popover it anchors. */
  id: string;
  session: SessionView;
  subagents: readonly SubagentTaskView[];
  childSessions: readonly SessionView[];
  /** Lazy rows follow the popover's own show/after-hide events, retaining content through its close morph. */
  panelOpen: boolean;
  onPanelOpenChange: (open: boolean) => void;
  /** Background watchers, when this conversation has any. */
  watchers?: WatcherActivityProps;
  /** The conversation is still opening/starting: nothing live to report yet. */
  loading: boolean;
  streaming: boolean;
  /** A question or secret request is waiting for the operator. */
  waiting: boolean;
  sending: boolean;
  connectionLive: boolean;
  goalPanel: GoalPanelState;
  progressRefresh: { pending: boolean; error: string | undefined };
  onRecomputeProgress: () => void;
  onGoalChange: (kind: "pause" | "resume" | "clear") => void;
  onGoalEdit: () => void;
  onGoalSave: (objective: string) => void;
  onGoalCancelEdit: () => void;
  onSelectSubagent: (sessionId: string) => void;
};

const goalPauseIcon = html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5v14M14.5 5v14" /></svg>`;
const goalTargetIcon = html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3" /></svg>`;
const orbitIcon = html`<span class="hui-orbit" aria-hidden="true"><i></i><i></i><i></i></span>`;

/** The trigger's mark and the popover header's, one per Run status tone. */
function renderRunStatusMark(tone: RunStatusTone): TemplateResult {
  if (tone === "running") return html`<span class="session-run-spinner" aria-hidden="true"></span>`;
  if (tone === "paused") return goalPauseIcon;
  if (tone === "blocked" || tone === "attention") return icons.alertTriangle;
  if (tone === "waiting") return icons.messageSquare;
  if (tone === "done") return icons.check;
  return goalTargetIcon;
}

/** Only a changed active set remounts the one-shot ring; streamed frames retain its animation and node. */
function renderActivity(model: RunStatusModel) {
  if (model.activity.count === 0) return nothing;
  const activity = model.activity;
  return html`<span class="chat-run-status__activity-dot" aria-hidden="true">${keyed(activity.signature, html`<span class="chat-run-status__activity-ping"></span>`)}</span>`;
}

function subagentSnippet(task: SubagentTaskView): string {
  if (task.status === "queued") return "Waiting for a free slot…";
  if (task.status === "starting") return "Starting…";
  if (task.status === "running") return task.summary?.trim() || "Running…";
  if (task.status === "completed") return task.summary?.trim() || "Completed";
  if (task.status === "cancelled") return task.error?.trim() || "Cancelled";
  if (task.status === "timed_out") return task.error?.trim() || "Timed out";
  if (task.status === "interrupted") return task.error?.trim() || "Interrupted";
  return task.error?.trim() || "Failed";
}

function renderSubagentStatusIcon(status: string) {
  const state = subagentVisualState(status);
  if (state === "running") return orbitIcon;
  if (state === "completed") return html`<span class="hui-subagent-status hui-subagent-status--completed">${icons.check}</span>`;
  if (state === "queued") return html`<span class="hui-subagent-status hui-subagent-status--queued">${icons.circle}</span>`;
  if (state === "cancelled") return html`<span class="hui-subagent-status hui-subagent-status--cancelled">${icons.circleX}</span>`;
  return html`<span class="hui-subagent-status hui-subagent-status--failed">${icons.alertTriangle}</span>`;
}

/** What a helper's row says under its name: the parent's latest summary, or why it stopped. */
function helperRow(props: RunStatusProps, task: SubagentTaskView) {
  const snippet = subagentSnippet(task).replace(/\s+/g, " ");
  const elapsed = task.status === "queued" ? undefined : subagentElapsed(task);
  return html`<button
    type="button"
    class="chat-run-status__helper chat-run-status__helper--${subagentVisualState(task.status)}"
    data-subagent-task-id=${task.taskId}
    data-subagent-session-id=${task.sessionId}
    aria-label=${`Open subagent ${task.title}${elapsed ? `, ${elapsed}` : ""}`}
    @click=${(event: Event) => {
      leaveRunStatusPanel(event);
      props.onSelectSubagent(task.sessionId);
    }}
  >
    <span class="chat-run-status__helper-icon">${renderSubagentStatusIcon(task.status)}</span>
    <span class="chat-run-status__helper-copy">
      <span class="chat-run-status__helper-title">${task.title}</span>
      <span class="chat-run-status__helper-snippet">${snippet}</span>
    </span>
    ${elapsed ? html`<span class="chat-run-status__helper-time">${elapsed}</span>` : nothing}
  </button>`;
}

function helperMark(task: SubagentTaskView): TemplateResult {
  const state: SubagentVisualState = subagentVisualState(task.status);
  return html`<span class="chat-run-status__marker" data-state=${state} aria-hidden="true"></span>`;
}

function renderHelpers(props: RunStatusProps, model: RunStatusModel, id: string) {
  const helpers = model.helpers;
  if (!helpers) return nothing;
  const counts = helpers.allFinished
    ? `${helpers.completed} completed · ${helpers.failed} failed or stopped`
    : `${helpers.running} running · ${helpers.queued} queued · ${helpers.failed} failed or stopped`;
  const outcome = helpers.allFinished
    ? props.streaming
      ? "Child runs finished. The parent is processing their results."
      : "Child runs finished. Check the conversation for the final response."
    : undefined;
  const rows = html`<div class="chat-run-status__helpers-list">${helpers.tasks.map((task) => helperRow(props, task))}</div>${outcome ? html`<p class="chat-run-status__outcome">${outcome}</p>` : nothing}`;
  // A big batch folds its per-child rows behind one disclosure; the counts and dots stay visible above it.
  const children = helpers.tasks.length > 6
    ? html`<details class="chat-run-status__children"><summary>Child details<span class="chat-run-status__meta">${helpers.tasks.length}</span><span class="chat-run-status__chevron" aria-hidden="true">${icons.chevronDown}</span></summary>${rows}</details>`
    : rows;
  // A wholly successful batch is history, so it starts folded.
  if (helpers.allSucceeded) {
    return html`<section class="chat-run-status__section" aria-labelledby=${`${id}-helpers-title`}>
      <details class="chat-run-status__success">
        <summary class="chat-run-status__section-head">
          <span class="chat-run-status__success-mark" aria-hidden="true">${icons.check}</span>
          <span class="chat-run-status__section-title" id=${`${id}-helpers-title`}>Helpers</span>
          <span class="chat-run-status__meta">${helpers.completed} completed</span>
          <span class="chat-run-status__chevron" aria-hidden="true">${icons.chevronDown}</span>
        </summary>
        ${rows}
      </details>
    </section>`;
  }
  return html`<section class="chat-run-status__section" aria-labelledby=${`${id}-helpers-title`}>
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title" id=${`${id}-helpers-title`}>Helpers</span>
      <span class="chat-run-status__meta">${helpers.finished} of ${helpers.total}</span>
    </div>
    <div class="chat-run-status__markers" aria-hidden="true">${helpers.tasks.map(helperMark)}</div>
    <p class="chat-run-status__counts">${counts}</p>
    ${children}
  </section>`;
}

function renderChildSessions(props: RunStatusProps, model: RunStatusModel) {
  if (!props.panelOpen || !model.childSessions.length) return nothing;
  const { rows, more } = runStatusChildRows(model.childSessions);
  return html`<section class="chat-run-status__section" aria-label="Sessions">
    <div class="chat-run-status__section-head"><span class="chat-run-status__section-title">Sessions</span></div>
    <div class="chat-run-status__helpers-list">${rows.map((session) => html`<button
      type="button" class="chat-run-status__helper chat-run-status__session" data-child-session-id=${session.id}
      aria-label=${`Open session ${session.title}`}
      @click=${(event: Event) => {
        leaveRunStatusPanel(event);
        props.onSelectSubagent(session.id);
      }}>
      <span class="chat-run-status__helper-copy"><span class="chat-run-status__helper-title">${session.title}</span></span>
      <span class="chat-run-status__meta">${sessionStatusLabel(session)}</span>
    </button>`)}</div>
    ${more ? html`<p class="chat-run-status__note">+${more} more</p>` : nothing}
  </section>`;
}

function renderPlan(props: RunStatusProps, model: RunStatusModel, id: string) {
  const plan = model.plan;
  if (!plan) return nothing;
  const body = html`
    ${plan.steps.length > 0 ? html`<div class="chat-run-status__steps-region" role="region" aria-label="Task progress steps" data-testid="task-progress-steps"><ol class="chat-run-status__steps">${plan.steps.map((step) => html`<li class="chat-run-status__step" data-status=${step.status} data-testid="task-progress-step">
      <span class="chat-run-status__step-mark" aria-hidden="true">${step.status === "completed" ? icons.check : step.status === "in_progress" ? html`<span class="session-run-spinner"></span>` : icons.circle}</span>
      <span>${step.step}</span>
    </li>`)}</ol></div>` : nothing}
    ${plan.markdown ? html`<div class="chat-run-status__plan-note">${renderMarkdown(plan.markdown)}</div>` : nothing}`;
  return html`<section class="chat-run-status__section chat-run-status__plan" data-testid="task-progress" aria-label="Task progress">
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title" id=${`${id}-plan-title`}>Plan</span>
      ${plan.current ? html`<span class="chat-run-status__plan-current">${plan.current.step}</span>` : nothing}
      <span class="chat-run-status__meta">${plan.done} of ${plan.total}</span>
      <button type="button" class="btn btn--ghost chat-run-status__recompute"
        data-hui-tooltip="Ask HUI to recompute the plan from what is actually done and running"
        ?disabled=${props.progressRefresh.pending || !props.connectionLive || props.loading || !["idle", "running"].includes(props.session.status)}
        @click=${props.onRecomputeProgress}>${props.progressRefresh.pending ? "Recomputing…" : "Recompute"}</button>
    </div>
    ${props.progressRefresh.error ? html`<p class="chat-run-status__note" role="alert">Could not recompute the plan: ${props.progressRefresh.error}</p>` : nothing}
    ${body}
  </section>`;
}

/** What an objective edit does to what the goal measures: the replacement starts from no metric and no runs. */
function goalEditsMeasurement(goal: SessionGoal): string {
  return goal.metric || goal.attempts?.length ? " Its measured runs are cleared." : "";
}

function renderGoalActions(props: RunStatusProps, goal: SessionGoal) {
  if (props.goalPanel.editing) {
    const editable = !props.sending && props.connectionLive && !props.streaming && props.session.status === "idle";
    return html`<form class="goal-edit" @submit=${(event: Event) => {
      event.preventDefault();
      const field = (event.currentTarget as HTMLFormElement).elements.namedItem("objective");
      if (field instanceof HTMLTextAreaElement) props.onGoalSave(field.value);
    }}>
      <textarea name="objective" rows="3" aria-label="Goal objective" spellcheck="true"
        ${ref((element) => mountEditorAtEnd(element, goal.objective))}></textarea>
      ${props.goalPanel.error ? html`<p class="goal-edit__error" role="alert">${props.goalPanel.error}</p>` : nothing}
      <p class="goal-edit__hint">${editable
        ? `Saving starts the goal again with this objective and sends it as the next turn.${goalEditsMeasurement(goal)}`
        : "Finish or stop the active turn before changing the objective."}</p>
      <div class="goal-edit__actions">
        <button type="submit" class="btn btn--sm primary" ?disabled=${!editable}>Save goal</button>
        <button type="button" class="btn btn--sm" @click=${props.onGoalCancelEdit}>Cancel</button>
      </div>
    </form>`;
  }
  const editable = !props.sending && props.connectionLive && !props.streaming && props.session.status === "idle";
  return html`<div class="chat-run-status__actions">
    ${goal.status === "active"
      ? html`<button type="button" class="btn btn--sm primary" aria-label="Pause goal" ?disabled=${props.sending} @click=${() => props.onGoalChange("pause")}>Pause</button>`
      : goal.status === "complete"
        ? nothing
        : html`<button type="button" class="btn btn--sm primary" aria-label="Resume goal" ?disabled=${props.sending} @click=${() => props.onGoalChange("resume")}>Resume</button>`}
    <button type="button" class="btn btn--sm" aria-label="Edit goal objective" title="Edit goal objective"
      ?disabled=${!editable} @click=${props.onGoalEdit}>Edit</button>
    <button type="button" class="btn btn--sm" aria-label="Clear goal" title="Clear goal"
      ?disabled=${props.sending} @click=${() => props.onGoalChange("clear")}>Clear</button>
  </div>`;
}

function renderWatchers(props: RunStatusProps) {
  const watchers = props.watchers;
  if (!watchers || watchers.watchers.length === 0) return nothing;
  const running = watchers.watchers.filter((watcher) => watcher.state === "running").length;
  const meta = running ? `${running} running` : `${watchers.watchers.length} watcher${watchers.watchers.length === 1 ? "" : "s"}`;
  const rows = html`<div class="chat-run-status__watchers">${renderWatcherRows(watchers)}</div>`;
  // Keep a long watcher list from pushing everything below it; a few stay open as rows.
  const list = watchers.watchers.length > 4
    ? html`<details class="chat-run-status__watchers-details"><summary>Watcher details<span class="chat-run-status__meta">${watchers.watchers.length}</span><span class="chat-run-status__chevron" aria-hidden="true">${icons.chevronDown}</span></summary>${rows}</details>`
    : rows;
  return html`<section class="chat-run-status__section" aria-label="Background watchers">
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title">Watchers</span>
      <span class="chat-run-status__meta">${meta}</span>
    </div>
    ${list}
  </section>`;
}

function renderGoal(props: RunStatusProps, model: RunStatusModel, id: string) {
  const goal = model.goal;
  if (!goal) return nothing;
  const continuations = goal.continuations === 1 ? "1 automatic turn" : `${goal.continuations} automatic turns`;
  // One state word per box: the head already names the goal's state whenever its word is that state, so the section head
  // prints the title alone then and carries the state only when the head says something else.
  const status = goalSectionStatus(model, goal);
  return html`<section class="chat-run-status__section" aria-labelledby=${`${id}-goal-title`}>
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title" id=${`${id}-goal-title`}>Goal</span>
      ${status ? html`<span class="chat-run-status__meta" data-status=${goal.status}>${status}</span>` : nothing}
    </div>
    <p class="chat-run-status__objective">${goal.objective}</p>
    ${goal.note ? html`<p class="chat-run-status__note">${goal.note}</p>` : nothing}
    ${renderGoalAttempts(props, goal)}
    <p class="chat-run-status__set">Set ${relativeTime(Date.parse(goal.createdAt))}${goal.continuations > 0 ? ` · ${continuations}` : ""}</p>
    ${renderGoalActions(props, goal)}
  </section>`;
}

/** A number cell's text: the bare number the attempt measured, or an em dash when it measured none. The unit is printed
 * once on the metric line above the table, so a five-character one cannot widen a numeric column past its own share. */
function numberCell(value: number | undefined, format: (value: number) => string): string {
  return typeof value === "number" && Number.isFinite(value) ? format(value) : "—";
}

/**
 * The goal's measured runs, once the operator has the panel open: the metric line — the baseline, the best run and the
 * change between them — and one row per attempt, each carrying the verdict its metric's direction gives it. A closed
 * panel builds none of it, as the child sessions below it do; a goal with no metric or no attempts draws nothing here
 * and reads exactly as it did before attempts existed. Every number is drawn from `goalMeasure`, so the verdict, the
 * best run and the change cannot disagree with what the Run status detail says.
 */
function renderGoalAttempts(props: RunStatusProps, goal: SessionGoal) {
  if (!props.panelOpen) return nothing;
  const measure = goalMeasure(goal);
  if (!measure) return nothing;
  const { metric } = measure;
  const best = measure.best ? formatMetricValue(measure.best.value, metric.unit) : "—";
  return html`<div class="chat-run-status__goal-attempts">
    <p class="chat-run-status__goal-metric" data-testid="goal-metric"><span class="chat-run-status__goal-metric-label">${metric.label}</span> <span class="chat-run-status__goal-metric-value">${formatMetricValue(measure.baseline.value, metric.unit)}</span> <span class="chat-run-status__goal-arrow" aria-hidden="true">→</span> <span class="chat-run-status__goal-metric-value">${best}</span>${measure.changePercent === undefined ? nothing : html` <span class="chat-run-status__goal-change"><span class="chat-run-status__goal-separator" aria-hidden="true">·</span> <span class="chat-run-status__goal-percent">${formatChangePercent(measure.changePercent, 1)}</span></span>`}</p>
    <table class="chat-run-status__goal-table" data-testid="goal-attempts" aria-label=${`Measured ${metric.label} attempts${metric.unit ? ` in ${metric.unit}` : ""}`}>
      <thead><tr>
        <th scope="col">Run</th>
        <th scope="col">Hypothesis</th>
        <th scope="col">Value</th>
        <th scope="col">Δ</th>
        <th scope="col">Decision</th>
      </tr></thead>
      <tbody>${measure.rows.map((row) => html`<tr data-verdict=${row.verdict}>
        <td class="chat-run-status__goal-run">${row.attempt.n}</td>
        <th scope="row" class="chat-run-status__goal-hypothesis" tabindex="0" data-hui-tooltip=${row.attempt.hypothesis}>${row.attempt.hypothesis}</th>
        <td class="chat-run-status__goal-number">${numberCell(row.attempt.value, formatMetricValue)}</td>
        <td class="chat-run-status__goal-number">${numberCell(row.delta, formatSignedValue)}</td>
        <td class="chat-run-status__goal-decision">${row.attempt.decision}</td>
      </tr>`)}</tbody>
    </table>
  </div>`;
}

/** Which overlay draws the panel: the library's `<ui-popover>` above the Popover API floor, Web Awesome's below it. */
export type RunStatusSurfaceMode = "wa" | "sdk";

/** Web Awesome's popover as this view drives it: its open state, floating-ui's two offsets, and its own re-anchoring. */
type WebAwesomePopover = HTMLElement & {
  open: boolean;
  distance: number;
  skidding: number;
  hide: () => Promise<void> | void;
  popup?: { reposition: () => void };
};

/** The library's popover as this view drives it: its open state and its own close request. */
type LibraryPopover = HTMLElement & {
  open: boolean;
  /** Present once the entry has upgraded the element: before that, the box is not something HUI may open. */
  api?: { close?: (options?: { reason?: string }) => boolean };
};

/** The library's placement box: the wrapper its positioner pins, and the element HUI measures the panel through. */
type LibraryPopoverContent = HTMLElement & AnchoredPopoverContent;

/**
 * The overlay that draws one panel, and what the morph needs of either: its open state, the measured box it is pinned at,
 * the way it is asked to close, and the way it re-reads the panel once the morph hands the panel back.
 */
type RunStatusSurface = {
  mode: RunStatusSurfaceMode;
  element: WebAwesomePopover | LibraryPopover;
  /** The library's placement box; null below the floor, where the popover is itself the placed box. */
  content: LibraryPopoverContent | null;
  /** The pill: the panel hangs off its box, and a close gives it its focus back. */
  trigger: HTMLElement;
};

/** What a press on the pill, the overlay's own report or a dismissal means to HUI's fold. */
export type RunStatusOverlaySignal =
  /** The panel is out: the pill stops being painted and the open may grow out of its box. */
  | { type: "show" }
  /** The overlay has placed and shown the panel: the morph may measure its settled box. */
  | { type: "after-show" }
  /** The overlay was asked to close. `refuse` keeps it open: the operator did not ask for this one. */
  | { type: "hide"; refuse: boolean }
  /** The overlay is done taking the panel off screen: a fold that ended here hands its flow back. */
  | { type: "after-hide" };

/**
 * One page's road onto whichever overlay draws its Run status panels: `<ui-popover>` from the UI SDK above the Popover API
 * floor, and Web Awesome's `<wa-popover>` below it.
 *
 * Below the floor Web Awesome owns the whole road: its popover names the pill as its trigger (`for`), opens on the pill's
 * press, and reports all four points a morph draws between — `wa-show`, `wa-after-show`, `wa-hide` (cancelable) and
 * `wa-after-hide`.
 *
 * Above it the library owns the placement and the dismissals, and HUI owns the open: the pill's press is HUI's, because the
 * library's trigger is an element whose entry has to arrive before it can take a press, and a controlled `open` write
 * reports no change. So the press downloads the entry (`loader.ts`; never at page load), pins the measured box and hides
 * the panel, and then opens it — `openchangecomplete` says when it has been placed. The library's `openchange` carries the
 * dismissals, and its `focus-out` reason is refused: Web Awesome's popover keeps the panel open when the focus leaves it,
 * and folding on that would close the panel the operator was reading because they clicked elsewhere.
 *
 * An entry that never arrives hands the panel back to today's box: the press reports the panel shut, which draws the page
 * again, and this seam's mode is Web Awesome's from then on — a failed chunk costs a press, not the panel. Nothing is
 * downloaded below the floor or while an entry has failed.
 */
export class RunStatusOverlaySeam {
  readonly #aboveFloor: () => boolean;
  readonly #download: () => Promise<unknown>;
  /** The entry's elements are registered, so the library's box can be opened. */
  #loaded = false;
  /** The first press's download, shared by every press while it is in flight. */
  #loading: Promise<unknown> | null = null;
  /** The entry never arrived: today's box is the panel until the page is loaded again. */
  #failed = false;

  constructor(options: { aboveFloor?: () => boolean; download?: () => Promise<unknown> } = {}) {
    this.#aboveFloor = options.aboveFloor ?? supportsUiSdkOverlays;
    this.#download = options.download ?? loadPopover;
  }

  /** The box a render draws: the library's above the floor, Web Awesome's below it or after an entry that never came. */
  get mode(): RunStatusSurfaceMode {
    return this.#aboveFloor() && !this.#failed ? "sdk" : "wa";
  }

  /**
   * A press on the pill, above the floor: starts the entry's one download and resolves `"open"` when the panel may open.
   * `"fallback"` says the entry never arrived and the panel stays shut, which the caller reports so the page draws the box
   * it has always drawn on its next render.
   */
  async open(): Promise<"open" | "fallback"> {
    if (this.mode !== "sdk" || this.#loaded) return "open";
    this.#loading ??= this.#download();
    try {
      await this.#loading;
      this.#loaded = true;
      return "open";
    } catch {
      // A failed download is dropped so the next press asks again (see `loader.ts`); the box stays Web Awesome's until then.
      this.#loading = null;
      this.#failed = true;
      return "fallback";
    }
  }

  /**
   * What the overlay reported, as the four points HUI's fold draws between. Web Awesome's names pass through as they are;
   * the library's `openchange` and `openchangecomplete` carry the same four. A `focus-out` dismissal is the one this seam
   * refuses: the panel closes when the operator closes it.
   */
  heard(name: string, detail: { value?: unknown; reason?: string } = {}): RunStatusOverlaySignal | undefined {
    switch (name) {
      case "wa-show":
        return { type: "show" };
      case "openchange":
        return detail.value === false
          ? { type: "hide", refuse: detail.reason === "focus-out" }
          : { type: "show" };
      case "wa-after-show":
        return { type: "after-show" };
      case "wa-hide":
        return { type: "hide", refuse: false };
      case "wa-after-hide":
        return { type: "after-hide" };
      case "openchangecomplete":
        return { type: detail.value === true ? "after-show" : "after-hide" };
      default:
        return undefined;
    }
  }
}

/** The page's one seam: the floor, the entry and a failed download are the page's, not one panel's. */
const overlaySeam = new RunStatusOverlaySeam();

/** One panel's state, kept by its overlay element so a streamed frame never loses the operator's choice. */
type RunStatusPopoverState = {
  /** This render's overlay and the pill it hangs off, so a listener always acts on the elements the page shows. */
  surface: RunStatusSurface;
  panel: RunStatusPanelState;
  /** The panel is drawn: the last open state its own show or hide reported. */
  shown: boolean | undefined;
  /** The box travelling out of the pill or back into it. */
  morph: RunStatusMorph | undefined;
  /** The open whose first frame waits for the overlay's own show to settle. */
  grow: RunStatusGrow | undefined;
  /** The panel still drawn at the pill's box after a close, until the overlay has taken the dialog off screen. */
  painted: RunStatusMorph | undefined;
  /** The trigger a close took the focus from, until the panel is gone and can give it back. */
  returnFocus: HTMLElement | undefined;
  /** A close the phone header's session-list control made: that control keeps the focus, not the pill. */
  keepFocus: boolean;
};

/** One morph in flight: the panel's own box, the trigger it grew from, and the animations drawing it. */
type RunStatusMorph = {
  surface: RunStatusSurface;
  panel: HTMLElement;
  trigger: HTMLElement;
  animations: readonly Animation[];
  /** An open's head copy fading in once the box has landed: it is not cut with the shape, it is that arrival. */
  arrival: Animation | undefined;
  phase: RunStatusMorphPhase;
};

/** An open held unpainted until the overlay has shown it, so the panel's first frame can be the pill's box. */
type RunStatusGrow = {
  panel: HTMLElement;
  trigger: HTMLElement;
  timing: { duration: number; easing: string };
  /** The pill's box and corner, read before the panel painted its settled size over it. */
  pill: RunStatusMorphRect;
  pillRadius: number;
};

const popoverStates = new WeakMap<Element, RunStatusPopoverState>();

/** Whether the overlay has the panel out, as the element itself says. */
function surfaceOpen(surface: RunStatusSurface): boolean {
  return surface.element.open === true;
}

/**
 * Asks the overlay to close through its own dismissal, so the fold draws on either path: Web Awesome's `hide()` and the
 * library's `api.close()` both report the close the operator's own press would, and the fold releases it when its box has
 * arrived.
 */
function requestRunStatusClose(surface: RunStatusSurface): void {
  if (surface.mode === "wa") {
    void (surface.element as WebAwesomePopover).hide();
    return;
  }
  const overlay = surface.element as LibraryPopover;
  if (overlay.api?.close) overlay.api.close({ reason: "imperative" });
  else overlay.open = false;
}

/** Re-reads the panel's box after a morph took it out of the overlay's flow. The library watches its content's own size, so
 * it re-places when the panel returns; Web Awesome has to be asked. */
function repositionRunStatusPanel(surface: RunStatusSurface): void {
  if (surface.mode === "wa") (surface.element as WebAwesomePopover).popup?.reposition();
}

/** The actions group whose right edge the panel's right edge lands on, when the header drew one. */
function actionsGroupOf(trigger: HTMLElement): Element | null {
  return trigger.closest(".chat-pane__header-actions");
}

/**
 * Pins the panel at the actions group's top-right, clear of the phone's leading navigation toggle, in the names the overlay
 * that draws it reads. Web Awesome hands `distance` and `skidding` to floating-ui's main and cross axis; the library takes
 * the same measured pair as `side-offset` and `align-offset` (`lib/anchored-overlay.ts`). Both are measured, not second
 * copies of CSS dimensions.
 */
export function pinRunStatusPanel(
  surface: Pick<RunStatusSurface, "mode" | "element" | "content" | "trigger">,
  actionsGroup: Element | null,
): void {
  const { trigger } = surface;
  const height = trigger.offsetHeight;
  const skid = actionsGroup ? actionsGroup.getBoundingClientRect().right - trigger.getBoundingClientRect().right : 0;
  if (surface.mode === "wa") {
    const popover = surface.element as WebAwesomePopover;
    if (height > 0) popover.distance = -height;
    popover.skidding = skid;
    return;
  }
  if (surface.content) {
    configureAnchoredPopover(surface.content, { anchor: trigger, preferredSide: "bottom", alignment: "end", overlap: height, skid });
  }
}

/**
 * Records the overlay's own show or hide as the panel's open state, whether the operator pressed the trigger or dismissed
 * the panel they were reading: Escape, an outside click, the head's close line, another pane's Run status opening — Web
 * Awesome's popover is a singleton, so opening another pane's closes this one with a `wa-hide` the operator did not aim at
 * this panel — or the button that opens the phone's navigation drawer. Nothing else opens it, and a close recorded this way
 * still holds until the operator opens the panel again.
 */
function settleRunStatusPanel(surface: RunStatusSurface, open: boolean): void {
  const { trigger } = surface;
  if (trigger.getAttribute("aria-expanded") !== String(open)) trigger.setAttribute("aria-expanded", String(open));
  const state = popoverStates.get(surface.element);
  if (!state) return;
  state.panel = runStatusPanelChosen(open);
}

/** Syncs the trigger's own accessibility state with the operator's: the panel this trigger anchors, and whether that
 * panel is out. It never opens or closes the overlay; the pill's press and the overlay's own dismissal do. */
function applyRunStatusPanel(trigger: HTMLElement, panelId: string, state: RunStatusPopoverState): void {
  if (trigger.getAttribute("aria-controls") !== panelId) trigger.setAttribute("aria-controls", panelId);
  // A close draws before it hides: while the box travels back into the pill, the overlay stays open, and the control
  // already reports the panel closed rather than disagreeing with the box the operator is watching leave.
  if (state.morph?.phase === "closing") return;
  const open = runStatusPanelOpen(state.panel);
  if (trigger.getAttribute("aria-expanded") !== String(open)) trigger.setAttribute("aria-expanded", String(open));
}

/** Whether this window asked for no motion; a morph then never starts and the panel opens and closes at once. */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The shell's own timing for the morph, read from the panel it animates so the CSS and the animation cannot drift. */
function runStatusMorphTimingOf(element: Element): { duration: number; easing: string } | undefined {
  const style = getComputedStyle(element);
  return runStatusMorphTiming(style.getPropertyValue("--duration-normal"), style.getPropertyValue("--ease-out"));
}

/** One box the morph reads: measured once at each end of the morph, never per frame. */
function runStatusMorphRect(element: Element): RunStatusMorphRect {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
}

/** The corner a box rounds with: the trigger's `999px` is the pill's own 14px at 28px tall. */
function runStatusRadiusOf(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
}

/** One end of the box as the three properties the morph travels on: its width, its height and its corner. */
function runStatusBoxFrame(box: RunStatusMorphBox): Keyframe {
  return { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, borderRadius: `${box.radius}px` };
}

/** How much of the panel's rows are legible by the morph's progress: the box takes its room first. The head's copy is
 * not on this curve: left-aligned, it would travel with the box's left edge, so it waits for the box to arrive. */
const CONTENT_SHOWN_FROM = 0.45;
const CONTENT_SHOWN_TO = 0.75;
/** The head's rule and its chevron mark belong to the panel, not to the pill's box: they arrive after the rows have. */
const CHROME_SHOWN_FROM = 0.7;
/** A closing box has to read as the pill before it arrives, so the rows and the chrome leave in its first quarter. */
const CONTENT_HIDDEN_BY = 0.25;

/** The inline styles a morph borrows, in the names CSS knows them by. */
const MORPH_STYLES = ["position", "left", "top", "width", "height", "border-radius", "overflow", "contain", "will-change", "visibility"] as const;

/** Hands the panel the popover's own flow and scrolling back. The trigger is not part of this: the show and hide own
 * its paint, so an open panel never repaints the pill beside itself. */
function returnRunStatusPanel(panel: HTMLElement): void {
  for (const name of MORPH_STYLES) panel.style.removeProperty(name);
}

/** Takes the panel's box out of the popover's flow for the morph: the box is the only thing that travels, and the
 * trigger keeps its own box where the pill was. */
function borrowRunStatusPanel(panel: HTMLElement): void {
  panel.style.position = "fixed";
  panel.style.overflow = "hidden";
  panel.style.contain = "layout paint";
  panel.style.willChange = "width, height";
}

/**
 * The pill is drawn exactly while the panel is not out: while it is, the panel's own title line carries the pill's mark,
 * word and count and the trigger keeps its box only as the anchor and for the name it gives back on close, so the two
 * boxes never show together.
 */
function paintRunStatusTrigger(trigger: HTMLElement, open: boolean): void {
  if (runStatusTriggerPainted(open)) trigger.style.removeProperty("visibility");
  else trigger.style.visibility = "hidden";
}

/** The copy over the box: faded by hand, because nothing inside the panel is scaled. The head's copy is not in this fade:
 * it is left-aligned, so it is held while the box grows and written once the box has arrived (see the arrival in
 * `startRunStatusGrow`), and a close drops it with its own first frame. */
function runStatusContentMorphs(panel: HTMLElement, timing: { duration: number; easing: string }, phase: RunStatusMorphPhase): { animations: Animation[]; arrival: Animation | undefined } {
  const options: KeyframeAnimationOptions = { duration: timing.duration, easing: "linear", fill: "both" };
  const animations: Animation[] = [];
  const body = panel.querySelector<HTMLElement>(".chat-run-status__body");
  const head = panel.querySelector<HTMLElement>(".chat-run-status__head");
  const chevron = panel.querySelector<HTMLElement>(".chat-run-status__collapse > svg");
  let arrival: Animation | undefined;
  if (body) {
    animations.push(body.animate(phase === "opening"
      ? [{ opacity: 0 }, { opacity: 0, offset: CONTENT_SHOWN_FROM }, { opacity: 1, offset: CONTENT_SHOWN_TO }]
      : [{ opacity: 1 }, { opacity: 0, offset: CONTENT_HIDDEN_BY }, { opacity: 0 }], options));
  }
  if (chevron) {
    // The chevron mark of the head's close: it starts pointing the way the closed pill's did and flips up over the growth,
    // so the frames the copy is held for still carry the control the operator pressed.
    animations.push(chevron.animate(phase === "opening"
      ? [{ transform: "rotate(0deg)" }, { transform: "rotate(180deg)" }]
      : [{ transform: "rotate(180deg)" }, { transform: "rotate(0deg)" }], { duration: timing.duration, easing: timing.easing, fill: "both" }));
  }
  if (head) {
    // The rule under the head is the panel's: its colour is the only part of a border a box can fade.
    const rule = getComputedStyle(head).borderBottomColor;
    animations.push(head.animate(phase === "opening"
      ? [{ borderBottomColor: "transparent" }, { borderBottomColor: "transparent", offset: CHROME_SHOWN_FROM }, { borderBottomColor: rule }]
      : [{ borderBottomColor: rule }, { borderBottomColor: "transparent", offset: CONTENT_HIDDEN_BY }, { borderBottomColor: "transparent" }], options));
  }
  const copy = panel.querySelector<HTMLElement>(".chat-run-status__state");
  if (copy) {
    const headCopy = runStatusHeadCopyTiming(timing, phase);
    const fade = copy.animate(phase === "opening"
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 1 }, { opacity: 0 }], { duration: headCopy.duration, delay: headCopy.delay, easing: timing.easing, fill: "both" });
    // An open's copy is written after the growth, so it is kept out of the shape's own cut; a close's fade is one of the
    // animations the fold draws and cancels.
    if (phase === "opening") arrival = fade;
    else animations.push(fade);
  }
  return { animations, arrival };
}

/** Stops whatever the last open or close started, leaving the panel its flow. */
function stopRunStatusMorph(state: RunStatusPopoverState): void {
  state.grow = undefined;
  const morph = state.morph;
  if (!morph) return;
  state.morph = undefined;
  for (const animation of morph.animations) animation.cancel();
  morph.arrival?.cancel();
  returnRunStatusPanel(morph.panel);
  // A fold cut short by a reopen leaves the dialog open while the hide that started it already reported the control
  // closed; the state the control reports follows what is on screen, so a reopen it can still take the panel back to.
  if (morph.phase === "closing") morph.trigger.setAttribute("aria-expanded", String(surfaceOpen(morph.surface)));
}

/** Gives a panel that has closed its flow back, once the overlay is done with it. */
function releaseRunStatusPainted(state: RunStatusPopoverState): void {
  const painted = state.painted;
  if (!painted) return;
  state.painted = undefined;
  for (const animation of painted.animations) animation.cancel();
  painted.arrival?.cancel();
  returnRunStatusPanel(painted.panel);
  // The panel was out of the overlay's flow while its box travelled, so the overlay re-reads the anchor and the panel.
  repositionRunStatusPanel(painted.surface);
}

/**
 * Holds the panel unpainted until the overlay has shown it, so the open can measure the box it has to become. A frame of
 * the finished panel is the flash the morph exists to avoid. Nothing here is recorded: the open belongs to
 * `settleRunStatusPanel`.
 */
function prepareRunStatusGrow(state: RunStatusPopoverState): void {
  stopRunStatusMorph(state);
  releaseRunStatusPainted(state);
  const { element, trigger } = state.surface;
  const panel = element.querySelector<HTMLElement>(".chat-run-status__panel");
  const timing = panel ? runStatusMorphTimingOf(panel) : undefined;
  if (!panel || !timing) return;
  panel.style.visibility = "hidden";
  state.grow = {
    panel,
    trigger,
    timing,
    pill: runStatusMorphRect(trigger),
    pillRadius: runStatusRadiusOf(trigger),
  };
}

/** Starts the prepared open: the panel's own box grows out of the pill's, and nothing inside it is transformed. */
function startRunStatusGrow(state: RunStatusPopoverState): void {
  const grow = state.grow;
  if (!grow) return;
  state.grow = undefined;
  const { panel, trigger, timing } = grow;
  const boxes = runStatusMorphBoxes({
    pill: grow.pill,
    panel: runStatusMorphRect(panel),
    pillRadius: grow.pillRadius,
    panelRadius: runStatusRadiusOf(panel),
    reducedMotion: false,
  });
  if (!boxes) {
    // No morph at all (reduced motion): the panel is the only box, so it shows at once while the pill stays hidden.
    panel.style.removeProperty("visibility");
    return;
  }
  borrowRunStatusPanel(panel);
  panel.style.removeProperty("visibility");
  const shape = panel.animate([runStatusBoxFrame(boxes.from), runStatusBoxFrame(boxes.to)], { duration: timing.duration, easing: timing.easing, fill: "both" });
  const content = runStatusContentMorphs(panel, timing, "opening");
  const morph: RunStatusMorph = { surface: state.surface, panel, trigger, phase: "opening", animations: [shape, ...content.animations], arrival: content.arrival };
  state.morph = morph;
  shape.onfinish = () => {
    if (state.morph !== morph) return;
    // The box has arrived, so the panel's title is written where it stays: every other animation is cut, and only the
    // panel gets its flow back — the pill is not painted again until a close has landed.
    for (const animation of morph.animations) animation.cancel();
    returnRunStatusPanel(panel);
    repositionRunStatusPanel(morph.surface);
    const arrival = morph.arrival;
    if (!arrival) {
      state.morph = undefined;
      return;
    }
    // The copy keeps fading in over the box it arrived on. A finished fade holds no effect of its own, so it is cancelled
    // once it ends and the morph is done.
    void arrival.finished.then(() => {
      if (state.morph !== morph) return;
      state.morph = undefined;
      arrival.cancel();
    }, () => {});
  };
}

/**
 * Draws a closing panel back into the pill's box. The overlay asked to hide the dialog and the panel is still painted, so
 * the same box that grew travels back; the dismissal itself is held (Web Awesome's `wa-hide` and the library's
 * `openchange` are both cancelable) until the box has arrived. The close's own bookkeeping already happened in
 * `settleRunStatusPanel`, and nothing here waits on the animation or writes a choice.
 */
function startRunStatusReverse(state: RunStatusPopoverState): void {
  const { element, trigger } = state.surface;
  stopRunStatusMorph(state);
  const panel = element.querySelector<HTMLElement>(".chat-run-status__panel");
  const timing = panel ? runStatusMorphTimingOf(panel) : undefined;
  const boxes = panel && timing
    ? runStatusMorphBoxes({ pill: runStatusMorphRect(trigger), panel: runStatusMorphRect(panel), pillRadius: runStatusRadiusOf(trigger), panelRadius: runStatusRadiusOf(panel), reducedMotion: false })
    : undefined;
  if (!panel || !timing || !boxes) {
    finishRunStatusClose(state.surface);
    return;
  }
  borrowRunStatusPanel(panel);
  const shape = panel.animate([runStatusBoxFrame(boxes.to), runStatusBoxFrame(boxes.from)], { duration: timing.duration, easing: timing.easing, fill: "both" });
  const morph: RunStatusMorph = {
    surface: state.surface,
    panel,
    trigger,
    phase: "closing",
    animations: [shape, ...runStatusContentMorphs(panel, timing, "closing").animations],
    arrival: undefined,
  };
  state.morph = morph;
  shape.onfinish = () => {
    if (state.morph !== morph) return;
    // The box stays at the pill's, filled by its own animation, until the overlay has taken the dialog off screen: putting
    // the panel back in flow first would flash its settled size for the frame between.
    state.morph = undefined;
    state.painted = morph;
    finishRunStatusClose(morph.surface);
  };
}

/** The overlay's own open state, which is how a close the fold held is released: Web Awesome takes the dialog off screen
 * and the library unmounts its content, and both report the landing this view settles on. */
function finishRunStatusClose(surface: RunStatusSurface): void {
  surface.element.open = false;
}

/** Finishes a close once the overlay has taken the dialog off screen: the panel gets its flow back, the pill paints
 * again where the box arrived, and the focus a close took from it comes back. */
function settleRunStatusClose(state: RunStatusPopoverState): void {
  releaseRunStatusPainted(state);
  paintRunStatusTrigger(state.surface.trigger, false);
  const focus = state.returnFocus;
  state.returnFocus = undefined;
  focus?.focus({ preventScroll: true });
}

/**
 * Keeps one popover's trigger in step with the panel, which only the operator opens and closes: the ref writes no open
 * state, it anchors the panel and reports whether it is out. The trigger's ref calls this after every render, including
 * each streamed frame, so it finds the overlay it anchors and only touches it when something actually changed. The ref
 * runs while its part is still a detached fragment, which is why a missing overlay retries once after the commit.
 */
function driveRunStatusPanel(trigger: Element | undefined, panelId: string, mode: RunStatusSurfaceMode, retry = true): void {
  if (!(trigger instanceof HTMLElement)) return;
  const element = document.getElementById(`${panelId}-surface`);
  if (!(element instanceof HTMLElement) || element.localName !== popoverTag(mode)) {
    if (retry) queueMicrotask(() => driveRunStatusPanel(trigger, panelId, mode, false));
    return;
  }
  const surface: RunStatusSurface = {
    mode,
    element: element as RunStatusSurface["element"],
    content: mode === "sdk" ? element.querySelector<LibraryPopoverContent>(":scope > ui-popover-content") : null,
    trigger,
  };
  applyRunStatusPanel(trigger, panelId, runStatusState(surface));
}

/**
 * One panel's state, kept by its overlay element and rebound to this render's overlay and pill: the seam's box reports the
 * open and the dismissals through its own event parts, so nothing here binds a listener a later render could leave behind.
 */
function runStatusState(surface: RunStatusSurface): RunStatusPopoverState {
  const existing = popoverStates.get(surface.element);
  if (existing) {
    existing.surface = surface;
    return existing;
  }
  const state: RunStatusPopoverState = {
    surface,
    panel: { open: false },
    shown: undefined,
    morph: undefined,
    grow: undefined,
    painted: undefined,
    returnFocus: undefined,
    keepFocus: false,
  };
  popoverStates.set(surface.element, state);
  return state;
}

/**
 * Records one open and prepares the box it grows out of: the pill's copy is the panel's from here on, and the panel is kept
 * off the page until the overlay has placed it. Nothing is drawn by an open that arrives while a close is still travelling.
 */
function openRunStatusPanel(state: RunStatusPopoverState): void {
  const { trigger } = state.surface;
  // A panel shown while a close is drawing would steal the box that close owns.
  if (state.morph?.phase === "closing") return;
  paintRunStatusTrigger(trigger, true);
  settleRunStatusPanel(state.surface, true);
  const phase = runStatusMorphPhase(state.shown, true, prefersReducedMotion());
  state.shown = true;
  if (phase === "opening") prepareRunStatusGrow(state);
  else stopRunStatusMorph(state);
}

/**
 * The overlay asked to close, by whatever road: Escape, an outside press, the head's close line, the phone header's
 * session-list control, or another pane's Run status opening. `refuse` is a dismissal HUI does not take — the library's
 * `focus-out` — and a fold already travelling holds its own dismissal until the box has arrived.
 */
function runStatusDismissing(state: RunStatusPopoverState, event: Event, refuse: boolean): void {
  if (state.morph?.phase === "closing") {
    event.preventDefault();
    return;
  }
  if (refuse) {
    // The library reports the focus leaving the panel as a dismissal; HUI's panel closes only when the operator closes it,
    // so nothing about the panel changes: no choice is recorded and no focus is owed.
    event.preventDefault();
    return;
  }
  const { trigger } = state.surface;
  const closing = runStatusMorphPhase(state.shown, false, prefersReducedMotion()) === "closing";
  state.shown = false;
  // The close's bookkeeping runs first and unchanged: the morph only draws, and never records a choice.
  settleRunStatusPanel(state.surface, false);
  const active = document.activeElement;
  const element = state.surface.element;
  // A close that already drew gives the focus back where it began; the hide that ends it must not reset that, because the
  // trigger is hidden by then and the focus has already fallen to the page. A close from the header's session-list control
  // keeps the focus on that control, which is where the tap put it.
  const keepsFocus = state.keepFocus;
  state.keepFocus = false;
  if (!state.painted) state.returnFocus = !keepsFocus && (element.contains(active) || active === trigger) ? trigger : undefined;
  if (!closing) {
    stopRunStatusMorph(state);
    return;
  }
  // The overlay asked to hide while the panel is still painted, so its own dismissal is held (both events are cancelable)
  // and the box draws itself back into the pill. Web Awesome puts itself back into its open state once the dispatch
  // returns, without a new show, so the panel keeps the position the popup gave it; the library never left its open state,
  // because the change was cancelled. The reverse ends by closing the overlay for real. The control keeps reporting the
  // panel open for the fold: it is still on screen, and a control that said otherwise would disagree with the screen until
  // the fold landed, which is the disagreement the shared settle gate waits out.
  event.preventDefault();
  startRunStatusReverse(state);
}

/**
 * Closes the panel through the head's close line, or another operator control: the operator's own close, recorded so no
 * later run reopens it, and the overlay asked to close so the box draws itself back into the pill. `keepFocus` leaves the
 * focus where a tap on another control of the header put it; the head line wants it back on the trigger.
 */
function closeRunStatusPanel(state: RunStatusPopoverState, options: { keepFocus: boolean }): void {
  state.panel = runStatusPanelChosen(false);
  state.keepFocus = options.keepFocus;
  requestRunStatusClose(state.surface);
}

/**
 * Closes every other Run status panel of this page that is open. Web Awesome's popover is a singleton page-wide — opening
 * one closes the rest, which is how one pane's Run status closes another's — and the library's is not, so HUI closes them
 * itself, through each one's own dismissal so each fold still draws.
 */
function closeOtherRunStatusPanels(surface: RunStatusSurface): void {
  for (const other of surface.element.ownerDocument.querySelectorAll<LibraryPopover>(`ui-popover[${ANCHORED_POPOVER_ATTR}]`)) {
    if (other === surface.element || other.open !== true) continue;
    other.api?.close?.({ reason: "imperative" });
  }
}

/**
 * The pill's press above the floor, which the library cannot take before its entry lands: the first press starts that
 * download and the panel opens when it has, as `hui-dialog` opens its box once `<ui-dialog>` is on the page. Everything the
 * close morph needs is set before the popover shows — the pill's box measured and pinned, the panel hidden — so the open
 * grows out of the pill, and `openchangecomplete` starts that growth where Web Awesome's `wa-after-show` does.
 */
async function pressRunStatusPanel(props: RunStatusProps, panelId: string, trigger: EventTarget | null): Promise<void> {
  if (!(trigger instanceof HTMLElement)) return;
  const element = document.getElementById(`${panelId}-surface`);
  const state = element ? popoverStates.get(element) : undefined;
  if (!state) return;
  if (surfaceOpen(state.surface)) {
    // The pill is not painted while the panel is out: this is the press the morph handed back to it mid-close.
    closeRunStatusPanel(state, { keepFocus: false });
    return;
  }
  const verdict = await overlaySeam.open();
  if (verdict !== "open") {
    // The entry never arrived: the panel stays shut, and reporting that draws today's box on the page's next render.
    props.onPanelOpenChange(false);
    return;
  }
  // The entry upgrades the elements it defines, so the box is only something HUI may open and measure once it is there.
  if (!trigger.isConnected || !("api" in state.surface.element)) return;
  closeOtherRunStatusPanels(state.surface);
  pinRunStatusPanel(state.surface, actionsGroupOf(trigger));
  props.onPanelOpenChange(true);
  openRunStatusPanel(state);
  state.surface.element.open = true;
}

/**
 * Closes the Run status panel a chat pane's control owns, when it is open. A phone's panel is pinned over the header row
 * the session-list control leads, so a tap there has to open the drawer and dismiss the panel in the same press: the
 * close is the operator's and holds until they open the panel again, and the control keeps the focus the tap gave it.
 */
export function dismissRunStatusPanel(controlId: string): void {
  const element = document.getElementById(`${controlId}-panel-surface`);
  const state = element ? popoverStates.get(element) : undefined;
  if (!element || !state || !surfaceOpen(state.surface)) return;
  closeRunStatusPanel(state, { keepFocus: true });
}

/** The Run status trigger and its popover, or nothing when this conversation has no goal, plan or recent batch. */
export function renderRunStatus(props: RunStatusProps) {
  if (props.loading) return nothing;
  const model = runStatus({
    goal: props.session.goal,
    progress: props.session.progress,
    subagents: props.subagents,
    childSessions: props.childSessions,
    ...(props.watchers ? { watchers: props.watchers.watchers } : {}),
    streaming: props.streaming,
    waiting: props.waiting,
  });
  if (!model.visible) return nothing;
  const triggerId = `${props.id}-trigger`;
  const panelId = `${props.id}-panel`;
  // The box this page can draw: the library's above the overlay floor, Web Awesome's below it or after an entry that never
  // arrived (`loader.ts`). Read per render, because a failed entry flips it for the page.
  const mode = overlaySeam.mode;
  const state = () => {
    const element = document.getElementById(`${panelId}-surface`);
    return element ? popoverStates.get(element) : undefined;
  };
  const box = popoverBox(mode, {
    id: `${panelId}-surface`,
    triggerId,
    className: "chat-run-status__popover",
    label: "Run status",
    // The panel is the dialog below the floor; above it the library's content is, and the panel is its card.
    panel: renderRunStatusPanel(props, model, panelId, mode === "wa"),
    onShow: () => {
      const current = state();
      if (!current) return;
      // The show is dispatched before the box places itself, so pinning the corner here decides the settled box and the
      // morph's first frame alike. The panel's own title line carries the pill's copy from here on: the pill itself is not
      // drawn beside it, whether this open morphs or opens at once.
      pinRunStatusPanel(current.surface, actionsGroupOf(current.surface.trigger));
      props.onPanelOpenChange(true);
      openRunStatusPanel(current);
    },
    onAfterShow: () => {
      const current = state();
      if (current) startRunStatusGrow(current);
    },
    onHide: (event) => {
      const current = state();
      if (!current) return;
      const reason = (event as CustomEvent<{ reason?: string }>).detail?.reason;
      runStatusDismissing(current, event, reason === "focus-out");
    },
    onAfterHide: () => {
      const current = state();
      if (current) settleRunStatusClose(current);
      props.onPanelOpenChange(false);
    },
  });
  return html`
    <button
      id=${triggerId}
      type="button"
      class="chat-run-status__trigger"
      data-tone=${model.tone}
      data-testid="run-status-trigger"
      aria-label=${model.summary}
      aria-haspopup="dialog"
      aria-expanded="false"
      @click=${mode === "sdk" ? (event: Event) => void pressRunStatusPanel(props, panelId, event.currentTarget) : nothing}
      ${ref((element) => driveRunStatusPanel(element, panelId, mode))}
    >
      <span class="chat-run-status__mark" aria-hidden="true">${renderRunStatusMark(model.tone)}</span>
      <span class="chat-run-status__label">${model.label}</span>
      ${model.detail ? html`<span class="chat-run-status__count"> · ${model.detail}</span>` : nothing}
      ${renderActivity(model)}
      <span class="chat-run-status__trigger-chevron" aria-hidden="true">${icons.chevronDown}</span>
    </button>
    ${box}`;
}

/** The panel itself: the one painted card, and the box the morph travels. `labelled` is false above the overlay floor,
 * where the library's content is the dialog the panel sits in and a second `role="dialog"` would nest two. */
function renderRunStatusPanel(props: RunStatusProps, model: RunStatusModel, panelId: string, labelled: boolean): TemplateResult {
  return html`<div
    class="chat-run-status__panel"
    id=${panelId}
    data-testid="run-status"
    role=${labelled ? "dialog" : nothing}
    aria-label=${labelled ? "Run status" : nothing}
  >
    <header class="chat-run-status__head">
      <button type="button" class="chat-run-status__head-close" data-testid="run-status-head-close" @click=${() => closeRunStatusPanelById(panelId)}>
        <span class="chat-run-status__state" data-tone=${model.tone}>
          <span class="chat-run-status__state-mark" aria-hidden="true">${renderRunStatusMark(model.tone)}</span>
          <span class="chat-run-status__label">${model.label}</span>
          ${model.detail ? html`<span class="chat-run-status__count"> · ${model.detail}</span>` : nothing}
          ${renderActivity(model)}
        </span>
        <span class="chat-run-status__collapse" aria-hidden="true">${icons.chevronDown}</span>
      </button>
    </header>
    <div class="chat-run-status__body">
      ${renderGoal(props, model, panelId)}
      ${renderPlan(props, model, panelId)}
      ${renderHelpers(props, model, panelId)}
      ${renderChildSessions(props, model)}
      ${renderWatchers(props)}
    </div>
  </div>`;
}

/** The head's close line, which finds the panel's state by the id the render drew. */
function closeRunStatusPanelById(panelId: string): void {
  const element = document.getElementById(`${panelId}-surface`);
  const state = element ? popoverStates.get(element) : undefined;
  if (state) closeRunStatusPanel(state, { keepFocus: false });
}

/**
 * A row that opens a subagent or a child session: the panel is what the row was read in, so it closes through whichever
 * overlay drew it, on the same law a close from anywhere else takes — the trigger takes the focus back once the box has
 * landed, and the navigation that follows owns the pane either way.
 */
function leaveRunStatusPanel(event: Event): void {
  const overlay = event.currentTarget instanceof Element ? event.currentTarget.closest("wa-popover, ui-popover") : null;
  const state = overlay ? popoverStates.get(overlay) : undefined;
  if (state) requestRunStatusClose(state.surface);
}
