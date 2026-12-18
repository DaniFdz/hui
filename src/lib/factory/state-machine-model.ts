/**
 * The Agent State Machine's pure model for the Lane Detail: one state card per pipeline stage plus the lane's
 * control and terminal states, never one per attempt; the counted transition edges drawn between them (forward
 * adjacency, loop-backs and self-retries); the logical layout and edge geometry the component positions against;
 * the selected state's bounded detail (newest attempts, matching artifacts and the open decision's inline
 * Approve/Reject choice); and the duration wording the cards print. No DOM, no network, no colours.
 */
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryDecisionOption,
  FactoryLane,
  FactoryStage,
  FactoryStageRun,
  FactoryTransition,
} from "../../api/schema/factory.ts";

/** The four state kinds a card may carry: ordinary, waiting on the operator (amber), failed (red), or final. */
export type FactoryStateKind = "normal" | "waiting" | "error" | "final";

/** One pipeline node or the lane's control/terminal state, drawn as one card. */
export type FactoryStateCard = {
  id: string;
  label: string;
  kind: FactoryStateKind;
  description?: string;
  color?: string;
  tools: string[];
  visits: number;
  timeMs: number;
  col: number;
  row: number;
};

/** The three edge shapes the diagram knows how to draw. */
export type FactoryStateEdgeKind = "forward" | "loop-back" | "self-retry";

/** One counted transition between two state cards. */
export type FactoryStateEdge = {
  id: string;
  from: string;
  to: string;
  label: string;
  count: number;
  detail?: string;
  kind: FactoryStateEdgeKind;
};

/** The whole diagram: placed cards, edges and the logical box the SVG viewBox and percent positions share. */
export type FactoryStateMachineModel = {
  states: FactoryStateCard[];
  edges: FactoryStateEdge[];
  columns: number;
  rows: number;
  width: number;
  height: number;
};

/** Logical layout units: two columns so a 390px phone never scrolls, with room for the edge arcs in the gaps. */
export const FACTORY_STATE_LAYOUT = { cardWidth: 240, cardHeight: 84, gap: 40, pad: 12, columns: 2 } as const;

/** A logical box in the model's own units. */
export type FactoryRect = { x: number; y: number; width: number; height: number };
/** A logical point in the model's own units. */
export type FactoryPoint = { x: number; y: number };
/** A card's box as percentages of the model's width and height. */
export type FactoryPercentBox = { left: number; top: number; width: number; height: number };
/** A point as percentages of the model's width and height. */
export type FactoryPercentPoint = { left: number; top: number };

/** Everything the opened state card shows: bounded attempts and artifacts, and the open decision's two choices. */
export type FactoryStateDetail = {
  state: FactoryStateCard;
  attempts: FactoryStageRun[];
  artifacts: FactoryArtifact[];
  decision?: FactoryDecision;
  approveOptionId?: string;
  rejectOptionId?: string;
};

/** The newest attempts one opened state may show, and the artifacts it lists beside them. */
export const FACTORY_STATE_DETAIL_LIMITS = { attempts: 3, artifacts: 6 } as const;

const APPROVE_OPTION = /(?:^|[^a-z])(?:approve(?:s|d)?|advance(?:s|d)?|continue(?:s|d)?|resume(?:s|d)?|yes|accept(?:s|ed)?)(?:[^a-z]|$)/iu;
const REJECT_OPTION = /(?:^|[^a-z])(?:reject(?:s|ed)?|abort(?:s|ed)?|decline(?:s|d)?|stop(?:s|ped)?|cancel(?:s|led|ed)?|no|close(?:s|d)?)(?:[^a-z]|$)/iu;

/** The label a stage id reads as on its card: `implement` is "Implement", `pr-review` is "Pr Review". */
export function stageLabel(stageId: string): string {
  const words = stageId.trim().split(/[\s_-]+/u).filter((word) => word !== "");
  if (words.length === 0) return stageId;
  return words.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join(" ");
}

/** How long something took, worded for a card: 0ms, 850ms, 1.2s, 2m 05s, 1h 02m. */
export function formatFactoryDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0ms";
  const rounded = Math.round(ms);
  if (rounded < 1000) return `${rounded}ms`;
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${(Math.floor(ms / 100) / 10).toFixed(1)}s`;
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

/** How many times a stage was visited: the lane's counted ledger when it has one, else its stage runs. */
export function stageVisits(lane: FactoryLane, stageId: string): number {
  const recorded = lane.stageVisits?.[stageId];
  if (typeof recorded === "number" && Number.isFinite(recorded)) return recorded;
  let visits = 0;
  for (const run of lane.stageRuns ?? []) {
    if (run.stageId === stageId) visits += 1;
  }
  return visits;
}

/** How long a stage spent: the lane's counted ledger when it has one, else the settled runs' own durations. */
export function stageTimeMs(lane: FactoryLane, stageId: string): number {
  const recorded = lane.stageTimeMs?.[stageId];
  if (typeof recorded === "number" && Number.isFinite(recorded)) return recorded;
  let total = 0;
  for (const run of lane.stageRuns ?? []) {
    if (run.stageId !== stageId) continue;
    if (run.status !== "passed" && run.status !== "failed") continue;
    if (typeof run.durationMs === "number" && Number.isFinite(run.durationMs)) total += run.durationMs;
  }
  return total;
}

/** The tools a stage runs: its skill first, then the route or routes, deduped and without blanks. */
function stageTools(stage: FactoryStage): string[] {
  const routes = stage.routes ?? (stage.route ? [stage.route] : []);
  const tools: string[] = [];
  for (const tool of [stage.skill, ...routes]) {
    if (typeof tool !== "string") continue;
    const trimmed = tool.trim();
    if (trimmed === "" || tools.includes(trimmed)) continue;
    tools.push(trimmed);
  }
  return tools;
}

/** The stage id of the lane's latest failed run, which marks its stage in error alongside the current one. */
function latestFailedStageId(lane: FactoryLane): string | undefined {
  for (let index = lane.stageRuns.length - 1; index >= 0; index -= 1) {
    const run = lane.stageRuns[index];
    if (run?.status === "failed") return run.stageId;
  }
  return undefined;
}

/** One card for each pipeline stage plus the lane's paused, blocked and terminal states, never one per attempt. */
function buildStates(lane: FactoryLane): FactoryStateCard[] {
  const stages = lane.pipeline?.stages ?? [];
  const failedStageId = latestFailedStageId(lane);
  const cards: Omit<FactoryStateCard, "col" | "row">[] = [];
  stages.forEach((stage) => {
    let kind: FactoryStateKind = "normal";
    let description: string | undefined;
    if (lane.status === "waiting_decision" && stage.id === lane.currentStageId && Boolean(lane.waitingDecisionId)) {
      kind = "waiting";
    } else if (lane.status === "failed" && (stage.id === lane.currentStageId || stage.id === failedStageId)) {
      kind = "error";
      const failedRun = [...lane.stageRuns].reverse().find((run) => run.stageId === stage.id && run.status === "failed");
      const failure = failedRun?.failure?.trim();
      if (failure) description = failure;
    }
    cards.push({
      id: stage.id,
      label: stageLabel(stage.id),
      kind,
      ...(description === undefined ? {} : { description }),
      tools: stageTools(stage),
      visits: stageVisits(lane, stage.id),
      timeMs: stageTimeMs(lane, stage.id),
    });
  });
  if (lane.status === "paused" || Boolean(lane.pausedAt)) {
    cards.push({ id: "paused", label: "Paused", kind: "waiting", tools: [], visits: 0, timeMs: 0 });
  }
  if (lane.status === "blocked") {
    cards.push({ id: "blocked", label: "Blocked", kind: "error", tools: [], visits: 0, timeMs: 0 });
  }
  if (lane.status === "completed" || lane.status === "closed") {
    cards.push({
      id: "terminal",
      label: lane.status === "closed" ? "Closed" : "Complete",
      kind: "final",
      tools: [],
      visits: 0,
      timeMs: 0,
    });
  } else if (lane.status === "failed") {
    const failure = lane.failure?.trim();
    cards.push({
      id: "terminal",
      label: "Failed",
      kind: "error",
      ...(failure ? { description: failure } : {}),
      tools: [],
      visits: 0,
      timeMs: 0,
    });
  }
  return cards.map((card, index) => ({
    ...card,
    col: index % FACTORY_STATE_LAYOUT.columns,
    row: Math.floor(index / FACTORY_STATE_LAYOUT.columns),
  }));
}

/**
 * The stage the synthetic `waiting` endpoint stood for: the pipeline stage named on the transition's other end.
 * The ledger writes a wait as `<stage> -> waiting` and its answer as `waiting -> <stage>`, so the other end names
 * the stage that waited, while whichever card is waiting *now* says nothing about a wait recorded earlier. Only
 * the synthetic name `waiting` re-anchors here, and only when it does not itself name a stage of the pipeline: a
 * stage really named `waiting` answers `undefined` so its own card keeps it. Every other endpoint name answers
 * `undefined` too and keeps the resolution `resolveEndpoint` gives it.
 */
function waitingPairedStage(raw: string, other: string, stages: readonly FactoryStage[]): string | undefined {
  const name = raw.trim();
  if (name.toLowerCase() !== "waiting") return undefined;
  if (stages.some((stage) => stage.id === name)) return undefined;
  const candidate = other.trim();
  return stages.some((stage) => stage.id === candidate) ? candidate : undefined;
}

/** Map a transition's endpoint name to a card the diagram draws, so terminal and wait edges land on their cards. */
function resolveEndpoint(
  raw: string,
  states: readonly FactoryStateCard[],
  lane: FactoryLane,
  stages: readonly FactoryStage[],
): string | undefined {
  const id = raw.trim();
  if (id === "") return undefined;
  const exact = states.find((state) => state.id === id);
  if (exact) return exact.id;
  const lower = id.toLowerCase();
  const findState = (candidate: string) => states.find((state) => state.id === candidate)?.id;
  if (lower === "done" || lower === "complete" || lower === "completed" || lower === "closed" || lower === "terminal") {
    return findState("terminal") ?? findState("closed");
  }
  if (lower === "error" || lower === "failed" || lower === "fail") {
    return findState("terminal") ?? findState("failed") ?? findState("blocked");
  }
  if (lower === "waiting" || lower === "paused" || lower === "decision" || lower === "waiting_decision") {
    return states.find((state) => state.kind === "waiting" && state.id !== "paused")?.id ?? findState("paused");
  }
  if (lower === "lane" || lower === "start") {
    return states.find((state) => state.id === lane.currentStageId)?.id ?? states.find((state) => state.id === stages[0]?.id)?.id;
  }
  return undefined;
}

/** A transition's display label: trimmed, or "advance" when the ledger recorded none. */
function transitionLabel(label: string | undefined): string {
  const trimmed = (label ?? "").trim();
  return trimmed === "" ? "advance" : trimmed;
}

function finiteCount(count: number): number {
  return typeof count === "number" && Number.isFinite(count) && count > 0 ? count : 0;
}

function edgeKind(
  from: string,
  to: string,
  label: string,
  stageIndex: ReadonlyMap<string, number>,
): FactoryStateEdgeKind {
  const lower = label.toLowerCase();
  if (from === to || lower.includes("retry")) return "self-retry";
  const fromStage = stageIndex.get(from);
  const toStage = stageIndex.get(to);
  if (lower.includes("loop-back") || (fromStage !== undefined && toStage !== undefined && toStage < fromStage)) {
    return "loop-back";
  }
  return "forward";
}

/**
 * The counted transitions: a structural forward edge between each pair of consecutive stages (its count summed
 * from the lane's matching "advance" transitions, zero when none was recorded), then every transition the lane
 * recorded that those do not already stand for, deduped by from/to/label.
 */
function buildEdges(
  lane: FactoryLane,
  stages: readonly FactoryStage[],
  states: readonly FactoryStateCard[],
): FactoryStateEdge[] {
  const edges: FactoryStateEdge[] = [];
  const seen = new Set<string>();
  const stageIndex = new Map(stages.map((stage, index) => [stage.id, index] as const));
  const transitions: readonly FactoryTransition[] = lane.transitions ?? [];
  for (let index = 0; index < stages.length - 1; index += 1) {
    const from = stages[index]!.id;
    const to = stages[index + 1]!.id;
    let count = 0;
    let detail: string | undefined;
    for (const transition of transitions) {
      if (transition.from !== from || transition.to !== to) continue;
      if (transitionLabel(transition.label).toLowerCase() !== "advance") continue;
      count += finiteCount(transition.count);
      if (transition.lastDetail !== undefined && transition.lastDetail !== "") detail = transition.lastDetail;
    }
    seen.add(`${from}|${to}|advance`);
    edges.push({
      id: `forward:${from}:${to}`,
      from,
      to,
      label: "advance",
      count,
      ...(detail === undefined ? {} : { detail }),
      kind: "forward",
    });
  }
  /**
   * One endpoint's card: `resolveEndpoint` first, then the synthetic `waiting` name re-anchored onto the stage the
   * transition's other end names — but only when it would otherwise land on a stage card. The `paused` card and
   * every other resolution, including nothing at all, stay exactly as `resolveEndpoint` returned them.
   */
  const resolvePaired = (raw: string, other: string): string | undefined => {
    const resolved = resolveEndpoint(raw, states, lane, stages);
    if (resolved === undefined || !stageIndex.has(resolved)) return resolved;
    return waitingPairedStage(raw, other, stages) ?? resolved;
  };
  for (const transition of transitions) {
    const label = transitionLabel(transition.label);
    const from = resolvePaired(transition.from, transition.to);
    const to = resolvePaired(transition.to, transition.from);
    if (from === undefined || to === undefined) continue;
    // A wait or resume recorded from a synthetic name onto the same node is no edge between two nodes.
    if (from === to && transition.from.trim() !== transition.to.trim()) continue;
    const key = `${from}|${to}|${label.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      id: `transition:${from}:${to}:${label}`,
      from,
      to,
      label,
      count: finiteCount(transition.count),
      ...(transition.lastDetail === undefined ? {} : { detail: transition.lastDetail }),
      kind: edgeKind(from, to, label, stageIndex),
    });
  }
  return edges;
}

/** The whole state machine a lane draws: its placed cards, edges and logical box. */
export function buildStateMachine(lane: FactoryLane): FactoryStateMachineModel {
  const stages = lane.pipeline?.stages ?? [];
  const states = buildStates(lane);
  const rows = Math.max(1, Math.ceil(states.length / FACTORY_STATE_LAYOUT.columns));
  const { cardWidth, cardHeight, gap, pad, columns } = FACTORY_STATE_LAYOUT;
  return {
    states,
    edges: buildEdges(lane, stages, states),
    columns,
    rows,
    width: pad * 2 + columns * cardWidth + (columns - 1) * gap,
    height: pad * 2 + rows * cardHeight + (rows - 1) * gap,
  };
}

/** The active state: paused while paused, the terminal state once settled, else the current stage (or the first). */
export function activeStateId(model: FactoryStateMachineModel, lane: FactoryLane | undefined): string | undefined {
  if (!lane) return undefined;
  const ids = new Set(model.states.map((state) => state.id));
  const pick = (id: string | undefined): string | undefined => (id !== undefined && ids.has(id) ? id : undefined);
  if (lane.status === "paused" || Boolean(lane.pausedAt)) {
    const paused = pick("paused");
    if (paused !== undefined) return paused;
  }
  if (lane.status === "blocked") {
    const blocked = pick("blocked");
    if (blocked !== undefined) return blocked;
  }
  if (lane.status === "completed" || lane.status === "closed" || lane.status === "failed") {
    const terminal = pick("terminal");
    if (terminal !== undefined) return terminal;
  }
  return pick(lane.currentStageId) ?? model.states[0]?.id;
}

/** A card's logical rectangle in the model's units. */
export function stateCardRect(_model: FactoryStateMachineModel, state: Pick<FactoryStateCard, "col" | "row">): FactoryRect {
  const { cardWidth, cardHeight, gap, pad } = FACTORY_STATE_LAYOUT;
  const col = Number.isFinite(state.col) ? state.col : 0;
  const row = Number.isFinite(state.row) ? state.row : 0;
  return {
    x: pad + col * (cardWidth + gap),
    y: pad + row * (cardHeight + gap),
    width: cardWidth,
    height: cardHeight,
  };
}

function round(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10_000) / 10_000 : 0;
}

/** A card's box as percentages of the model's width and height, for absolute positioning. */
export function stateCardPercent(model: FactoryStateMachineModel, state: Pick<FactoryStateCard, "col" | "row">): FactoryPercentBox {
  const rect = stateCardRect(model, state);
  const width = model.width > 0 ? model.width : 1;
  const height = model.height > 0 ? model.height : 1;
  return {
    left: round((rect.x / width) * 100),
    top: round((rect.y / height) * 100),
    width: round((rect.width / width) * 100),
    height: round((rect.height / height) * 100),
  };
}

type Cubic = { start: FactoryPoint; c1: FactoryPoint; c2: FactoryPoint; end: FactoryPoint };

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** The cubic each edge draws: forward from right edge to left edge, loop-backs arcing over or under, self-retries
 * looping out of a card's own right side. Every control point is clamped inside the model, so a path never leaves
 * the viewBox or produces NaN, even on a single-card model. */
function edgeCubic(model: FactoryStateMachineModel, edge: FactoryStateEdge): Cubic | undefined {
  const fromState = model.states.find((state) => state.id === edge.from);
  const toState = model.states.find((state) => state.id === edge.to);
  if (!fromState || !toState) return undefined;
  const a = stateCardRect(model, fromState);
  const b = stateCardRect(model, toState);
  const x = (value: number) => clamp(value, 0, model.width);
  const y = (value: number) => clamp(value, 0, model.height);
  if (edge.from === edge.to) {
    const right = a.x + a.width;
    const startY = a.y + a.height * 0.32;
    const endY = a.y + a.height * 0.68;
    const out = x(right + 32);
    return {
      start: { x: x(right), y: y(startY) },
      c1: { x: out, y: y(startY - 8) },
      c2: { x: out, y: y(endY + 8) },
      end: { x: x(right), y: y(endY) },
    };
  }
  if (edge.kind === "loop-back") {
    const minTop = Math.min(a.y, b.y);
    const maxBottom = Math.max(a.y + a.height, b.y + b.height);
    let arcY: number;
    if (minTop >= 32) arcY = minTop - 32;
    else if (maxBottom + 32 <= model.height) arcY = maxBottom + 32;
    else arcY = 0;
    const over = arcY <= minTop;
    const startY = over ? a.y : a.y + a.height;
    const endY = over ? b.y : b.y + b.height;
    const startX = a.x + a.width / 2;
    const endX = b.x + b.width / 2;
    return {
      start: { x: x(startX), y: y(startY) },
      c1: { x: x(startX), y: y(arcY) },
      c2: { x: x(endX), y: y(arcY) },
      end: { x: x(endX), y: y(endY) },
    };
  }
  const start = { x: x(a.x + a.width), y: y(a.y + a.height / 2) };
  const end = { x: x(b.x), y: y(b.y + b.height / 2) };
  const reach = Math.max(24, Math.min(96, Math.abs(end.x - start.x) / 2));
  return {
    start,
    c1: { x: x(start.x + reach), y: start.y },
    c2: { x: x(end.x - reach), y: end.y },
    end,
  };
}

function fmt(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

/** The SVG path data an edge draws. */
export function edgePath(model: FactoryStateMachineModel, edge: FactoryStateEdge): string {
  const cubic = edgeCubic(model, edge);
  if (!cubic) return "";
  return `M ${fmt(cubic.start.x)} ${fmt(cubic.start.y)} C ${fmt(cubic.c1.x)} ${fmt(cubic.c1.y)}, ${fmt(cubic.c2.x)} ${fmt(cubic.c2.y)}, ${fmt(cubic.end.x)} ${fmt(cubic.end.y)}`;
}

/** The midpoint of a cubic Bézier: where the edge's count badge sits. */
function midpoint(cubic: Cubic): FactoryPoint {
  return {
    x: (cubic.start.x + 3 * cubic.c1.x + 3 * cubic.c2.x + cubic.end.x) / 8,
    y: (cubic.start.y + 3 * cubic.c1.y + 3 * cubic.c2.y + cubic.end.y) / 8,
  };
}

/** The logical position of an edge's count badge, at the midpoint of its path. */
export function edgeBadgePosition(model: FactoryStateMachineModel, edge: FactoryStateEdge): FactoryPoint {
  const cubic = edgeCubic(model, edge);
  if (!cubic) return { x: model.width / 2, y: model.height / 2 };
  const point = midpoint(cubic);
  return { x: fmt(point.x), y: fmt(point.y) };
}

/** The count badge's percentages of the model's width and height. */
export function edgeBadgePercent(model: FactoryStateMachineModel, edge: FactoryStateEdge): FactoryPercentPoint {
  const point = edgeBadgePosition(model, edge);
  const width = model.width > 0 ? model.width : 1;
  const height = model.height > 0 ? model.height : 1;
  return { left: round((point.x / width) * 100), top: round((point.y / height) * 100) };
}

/** Which option answers a decision as Approve and which as Reject: labelled matches first, else the first and second
 * options, and never the same option for both. */
export function decisionChoice(decision: FactoryDecision | undefined): { approveOptionId?: string; rejectOptionId?: string } {
  const options: readonly FactoryDecisionOption[] = decision?.options ?? [];
  if (options.length === 0) return {};
  const matches = (option: FactoryDecisionOption, pattern: RegExp): boolean =>
    pattern.test(option.id) || pattern.test(option.label);
  let approve = options.find((option) => matches(option, APPROVE_OPTION));
  let reject = options.find((option) => option.id !== approve?.id && matches(option, REJECT_OPTION));
  if (approve === undefined && options.length >= 1) approve = options.find((option) => option.id !== reject?.id);
  if (reject === undefined && options.length >= 2) reject = options.find((option) => option.id !== approve?.id);
  return {
    ...(approve === undefined ? {} : { approveOptionId: approve.id }),
    ...(reject === undefined ? {} : { rejectOptionId: reject.id }),
  };
}

/** The opened state's detail: its bounded attempts and artifacts, and the lane's open decision for it. */
export function selectedStateDetail(
  model: FactoryStateMachineModel,
  stateId: string,
  lane: FactoryLane,
  decisions: readonly FactoryDecision[],
  artifacts: readonly FactoryArtifact[],
): FactoryStateDetail | undefined {
  const state = model.states.find((card) => card.id === stateId);
  if (!state) return undefined;
  const attempts = (lane.stageRuns ?? [])
    .filter((run) => run.stageId === state.id)
    .toSorted((a, b) => {
      const byAttempt = b.attempt - a.attempt;
      if (byAttempt !== 0) return byAttempt;
      return (b.startedAt ?? "").localeCompare(a.startedAt ?? "");
    })
    .slice(0, FACTORY_STATE_DETAIL_LIMITS.attempts);
  const matching = (artifacts ?? [])
    .filter((artifact) => artifact.stageId === state.id)
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, FACTORY_STATE_DETAIL_LIMITS.artifacts);
  const open = decisions.filter((decision) => decision.laneId === lane.id && decision.status === "open");
  const decision =
    open.find((candidate) => candidate.id === lane.waitingDecisionId) ??
    open.find((candidate) => candidate.stageId === state.id);
  return {
    state,
    attempts,
    artifacts: matching,
    ...(decision === undefined ? {} : { decision }),
    ...decisionChoice(decision),
  };
}
