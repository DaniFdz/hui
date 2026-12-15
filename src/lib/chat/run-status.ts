/**
 * The chat header's Run status: the compact summary of a conversation's goal,
 * its Task progress plan, child sessions, the latest batch of helpers and the findings its tree holds, the numbers the
 * trigger and its popover print, how the Sessions section and a bot panel's Work rows sort,
 * fold and word each child, and whether that popover is open. The view in
 * `views/chat/run-status.ts` owns the markup and the app owns the state behind it.
 * The popover opens only when the operator opens it: a run never opens or closes
 * it, and neither does the width of the window.
 */
import type { ProgressCard, ProgressStep, SessionFinding, SessionGoal, SessionView, SubagentTaskView } from "../../api/sessions.ts";
import type { Watcher } from "../../api/watchers.ts";
import { formatChangePercent, goalMeasure } from "../goal-attempts.ts";
import { sessionStatusLabel } from "../session/labels.ts";
import { latestSubagentBatch, subagentVisualState } from "../subagent-activity.ts";
import { worktreeProgressLabel } from "../worktree-progress.ts";
import { findingCountsPhrase, runStatusFindings, type RunStatusFindings } from "./findings.ts";

export type RunStatusTone = "running" | "waiting" | "paused" | "blocked" | "attention" | "done" | "idle";

export type RunStatusPlan = {
  steps: readonly ProgressStep[];
  markdown: string;
  done: number;
  total: number;
  current: ProgressStep | undefined;
  allComplete: boolean;
};

export type RunStatusWatchers = {
  total: number;
  running: number;
  failed: number;
  finished: number;
};

export type RunStatusHelpers = {
  tasks: readonly SubagentTaskView[];
  total: number;
  running: number;
  queued: number;
  completed: number;
  failed: number;
  finished: number;
  allFinished: boolean;
  allSucceeded: boolean;
};

/** Live side work, keyed by its stable active set rather than by streamed output. */
export type RunStatusActivity = { count: number; signature: string };

export type RunStatusModel = {
  /** Nothing to report: draw no trigger at all. */
  visible: boolean;
  tone: RunStatusTone;
  /** The trigger's word and the popover's state. */
  label: string;
  /** Unit-bearing live work facts; plan completion belongs only in the Plan section. */
  detail: string | undefined;
  goal: SessionGoal | undefined;
  plan: RunStatusPlan | undefined;
  helpers: RunStatusHelpers | undefined;
  childSessions: readonly SessionView[];
  liveSessions: number;
  watchers: RunStatusWatchers | undefined;
  findings: RunStatusFindings | undefined;
  activity: RunStatusActivity;
  /** Blocks, failures and an unanswered question: the trigger carries a warn/danger mark. */
  attention: boolean;
  /** What the trigger is announced as, including the parts its visible word leaves out. */
  summary: string;
};

export function goalStatusLabel(status: SessionGoal["status"]): string {
  return { active: "Pursuing goal", paused: "Goal paused", blocked: "Goal blocked", complete: "Goal achieved" }[status];
}

/**
 * The state word the Goal section prints beside its title, or nothing when the panel's head already says it: one state
 * word per box. The head keeps the pill's word in every tone, because a collapsed pill is the only surface for it, so a
 * goal alone in the panel names its state there and the section reads just "Goal"; the section carries the word only
 * while the head says something else — Working, Waiting for your answer, Helper failed or Watcher failed.
 */
export function goalSectionStatus(model: Pick<RunStatusModel, "label">, goal: SessionGoal): string | undefined {
  const status = goalStatusLabel(goal.status);
  return status === model.label ? undefined : status;
}

/**
 * Whether the Run status popover is out, which is exactly what the operator last chose: the panel opens only on their
 * own press and closes only on their own close (the chevron, Escape, an outside click, or the phone header's
 * session-list control). A run never opens or closes it — not the first one, not one the conversation starts on its own
 * when a watcher settles or a helper finishes, and not a render or a window width either — so an open holds across runs
 * until they close it, and a close holds until they open it again. A reload starts closed.
 */
export type RunStatusPanelState = { open: boolean };

/** Whether the popover is open: the operator's own last choice, and nothing else. */
export function runStatusPanelOpen(state: RunStatusPanelState): boolean {
  return state.open;
}

/**
 * Whether the pill is painted, which is exactly while the panel is not out. An open panel's title line carries the pill's
 * mark, word and count — with the chevron that now closes at the box's right edge — so the trigger keeps its box only as
 * the popover's anchor and as the aria-expanded state the close returns with, and the two boxes never show together.
 */
export function runStatusTriggerPainted(open: boolean): boolean {
  return !open;
}

/** Records the operator's own open or close: the state's only writer. */
export function runStatusPanelChosen(open: boolean): RunStatusPanelState {
  return { open };
}

/** A box the morph reads once: the trigger's or the panel's, in viewport pixels. */
export type RunStatusMorphRect = { x: number; y: number; width: number; height: number };

/**
 * One end of the morph: the panel's own box, in viewport pixels, with the corner it draws. The morph animates these
 * three properties on the panel itself, so it never scales the card or the copy inside it, and the corner the box ends on
 * is the one it started from.
 */
export type RunStatusMorphBox = { x: number; y: number; width: number; height: number; radius: number };

/** Which way the panel is morphing: growing out of the pill, or folding back into it. */
export type RunStatusMorphPhase = "opening" | "closing";

/** The morph a panel change asks for, or nothing. Only a real open or close animates: a render that keeps the panel's
 * state draws no second animation, and neither does a window that asked for reduced motion. */
export function runStatusMorphPhase(previous: boolean | undefined, next: boolean, reducedMotion: boolean): RunStatusMorphPhase | undefined {
  if (reducedMotion) return undefined;
  if (next) return previous === true ? undefined : "opening";
  return previous === true ? "closing" : undefined;
}

/** Rounded, so a subpixel box cannot print a width of thirty digits. */
function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** A radius no taller than the box it rounds: the trigger's `999px` is the pill's 14px at 28px tall. */
function corner(value: number, height: number): number {
  const radius = Number.isFinite(value) && value > 0 ? value : 0;
  return round(Math.min(radius, height / 2), 2);
}

/**
 * The morph's two ends: the trigger's own box — so the first frame is the pill, not a picture of it — and the panel's
 * settled box at the actions group's top-right. The top stays pinned while the right edge travels from the leftmost
 * trigger to the group's fixed right edge. Both are measured viewport boxes: no transform, scale or clamping can hide
 * a placement error from the tests that read the settled box.
 */
export function runStatusMorphBoxes(input: {
  pill: RunStatusMorphRect | undefined;
  panel: RunStatusMorphRect | undefined;
  pillRadius: number;
  panelRadius: number;
  reducedMotion: boolean;
}): { from: RunStatusMorphBox; to: RunStatusMorphBox } | undefined {
  const { pill, panel } = input;
  if (input.reducedMotion || !pill || !panel) return undefined;
  if (!(pill.width > 0 && pill.height > 0 && panel.width > 0 && panel.height > 0)) return undefined;
  return {
    from: {
      x: round(pill.x, 2),
      y: round(pill.y, 2),
      width: round(pill.width, 2),
      height: round(pill.height, 2),
      radius: corner(input.pillRadius, pill.height),
    },
    to: {
      x: round(panel.x, 2),
      y: round(panel.y, 2),
      width: round(panel.width, 2),
      height: round(panel.height, 2),
      radius: corner(input.panelRadius, panel.height),
    },
  };
}

/** The morph's timing from the shell's own tokens, so CSS and the animation cannot drift; an unreadable duration means
 * no morph rather than an animation with a guessed length. */
export function runStatusMorphTiming(duration: string, easing: string): { duration: number; easing: string } | undefined {
  const raw = duration.trim().toLowerCase();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const ms = raw.endsWith("ms") ? value : raw.endsWith("s") ? value * 1000 : Number.NaN;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return { duration: ms, easing: easing.trim() || "ease-out" };
}

/** How much of the morph's own duration the head's copy takes to fade in once the box has arrived. */
const HEAD_COPY_ARRIVAL_SHARE = 0.7;

/**
 * When the panel head's copy is painted during a morph: a delay before its fade, and how long that fade lasts. The head is
 * the panel's own title, left-aligned at the card's padding, and left-aligned copy inside a box that grows to the left
 * travels with the box's left edge — a glide a title must not have. So an open holds the copy for the whole growth, the
 * close chevron (already at the box's right edge) carrying the first frame, and fades it in when the box has arrived,
 * where its x no longer moves; a close hides it with the fold's first frame, before the box starts moving back.
 */
export function runStatusHeadCopyTiming(timing: { duration: number }, phase: RunStatusMorphPhase): { delay: number; duration: number } {
  if (phase === "closing") return { delay: 0, duration: 1 };
  return { delay: timing.duration, duration: Math.max(1, Math.round(timing.duration * HEAD_COPY_ARRIVAL_SHARE)) };
}

/** The current step: the one in progress, else the first still to do, else the last one. */
function currentStep(steps: readonly ProgressStep[]): ProgressStep | undefined {
  return steps.find((step) => step.status === "in_progress")
    ?? steps.find((step) => step.status === "pending")
    ?? steps.at(-1);
}

/** The latest batch of helpers, counted the way the old Parallel tasks card counted it: a cancelled or timed-out
 * helper is in the failed-or-stopped bucket, and only a completed one counts as done. */
function helperSummary(tasks: readonly SubagentTaskView[]): RunStatusHelpers | undefined {
  if (tasks.length === 0) return undefined;
  const states = tasks.map((task) => subagentVisualState(task.status));
  const running = states.filter((state) => state === "running").length;
  const queued = states.filter((state) => state === "queued").length;
  const completed = states.filter((state) => state === "completed").length;
  const finished = completed + states.filter((state) => state === "failed" || state === "cancelled").length;
  return {
    tasks,
    total: tasks.length,
    running,
    queued,
    completed,
    failed: finished - completed,
    finished,
    allFinished: running + queued === 0,
    allSucceeded: completed === tasks.length,
  };
}

function planSummary(progress: ProgressCard | undefined): RunStatusPlan | undefined {
  if (!progress) return undefined;
  const steps = progress.steps;
  const done = steps.filter((step) => step.status === "completed").length;
  return {
    steps,
    markdown: progress.markdown,
    done,
    total: steps.length,
    current: currentStep(steps),
    allComplete: steps.length > 0 && done === steps.length,
  };
}

/** A child session's place in the Sessions section: what the operator has to answer, what is working, and what rests. */
export type RunStatusSessionLane = "needs-you" | "working" | "idle";

/** The glyph a session row draws, so the view never re-reads a status to choose one. */
export type RunStatusSessionKind = "waiting" | "failed" | "away" | "running" | "unread" | "idle";

/** One row of the Sessions section: the session, its lane, its glyph, its state word and the one line under its title. */
export type RunStatusSessionRow = {
  session: SessionView;
  lane: RunStatusSessionLane;
  kind: RunStatusSessionKind;
  stateLabel: string;
  detail: string | undefined;
  tone: "warn" | "danger" | "accent" | "muted";
};

export type RunStatusSessions = {
  /** What the section draws open: a child that needs the operator first, then live work, then idle rows alone. */
  visible: readonly RunStatusSessionRow[];
  /** Live rows past the open cap, and idle rows, each folded behind one disclosure. */
  foldedActive: readonly RunStatusSessionRow[];
  moreActive: number;
  foldedIdle: readonly RunStatusSessionRow[];
  moreIdle: number;
  foldedIdleUnread: number;
  /** How many children need the operator or are working. */
  active: number;
  header: { label: string; status?: "waiting" | "error" | "unread" };
};

/** How many rows the section draws open with live work present, how many idle rows it draws when there is none, and how
 * many folded rows it lists. */
const VISIBLE_ACTIVE = 8;
const VISIBLE_IDLE = 4;
const FOLDED = 16;

const LANE_ORDER: Record<RunStatusSessionLane, number> = { "needs-you": 0, working: 1, idle: 2 };

/** Which lane a child is in, its glyph and how urgent it is inside that lane: an unanswered question, then a failure,
 * then a machine HUI cannot reach; a running turn, then one it is still reaching for, then one starting, then background
 * work. The lanes follow the bot work queue's (`workLane`): a connection HUI is rebuilding still counts as work. */
function childSessionRank(session: SessionView): { row: RunStatusSessionRow; rank: number } {
  const row = (lane: RunStatusSessionLane, kind: RunStatusSessionKind, stateLabel: string, tone: RunStatusSessionRow["tone"], rank: number) =>
    ({ row: { session, lane, kind, stateLabel, detail: childSessionDetail(session, lane), tone }, rank });
  if (session.status === "waiting") return row("needs-you", "waiting", "Waiting", "warn", 0);
  if (session.status === "error") return row("needs-you", "failed", "Error", "danger", 1);
  if (session.status === "idle" && session.runFailed) return row("needs-you", "failed", "Failed", "danger", 1);
  if (session.status === "disconnected") return row("needs-you", "away", sessionStatusLabel(session), "muted", 2);
  if (session.status === "running") return row("working", "running", "Running", "accent", 0);
  if (session.status === "reconnecting") return row("working", "away", sessionStatusLabel(session), "accent", 1);
  if (session.status === "starting") return row("working", "running", "Starting", "accent", 2);
  if (session.background) return row("working", "running", "Background", "accent", 3);
  if (session.unread) return row("idle", "unread", "Unread", "accent", 0);
  return row("idle", "idle", "Idle", "muted", 1);
}

/**
 * The one line under a session's title, from fields its view already carries: what it asks, why it stopped, the worktree
 * it is preparing, how far its plan got, or the latest pull request it opened. A finished plan says how many steps it
 * finished, and a pull request rides along with it, because neither alone says the session is done with both. A bot
 * panel's Work row reads it too, so both lists say the same thing about the same session.
 */
export function childSessionDetail(session: SessionView, lane: RunStatusSessionLane): string | undefined {
  const steps = session.progress?.steps ?? [];
  const done = steps.filter((step) => step.status === "completed").length;
  const step = currentStep(steps);
  const progress = step && done === steps.length && lane === "idle" ? `${steps.length}/${steps.length} steps`
    : step ? `${done}/${steps.length} · ${step.step}`
      : undefined;
  const question = session.status === "waiting" ? session.question?.title?.trim() : undefined;
  const failure = session.status === "error" || (session.status === "idle" && session.runFailed)
    ? session.failure?.trim() || session.creationError?.trim() : undefined;
  const creating = session.creating ? worktreeProgressLabel(session.creating) : undefined;
  const pullRequest = session.pullRequests?.at(-1);
  const pr = pullRequest ? `#${pullRequest.number}${pullRequest.state ? ` ${pullRequest.state}` : ""}` : undefined;
  const line = question || failure || creating || progress;
  if (!line) return pr;
  return !question && !failure && !creating && lane === "idle" && done === steps.length && pr ? `${line} · ${pr}` : line;
}

/**
 * The Sessions section: every child sorted into the lane that decides where its row sits, the rows drawn open, the rows
 * folded behind their own disclosures, and the header's count. A child that needs the operator or is working pushes the
 * idle rows behind a fold rather than spending the section on them, and a section of nothing but idle rows still draws a
 * few, so a finished child stays in reach.
 */
export function runStatusSessions(sessions: readonly SessionView[]): RunStatusSessions {
  const rows = sessions
    .map(childSessionRank)
    .sort((a, b) => LANE_ORDER[a.row.lane] - LANE_ORDER[b.row.lane]
      || a.rank - b.rank
      || b.row.session.updatedAt.localeCompare(a.row.session.updatedAt)
      || a.row.session.id.localeCompare(b.row.session.id))
    .map((entry) => entry.row);
  const needsYou = rows.filter((row) => row.lane === "needs-you");
  const working = rows.filter((row) => row.lane === "working");
  const idle = rows.filter((row) => row.lane === "idle");
  const visibleActive = [...needsYou, ...working];
  const idleStart = visibleActive.length ? 0 : VISIBLE_IDLE;
  const foldedIdle = idle.slice(idleStart, idleStart + FOLDED);
  const unread = idle.filter((row) => row.session.unread).length;
  const running = working.filter((row) => row.session.status === "running").length;
  // A lane with only a machine out of reach has no question and no failure to tint: its count stays plain.
  const needsYouStatus: RunStatusSessions["header"]["status"] = needsYou.some((row) => row.kind === "waiting") ? "waiting" : needsYou.some((row) => row.kind === "failed") ? "error" : undefined;
  const header: RunStatusSessions["header"] = needsYou.length
    ? { label: `${needsYou.length} ${needsYou.length === 1 ? "needs" : "need"} you`, ...(needsYouStatus ? { status: needsYouStatus } : {}) }
    : working.length
      ? { label: idle.length ? `${working.length} of ${rows.length} active` : running === working.length ? `${working.length} running` : `${working.length} active` }
      : unread ? { label: `${unread} unread`, status: "unread" }
        : { label: `${rows.length} ${rows.length === 1 ? "session" : "sessions"}` };
  return {
    visible: visibleActive.length ? visibleActive.slice(0, VISIBLE_ACTIVE) : idle.slice(0, VISIBLE_IDLE),
    foldedActive: visibleActive.slice(VISIBLE_ACTIVE, VISIBLE_ACTIVE + FOLDED),
    moreActive: Math.max(0, visibleActive.length - VISIBLE_ACTIVE - FOLDED),
    foldedIdle,
    moreIdle: Math.max(0, idle.length - idleStart - FOLDED),
    foldedIdleUnread: foldedIdle.filter((row) => row.session.unread).length,
    active: visibleActive.length,
    header,
  };
}

/**
 * What the Run status trigger says and which sections its popover has. The most urgent state wins: an open question,
 * a blocked goal, a running turn, a child session waiting on the operator, a failed helper or session, a paused goal, a
 * finished job. `now` is injectable for the batch retention window.
 */
export function runStatus(options: {
  goal: SessionGoal | undefined;
  progress: ProgressCard | undefined;
  subagents: readonly SubagentTaskView[];
  /** Preindexed ordinary children, already ordered by live status; never the whole registry. */
  childSessions?: readonly SessionView[];
  /** HUI-run background watchers; a settled one writes its own transcript event and stays here until dismissed. */
  watchers?: readonly Watcher[];
  /** The conversation tree's aggregated pending findings, as the snapshot carries them. */
  findings?: readonly SessionFinding[];
  streaming: boolean;
  /** HUI is waiting for the operator's answer to a question or a secret. */
  waiting: boolean;
  now?: number;
}): RunStatusModel {
  const goal = options.goal;
  const plan = planSummary(options.progress);
  const helpers = helperSummary(latestSubagentBatch(options.subagents, options.now ?? Date.now()));
  const watchers = options.watchers?.length
    ? {
      total: options.watchers.length,
      running: options.watchers.filter((watcher) => watcher.state === "running").length,
      failed: options.watchers.filter((watcher) => watcher.state === "failed" || watcher.state === "dead").length,
      finished: options.watchers.filter((watcher) => watcher.state !== "running").length,
    } satisfies RunStatusWatchers
    : undefined;
  const findings = runStatusFindings(options.findings);
  const childSessions = options.childSessions ?? [];
  const runningSessions = childSessions.filter((session) => session.status === "running");
  const liveSessions = runningSessions.length;
  // A child holding a question or a failure is the operator's to clear, so it escalates the pill even while the parent's
  // own turn is still working.
  const waitingSessions = childSessions.filter((session) => session.status === "waiting").length;
  const failedSessions = childSessions.filter((session) => session.status === "error" || (session.status === "idle" && session.runFailed === true) || session.status === "disconnected").length;
  const waitingLabel = waitingSessions === 1 ? "Session waiting" : `${waitingSessions} sessions waiting`;
  const failedLabel = failedSessions === 1 ? "Session failed" : `${failedSessions} sessions failed`;
  const activeIds = [
    ...options.subagents.filter((task) => ["running", "queued"].includes(subagentVisualState(task.status))).map((task) => `helper:${task.taskId}`),
    ...runningSessions.map((session) => `session:${session.id}`),
    ...(options.watchers ?? []).filter((watcher) => watcher.state === "running").map((watcher) => `watcher:${watcher.id}`),
  ].sort();
  const activity: RunStatusActivity = { count: activeIds.length, signature: activeIds.join("|") };
  const visible = Boolean(goal || plan || helpers || childSessions.length || watchers || findings || options.streaming || options.waiting);
  const attention = Boolean(goal?.status === "blocked" || helpers?.failed || watchers?.failed || options.waiting || waitingSessions || failedSessions);

  let tone: RunStatusTone = "idle";
  let label = "Status";
  if (options.waiting) {
    tone = "waiting";
    label = "Waiting for your answer";
  } else if (goal?.status === "blocked") {
    tone = "blocked";
    label = "Goal blocked";
  } else if (options.streaming || (helpers && !helpers.allFinished) || liveSessions || watchers?.running) {
    tone = "running";
    label = "Working";
  } else if (waitingSessions > 0) {
    tone = "waiting";
    label = waitingLabel;
  } else if (watchers?.failed) {
    tone = "attention";
    label = "Watcher failed";
  } else if (helpers?.failed) {
    tone = "attention";
    label = "Helper failed";
  } else if (failedSessions > 0) {
    tone = "attention";
    label = failedLabel;
  } else if (goal?.status === "paused") {
    tone = "paused";
    label = goalStatusLabel("paused");
  } else if (goal?.status === "complete") {
    tone = "done";
    label = goalStatusLabel("complete");
  } else if (goal?.status === "active") {
    label = goalStatusLabel("active");
  } else if (plan?.allComplete || helpers?.allSucceeded) {
    tone = "done";
    label = "Done";
  }

  const liveHelpers = options.subagents.filter((task) => ["running", "queued"].includes(subagentVisualState(task.status))).length;
  // A goal's measured runs come right after its noun, whether that noun is the head's own word or the detail's: how many
  // runs there were and, once a settled run beats the baseline, the best one's change. The view's own goal section reads
  // the same measure, so the pill and the panel cannot disagree about a run.
  const measured = goalMeasure(goal);
  const runs = goal?.attempts?.length ?? 0;
  const goalFacts: string[] = [];
  if (runs) goalFacts.push(`${runs} ${runs === 1 ? "run" : "runs"}`);
  // A best fact only when a run actually beat the baseline for the metric's own direction: a goal holding just its
  // baseline, or a best that equals it, has a change to print but no improvement to name.
  if (measured && measured.changePercent !== undefined && measured.improvement !== undefined && measured.improvement > 0) {
    goalFacts.push(`best ${formatChangePercent(measured.changePercent, 0)}`);
  }
  const details: string[] = [];
  if (goal && !label.toLowerCase().includes("goal")) details.push("goal");
  details.push(...goalFacts);
  if (liveHelpers) details.push(`${liveHelpers} ${liveHelpers === 1 ? "helper" : "helpers"}`);
  if (liveSessions) details.push(`${liveSessions} ${liveSessions === 1 ? "session" : "sessions"}`);
  if (tone === "running" && waitingSessions) details.push(`${waitingSessions} waiting`);
  if (tone === "running" && failedSessions) details.push(`${failedSessions} failed`);
  if (watchers?.running) details.push(`${watchers.running} ${watchers.running === 1 ? "watcher" : "watchers"}`);
  if (findings) details.push(`${findings.counts.total} ${findings.counts.total === 1 ? "finding" : "findings"}`);
  const detail = details.length ? details.join(" · ") : undefined;

  const parts = [label];
  // The name says the goal's state once too: a head that already is the goal's state does not repeat it.
  if (goal && goalSectionStatus({ label }, goal)) parts.push(`goal ${goal.status === "active" ? "pursuing" : goal.status}`);
  parts.push(...goalFacts);
  if (plan?.total) parts.push(`${plan.done} of ${plan.total} steps done`);
  if (helpers) {
    parts.push(helpers.allFinished
      ? `${helpers.completed} of ${helpers.total} helpers completed`
      : `${helpers.running + helpers.queued} of ${helpers.total} helpers active`);
  }
  if (liveSessions) parts.push(`${liveSessions} ${liveSessions === 1 ? "session" : "sessions"} running`);
  if (waitingSessions && label !== waitingLabel) parts.push(`${waitingSessions} ${waitingSessions === 1 ? "session" : "sessions"} waiting`);
  if (failedSessions && label !== failedLabel) parts.push(`${failedSessions} ${failedSessions === 1 ? "session" : "sessions"} failed`);
  if (watchers) {
    parts.push(watchers.running
      ? `${watchers.running} of ${watchers.total} watchers running`
      : `${watchers.total} ${watchers.total === 1 ? "watcher" : "watchers"}`);
  }
  if (findings) {
    const severities = findingCountsPhrase(findings.counts);
    parts.push(`${findings.counts.total} ${findings.counts.total === 1 ? "finding" : "findings"}${severities ? ` (${severities})` : ""}`);
  }
  return {
    visible,
    tone,
    label,
    detail,
    goal,
    plan,
    helpers,
    childSessions,
    liveSessions,
    watchers,
    findings,
    activity,
    attention,
    summary: `Run status: ${parts.join(", ")}`,
  };
}

/**
 * The dot a closed surface carries for this run — the bot panel's toggle — read from the model the run's own sections
 * print, so the dot cannot name a state no card shows: the same question first, then what needs attention, then work
 * under way.
 */
export function runStatusIndicator(model: Pick<RunStatusModel, "tone" | "attention">): "waiting" | "attention" | "running" | undefined {
  if (model.tone === "waiting") return "waiting";
  if (model.attention) return "attention";
  return model.tone === "running" ? "running" : undefined;
}
