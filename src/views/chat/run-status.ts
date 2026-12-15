/**
 * The chat header's Run status: the compact trigger and the popover that holds a conversation's
 * goal (with its controls and editor), its Task progress plan, the findings its tree holds, the
 * latest batch of helpers, child sessions and background watchers. The popover is HUI's only home for those surfaces, and it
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
 * close draws the same box back into the pill before Web Awesome hides the dialog, dropping the
 * title with its first frame and painting the pill once that close has landed. Escape and an
 * outside click close it too, and so does the phone header's session-list control, whose tap the
 * panel would otherwise take; the header's model chip and context ring are the same lane, so a
 * press on either closes the panel and a press on the pill closes them. The same sections are drawn on their own by
 * `renderRunStatusSections`, under a bot's right sidebar, where that sidebar is the surface and the chat draws no pill.
 */
import { html, nothing, type TemplateResult } from "lit";
import { ref } from "lit/directives/ref.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import type { SessionFinding, SessionGoal, SessionView, SubagentTaskView } from "../../api/sessions.ts";
import { compactRelativeTime } from "../../lib/bots/roster.ts";
import { prefersReducedMotion } from "../../lib/motion.ts";
import { mountEditorAtEnd } from "../../lib/composer/textarea.ts";
import { formatChangePercent, formatMetricValue, formatSignedValue, goalMeasure } from "../../lib/goal-attempts.ts";
import {
  goalSectionStatus,
  goalStatusLabel,
  runStatus,
  runStatusHeadCopyTiming,
  runStatusMorphBoxes,
  runStatusMorphPhase,
  runStatusMorphTiming,
  runStatusPanelChosen,
  runStatusPanelOpen,
  runStatusSessions,
  runStatusTriggerPainted,
  type RunStatusModel,
  type RunStatusMorphBox,
  type RunStatusMorphPhase,
  type RunStatusMorphRect,
  type RunStatusPanelState,
  type RunStatusSessionRow,
  type RunStatusTone,
} from "../../lib/chat/run-status.ts";
import { renderMarkdown } from "../../lib/markdown/markdown.ts";
import { relativeTime } from "../../lib/message-metadata.ts";
import { subagentElapsed, subagentSummary, subagentVisualState, type SubagentVisualState } from "../../lib/subagent-activity.ts";
import {
  FINDING_AGENTS_LIMIT,
  FINDING_SEVERITIES,
  FINDING_SEVERITY_LABEL,
  FINDINGS_FEED_LIMIT,
  findingAge,
  findingAgentLabel,
  findingAgents,
  findingRowLabel,
  findingSeverity,
  findingSeverityCountPhrase,
  type FindingAgentState,
} from "../../lib/chat/findings.ts";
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
  /** The conversation tree's aggregated pending findings. */
  findings: readonly SessionFinding[];
  /** Selected agent filter in the Findings section; empty for every finding. */
  findingsFilter: string;
  onFindingsFilterChange: (filter: string) => void;
  onOpenFinding: (finding: SessionFinding) => void;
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
  return subagentSummary(task);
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
      ((event.currentTarget as Element).closest("wa-popover") as (Element & { hide?: () => void }) | null)?.hide?.();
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

function renderSessionIcon(item: RunStatusSessionRow) {
  if (item.kind === "waiting") return icons.messageSquare;
  if (item.kind === "failed" || item.kind === "away") return icons.alertTriangle;
  if (item.kind === "running") return html`<span class="session-run-spinner" aria-hidden="true"></span>`;
  if (item.kind === "unread") return html`<span class="chat-run-status__session-unread-dot" aria-hidden="true"></span>`;
  return icons.circle;
}

function sessionRow(props: RunStatusProps, item: RunStatusSessionRow) {
  const age = compactRelativeTime(Date.parse(item.session.updatedAt));
  return html`<button
    type="button" class="chat-run-status__helper chat-run-status__session"
    data-child-session-id=${item.session.id} data-session-kind=${item.kind} data-lane=${item.lane}
    aria-label=${`Open session ${item.session.title}, ${item.stateLabel}${item.detail ? `, ${item.detail}` : ""}${age ? `, ${age}` : ""}`}
    @click=${(event: Event) => {
      ((event.currentTarget as Element).closest("wa-popover") as RunStatusPopover | null)?.hide();
      props.onSelectSubagent(item.session.id);
    }}>
    <span class="chat-run-status__helper-icon chat-run-status__session-icon" data-kind=${item.kind}>${renderSessionIcon(item)}</span>
    <span class="chat-run-status__helper-copy">
      <span class="chat-run-status__helper-title">${item.session.title}</span>
      <span class="chat-run-status__helper-snippet chat-run-status__session-sub"><span class="chat-run-status__session-state" data-tone=${item.tone}>${item.stateLabel}</span>${item.detail ? html`<span class="chat-run-status__session-detail"> · ${item.detail}</span>` : nothing}</span>
    </span>
    ${age ? html`<span class="chat-run-status__helper-time">${age}</span>` : nothing}
  </button>`;
}

/**
 * The Sessions section, built only while the popover is open: a child that needs the operator first, then the ones
 * working, each with its state and the one line that says what it asks or how far it got. Idle children fold away
 * behind one quiet disclosure, and a section of nothing but idle children still draws a few before folding the rest.
 */
function renderChildSessions(props: RunStatusProps, model: RunStatusModel) {
  if (!props.panelOpen || !model.childSessions.length) return nothing;
  const sessions = runStatusSessions(model.childSessions);
  const chevron = html`<span class="chat-run-status__chevron" aria-hidden="true">${icons.chevronDown}</span>`;
  const unread = sessions.foldedIdleUnread ? ` · ${sessions.foldedIdleUnread} unread` : "";
  const folded = sessions.foldedIdle.length + sessions.moreIdle;
  return html`<section class="chat-run-status__section" aria-label="Sessions">
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title">Sessions</span>
      ${sessions.header.status
        ? html`<span class="chat-run-status__meta" data-status=${sessions.header.status}>${sessions.header.label}</span>`
        : html`<span class="chat-run-status__meta">${sessions.header.label}</span>`}
    </div>
    <div class="chat-run-status__helpers-list">${sessions.visible.map((item) => sessionRow(props, item))}</div>
    ${sessions.foldedActive.length ? html`<details class="chat-run-status__children chat-run-status__sessions-fold" data-testid="run-status-sessions-active-fold">
      <summary><span class="chat-run-status__sessions-fold-label">${sessions.foldedActive.length + sessions.moreActive} more active</span>${chevron}</summary>
      <div class="chat-run-status__helpers-list">${sessions.foldedActive.map((item) => sessionRow(props, item))}</div>
      ${sessions.moreActive ? html`<p class="chat-run-status__sessions-more">+${sessions.moreActive} more</p>` : nothing}
    </details>` : nothing}
    ${sessions.foldedIdle.length ? html`<details class="chat-run-status__children chat-run-status__sessions-fold" data-testid="run-status-sessions-idle-fold">
      <summary>${sessions.foldedIdleUnread ? html`<span class="chat-run-status__sessions-fold-dot" aria-hidden="true"></span>` : nothing}<span class="chat-run-status__sessions-fold-label">${folded} ${sessions.active ? "idle" : "more idle"}${unread}</span>${chevron}</summary>
      <div class="chat-run-status__helpers-list">${sessions.foldedIdle.map((item) => sessionRow(props, item))}</div>
      ${sessions.moreIdle ? html`<p class="chat-run-status__sessions-more">+${sessions.moreIdle} more</p>` : nothing}
    </details>` : nothing}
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

/** The mark that reads an agent row's state: a ring while it works, a check when it finished, a warning when it failed. */
function renderFindingAgentMark(state: FindingAgentState) {
  if (state === "running") return html`<span class="session-run-spinner"></span>`;
  if (state === "completed") return icons.check;
  if (state === "failed" || state === "error") return icons.alertTriangle;
  if (state === "waiting") return icons.messageSquare;
  return icons.circle;
}

/**
 * One finding's row in the feed, reading as two lines: its severity chip, title and age on the first and the source
 * with its optional location beneath them, opening its suggestion card.
 */
function findingRow(props: RunStatusProps, finding: SessionFinding) {
  const severity = findingSeverity(finding.severity);
  const own = finding.sessionId === props.session.id;
  const location = finding.location?.trim();
  return html`<button
    type="button"
    class="chat-run-status__finding"
    data-finding-id=${finding.id}
    data-finding-session=${finding.sessionId}
    data-severity=${severity}
    aria-label=${findingRowLabel(finding, props.session.id)}
    @click=${(event: Event) => {
      const popover = (event.currentTarget as Element).closest("wa-popover") as RunStatusPopover | null;
      const state = popover ? popoverStates.get(popover) : undefined;
      // The finding's click closes the panel and opens its card, which takes the focus: the close must keep the
      // operator's focus there instead of handing it back to the pill once the card has focused its summary.
      if (popover && state) closeRunStatusPanel(popover, state, { keepFocus: true });
      else void popover?.hide();
      props.onOpenFinding(finding);
    }}
  >
    <span class="chat-run-status__finding-severity" data-severity=${severity}>${FINDING_SEVERITY_LABEL[severity]}</span>
    <span class="chat-run-status__finding-title">${finding.title}</span>
    <span class="chat-run-status__finding-age">${findingAge(finding.createdAt)}</span>
    <span class="chat-run-status__finding-meta">
      <span class="chat-run-status__finding-source">${own ? "This session" : finding.agent}</span>
      ${location ? html`<span class="chat-run-status__finding-separator" aria-hidden="true">·</span><code class="chat-run-status__finding-location">${location}</code>` : nothing}
    </span>
  </button>`;
}

/**
 * The Findings section: the tree's pending findings, their severity totals, one toggle per agent that holds or runs
 * them and the capped feed of the latest rows. Closed panels build none of it, as the sessions and attempts above it.
 */
function renderFindings(props: RunStatusProps, model: RunStatusModel, id: string) {
  if (!props.panelOpen) return nothing;
  const findings = model.findings?.items ?? [];
  const agents = findingAgents({
    session: props.session,
    subagents: props.subagents,
    childSessions: model.childSessions,
    findings,
  });
  if (!findings.length && !agents.length) return nothing;
  // At most eight toggles are drawn; the rest fold behind one note, while the feed and totals still cover every
  // finding. A filter a new snapshot dropped (the agent's last finding was dismissed), or one naming an agent this
  // section draws no toggle for, is no filter at all.
  const shownAgents = agents.slice(0, FINDING_AGENTS_LIMIT);
  const hiddenAgents = agents.length - shownAgents.length;
  const activeFilter = shownAgents.some((agent) => agent.id === props.findingsFilter) ? props.findingsFilter : "";
  const counts = model.findings?.counts ?? { total: 0, critical: 0, warning: 0, note: 0 };
  const totals = FINDING_SEVERITIES.filter((severity) => counts[severity] > 0).flatMap((severity, index) => [
    ...(index > 0 ? [html`<span class="chat-run-status__severity-separator" aria-hidden="true"> · </span>`] : []),
    html`<span class="chat-run-status__severity-total" data-severity=${severity}>${findingSeverityCountPhrase(severity, counts[severity])}</span>`,
  ]);
  const agentRows = shownAgents.length
    ? html`<div class="chat-run-status__finding-agents" role="group" aria-label="Finding agents">${shownAgents.map((agent) => html`<button
      type="button"
      class="chat-run-status__finding-agent"
      data-finding-agent=${agent.id}
      aria-pressed=${String(activeFilter === agent.id)}
      aria-label=${findingAgentLabel(agent)}
      @click=${() => props.onFindingsFilterChange(activeFilter === agent.id ? "" : agent.id)}
    >
      <span class="chat-run-status__finding-agent-mark" data-state=${agent.state} aria-hidden="true">${renderFindingAgentMark(agent.state)}</span>
      <span class="chat-run-status__finding-agent-copy">
        <span class="chat-run-status__finding-agent-name">${agent.name}</span>
        ${agent.step ? html`<span class="chat-run-status__finding-agent-step">${agent.step}</span>` : nothing}
      </span>
      <span class="chat-run-status__finding-agent-progress" aria-hidden="true">${agent.total > 0
        ? html`<span class="chat-run-status__finding-bar"><i style=${`width: ${Math.round(Math.min(1, agent.done / agent.total) * 100)}%`}></i></span><span class="chat-run-status__finding-agent-count">${agent.done}/${agent.total}</span>`
        : agent.elapsed ? html`<span class="chat-run-status__finding-agent-elapsed">${agent.elapsed}</span>` : nothing}</span>
      <span class="chat-run-status__finding-agent-counts" aria-hidden="true">${FINDING_SEVERITIES.filter((severity) => agent.counts[severity] > 0).map((severity) => html`<span class="chat-run-status__finding-count" data-severity=${severity}>${agent.counts[severity]}</span>`)}</span>
    </button>`)}</div>`
    : nothing;
  const filtered = activeFilter ? findings.filter((finding) => finding.sessionId === activeFilter) : findings;
  const capped = filtered.slice(0, FINDINGS_FEED_LIMIT);
  const more = filtered.length - capped.length;
  // The live region stays mounted from the moment the section opens, even with no row yet, so the first finding to
  // arrive is an addition a screen reader announces.
  const feedRows = html`<div class="chat-run-status__finding-feed" aria-live="polite" aria-relevant="additions">${repeat(capped, (finding) => finding.id, (finding) => findingRow(props, finding))}</div>`;
  const feed = html`${capped.length ? html`<div class="chat-run-status__findings-label">Latest findings</div>` : nothing}${feedRows}${capped.length
    ? nothing
    : html`<p class="chat-run-status__finding-empty">${activeFilter ? "No findings from this agent yet." : "No findings yet."}</p>`}`;
  return html`<section class="chat-run-status__section chat-run-status__findings" data-testid="run-status-findings" aria-labelledby=${`${id}-findings-title`}>
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title" id=${`${id}-findings-title`}>Findings</span>
      <span class="chat-run-status__meta chat-run-status__finding-totals">${totals.length ? totals : "No findings yet"}</span>
    </div>
    ${agentRows}
    ${hiddenAgents > 0 ? html`<p class="chat-run-status__note chat-run-status__finding-agents-more">+${hiddenAgents} more agents</p>` : nothing}
    ${feed}
    ${more > 0 ? html`<p class="chat-run-status__note">+${more} more</p>` : nothing}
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

function renderGoal(props: RunStatusProps, model: RunStatusModel, id: string, namesOwnState = false) {
  const goal = model.goal;
  if (!goal) return nothing;
  const continuations = goal.continuations === 1 ? "1 automatic turn" : `${goal.continuations} automatic turns`;
  // One state word per box: the head already names the goal's state whenever its word is that state, so the section head
  // prints the title alone then and carries the state only when the head says something else. A bot's panel draws these
  // sections with no head above them, so its Goal section names the state itself, whatever the run says.
  const status = namesOwnState ? goalStatusLabel(goal.status) : goalSectionStatus(model, goal);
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

/** A `wa-popover` as this view drives it: `open` is the real state, `distance` is the main-axis offset it hands
 * floating-ui, and `popup` re-anchors the panel after a morph has taken it out of the popover's own flow. */
type RunStatusPopover = HTMLElement & {
  open: boolean;
  distance: number;
  skidding: number;
  hide: () => Promise<void> | void;
  popup?: { reposition: () => void };
};

/** One popover's panel state, kept by element so a streamed frame never loses the operator's choice. */
type RunStatusPopoverState = {
  panel: RunStatusPanelState;
  /** The panel is drawn: the last open state its own wa-show or wa-hide reported. */
  shown: boolean | undefined;
  /** The box travelling out of the pill or back into it. */
  morph: RunStatusMorph | undefined;
  /** The open whose first frame waits for Web Awesome's own show to settle. */
  grow: RunStatusGrow | undefined;
  /** The panel still drawn at the pill's box after a close, until Web Awesome has taken the dialog off screen. */
  painted: RunStatusMorph | undefined;
  /** The trigger a close took the focus from, until the panel is gone and can give it back. */
  returnFocus: HTMLElement | undefined;
  /** A close the phone header's session-list control made: that control keeps the focus, not the pill. */
  keepFocus: boolean;
};

/** One morph in flight: the panel's own box, the trigger it grew from, and the animations drawing it. */
type RunStatusMorph = {
  popover: RunStatusPopover;
  panel: HTMLElement;
  trigger: HTMLElement;
  animations: readonly Animation[];
  /** An open's head copy fading in once the box has landed: it is not cut with the shape, it is that arrival. */
  arrival: Animation | undefined;
  phase: RunStatusMorphPhase;
};

/** An open held unpainted until Web Awesome has shown it, so the panel's first frame can be the pill's box. */
type RunStatusGrow = {
  panel: HTMLElement;
  trigger: HTMLElement;
  timing: { duration: number; easing: string };
  /** The pill's box and corner, read before the panel painted its settled size over it. */
  pill: RunStatusMorphRect;
  pillRadius: number;
};

const popoverStates = new WeakMap<Element, RunStatusPopoverState>();

/**
 * Records the show or hide Web Awesome performed as the panel's open state, whether the operator pressed the trigger or
 * dismissed the panel they were reading: Escape, an outside click, the head's close line, or another popover opening —
 * Web Awesome's popover is a singleton, so opening another pane's closes this one with a `wa-hide` the operator did not
 * aim at this panel. Nothing else opens it, and a close recorded this way still holds until the operator opens the panel
 * again.
 */
function settleRunStatusPanel(popover: RunStatusPopover, open: boolean): void {
  const trigger = document.getElementById(popover.getAttribute("for") ?? "");
  if (trigger && trigger.getAttribute("aria-expanded") !== String(open)) trigger.setAttribute("aria-expanded", String(open));
  const state = popoverStates.get(popover);
  if (!state) return;
  state.panel = runStatusPanelChosen(open);
}

/** Syncs the trigger's own accessibility state with the operator's: the panel this trigger anchors, and whether that
 * panel is out. It never opens or closes the popover; their press and Web Awesome's own dismissal do. */
function applyRunStatusPanel(trigger: HTMLElement, panelId: string, state: RunStatusPopoverState): void {
  if (trigger.getAttribute("aria-controls") !== panelId) trigger.setAttribute("aria-controls", panelId);
  // A close draws before it hides: while the box travels back into the pill, Web Awesome stays open, and the control
  // already reports the panel closed rather than disagreeing with the box the operator is watching leave.
  if (state.morph?.phase === "closing") return;
  const open = runStatusPanelOpen(state.panel);
  if (trigger.getAttribute("aria-expanded") !== String(open)) trigger.setAttribute("aria-expanded", String(open));
}

/**
 * Pins the panel at the actions group's top-right, clear of the phone's leading navigation toggle. Web Awesome hands
 * distance and skidding to floating-ui's main/cross axis offsets: overlap by the trigger's height, then travel right by
 * the gap to the group's fixed edge. Both are measured, not second copies of CSS dimensions.
 */
function pinRunStatusPanel(popover: RunStatusPopover, trigger: HTMLElement): void {
  const height = trigger.offsetHeight;
  if (height > 0) popover.distance = -height;
  const actionsGroup = trigger.closest(".chat-pane__header-actions");
  popover.skidding = actionsGroup ? actionsGroup.getBoundingClientRect().right - trigger.getBoundingClientRect().right : 0;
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
  if (morph.phase === "closing") morph.trigger.setAttribute("aria-expanded", String(morph.popover.open));
}

/** Gives a panel that has closed its flow back, once Web Awesome is done with it. */
function releaseRunStatusPainted(state: RunStatusPopoverState): void {
  const painted = state.painted;
  if (!painted) return;
  state.painted = undefined;
  for (const animation of painted.animations) animation.cancel();
  painted.arrival?.cancel();
  returnRunStatusPanel(painted.panel);
  // The panel was out of the popover's flow while its box travelled, so the popup re-reads the anchor and the panel.
  painted.popover.popup?.reposition();
}

/**
 * Holds the panel unpainted until Web Awesome has shown it, so the open can measure the box it has to become. A frame of
 * the finished panel is the flash the morph exists to avoid. Nothing here is recorded: the open belongs to
 * `settleRunStatusPanel`.
 */
function prepareRunStatusGrow(popover: RunStatusPopover, state: RunStatusPopoverState, trigger: HTMLElement): void {
  stopRunStatusMorph(state);
  releaseRunStatusPainted(state);
  const panel = popover.querySelector<HTMLElement>(".chat-run-status__panel");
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
function startRunStatusGrow(popover: RunStatusPopover, state: RunStatusPopoverState): void {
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
  const morph: RunStatusMorph = { popover, panel, trigger, phase: "opening", animations: [shape, ...content.animations], arrival: content.arrival };
  state.morph = morph;
  shape.onfinish = () => {
    if (state.morph !== morph) return;
    // The box has arrived, so the panel's title is written where it stays: every other animation is cut, and only the
    // panel gets its flow back — the pill is not painted again until a close has landed.
    for (const animation of morph.animations) animation.cancel();
    returnRunStatusPanel(panel);
    popover.popup?.reposition();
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
 * Draws a closing panel back into the pill's box. Web Awesome asked to hide the dialog and the panel is still painted, so
 * the same box that grew travels back; the hide itself is held (`wa-hide` is cancelable) until the box has arrived. The
 * close's own bookkeeping already happened in `settleRunStatusPanel`, and nothing here waits on the animation or writes a
 * choice.
 */
function startRunStatusReverse(popover: RunStatusPopover, state: RunStatusPopoverState, trigger: HTMLElement): void {
  stopRunStatusMorph(state);
  const panel = popover.querySelector<HTMLElement>(".chat-run-status__panel");
  const timing = panel ? runStatusMorphTimingOf(panel) : undefined;
  const boxes = panel && timing
    ? runStatusMorphBoxes({ pill: runStatusMorphRect(trigger), panel: runStatusMorphRect(panel), pillRadius: runStatusRadiusOf(trigger), panelRadius: runStatusRadiusOf(panel), reducedMotion: false })
    : undefined;
  if (!panel || !timing || !boxes) {
    popover.open = false;
    return;
  }
  borrowRunStatusPanel(panel);
  const shape = panel.animate([runStatusBoxFrame(boxes.to), runStatusBoxFrame(boxes.from)], { duration: timing.duration, easing: timing.easing, fill: "both" });
  const morph: RunStatusMorph = {
    popover,
    panel,
    trigger,
    phase: "closing",
    animations: [shape, ...runStatusContentMorphs(panel, timing, "closing").animations],
    arrival: undefined,
  };
  state.morph = morph;
  shape.onfinish = () => {
    if (state.morph !== morph) return;
    // The box stays at the pill's, filled by its own animation, until Web Awesome has taken the dialog off screen: putting
    // the panel back in flow first would flash its settled size for the frame between.
    state.morph = undefined;
    state.painted = morph;
    popover.open = false;
  };
}

/** Finishes a close once Web Awesome has taken the dialog off screen: the panel gets its flow back, the pill paints
 * again where the box arrived, and the focus a close took from it comes back — unless the page has already put the
 * focus somewhere else, as a finding's click does when it opens and focuses its card. */
function settleRunStatusClose(state: RunStatusPopoverState, trigger: HTMLElement | undefined, popover: RunStatusPopover): void {
  releaseRunStatusPainted(state);
  if (trigger) paintRunStatusTrigger(trigger, false);
  const focus = state.returnFocus;
  state.returnFocus = undefined;
  if (!focus) return;
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement && active !== focus && !popover.contains(active)) return;
  focus.focus({ preventScroll: true });
}

/**
 * Keeps one popover's trigger in step with the panel, which only the operator opens and closes: the ref writes no open
 * state, it anchors the panel and reports whether it is out. The trigger's ref calls this after every render, including
 * each streamed frame, so it finds the popover it anchors and only touches it when something actually changed. The ref
 * runs while its part is still a detached fragment, which is why a missing popover retries once after the commit.
 */
function driveRunStatusPanel(trigger: Element | undefined, panelId: string, retry = true): void {
  if (!(trigger instanceof HTMLElement)) return;
  const popover = document.getElementById(`${panelId}-surface`);
  if (!(popover instanceof HTMLElement) || !("open" in popover) || popover.getAttribute("for") !== trigger.id) {
    if (retry) queueMicrotask(() => driveRunStatusPanel(trigger, panelId, false));
    return;
  }
  const surface = popover as RunStatusPopover;
  let state = popoverStates.get(surface);
  if (!state) {
    state = { panel: { open: false }, shown: undefined, morph: undefined, grow: undefined, painted: undefined, returnFocus: undefined, keepFocus: false };
    popoverStates.set(surface, state);
    // The anchor is looked up per event: the trigger's element survives HUI's renders, but the attribute is the truth.
    const anchored = () => {
      const anchor = document.getElementById(surface.getAttribute("for") ?? "");
      return anchor instanceof HTMLElement ? anchor : undefined;
    };
    surface.addEventListener("wa-show", () => {
      const anchor = anchored();
      // The show is dispatched before Web Awesome places its popup, so pinning the corner here decides the settled box and
      // the morph's first frame alike.
      if (anchor) pinRunStatusPanel(surface, anchor);
      // The panel's own title line carries the pill's copy from here on: the pill itself is not drawn beside it, whether
      // this open morphs or opens at once.
      if (anchor) paintRunStatusTrigger(anchor, true);
      // A popover Web Awesome shows while a close is drawing would steal the panel's box: the close owns it until it
      // ends.
      if (state!.morph?.phase === "closing") return;
      settleRunStatusPanel(surface, true);
      const phase = runStatusMorphPhase(state!.shown, true, prefersReducedMotion());
      state!.shown = true;
      if (phase === "opening" && anchor) prepareRunStatusGrow(surface, state!, anchor);
      else stopRunStatusMorph(state!);
    });
    // Web Awesome moves the focus into its dialog just after the show, then finishes its own scale-in: the box starts
    // from the panel measured after it.
    surface.addEventListener("wa-after-show", () => {
      startRunStatusGrow(surface, state!);
    });
    surface.addEventListener("wa-hide", (event) => {
      // A close already drawing holds the dialog open until its box has arrived.
      if (state!.morph?.phase === "closing") {
        event.preventDefault();
        return;
      }
      const closing = runStatusMorphPhase(state!.shown, false, prefersReducedMotion()) === "closing";
      state!.shown = false;
      // The close's bookkeeping runs first and unchanged: the morph only draws, and never records a choice.
      settleRunStatusPanel(surface, false);
      const anchor = anchored();
      const active = document.activeElement;
      // A close that already drew gives the focus back where it began; the hide that ends it must not reset that, because
      // the trigger is hidden by then and the focus has already fallen to the page. A close from the header's session-list
      // control keeps the focus on that control, which is where the tap put it.
      const keepsFocus = state!.keepFocus;
      state!.keepFocus = false;
      if (!state!.painted) state!.returnFocus = anchor && !keepsFocus && (popover.contains(active) || active === anchor) ? anchor : undefined;
      if (!closing || !anchor) {
        stopRunStatusMorph(state!);
        return;
      }
      // Web Awesome asked to hide while the panel is still painted, so its own hide is held (the event is cancelable) and
      // the box draws itself back into the pill. Web Awesome puts itself back into its open state once the dispatch
      // returns, without a new show, so the panel keeps the position the popup gave it; the reverse ends by closing the
      // popover for real. The control keeps reporting the panel open for the fold: it is still on screen, and a control
      // that said otherwise would disagree with the screen until the fold landed, which is the disagreement the shared
      // settle gate waits out.
      event.preventDefault();
      startRunStatusReverse(surface, state!, anchor);
    });
    surface.addEventListener("wa-after-hide", () => settleRunStatusClose(state!, anchored(), surface));
  }
  applyRunStatusPanel(trigger, panelId, state);
}

/**
 * Closes the panel through the head's close line: the operator's own close, recorded so no later run reopens it, and the
 * popover hidden so the box draws itself back into the pill. `keepFocus` leaves the focus where a tap on another control
 * of the header put it; the head line wants it back on the trigger.
 */
function closeRunStatusPanel(popover: RunStatusPopover, state: RunStatusPopoverState, options: { keepFocus: boolean }): void {
  state.panel = runStatusPanelChosen(false);
  state.keepFocus = options.keepFocus;
  void popover.hide();
}

/**
 * Closes the Run status popover a chat pane's control owns, when it is open. A phone's panel is pinned over the header row
 * the session-list control leads, so a tap there has to open the drawer and dismiss the panel in the same press: the
 * close is the operator's and holds until they open the panel again, and the control keeps the focus the tap gave it.
 */
export function dismissRunStatusPanel(controlId: string): void {
  const popover = document.getElementById(`${controlId}-panel-surface`) as RunStatusPopover | null;
  const state = popover ? popoverStates.get(popover) : undefined;
  if (!popover || !state || !popover.open) return;
  closeRunStatusPanel(popover, state, { keepFocus: true });
}

/** The header's own disclosure pickers (the model chip and the context ring) share this popover's lane: a press on the
 * pill closes them, as opening either of them closes the panel. */
function closeHeaderPickers(trigger: HTMLElement): void {
  trigger.closest(".chat-pane__header-actions")
    ?.querySelectorAll<HTMLDetailsElement>("details[open]")
    .forEach((picker) => { picker.open = false; });
}

/**
 * The Run status sections on their own, for a surface the chat does not own: a bot's right sidebar draws the same Goal,
 * Plan, Helpers and Watchers under its Work section, so the bot's own chat keeps one place for them. The bot's started
 * sessions are left out — Work already lists them — and a conversation holding none of the four draws nothing at all.
 */
export function renderRunStatusSections(props: RunStatusProps) {
  if (props.loading) return nothing;
  const model = runStatusModel(props, []);
  if (!model.goal && !model.plan && !model.helpers && !props.watchers?.watchers.length) return nothing;
  return html`<div class="bot-run-status" data-testid="bot-run-status">
    ${renderGoal(props, model, props.id, true)}
    ${renderPlan(props, model, props.id)}
    ${renderHelpers(props, model, props.id)}
    ${renderWatchers(props)}
  </div>`;
}

/** The model both surfaces print, from one place, so the pill, the popover and a bot's sidebar cannot disagree. */
function runStatusModel(props: RunStatusProps, childSessions: readonly SessionView[]): RunStatusModel {
  return runStatus({
    goal: props.session.goal,
    progress: props.session.progress,
    subagents: props.subagents,
    childSessions,
    ...(props.watchers ? { watchers: props.watchers.watchers } : {}),
    findings: props.findings,
    streaming: props.streaming,
    waiting: props.waiting,
  });
}

/** The Run status trigger and its popover, or nothing when this conversation has no goal, plan or recent batch. */
export function renderRunStatus(props: RunStatusProps) {
  if (props.loading) return nothing;
  const model = runStatusModel(props, props.childSessions);
  if (!model.visible) return nothing;
  const triggerId = `${props.id}-trigger`;
  const panelId = `${props.id}-panel`;
  const closePanel = () => {
    const popover = document.getElementById(`${panelId}-surface`) as RunStatusPopover | null;
    const state = popover ? popoverStates.get(popover) : undefined;
    if (popover && state) {
      // The head line is the operator's close, not HUI's: the wa-hide it causes records the same choice, and the focus
      // comes back to the trigger once the box has drawn back into it and the pill has painted again.
      closeRunStatusPanel(popover, state, { keepFocus: false });
    }
  };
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
      @click=${(event: Event) => {
        const trigger = event.currentTarget;
        if (trigger instanceof HTMLElement) closeHeaderPickers(trigger);
      }}
      ${ref((element) => driveRunStatusPanel(element, panelId))}
    >
      <span class="chat-run-status__mark" aria-hidden="true">${renderRunStatusMark(model.tone)}</span>
      <span class="chat-run-status__label">${model.label}</span>
      ${model.detail ? html`<span class="chat-run-status__count"> · ${model.detail}</span>` : nothing}
      ${renderActivity(model)}
      <span class="chat-run-status__trigger-chevron" aria-hidden="true">${icons.chevronDown}</span>
    </button>
    <wa-popover
      id=${`${panelId}-surface`}
      class="chat-run-status__popover"
      for=${triggerId}
      placement="bottom-end"
      without-arrow
      @wa-show=${() => props.onPanelOpenChange(true)}
      @wa-after-hide=${() => props.onPanelOpenChange(false)}
    >
      <div class="chat-run-status__panel" id=${panelId} data-testid="run-status" role="dialog" aria-label="Run status">
        <header class="chat-run-status__head">
          <button type="button" class="chat-run-status__head-close" data-testid="run-status-head-close" @click=${closePanel}>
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
          ${renderFindings(props, model, panelId)}
          ${renderHelpers(props, model, panelId)}
          ${renderChildSessions(props, model)}
          ${renderWatchers(props)}
        </div>
      </div>
    </wa-popover>`;
}
