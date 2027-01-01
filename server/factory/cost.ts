/**
 * The Software Factory's lane cost: the shared walk of every session in a lane's tree, the pure
 * rollup of its spend — its leader and every descendant, released, archived and Arena candidates
 * included — and its monotonic merge back into the stored lane.
 *
 * The tree walk builds one parent→children index for all records, walks each lane from its
 * `leaderSessionId` with a depth cap and cycle guard, counts the root as the leader's spend and
 * every descendant as workers/subagents, and attributes every non-leader session's spend to the
 * stage attempt running when it was created. The stored ledger is never mutated: merging clones
 * the lane and keeps the larger of a stored figure and the attributed one, so a closed lane or
 * a restarted gateway never loses a cost it already recorded.
 */
import type { SessionSpend } from "../usage.ts";
import type { FactoryLane } from "./state-machine.ts";

export type { SessionSpend };

/** One session record the lane tree walk needs: its identity, its parent and when it was created. */
export type CostSessionRecord = {
  id: string;
  parentId?: string;
  createdAt?: string;
};

/** One lane's identity and leader root, the only lane fields the tree walk reads. */
export type CostLaneRoot = {
  id: string;
  leaderSessionId?: string;
};

/** The stage-run fields the rollup attributes spend to and the merge updates; a `FactoryStageRun` satisfies it. */
export type CostStageRun = {
  id: string;
  startedAt?: string;
  costUsd?: number;
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

/** The lane fields the cost rollup and merge read and update; a full `FactoryLane` satisfies it. */
export type CostLane = CostLaneRoot & {
  stageRuns: CostStageRun[];
  costUsd?: number;
  leaderCostUsd?: number;
  subagentCostUsd?: number;
  totalTokens?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalCacheReadTokens?: number;
  totalCacheWriteTokens?: number;
};

/** One stage attempt's attributed spend: the processed-token total with the provider split beside it. */
export type StageCost = {
  costUsd?: number;
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

/** One lane's attributed cost as the rollup computes it. */
export type LaneCostRollup = {
  costUsd: number;
  leaderCostUsd: number;
  subagentCostUsd: number;
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  stageCosts: Map<string, StageCost>;
};

/** How far the tree walk descends below a lane's leader session. */
const LANE_COST_DEPTH = 16;

const positive = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** The stage run a non-leader session created at `createdAt` belongs to: the latest run started at or before it;
 * the earliest run started when the creation time is readable but earlier than every run; and the lane's latest
 * run when the creation time is missing, unreadable or no run carries a readable start. */
function stageRunFor(lane: CostLane, createdAt: string | undefined): CostStageRun | undefined {
  if (lane.stageRuns.length === 0) return undefined;
  const created = typeof createdAt === "string" ? Date.parse(createdAt) : NaN;
  const latest = lane.stageRuns[lane.stageRuns.length - 1];
  if (!Number.isFinite(created)) return latest;
  let chosen: CostStageRun | undefined;
  let best = -Infinity;
  let earliest: CostStageRun | undefined;
  let first = Infinity;
  for (const run of lane.stageRuns) {
    if (typeof run.startedAt !== "string") continue;
    const started = Date.parse(run.startedAt);
    if (!Number.isFinite(started)) continue;
    if (started <= created && started >= best) {
      best = started;
      chosen = run;
    }
    if (started < first) {
      first = started;
      earliest = run;
    }
  }
  return chosen ?? earliest ?? latest;
}

/** One parent→children index plus the records by id, built once per batch of records. */
function indexRecords(records: readonly CostSessionRecord[]): {
  byId: Map<string, CostSessionRecord>;
  children: Map<string, string[]>;
} {
  const byId = new Map<string, CostSessionRecord>();
  const children = new Map<string, string[]>();
  for (const record of records) {
    byId.set(record.id, record);
    if (!record.parentId || record.parentId === record.id) continue;
    const siblings = children.get(record.parentId);
    if (siblings) siblings.push(record.id);
    else children.set(record.parentId, [record.id]);
  }
  return { byId, children };
}

/** One lane's root and every descendant over a prebuilt parent→children index, depth-capped and cycle-safe. */
function collectTree(root: string, children: ReadonlyMap<string, readonly string[]>): Set<string> {
  const ids = new Set<string>();
  const walk = (id: string, depth: number): void => {
    if (ids.has(id) || depth > LANE_COST_DEPTH) return;
    ids.add(id);
    for (const child of children.get(id) ?? []) walk(child, depth + 1);
  };
  walk(root, 0);
  return ids;
}

/** Each lane's session tree from one parent→children index; a lane with no leader gets no entry. */
function laneTrees(
  lanes: readonly CostLaneRoot[],
  children: ReadonlyMap<string, readonly string[]>,
): Map<string, Set<string>> {
  const trees = new Map<string, Set<string>>();
  for (const lane of lanes) {
    const root = lane.leaderSessionId;
    if (root === undefined || root === "") continue;
    trees.set(lane.id, collectTree(root, children));
  }
  return trees;
}

/**
 * Each lane's session tree (its leader and every descendant) from one shared parent→children index,
 * depth-capped and cycle-safe. A lane with no leader gets no entry.
 */
export function buildLaneSessionTrees(
  lanes: readonly CostLaneRoot[],
  records: readonly CostSessionRecord[],
): Map<string, Set<string>> {
  return laneTrees(lanes, indexRecords(records).children);
}

/** Every session id in any lane's tree, computed once for all lanes over one parent→children index. */
export function laneTreeSessionIds(
  lanes: readonly CostLaneRoot[],
  records: readonly CostSessionRecord[],
): Set<string> {
  const ids = new Set<string>();
  for (const tree of buildLaneSessionTrees(lanes, records).values()) for (const id of tree) ids.add(id);
  return ids;
}

/**
 * Roll up each lane's accumulated spend from its session tree and the spend map keyed by
 * session id. Only a lane that saw positive cost or tokens is reported, keeping the existing
 * no-cost behavior for a lane with no recorded spend.
 */
export function rollUpLaneCosts(
  lanes: readonly CostLane[],
  records: readonly CostSessionRecord[],
  sessionCosts: ReadonlyMap<string, SessionSpend>,
): Map<string, LaneCostRollup> {
  const { byId, children } = indexRecords(records);
  const trees = laneTrees(lanes, children);

  const out = new Map<string, LaneCostRollup>();
  for (const lane of lanes) {
    const root = lane.leaderSessionId;
    const tree = trees.get(lane.id);
    if (root === undefined || root === "" || tree === undefined) continue;
    let leaderCostUsd = 0;
    let subagentCostUsd = 0;
    let totalTokens = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let sawAny = false;
    const stageCosts = new Map<string, StageCost>();
    for (const id of tree) {
      const sample = sessionCosts.get(id);
      const cost = positive(sample?.costUsd);
      const tokens = positive(sample?.tokens);
      const input = positive(sample?.inputTokens);
      const output = positive(sample?.outputTokens);
      const cacheRead = positive(sample?.cacheReadTokens);
      const cacheWrite = positive(sample?.cacheWriteTokens);
      if (cost > 0 || tokens > 0) sawAny = true;
      if (id === root) {
        leaderCostUsd += cost;
      } else {
        subagentCostUsd += cost;
        if (cost > 0 || tokens > 0) {
          const run = stageRunFor(lane, byId.get(id)?.createdAt);
          if (run) {
            const held = stageCosts.get(run.id) ?? {};
            if (cost > 0) held.costUsd = (held.costUsd ?? 0) + cost;
            if (tokens > 0) held.tokens = (held.tokens ?? 0) + tokens;
            if (input > 0) held.inputTokens = (held.inputTokens ?? 0) + input;
            if (output > 0) held.outputTokens = (held.outputTokens ?? 0) + output;
            if (cacheRead > 0) held.cacheReadTokens = (held.cacheReadTokens ?? 0) + cacheRead;
            if (cacheWrite > 0) held.cacheWriteTokens = (held.cacheWriteTokens ?? 0) + cacheWrite;
            stageCosts.set(run.id, held);
          }
        }
      }
      totalTokens += tokens;
      totalInputTokens += input;
      totalOutputTokens += output;
      totalCacheReadTokens += cacheRead;
      totalCacheWriteTokens += cacheWrite;
    }
    if (sawAny) {
      out.set(lane.id, {
        costUsd: leaderCostUsd + subagentCostUsd,
        leaderCostUsd,
        subagentCostUsd,
        totalTokens,
        totalInputTokens,
        totalOutputTokens,
        totalCacheReadTokens,
        totalCacheWriteTokens,
        stageCosts,
      });
    }
  }
  return out;
}

/**
 * Clone a lane with its rolled-up cost merged in monotonically: stored figures and the attributed
 * ones keep the larger value, a stored ledger whose stage runs hold cost but no subagent total
 * keeps that stage sum as its baseline, the total never falls below leader plus subagent, and
 * each stage run keeps its own stored cost or tokens when those are already higher, so a closed
 * lane or a persisted fixture never loses what it recorded.
 */
export function mergeLaneCost(lane: FactoryLane, rollup: LaneCostRollup | undefined): FactoryLane;
export function mergeLaneCost(lane: CostLane, rollup: LaneCostRollup | undefined): CostLane;
export function mergeLaneCost(lane: CostLane, rollup: LaneCostRollup | undefined): CostLane {
  if (!rollup) return lane;
  const storedStageCost = lane.stageRuns.reduce((sum, run) => sum + positive(run.costUsd), 0);
  const leaderCostUsd = Math.max(lane.leaderCostUsd ?? 0, rollup.leaderCostUsd);
  const subagentCostUsd = Math.max(lane.subagentCostUsd ?? 0, storedStageCost, rollup.subagentCostUsd);
  const costUsd = Math.max(lane.costUsd ?? 0, rollup.costUsd, leaderCostUsd + subagentCostUsd);
  const totalTokens = Math.max(lane.totalTokens ?? 0, rollup.totalTokens);
  const totalInputTokens = Math.max(lane.totalInputTokens ?? 0, rollup.totalInputTokens);
  const totalOutputTokens = Math.max(lane.totalOutputTokens ?? 0, rollup.totalOutputTokens);
  const totalCacheReadTokens = Math.max(lane.totalCacheReadTokens ?? 0, rollup.totalCacheReadTokens);
  const totalCacheWriteTokens = Math.max(lane.totalCacheWriteTokens ?? 0, rollup.totalCacheWriteTokens);
  const stageRuns = lane.stageRuns.map((run): CostStageRun => {
    const attributed = rollup.stageCosts.get(run.id);
    if (!attributed) return { ...run };
    const next = { ...run };
    const cost = positive(attributed.costUsd);
    const tokens = positive(attributed.tokens);
    if (cost > (run.costUsd ?? 0)) next.costUsd = cost;
    if (tokens > (run.tokens ?? 0)) next.tokens = tokens;
    for (const key of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const) {
      const value = positive(attributed[key]);
      if (value > (run[key] ?? 0)) next[key] = value;
    }
    return next;
  });
  const merged: CostLane = { ...lane, stageRuns };
  if (costUsd > 0 || lane.costUsd !== undefined) merged.costUsd = costUsd;
  if (leaderCostUsd > 0 || lane.leaderCostUsd !== undefined) merged.leaderCostUsd = leaderCostUsd;
  if (subagentCostUsd > 0 || lane.subagentCostUsd !== undefined) merged.subagentCostUsd = subagentCostUsd;
  if (totalTokens > 0 || lane.totalTokens !== undefined) merged.totalTokens = totalTokens;
  if (totalInputTokens > 0 || lane.totalInputTokens !== undefined) merged.totalInputTokens = totalInputTokens;
  if (totalOutputTokens > 0 || lane.totalOutputTokens !== undefined) merged.totalOutputTokens = totalOutputTokens;
  if (totalCacheReadTokens > 0 || lane.totalCacheReadTokens !== undefined) merged.totalCacheReadTokens = totalCacheReadTokens;
  if (totalCacheWriteTokens > 0 || lane.totalCacheWriteTokens !== undefined) merged.totalCacheWriteTokens = totalCacheWriteTokens;
  return merged;
}
