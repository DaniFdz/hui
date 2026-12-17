/**
 * The Agent Lanes timeline's pure model: affectUI's Agent Lanes shape (a lane per agent, one timed block per task with
 * a done, running, waiting or failed state, hand-offs between agents and a waiting block's decision) built from a
 * lane's own ledger — its Lane Leader and, per agent, the stage attempts `stageRuns` recorded with a real start and end.
 *
 * Nothing here invents a time: a block that is still running or waiting has no end and grows to `now`, a settled one is
 * placed by its `endedAt` (or `startedAt + durationMs`), and an attempt that never started is not drawn. The window is
 * the last `FACTORY_LANES_SPAN_MS` (30 minutes) or longer when the lane's earliest visible attempt is older, capped so
 * a lane that ran yesterday still shows a readable timeline.
 */
import type { FactoryDecision, FactoryLane, FactoryStage, FactoryStageRun } from "../../api/schema/factory.ts";
import { decisionChoice, formatFactoryDuration, stageLabel } from "./state-machine-model.ts";

/** The default window affectUI's component shows, in milliseconds. */
export const FACTORY_LANES_SPAN_MS = 30 * 60_000;
/** The widest window the timeline widens to for an old lane: a day. */
export const FACTORY_LANES_MAX_SPAN_MS = 24 * 60 * 60_000;
/** How many attempts the timeline draws at most, newest first, so a long lane draws the same elements as a short one. */
export const FACTORY_LANES_TASK_LIMIT = 40;
/** The narrowest block drawn, in percent of the window: a one-second attempt keeps a target a reader can press. */
export const FACTORY_LANES_MIN_BLOCK_PERCENT = 1.5;

/** What an agent is doing now, as its lane tag says it. */
export type AgentLaneAgentStatus = "idle" | "running" | "waiting";

/** One lane of the timeline: an agent that worked on the lane. */
export type AgentLaneAgent = {
  id: string;
  /** The name its lane's list is labelled with: `Lane Leader`, `Verify`, … */
  name: string;
  /** The route or model the agent ran on, when the pipeline or the lane names one. */
  model?: string;
  /** The agent's initials, shown when the names column shrinks on a phone. */
  initials: string;
  status: AgentLaneAgentStatus;
};

/** One timed block on an agent's lane. */
export type AgentLaneTaskStatus = "done" | "running" | "waiting" | "failed";

export type AgentLaneTask = {
  id: string;
  agentId: string;
  /** `Verify · attempt 2` */
  title: string;
  status: AgentLaneTaskStatus;
  /** Epoch milliseconds the attempt started at. */
  start: number;
  /** Epoch milliseconds it ended at; absent while it is still running or waiting, so the block reaches `now`. */
  end?: number;
  /** The agent it hands off to, when it settled and the pipeline moves on (or loops back). */
  handoffTo?: string;
  /** What the attempt returned, or why it failed: one bounded line. */
  summary?: string;
  /** The skill and route the attempt ran with. */
  tools: string[];
  /** The open card a waiting block answers, with its derived Approve and Reject option ids. */
  decision?: FactoryDecision;
  approveOptionId?: string;
  rejectOptionId?: string;
};

/** The whole timeline: its agents, their timed tasks and the window they sit in. */
export type FactoryAgentLanesModel = {
  agents: AgentLaneAgent[];
  tasks: AgentLaneTask[];
  /** Epoch milliseconds the window starts at. */
  windowStart: number;
  /** Epoch milliseconds the window ends at: the reading clock. */
  windowEnd: number;
  span: number;
  /** How many blocks wait for the operator right now. */
  needsYou: number;
};

/** A block's box on the track, as percentages of the window. */
export type AgentLaneBlockBox = { left: number; width: number };

const LEADER_ID = "leader";

const parseTime = (value: string | undefined): number | undefined => {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
};

const AGENT_ID = (stageId: string) => `stage:${stageId}`;

function agentName(stage: FactoryStage): string {
  return stageLabel(stage.id);
}

function agentModel(stage: FactoryStage): string | undefined {
  return stage.route ?? stage.routes?.[0];
}

function runStatus(run: FactoryStageRun): AgentLaneTaskStatus | undefined {
  switch (run.status) {
    case "passed": return "done";
    case "failed": return "failed";
    case "running": return "running";
    case "waiting_decision": return "waiting";
    case "pending": return undefined;
  }
  return undefined;
}

/** The agent a settled attempt hands off to: the next pipeline stage, or the stage it loops back to, else the leader. */
function handoffFor(run: FactoryStageRun, stages: readonly FactoryStage[]): string | undefined {
  if (run.status !== "passed" && run.status !== "failed") return undefined;
  const index = stages.findIndex((stage) => stage.id === run.stageId);
  if (run.status === "passed") {
    const next = index >= 0 ? stages[index + 1] : undefined;
    return next ? AGENT_ID(next.id) : LEADER_ID;
  }
  const loop = index >= 0 ? stages[index]?.loopTo : undefined;
  if (loop && stages.some((stage) => stage.id === loop)) return AGENT_ID(loop);
  return LEADER_ID;
}

/** The open decision of one attempt: the lane's waiting card on that stage, or any other open card for the stage. */
function decisionFor(run: FactoryStageRun, lane: FactoryLane, decisions: readonly FactoryDecision[]): FactoryDecision | undefined {
  const open = decisions.filter((decision) => decision.status === "open" && decision.laneId === lane.id);
  return open.find((decision) => decision.id !== undefined && decision.id === run.decisionId)
    ?? open.find((decision) => decision.id === lane.waitingDecisionId && decision.stageId === run.stageId)
    ?? open.find((decision) => decision.stageId === run.stageId);
}

/**
 * The timeline a lane draws at `now`: the Lane Leader's lane first, then one lane per pipeline stage that ran, and one
 * block per attempt with a real start. At most `FACTORY_LANES_TASK_LIMIT` attempts are drawn, the newest ones.
 */
export function buildAgentLanes(lane: FactoryLane, decisions: readonly FactoryDecision[], now: number = Date.now()): FactoryAgentLanesModel {
  const stages = lane.pipeline?.stages ?? [];
  const runs = (lane.stageRuns ?? [])
    .map((run) => ({ run, start: parseTime(run.startedAt), status: runStatus(run) }))
    .filter((entry): entry is { run: FactoryStageRun; start: number; status: AgentLaneTaskStatus } =>
      entry.start !== undefined && entry.status !== undefined)
    .sort((one, other) => other.start - one.start || other.run.attempt - one.run.attempt)
    .slice(0, FACTORY_LANES_TASK_LIMIT);

  // The window: at least thirty minutes, widened to the earliest visible attempt, capped at a day.
  const earliest = runs.reduce((lowest, entry) => Math.min(lowest, entry.start), now);
  const span = Math.min(FACTORY_LANES_MAX_SPAN_MS, Math.max(FACTORY_LANES_SPAN_MS, now - earliest));
  const windowStart = now - span;
  const windowEnd = now;

  const tasks: AgentLaneTask[] = runs.map(({ run, start, status }) => {
    const running = status === "running" || status === "waiting";
    const ended = parseTime(run.endedAt);
    const end = running ? undefined : ended ?? (typeof run.durationMs === "number" && Number.isFinite(run.durationMs) ? start + Math.max(0, run.durationMs) : start);
    const stage = stages.find((candidate) => candidate.id === run.stageId);
    const decision = status === "waiting" ? decisionFor(run, lane, decisions) : undefined;
    const handoff = handoffFor(run, stages);
    const summary = (status === "failed" ? run.failure ?? run.summary : run.summary ?? run.failure)?.trim();
    const tools = [run.skill, ...(stage?.routes ?? (stage?.route ? [stage.route] : []))]
      .map((tool) => tool.trim())
      .filter((tool, index, all) => tool !== "" && all.indexOf(tool) === index);
    return {
      id: run.id,
      agentId: AGENT_ID(run.stageId),
      title: `${stageLabel(run.stageId)} · attempt ${run.attempt}`,
      status,
      start,
      ...(end === undefined ? {} : { end }),
      ...(handoff === undefined ? {} : { handoffTo: handoff }),
      ...(summary ? { summary } : {}),
      tools,
      ...(decision === undefined ? {} : { decision }),
      ...decisionChoice(decision),
    };
  });

  const agentIds: string[] = [LEADER_ID];
  for (const stage of stages) {
    if (tasks.some((task) => task.agentId === AGENT_ID(stage.id))) agentIds.push(AGENT_ID(stage.id));
  }
  const statusOf = (agentId: string): AgentLaneAgentStatus => {
    const own = tasks.filter((task) => task.agentId === agentId);
    if (own.some((task) => task.status === "waiting")) return "waiting";
    if (own.some((task) => task.status === "running")) return "running";
    return "idle";
  };
  const agents: AgentLaneAgent[] = agentIds.map((id) => {
    if (id === LEADER_ID) {
      return {
        id,
        name: "Lane Leader",
        ...(lane.workerPool ? { model: lane.workerPool } : lane.worker ? { model: lane.worker } : {}),
        initials: initialsOf("Lane Leader"),
        status: statusOf(id),
      };
    }
    const stage = stages.find((candidate) => AGENT_ID(candidate.id) === id)!;
    const model = agentModel(stage);
    const name = agentName(stage);
    return { id, name, ...(model ? { model } : {}), initials: initialsOf(name), status: statusOf(id) };
  });

  return {
    agents,
    tasks,
    windowStart,
    windowEnd,
    span,
    needsYou: tasks.filter((task) => task.status === "waiting").length,
  };
}

/** The window's ticks: a few evenly spaced marks from its start to "now", the last one labelled now. */
export function laneWindowTicks(model: Pick<FactoryAgentLanesModel, "span" | "windowStart">, count = 4): readonly { at: number; percent: number; label: string }[] {
  const steps = Math.max(1, Math.min(6, Math.trunc(count)));
  const ticks: { at: number; percent: number; label: string }[] = [];
  for (let index = 0; index < steps; index += 1) {
    const percent = (index / steps) * 100;
    const at = model.windowStart + model.span * (index / steps);
    ticks.push({ at, percent, label: formatSpan(model.span - model.span * (index / steps)) });
  }
  return [...ticks, { at: model.windowStart + model.span, percent: 100, label: "now" }];
}

/** A tick's label: how far before now it sits, as `30m`, `2h`, `1d`. */
export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 24 * 3_600_000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / (24 * 3_600_000))}d`;
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const round = (value: number): number => Math.round(value * 100) / 100;

/** Where one block sits on its lane's track, as percentages of the window. A block outside the window is clamped to
 * its nearest edge so a caller never draws outside its track. */
export function taskBlockBox(model: Pick<FactoryAgentLanesModel, "windowStart" | "windowEnd" | "span">, task: Pick<AgentLaneTask, "start" | "end">, now: number): AgentLaneBlockBox {
  const span = model.span > 0 ? model.span : 1;
  const end = task.end ?? now;
  const start = clamp(task.start, model.windowStart, model.windowEnd);
  const finish = clamp(Math.max(end, task.start), model.windowStart, model.windowEnd);
  const rawLeft = clamp(((start - model.windowStart) / span) * 100, 0, 100);
  const raw = ((finish - start) / span) * 100;
  // A sliver keeps a pressable width, shifted left when it sits at the window's right edge, so it never overflows.
  const width = Math.min(100, Math.max(raw, FACTORY_LANES_MIN_BLOCK_PERCENT));
  const left = clamp(rawLeft, 0, 100 - width);
  return { left: round(left), width: round(width) };
}

/** The time range a block or its detail prints: `2m 05s`, `running for 1m 30s`, or `30m ago`. */
export function taskTimeLabel(task: Pick<AgentLaneTask, "start" | "end" | "status">, now: number): string {
  if (task.end === undefined) {
    return `${task.status === "waiting" ? "waiting" : "running"} for ${formatFactoryDuration(Math.max(0, now - task.start))}`;
  }
  const duration = formatFactoryDuration(Math.max(0, task.end - task.start));
  const ago = Math.max(0, now - task.end);
  if (ago <= 0) return duration;
  return `${duration} · ended ${formatSpan(ago)} ago`;
}

/** One row's centre and one block's edges in the hand-off SVG's logical box: x 0..100 across the window, y 0..rows. */
export type HandoffGeometry = { path: string; from: { x: number; y: number }; to: { x: number; y: number } } | undefined;

/** The curve a settled block draws to the agent it hands off to: from the block's right edge to the start of that
 * agent's nearest later block (or its lane's left edge when the target has no block yet). */
export function handoffGeometry(
  model: FactoryAgentLanesModel,
  task: AgentLaneTask,
  now: number,
): HandoffGeometry {
  if (!task.handoffTo) return undefined;
  const fromIndex = model.agents.findIndex((agent) => agent.id === task.agentId);
  const toIndex = model.agents.findIndex((agent) => agent.id === task.handoffTo);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return undefined;
  const box = taskBlockBox(model, task, now);
  const target = model.tasks
    .filter((candidate) => candidate.agentId === task.handoffTo && candidate.id !== task.id)
    .filter((candidate) => (candidate.start ?? 0) >= (task.end ?? task.start))
    .sort((one, other) => one.start - other.start)[0];
  const toBox = target ? taskBlockBox(model, target, now) : undefined;
  const from = { x: box.left + box.width, y: fromIndex + 0.5 };
  const to = { x: toBox ? toBox.left : 0, y: toIndex + 0.5 };
  const dx = clamp(Math.abs(to.x - from.x) / 2, 3, 12);
  const path = `M ${round(from.x)} ${round(from.y)} C ${round(from.x + dx)} ${round(from.y)}, ${round(to.x - dx)} ${round(to.y)}, ${round(to.x)} ${round(to.y)}`;
  return { path, from, to };
}

/** What one agent's lane label prints for its status. */
export function agentStatusLabel(status: AgentLaneAgentStatus): string {
  switch (status) {
    case "waiting": return "Needs you";
    case "running": return "Running";
    case "idle": return "Idle";
  }
}

/** A task's status word. */
export function taskStatusLabel(status: AgentLaneTaskStatus): string {
  switch (status) {
    case "done": return "Done";
    case "running": return "Running";
    case "waiting": return "Waiting for you";
    case "failed": return "Failed";
  }
}
