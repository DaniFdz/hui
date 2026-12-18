/**
 * The Software Factory's bounded Agent Crew telemetry: the live tree the sidebar reads, built as a pure projection of
 * the factory state and the live sessions a gateway holds.
 *
 * One Lane Leader row stands for each lane still in hand and one row stands for each stage attempt of that lane, with
 * summary fields only — a clipped label, the run's clipped summary, the attempt's own timing and, when a live session
 * joins the row, its model and context bar. A prompt, a manifest's full text, a report or a transcript never rides:
 * the payload is what the sidebar draws, so a long prompt or a long report can never make it grow. Nothing here reads
 * disk, the network or the clock; `now` and the two lookups (a stage route's model and a repository's memory badge)
 * arrive from the caller, so the same inputs always answer the same rows.
 *
 * The join is one session to at most one row, in the lane whose checkout holds that session's directory: a session
 * already joined is never handed to another row, a session from another directory joins nothing, and only an attempt
 * that is running takes one. A lane whose `leaderSessionId` names a live session marks its leader row with that
 * session and takes the leader's context bar from it: that session stands for the leader row only, never for a
 * subagent row and never for another lane's. A `brief` is carried only when the stored run holds one; the run's
 * manifest summary is the node's own report and is never used as the brief.
 */
import type { FactoryPipeline } from "./pipelines.ts";
import { FACTORY_TITLE_LIMIT } from "./state-machine.ts";
import type {
  FactoryLane,
  FactoryLaneStatus,
  FactoryStageRun,
  FactoryStageRunStatus,
  FactoryState,
} from "./state-machine.ts";

/** The statuses a lane still occupies work in: only these lanes appear in the crew. */
export const CREW_ACTIVE_LANE_STATUSES: readonly FactoryLaneStatus[] = ["queued", "running", "waiting_decision", "blocked"];
/** How long a composed label — a leader's, a subagent's, a title, a model or a route — may be. */
export const CREW_LABEL_LIMIT = 120;
/** How much brief or returned text one row may carry. */
export const CREW_TEXT_LIMIT = 400;
/** How many stage attempts one lane's leader row shows. */
export const CREW_MAX_SUBAGENTS_PER_LANE = 12;
/** How many lanes in hand the crew shows. */
export const CREW_MAX_LANES = 24;
/** How many live subagent sessions the crew joins on. */
export const CREW_MAX_LIVE_SESSIONS = 200;

/** A lane repository's distilled memory badge. */
export type CrewMemoryBadge = { repo: string; bytes: number; updatedAt?: string };

/** The context bar of a subagent's or leader's live session: tokens used of the model's window. */
export type CrewContextWindow = { used: number; window: number };

/** One live subagent session the gateway holds, already reduced to summary facts. */
export type CrewLiveSession = {
  id: string;
  parentId?: string;
  cwd: string;
  status: string;
  title?: string;
  model?: string;
  context?: CrewContextWindow;
};

/** One row per live subagent: a stage attempt of a lane. */
export type CrewSubagentRow = {
  /** The stage run's id. */
  id: string;
  laneId: string;
  /** The stage id. */
  stage: string;
  attempt: number;
  /** The stage's skill. */
  role: string;
  /** The pipeline stage's pinned route, when it has one. */
  route?: string;
  /** Resolved from the route, else the live session's model. */
  model?: string;
  status: FactoryStageRunStatus;
  /** How many attempts this stage of this lane has had. */
  visits: number;
  /** A settled attempt's `durationMs`; a running attempt's `now - startedAt`. */
  elapsedMs?: number;
  label?: string;
  brief?: string;
  /** The run's summary, clipped. */
  returned?: string;
  context?: CrewContextWindow;
  /** The live session joined to this row, when one matched. */
  sessionId?: string;
};

/** The Lane Leader's own row: the lane in hand, its stage and its totals. */
export type CrewLeaderRow = {
  /** The lane id. */
  id: string;
  laneId: string;
  title: string;
  status: FactoryLaneStatus;
  group: string;
  /** The current stage id. */
  stage?: string;
  label?: string;
  /** The sum of the lane's `stageVisits`. */
  visits: number;
  /** The sum of the lane's `stageTimeMs`. */
  timeMs: number;
  /** Since `currentStageStartedAt`, when it is set. */
  elapsedMs?: number;
  worker?: string;
  memory?: CrewMemoryBadge;
  context?: CrewContextWindow;
  sessionId?: string;
};

export type CrewLane = {
  id: string;
  title: string;
  status: FactoryLaneStatus;
  group: string;
  leader: CrewLeaderRow;
  subagents: CrewSubagentRow[];
  memory?: CrewMemoryBadge;
};

/** The whole bounded payload `GET /__hui/factory/crew` answers. */
export type CrewPayload = {
  lanes: CrewLane[];
  counts: { lanes: number; subagents: number; running: number };
};

/** One raw session record the crew may join on. */
type CrewSessionRecord = {
  id: string;
  parentId?: string;
  cwd: string;
  status: string;
  title?: string;
  model?: string;
  updatedAt?: string;
  archived?: boolean;
};

/** A raw record that is a subagent's: it names a parent and is not archived history. */
type CrewSubagentRecord = CrewSessionRecord & { parentId: string };

/** `value` cut to at most `max` UTF-16 units without splitting a surrogate pair. */
function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  // A high surrogate at the cut would be left without its pair, so the cut moves back one unit.
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** A string field read as a value that is there: anything else is the empty string. */
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** A stamp compared as text: a missing one sorts as the oldest, never throwing. */
const stampOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** A count read as a finite whole number, the fallback when the stored one is unusable. */
function countOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : fallback;
}

/** `nowMs` minus `at`, clamped at zero, and absent when `at` is missing or unparseable. */
function sinceMs(nowMs: number, at: unknown): number | undefined {
  if (typeof at !== "string") return undefined;
  const started = Date.parse(at);
  if (!Number.isFinite(started)) return undefined;
  return Math.max(0, nowMs - started);
}

/** The sum of one of the lane's counter maps, ignoring a value that is not a finite number. */
function sumCounts(values: Record<string, number> | undefined): number {
  let total = 0;
  for (const value of Object.values(values ?? {})) {
    if (typeof value === "number" && Number.isFinite(value)) total += value;
  }
  return total;
}

/** The context bar a usage lookup answered, or nothing when it answered nothing usable. */
function contextOf(usage: { used: number; window: number } | undefined): CrewContextWindow | undefined {
  if (usage === undefined) return undefined;
  if (typeof usage.used !== "number" || !Number.isFinite(usage.used)) return undefined;
  if (typeof usage.window !== "number" || !Number.isFinite(usage.window)) return undefined;
  return { used: Math.max(0, Math.trunc(usage.used)), window: Math.max(0, Math.trunc(usage.window)) };
}

/** A lane repository's memory badge, bounded and copied so the caller's object is never the payload's. */
function badgeOf(badge: CrewMemoryBadge | undefined): CrewMemoryBadge | undefined {
  if (badge === undefined || badge === null || typeof badge !== "object") return undefined;
  const repo = clip(textOf(badge.repo), CREW_LABEL_LIMIT);
  const bytes = countOr(badge.bytes, 0);
  const updatedAt = typeof badge.updatedAt === "string" ? clip(badge.updatedAt, CREW_LABEL_LIMIT) : undefined;
  return { repo, bytes, ...(updatedAt !== undefined ? { updatedAt } : {}) };
}

/** Whether a raw record is a subagent session: it names a parent and is not archived history. A top-level session
 * carries no `parentId`, so it never stands in for a subagent. */
function isSubagentRecord(record: CrewSessionRecord): record is CrewSubagentRecord {
  return typeof record.parentId === "string" && record.parentId !== "" && record.archived !== true;
}

/**
 * Reduce raw session records and a usage lookup to the bounded live-session facts the crew joins on: a subagent's
 * session (a parentId is set, and it is not an archived history record), or a lane leader's own session named in
 * `leaderIds` — newest `updatedAt` first and capped at `CREW_MAX_LIVE_SESSIONS`, with each session's context read
 * from the injected lookup.
 */
export function collectCrewSessions(options: {
  records: readonly CrewSessionRecord[];
  usage?: (sessionId: string) => { used: number; window: number } | undefined;
  /** The lane leaders' session ids: a leader's session joins its leader row, so it is kept here too. */
  leaderIds?: readonly string[];
}): CrewLiveSession[] {
  const sessions: CrewLiveSession[] = [];
  const leaders = new Set(options.leaderIds ?? []);
  const kept = (record: CrewSessionRecord): boolean =>
    isSubagentRecord(record) || (record.archived !== true && leaders.has(record.id));
  const newestFirst = options.records
    .filter(kept)
    .toSorted((left, right) => stampOf(right.updatedAt).localeCompare(stampOf(left.updatedAt)) || right.id.localeCompare(left.id))
    .slice(0, CREW_MAX_LIVE_SESSIONS);
  for (const record of newestFirst) {
    const context = contextOf(options.usage?.(record.id));
    const title = typeof record.title === "string" && record.title !== "" ? clip(record.title, CREW_LABEL_LIMIT) : undefined;
    const model = typeof record.model === "string" && record.model !== "" ? clip(record.model, CREW_LABEL_LIMIT) : undefined;
    sessions.push({
      id: record.id,
      ...(isSubagentRecord(record) ? { parentId: record.parentId } : {}),
      cwd: record.cwd,
      status: clip(textOf(record.status), CREW_LABEL_LIMIT),
      ...(title !== undefined ? { title } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(context !== undefined ? { context } : {}),
    });
  }
  return sessions;
}

/** The pipeline stage a run belongs to, when the lane's pipeline still names it. */
function stageOf(pipeline: FactoryPipeline, stageId: string): FactoryPipeline["stages"][number] | undefined {
  return pipeline.stages.find((stage) => stage.id === stageId);
}

/** How many attempts this stage of this lane has had: the lane's own counter, else the highest attempt it carries,
 * and zero when the lane holds no attempt at that stage at all. */
function stageVisitCount(lane: FactoryLane, stageId: string): number {
  const counted = lane.stageVisits?.[stageId];
  if (typeof counted === "number" && Number.isFinite(counted) && counted > 0) return Math.trunc(counted);
  let highest = 0;
  let seen = false;
  for (const run of lane.stageRuns) {
    if (run.stageId !== stageId) continue;
    seen = true;
    highest = Math.max(highest, countOr(run.attempt, 0));
  }
  return seen ? Math.max(1, highest) : 0;
}

/**
 * The order a lane's attempts are drawn in: the running one first, then the attempt waiting on a decision, then one
 * not started yet, then the settled ones — newest `startedAt` first within each group, the id breaking a tie. A lane
 * with a long history still shows what is happening now inside the per-lane cap.
 */
const ROW_RANK: Record<FactoryStageRunStatus, number> = {
  running: 0,
  waiting_decision: 1,
  pending: 2,
  passed: 3,
  failed: 3,
};

function compareRows(left: FactoryStageRun, right: FactoryStageRun): number {
  return (ROW_RANK[left.status] ?? 3) - (ROW_RANK[right.status] ?? 3)
    || stampOf(right.startedAt).localeCompare(stampOf(left.startedAt))
    || right.id.localeCompare(left.id);
}

/** The brief a stored run may carry. The state machine writes none today, so this reads one only when the document
 * holds it; the run's manifest summary is the node's own report and is never used as the brief. */
function briefOf(run: FactoryStageRun): string | undefined {
  const brief = (run as { brief?: unknown }).brief;
  return typeof brief === "string" && brief.trim() !== "" ? clip(brief, CREW_TEXT_LIMIT) : undefined;
}

/** An attempt's own clock: a settled attempt's duration, a running attempt's time since it started, nothing else. */
function runElapsedMs(run: FactoryStageRun, nowMs: number): number | undefined {
  if (run.status === "passed" || run.status === "failed") {
    return typeof run.durationMs === "number" && Number.isFinite(run.durationMs) ? Math.max(0, Math.trunc(run.durationMs)) : undefined;
  }
  if (run.status === "running") return sinceMs(nowMs, run.startedAt);
  return undefined;
}

/** The leader's one-line label, composed from what the lane holds: `<status> · <stage> (attempt N)`. */
function leaderLabel(lane: FactoryLane): string {
  const stage = lane.currentStageId;
  if (stage === undefined) return clip(lane.status, CREW_LABEL_LIMIT);
  return clip(`${lane.status} · ${stage} (attempt ${Math.max(1, stageVisitCount(lane, stage))})`, CREW_LABEL_LIMIT);
}

/** Whether a live session's directory is the lane's checkout: its `cwd`, its worktree, or a directory inside it. */
function belongsToLane(session: CrewLiveSession, lane: FactoryLane): boolean {
  const cwd = session.cwd;
  if (typeof cwd !== "string" || cwd === "") return false;
  if (cwd === lane.cwd) return true;
  const worktree = lane.worktree?.path;
  if (worktree === undefined || worktree === "") return false;
  if (cwd === worktree) return true;
  const root = worktree.endsWith("/") ? worktree : `${worktree}/`;
  return cwd.startsWith(root);
}

/** Whether a live session's title names the skill a row's stage runs. A session is titled by whatever opened it, so
 * the skill is looked for inside the title rather than compared to the whole of it. */
function titleNamesSkill(title: string, skill: string): boolean {
  if (title === "" || skill === "") return false;
  return title.toLowerCase().includes(skill.toLowerCase());
}

/** One stage attempt, reduced to the row the sidebar draws. */
function rowOf(
  lane: FactoryLane,
  run: FactoryStageRun,
  nowMs: number,
  routeModel?: (route: string) => string | undefined,
): CrewSubagentRow {
  const stage = stageOf(lane.pipeline, run.stageId);
  const route = typeof stage?.route === "string" && stage.route !== "" ? clip(stage.route, CREW_LABEL_LIMIT) : undefined;
  const resolved = route === undefined || routeModel === undefined ? undefined : routeModel(route);
  const model = typeof resolved === "string" && resolved !== "" ? clip(resolved, CREW_LABEL_LIMIT) : undefined;
  const attempt = Math.max(1, countOr(run.attempt, 1));
  const elapsedMs = runElapsedMs(run, nowMs);
  const brief = briefOf(run);
  const returned = typeof run.summary === "string" && run.summary !== "" ? clip(run.summary, CREW_TEXT_LIMIT) : undefined;
  return {
    id: run.id,
    laneId: lane.id,
    stage: run.stageId,
    attempt,
    role: run.skill,
    ...(route !== undefined ? { route } : {}),
    ...(model !== undefined ? { model } : {}),
    status: run.status,
    visits: stageVisitCount(lane, run.stageId),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    label: clip(`${run.skill} · attempt ${attempt}`, CREW_LABEL_LIMIT),
    ...(brief !== undefined ? { brief } : {}),
    ...(returned !== undefined ? { returned } : {}),
  };
}

/** One lane's crew: its bounded rows, the live sessions joined to them, and the leader row above them. */
function laneOf(
  lane: FactoryLane,
  options: {
    nowMs: number;
    live: readonly CrewLiveSession[];
    usedSessions: Set<string>;
    routeModel?: (route: string) => string | undefined;
    memory?: (repoDir: string) => CrewMemoryBadge | undefined;
  },
): CrewLane {
  const rows = [...lane.stageRuns].sort(compareRows).slice(0, CREW_MAX_SUBAGENTS_PER_LANE);
  const subagents = rows.map((run) => rowOf(lane, run, options.nowMs, options.routeModel));

  // A lane whose leader session is known names it on the leader row and takes that session's context bar from it when
  // the gateway holds it. That session stands for the leader row only, so it is marked used before the subagent join
  // and can never join a stage attempt, not even one in the same checkout.
  const leaderSessionId = typeof lane.leaderSessionId === "string" && lane.leaderSessionId.trim() !== ""
    ? clip(lane.leaderSessionId, CREW_LABEL_LIMIT)
    : undefined;
  const leaderLive = leaderSessionId === undefined
    ? undefined
    : options.live.find((session) => session.id === lane.leaderSessionId);
  if (leaderLive !== undefined) options.usedSessions.add(leaderLive.id);

  // A live session joins the running attempt of this lane whose stage's skill its title names, else the newest
  // running attempt with no session yet. A session already joined to a row is never handed to another one.
  for (const session of options.live) {
    if (options.usedSessions.has(session.id)) continue;
    if (!belongsToLane(session, lane)) continue;
    const open = subagents.filter((row) => row.status === "running" && row.sessionId === undefined);
    if (open.length === 0) break;
    const title = session.title ?? "";
    const matched = title === "" ? undefined : open.find((row) => titleNamesSkill(title, row.role));
    const row = matched ?? open[0];
    if (row === undefined) break;
    options.usedSessions.add(session.id);
    row.sessionId = session.id;
    if (row.model === undefined && session.model !== undefined) row.model = clip(session.model, CREW_LABEL_LIMIT);
    if (session.context !== undefined) row.context = contextOf(session.context);
  }

  const memory = options.memory === undefined ? undefined : badgeOf(options.memory(lane.repoDir));
  const title = clip(textOf(lane.title), FACTORY_TITLE_LIMIT);
  const group = clip(textOf(lane.group), CREW_LABEL_LIMIT);
  const elapsedMs = sinceMs(options.nowMs, lane.currentStageStartedAt);
  // The leader's own session: the id the lane recorded, and the context bar of that live session when there is one.
  const leaderContext = leaderLive === undefined ? undefined : contextOf(leaderLive.context);
  const leader: CrewLeaderRow = {
    id: lane.id,
    laneId: lane.id,
    title,
    status: lane.status,
    group,
    ...(lane.currentStageId !== undefined ? { stage: clip(lane.currentStageId, CREW_LABEL_LIMIT) } : {}),
    label: leaderLabel(lane),
    visits: sumCounts(lane.stageVisits),
    timeMs: sumCounts(lane.stageTimeMs),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(lane.worker !== undefined ? { worker: clip(textOf(lane.worker), CREW_LABEL_LIMIT) } : {}),
    ...(memory !== undefined ? { memory } : {}),
    ...(leaderSessionId !== undefined ? { sessionId: leaderSessionId } : {}),
    ...(leaderContext !== undefined ? { context: leaderContext } : {}),
  };
  return {
    id: lane.id,
    title,
    status: lane.status,
    group,
    leader,
    subagents,
    ...(memory !== undefined ? { memory } : {}),
  };
}

/** The crew, from the factory state and the live session facts. Pure: the same inputs always answer the same rows. */
export function buildCrew(options: {
  state: FactoryState;
  now: Date;
  live?: readonly CrewLiveSession[];
  /** Resolves a stage route name to its model id ("provider/id") from Settings; absent when unknown. */
  routeModel?: (route: string) => string | undefined;
  /** A lane repo's memory badge, by the lane's repoDir; absent when the repo has no memory file. */
  memory?: (repoDir: string) => CrewMemoryBadge | undefined;
}): CrewPayload {
  const nowMs = options.now.getTime();
  const live = options.live ?? [];
  const usedSessions = new Set<string>();
  const lanes = options.state.lanes
    .filter((lane) => CREW_ACTIVE_LANE_STATUSES.includes(lane.status))
    .toSorted((left, right) =>
      stampOf(right.updatedAt).localeCompare(stampOf(left.updatedAt)) || right.id.localeCompare(left.id))
    .slice(0, CREW_MAX_LANES)
    .map((lane) =>
      laneOf(lane, {
        nowMs,
        live,
        usedSessions,
        ...(options.routeModel !== undefined ? { routeModel: options.routeModel } : {}),
        ...(options.memory !== undefined ? { memory: options.memory } : {}),
      }));
  let subagents = 0;
  let running = 0;
  for (const lane of lanes) {
    subagents += lane.subagents.length;
    for (const row of lane.subagents) if (row.status === "running") running += 1;
  }
  return { lanes, counts: { lanes: lanes.length, subagents, running } };
}
