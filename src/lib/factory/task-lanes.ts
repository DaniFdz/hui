/**
 * Pure view model for the Factory main page's Agent Lanes timeline (AffectUI Agent Lanes port, adapted so each row is
 * one task/lane and each block along the rolling 30-minute track shows which agent role worked during that span — e.g.
 * Worker → Reviewer → Worker). It draws the lanes in hand only — queued, running, waiting on a decision, blocked or
 * paused — and never a terminal one: a finished lane (`completed`, `failed` or `closed`) leaves the timeline, and the
 * Control Room's Finished list is where a finished one is closed. A lane whose ledger still reads `running` while the
 * gateway reports nothing working in its session tree is drawn at rest: no motion, and its row says what holds it —
 * `Waiting on <what a running watcher waits for>` when a watcher runs on one of its sessions, or nothing is running
 * when nothing is behind it, both with the time since the lane last showed activity. Only a lane with nothing working
 * and no watcher running is quiet: the muted tone and the `not running` count belong to it alone.
 */
import type {
  FactoryDecision,
  FactoryLaneStatus,
  FactoryLaneSummary,
  FactoryLaneTimelineBlock,
} from "../../api/schema/factory.ts";
import { groupLabel, laneStageLabel, stageRunRoleLabel } from "./control-room.ts";
import { laneInactivityLabel } from "./agent-loop.ts";

/** Fixed rolling 30-minute window for the Control Room's Agent Lanes timeline. */
export const TASK_LANES_SPAN_MS = 30 * 60_000;

export type TaskLaneBlockStatus = "done" | "running" | "waiting" | "failed";
export type TaskLaneRowBadge = "running" | "needs_you" | "queued" | "idle" | "failed" | "done";

export type TaskLaneBlock = {
  id: string;
  laneId: string;
  stageId: string;
  stageLabel: string;
  role: string;
  model: string;
  attempt: number;
  status: TaskLaneBlockStatus;
  startMs: number;
  endMs: number;
  live: boolean;
  durationMs: number;
  leftPct: number;
  widthPct: number;
  summary: string;
  decisionId: string | undefined;
  decision: FactoryDecision | undefined;
  /** Preceding visible block on the same row, used to draw a hand-off connector between roles. */
  handoffFromEndPct: number | undefined;
};

export type TaskLaneRow = {
  laneId: string;
  title: string;
  group: string;
  groupLabel: string;
  pipelineName: string;
  status: FactoryLaneStatus;
  badge: TaskLaneRowBadge;
  badgeLabel: string;
  /** The ledger reads `running` while nothing in the lane's session tree is working and no watcher holds it: the row
   * draws no motion, keeps the muted tone and says nothing is running. */
  quiet: boolean;
  /** The row draws no motion: nothing is working, whether a running watcher holds the lane or nothing does. */
  atRest: boolean;
  /** What the lane waits on while a running watcher holds it (`pull request #12`), when it is waiting. */
  waitingOn: string | undefined;
  /** The honest inactivity line a quiet row draws (`Nothing is running · last activity 48s ago`), when it is quiet. */
  quietLabel: string | undefined;
  /** The line a watcher-waiting row draws (`Waiting on pull request #12 · last activity 48s ago`), when it waits. */
  waitingLabel: string | undefined;
  currentStageLabel: string | undefined;
  waitingDecisionId: string | undefined;
  costUsd: number | undefined;
  leaderCostUsd: number | undefined;
  subagentCostUsd: number | undefined;
  totalTokens: number | undefined;
  blocks: readonly TaskLaneBlock[];
  lastActivityMs: number;
};

/** Compact dollar display (`$0.04`, `$1.84`, `$12.40`). */
export function formatUsd(usd: number | undefined): string {
  if (usd === undefined || !Number.isFinite(usd) || usd <= 0) return "";
  if (usd < 0.01) return `<$0.01`;
  return `$${usd.toFixed(2)}`;
}

export type TaskLaneTick = {
  label: string;
  leftPct: number;
  isNow: boolean;
};

export type TaskLanesModel = {
  windowStartMs: number;
  windowEndMs: number;
  spanMs: number;
  ticks: readonly TaskLaneTick[];
  rows: readonly TaskLaneRow[];
  runningCount: number;
  waitingCount: number;
  queuedCount: number;
  idleCount: number;
  /** Lanes whose ledger still reads `running` with nothing working in them and no watcher running. */
  quietCount: number;
};

/** The statuses of a lane still in hand: the only ones the Agent Lanes timeline draws. */
const IN_HAND_STATUSES = new Set<FactoryLaneStatus>(["queued", "running", "waiting_decision", "blocked", "paused"]);

function parseStamp(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function blockStatus(raw: FactoryLaneTimelineBlock["status"]): TaskLaneBlockStatus {
  switch (raw) {
    case "running":
    case "pending": return "running";
    case "waiting_decision": return "waiting";
    case "failed": return "failed";
    case "passed": return "done";
  }
}

function latestLaneActivityMs(lane: FactoryLaneSummary): number {
  // The gateway's own answer already took the newest of the lane's sessions and its own ledger stamps.
  const reported = parseStamp(lane.lastActivityAt);
  if (reported !== undefined) return reported;
  let latest = parseStamp(lane.updatedAt) ?? parseStamp(lane.createdAt) ?? 0;
  for (const run of lane.timeline ?? []) {
    const end = parseStamp(run.endedAt) ?? parseStamp(run.startedAt);
    if (end !== undefined && end > latest) latest = end;
  }
  const currentStart = parseStamp(lane.currentStageStartedAt);
  if (currentStart !== undefined && currentStart > latest) latest = currentStart;
  return latest;
}

/** Whether the ledger still calls this lane `running` while the gateway answered that nothing in it is working: such a
 * lane is at rest, either waiting on a running watcher or dead. A lane whose `working` was not reported keeps the
 * moving row. */
function isRestingLane(lane: FactoryLaneSummary): boolean {
  return lane.status === "running" && lane.working === false;
}

/**
 * Whether a lane belongs in the Agent Lanes view: every lane still in hand, never a terminal one, however recently it
 * finished — a lane that ended belongs to the Finished list, where it is the operator's to close. The rolling window
 * places the blocks along a row's track; it never decides whether the row is drawn.
 */
export function isVisibleTaskLane(lane: FactoryLaneSummary): boolean {
  return IN_HAND_STATUSES.has(lane.status);
}

function buildTicks(spanMs: number): readonly TaskLaneTick[] {
  const stepMs = 5 * 60_000;
  const count = Math.max(1, Math.round(spanMs / stepMs));
  const ticks: TaskLaneTick[] = [];
  for (let index = 1; index <= count; index += 1) {
    const remainingMs = spanMs - index * stepMs;
    const isNow = remainingMs <= 0;
    const leftPct = (index / count) * 100;
    const minutes = Math.round(remainingMs / 60_000);
    ticks.push({
      label: isNow ? "now" : `-${minutes}m`,
      leftPct,
      isNow,
    });
  }
  return ticks;
}

function deriveRowBadge(lane: FactoryLaneSummary, blocks: readonly TaskLaneBlock[], openDecision: FactoryDecision | undefined): { badge: TaskLaneRowBadge; label: string } {
  if (lane.status === "waiting_decision" || openDecision !== undefined) return { badge: "needs_you", label: "Needs you" };
  if (lane.status === "failed" || lane.status === "blocked") return { badge: "failed", label: lane.status === "blocked" ? "Blocked" : "Failed" };
  if (lane.status === "completed" || lane.status === "closed") return { badge: "done", label: lane.status === "completed" ? "Done" : "Closed" };
  if (lane.status === "queued") return { badge: "queued", label: "Queued" };
  if (lane.status === "running" && blocks.some((block) => block.status === "running")) return { badge: "running", label: "Running" };
  if (lane.status === "paused") return { badge: "idle", label: "Idle" };
  if (blocks.length === 0) return { badge: "idle", label: "Idle" };
  return { badge: "running", label: "Running" };
}

/** Synthesize a single block when a running/waiting lane summary carries no `timeline` array (e.g. legacy payload). */
function fallbackBlocks(lane: FactoryLaneSummary, nowMs: number): readonly FactoryLaneTimelineBlock[] {
  if (!lane.currentStageId || lane.status === "paused" || lane.status === "queued") return [];
  const startedAt = lane.currentStageStartedAt ?? lane.updatedAt ?? lane.createdAt;
  const status: FactoryLaneTimelineBlock["status"] =
    lane.status === "waiting_decision" ? "waiting_decision"
      : lane.status === "failed" ? "failed"
        : lane.status === "completed" || lane.status === "closed" ? "passed"
          : "running";
  return [{
    id: `${lane.id}:${lane.currentStageId}:current`,
    stageId: lane.currentStageId,
    role: stageRunRoleLabel({ stageId: lane.currentStageId }),
    attempt: lane.stageVisits[lane.currentStageId] ?? 1,
    status,
    startedAt,
    ...(status === "passed" || status === "failed" ? { endedAt: lane.updatedAt || new Date(nowMs).toISOString() } : {}),
    ...(lane.waitingDecisionId ? { decisionId: lane.waitingDecisionId } : {}),
  }];
}

/** Build the Control Room's Agent Lanes model from the state snapshot and current clock. */
export function buildTaskLanes(
  lanes: readonly FactoryLaneSummary[],
  decisions: readonly FactoryDecision[],
  nowMs: number,
  spanMs = TASK_LANES_SPAN_MS,
): TaskLanesModel {
  const windowEndMs = nowMs;
  const windowStartMs = nowMs - spanMs;
  const decisionById = new Map<string, FactoryDecision>();
  const openDecisionByLane = new Map<string, FactoryDecision>();
  for (const decision of decisions) {
    decisionById.set(decision.id, decision);
    if (decision.status === "open" && !openDecisionByLane.has(decision.laneId)) {
      openDecisionByLane.set(decision.laneId, decision);
    }
  }

  const visible = lanes.filter((lane) => isVisibleTaskLane(lane));
  const rows: TaskLaneRow[] = visible.map((lane) => {
    const rawRuns = (lane.timeline && lane.timeline.length > 0) ? lane.timeline : fallbackBlocks(lane, nowMs);
    const openDecision = (lane.waitingDecisionId ? decisionById.get(lane.waitingDecisionId) : undefined)
      ?? openDecisionByLane.get(lane.id);

    const blocks: TaskLaneBlock[] = [];
    let previousEndPct: number | undefined;

    for (const run of rawRuns) {
      const startMs = parseStamp(run.startedAt);
      if (startMs === undefined) continue;
      const status = blockStatus(run.status);
      const live = status === "running" || status === "waiting";
      const rawEndMs = live
        ? nowMs
        : (parseStamp(run.endedAt) ?? (run.durationMs !== undefined ? startMs + run.durationMs : startMs + 60_000));
      const endMs = Math.max(startMs, rawEndMs);
      // Skip blocks entirely older than the rolling 30m window.
      if (endMs < windowStartMs) continue;

      const clampedStart = Math.max(windowStartMs, Math.min(windowEndMs, startMs));
      const clampedEnd = Math.max(clampedStart, Math.min(windowEndMs, endMs));
      const leftPct = ((clampedStart - windowStartMs) / spanMs) * 100;
      const rawWidthPct = ((clampedEnd - clampedStart) / spanMs) * 100;
      // Give settled short spans a minimum readable pill width without overflowing the right edge.
      const widthPct = Math.min(100 - leftPct, Math.max(rawWidthPct, 4.5));
      const decisionId = run.decisionId ?? (status === "waiting" ? openDecision?.id : undefined);
      const decision = decisionId ? decisionById.get(decisionId) : undefined;
      const durationMs = run.durationMs ?? Math.max(0, endMs - startMs);

      blocks.push({
        id: run.id,
        laneId: lane.id,
        stageId: run.stageId,
        stageLabel: laneStageLabel(run.stageId),
        role: run.role?.trim() || stageRunRoleLabel({ stageId: run.stageId, ...(run.route ? { route: run.route } : {}) }),
        model: run.model?.trim() ?? "",
        attempt: run.attempt,
        status,
        startMs,
        endMs,
        live,
        durationMs,
        leftPct,
        widthPct,
        summary: run.summary?.trim() || (decision ? decision.impact.headline : `${laneStageLabel(run.stageId)} · attempt ${run.attempt}`),
        decisionId,
        decision,
        handoffFromEndPct: previousEndPct,
      });
      previousEndPct = Math.min(100, leftPct + widthPct);
    }

    const { badge, label } = deriveRowBadge(lane, blocks, openDecision?.status === "open" ? openDecision : undefined);
    const lastActivityMs = latestLaneActivityMs(lane);
    // A lane a running watcher holds is at rest but alive-looking: it keeps the running tone and count and says what
    // it waits on. Only a lane with nothing working and no watcher running is quiet.
    const atRest = isRestingLane(lane);
    const waitingOn = atRest ? (lane.waitingOn?.trim() || undefined) : undefined;
    const quiet = atRest && waitingOn === undefined;
    return {
      laneId: lane.id,
      title: lane.title,
      group: lane.group,
      groupLabel: groupLabel(lane.group),
      pipelineName: lane.pipelineName,
      status: lane.status,
      badge,
      badgeLabel: label,
      quiet,
      atRest,
      waitingOn,
      quietLabel: quiet ? laneInactivityLabel(lastActivityMs, nowMs) : undefined,
      waitingLabel: waitingOn ? laneInactivityLabel(lastActivityMs, nowMs, waitingOn) : undefined,
      currentStageLabel: lane.currentStageId ? laneStageLabel(lane.currentStageId) : undefined,
      waitingDecisionId: openDecision?.status === "open" ? openDecision.id : undefined,
      costUsd: typeof lane.costUsd === "number" && Number.isFinite(lane.costUsd) ? lane.costUsd : undefined,
      leaderCostUsd: typeof lane.leaderCostUsd === "number" && Number.isFinite(lane.leaderCostUsd) ? lane.leaderCostUsd : undefined,
      subagentCostUsd: typeof lane.subagentCostUsd === "number" && Number.isFinite(lane.subagentCostUsd) ? lane.subagentCostUsd : undefined,
      totalTokens: typeof lane.totalTokens === "number" && Number.isFinite(lane.totalTokens) ? lane.totalTokens : undefined,
      blocks,
      lastActivityMs,
    };
  });

  // Sort rows: Needs you first, then Running, then Failed, then Queued, then Idle, then Done; newest activity first
  // within a group.
  const badgePriority: Readonly<Record<TaskLaneRowBadge, number>> = {
    needs_you: 0,
    running: 1,
    failed: 2,
    queued: 3,
    idle: 4,
    done: 5,
  };
  rows.sort((left, right) => {
    const byBadge = badgePriority[left.badge] - badgePriority[right.badge];
    if (byBadge !== 0) return byBadge;
    return right.lastActivityMs - left.lastActivityMs;
  });

  const runningCount = rows.filter((row) => row.badge === "running" && !row.quiet).length;
  const waitingCount = rows.filter((row) => row.badge === "needs_you").length;
  const queuedCount = rows.filter((row) => row.badge === "queued").length;
  const idleCount = rows.filter((row) => row.badge === "idle").length;
  const quietCount = rows.filter((row) => row.quiet).length;

  return {
    windowStartMs,
    windowEndMs,
    spanMs,
    ticks: buildTicks(spanMs),
    rows,
    runningCount,
    waitingCount,
    queuedCount,
    idleCount,
    quietCount,
  };
}
