/**
 * The Software Factory's outcome aggregate: one read-only score of what the ledger says the factory did, read by
 * `GET /__hui/factory/outcomes` and drawn by the Control Room's Outcomes section.
 *
 * Nothing here writes, calls a model or reads a session: `aggregateOutcomes` is a pure function of the ledger state
 * as it is retained, so every figure is over the records the ledger still holds (settled decisions capped at 200,
 * artifacts at 500, each lane's stage runs, loop events and verdicts capped, and only 50 closed lanes kept beside the
 * open ones) and never over the history the caps dropped. Per pipeline and per stage it counts the attempts that
 * ran, how many settled passed or failed, the loop-backs a stage took, and the time and spend attributed to them;
 * across lanes it counts the loop-backs per lane, the escalation rate (the share of lanes that raised at least one
 * escalation card), the verify red rate, the Arena outcomes, the shepherd rounds, time and spend.
 *
 * Where each figure comes from, and nothing else is added to it:
 * - loop-backs: the lane's own `loopCounts`, one key `<stageId>-><loopTo ?? stageId>` per stage, which is every loop
 *   the lane took. `loopEvents` is a capped history of the same loops and is never added beside it.
 * - attempts: `stageRuns`, each run belonging to the stage it names; `stageTimeMs` carries the settled time;
 *   `stageVisits` is the lane's own visit count and rides no figure here because the runs already count attempts.
 * - escalations: the retained `decisions` of kind `escalation`, by the lane that raised them; the rate is the share
 *   of lanes that raised at least one, so a lane's second card never lifts it past 100%.
 * - Arena: the note artifacts the Arena writes, labelled `Tier 2 Arena comparison: winner <id>` or `… : split`. The
 *   ledger carries no typed Arena outcome field, so these labels are the only record of one.
 * - spend: the lane's `costUsd`, falling back to the sum of its runs' `costUsd` when the lane has stored none.
 * - shepherd rounds: the attempts recorded at the `shepherd` stage; verify red: the attempts at the `verify` stage
 *   that ended failed over those that settled (`passed` or `failed`), so an attempt still waiting is neither red nor
 *   green.
 *
 * Every rate is a share of what the ledger holds and is rounded to four decimals; a rate whose denominator is empty
 * is omitted rather than answered as zero, so a lane that never ran `verify` has no verify red rate instead of a 0%
 * one. USD totals are rounded to micro-dollars, so summed stored figures carry no float noise into the payload.
 */
import type { FactoryLane, FactoryState } from "./state-machine.ts";

/** The label prefix and the label the Arena's comparison note artifacts carry, read as its outcomes. */
const ARENA_WINNER_PREFIX = "Tier 2 Arena comparison: winner ";
const ARENA_SPLIT_LABEL = "Tier 2 Arena comparison: split";
/** The two stage ids the named rates read. */
const VERIFY_STAGE = "verify";
const SHEPHERD_STAGE = "shepherd";

/** One stage's outcome across the lanes of one pipeline: what ran, how it settled, the loops it took and what it cost. */
export type FactoryOutcomeStage = {
  stageId: string;
  /** Every attempt recorded at this stage, retries and loop-backs included. */
  attempts: number;
  /** Attempts that settled `passed`, and those that settled `failed`. */
  passed: number;
  failed: number;
  /** `failed` over `passed + failed`, omitted while the stage has no settled attempt. */
  failedRate?: number;
  /** Loop-backs recorded out of this stage, summed across the lanes. */
  loopBacks: number;
  /** The settled time of this stage's attempts, added up, in milliseconds. */
  timeMs: number;
  /** The spend attributed to this stage's attempts, in USD. */
  costUsd: number;
};

/** One pipeline's outcome across the lanes the ledger retains that ran it. */
export type FactoryOutcomePipelineRow = {
  pipeline: string;
  /** How many of the aggregate's lanes ran this pipeline. */
  lanes: number;
  loopBacks: number;
  /** `loopBacks` over `lanes`, omitted when there are no lanes. */
  loopBacksPerLane?: number;
  /** Decision Inbox cards of kind `escalation` these lanes raised, and the lanes that raised at least one. */
  escalations: number;
  escalatedLanes: number;
  /** `escalatedLanes` over `lanes` (the share of lanes that escalated), omitted when there are no lanes. */
  escalationRate?: number;
  /** Attempts at the `verify` stage that settled (`passed` or `failed`), and those that settled `failed`. */
  verifyAttempts: number;
  verifyFailed: number;
  /** `verifyFailed` over `verifyAttempts`, omitted while no verify attempt settled. */
  verifyRedRate?: number;
  /** Attempts recorded at the `shepherd` stage. */
  shepherdRounds: number;
  /** Note artifacts labelled `Tier 2 Arena comparison: winner <id>`, and those labelled `… : split`. */
  arenaWinners: number;
  arenaSplits: number;
  /** The settled time of every attempt, added up, in milliseconds. */
  timeMs: number;
  costUsd: number;
  /** Every stage the pipeline defines the lanes ran, in the pipeline's own order, then any stage the ledger names
   * that the stored pipeline no longer does. */
  stages: FactoryOutcomeStage[];
};

/** What `GET /__hui/factory/outcomes` answers: the same figures over every lane in scope, then one row per pipeline. */
export type FactoryOutcomesResponse = {
  lanes: number;
  loopBacks: number;
  loopBacksPerLane?: number;
  escalations: number;
  escalatedLanes: number;
  escalationRate?: number;
  verifyAttempts: number;
  verifyFailed: number;
  verifyRedRate?: number;
  shepherdRounds: number;
  arenaWinners: number;
  arenaSplits: number;
  timeMs: number;
  costUsd: number;
  pipelines: FactoryOutcomePipelineRow[];
};

/** Rates are rounded to four decimals: a payload is a statement about the ledger, never float noise. */
const rateOf = (numerator: number, denominator: number): number | undefined =>
  denominator > 0 ? Math.round((numerator / denominator) * 10_000) / 10_000 : undefined;

/** USD totals rounded to micro-dollars, so summing stored figures carries no float noise into the payload. */
const usdOf = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

type StageTotals = {
  stageId: string;
  attempts: number;
  passed: number;
  failed: number;
  loopBacks: number;
  timeMs: number;
  costUsd: number;
};

type PipelineTotals = {
  pipeline: string;
  lanes: number;
  loopBacks: number;
  escalations: number;
  escalatedLanes: number;
  arenaWinners: number;
  arenaSplits: number;
  timeMs: number;
  costUsd: number;
  /** Every stage this pipeline touches, in the order the stored pipelines name them. */
  order: string[];
  stages: Map<string, StageTotals>;
};

/** One pipeline's accumulator, with the stage row made on first mention so the pipeline's own order survives. */
function pipelineTotals(pipeline: string): PipelineTotals {
  return { pipeline, lanes: 0, loopBacks: 0, escalations: 0, escalatedLanes: 0, arenaWinners: 0, arenaSplits: 0, timeMs: 0, costUsd: 0, order: [], stages: new Map() };
}

/** One stage's accumulator within a pipeline; a stage the ledger names joins the order the first time it is seen. */
function stageTotals(totals: PipelineTotals, stageId: string): StageTotals {
  const existing = totals.stages.get(stageId);
  if (existing) return existing;
  const created: StageTotals = { stageId, attempts: 0, passed: 0, failed: 0, loopBacks: 0, timeMs: 0, costUsd: 0 };
  totals.stages.set(stageId, created);
  totals.order.push(stageId);
  return created;
}

/** The stage a `loopCounts` key (`<stageId>-><loopTo ?? stageId>`) leaves. */
const loopFrom = (key: string): string => {
  const at = key.indexOf("->");
  return at === -1 ? key : key.slice(0, at);
};

/** A lane's spend: what the ledger stored for it, else the sum of what its runs recorded. */
function laneSpend(lane: FactoryLane): number {
  if (lane.costUsd !== undefined && Number.isFinite(lane.costUsd)) return lane.costUsd;
  return lane.stageRuns.reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
}

/** The stage rows in the order the pipelines named them, each with the rate its own settled attempts give it. */
function stageRows(totals: PipelineTotals): FactoryOutcomeStage[] {
  return totals.order.map((stageId) => {
    const stage = totals.stages.get(stageId)!;
    const failedRate = rateOf(stage.failed, stage.passed + stage.failed);
    return {
      stageId: stage.stageId,
      attempts: stage.attempts,
      passed: stage.passed,
      failed: stage.failed,
      ...(failedRate !== undefined ? { failedRate } : {}),
      loopBacks: stage.loopBacks,
      timeMs: stage.timeMs,
      costUsd: usdOf(stage.costUsd),
    };
  });
}

/** A pipeline's row: the per-lane figures, the named rates and the stage rows under it. */
function pipelineRow(totals: PipelineTotals): FactoryOutcomePipelineRow {
  const verify = totals.stages.get(VERIFY_STAGE);
  const verifyAttempts = verify === undefined ? 0 : verify.passed + verify.failed;
  const verifyFailed = verify?.failed ?? 0;
  const verifyRedRate = rateOf(verifyFailed, verifyAttempts);
  const loopBacksPerLane = rateOf(totals.loopBacks, totals.lanes);
  const escalationRate = rateOf(totals.escalatedLanes, totals.lanes);
  return {
    pipeline: totals.pipeline,
    lanes: totals.lanes,
    loopBacks: totals.loopBacks,
    ...(loopBacksPerLane !== undefined ? { loopBacksPerLane } : {}),
    escalations: totals.escalations,
    escalatedLanes: totals.escalatedLanes,
    ...(escalationRate !== undefined ? { escalationRate } : {}),
    verifyAttempts,
    verifyFailed,
    ...(verifyRedRate !== undefined ? { verifyRedRate } : {}),
    shepherdRounds: totals.stages.get(SHEPHERD_STAGE)?.attempts ?? 0,
    arenaWinners: totals.arenaWinners,
    arenaSplits: totals.arenaSplits,
    timeMs: totals.timeMs,
    costUsd: usdOf(totals.costUsd),
    stages: stageRows(totals),
  };
}

/**
 * The Factory's outcomes over the lanes the ledger retains, narrowed to one session group when `group` is given.
 * Pure: the ledger state in, the payload out; an empty scope answers zeros and no rates rather than an error.
 */
export function aggregateOutcomes(state: FactoryState, options: { group?: string } = {}): FactoryOutcomesResponse {
  const lanes = state.lanes.filter((lane) => options.group === undefined || lane.group === options.group);
  const inScope = new Set(lanes.map((lane) => lane.id));

  const escalationsByLane = new Map<string, number>();
  for (const decision of state.decisions) {
    if (decision.kind !== "escalation" || !inScope.has(decision.laneId)) continue;
    escalationsByLane.set(decision.laneId, (escalationsByLane.get(decision.laneId) ?? 0) + 1);
  }
  const arenaByLane = new Map<string, { winners: number; splits: number }>();
  for (const artifact of state.artifacts) {
    if (artifact.kind !== "note" || !inScope.has(artifact.laneId)) continue;
    const label = artifact.label.trim();
    const arena = arenaByLane.get(artifact.laneId) ?? { winners: 0, splits: 0 };
    if (label === ARENA_SPLIT_LABEL) arena.splits += 1;
    else if (label.startsWith(ARENA_WINNER_PREFIX) && label.slice(ARENA_WINNER_PREFIX.length).trim() !== "") arena.winners += 1;
    else continue;
    arenaByLane.set(artifact.laneId, arena);
  }

  const byPipeline = new Map<string, PipelineTotals>();
  for (const lane of lanes) {
    const name = lane.pipeline.name;
    let totals = byPipeline.get(name);
    if (!totals) {
      totals = pipelineTotals(name);
      byPipeline.set(name, totals);
    }
    totals.lanes += 1;
    const cards = escalationsByLane.get(lane.id) ?? 0;
    totals.escalations += cards;
    if (cards > 0) totals.escalatedLanes += 1;
    const arena = arenaByLane.get(lane.id);
    if (arena) {
      totals.arenaWinners += arena.winners;
      totals.arenaSplits += arena.splits;
    }
    totals.costUsd += laneSpend(lane);
    // The pipeline's own stages first, in its own order, so a stage that never ran is still drawn.
    for (const stage of lane.pipeline.stages) stageTotals(totals, stage.id);
    for (const [key, count] of Object.entries(lane.loopCounts)) {
      if (!Number.isFinite(count) || count <= 0) continue;
      totals.loopBacks += count;
      stageTotals(totals, loopFrom(key)).loopBacks += count;
    }
    for (const run of lane.stageRuns) {
      const stage = stageTotals(totals, run.stageId);
      stage.attempts += 1;
      if (run.status === "passed") stage.passed += 1;
      else if (run.status === "failed") stage.failed += 1;
      if (run.costUsd !== undefined) stage.costUsd += run.costUsd;
    }
    for (const [stageId, ms] of Object.entries(lane.stageTimeMs)) {
      if (!Number.isFinite(ms) || ms <= 0) continue;
      totals.timeMs += ms;
      stageTotals(totals, stageId).timeMs += ms;
    }
  }

  const ordered = [...byPipeline.values()].toSorted((left, right) =>
    right.lanes - left.lanes || left.pipeline.localeCompare(right.pipeline));
  const pipelines = ordered.map(pipelineRow);
  const verifyAttempts = pipelines.reduce((sum, row) => sum + row.verifyAttempts, 0);
  const verifyFailed = pipelines.reduce((sum, row) => sum + row.verifyFailed, 0);
  const loopBacks = pipelines.reduce((sum, row) => sum + row.loopBacks, 0);
  const escalations = pipelines.reduce((sum, row) => sum + row.escalations, 0);
  const escalatedLanes = pipelines.reduce((sum, row) => sum + row.escalatedLanes, 0);
  const loopBacksPerLane = rateOf(loopBacks, lanes.length);
  const escalationRate = rateOf(escalatedLanes, lanes.length);
  const verifyRedRate = rateOf(verifyFailed, verifyAttempts);
  return {
    lanes: lanes.length,
    loopBacks,
    ...(loopBacksPerLane !== undefined ? { loopBacksPerLane } : {}),
    escalations,
    escalatedLanes,
    ...(escalationRate !== undefined ? { escalationRate } : {}),
    verifyAttempts,
    verifyFailed,
    ...(verifyRedRate !== undefined ? { verifyRedRate } : {}),
    shepherdRounds: pipelines.reduce((sum, row) => sum + row.shepherdRounds, 0),
    arenaWinners: pipelines.reduce((sum, row) => sum + row.arenaWinners, 0),
    arenaSplits: pipelines.reduce((sum, row) => sum + row.arenaSplits, 0),
    timeMs: pipelines.reduce((sum, row) => sum + row.timeMs, 0),
    costUsd: usdOf(pipelines.reduce((sum, row) => sum + row.costUsd, 0)),
    pipelines,
  };
}
