/**
 * The Software Factory's `/__hui/factory/…` routes: the lane state snapshot (including pending drafts), the lane list
 * and one lane in full, creating, closing, pausing, resuming, steering and taking over a lane, the Decision Inbox queue
 * and answering a card, the pipelines the factory can resolve, the worker pools file with the selector that picks a
 * worker for a lane, drafting a spec from one session's transcript, reading and dismissing a pending draft, and the
 * follow-ups every lane raised with promoting, dismissing and assigning one, and the outcome aggregate over the ledger
 * the Control Room's Outcomes section reads.
 *
 * Every lane payload (its summary, its full body and every control answer carrying a lane) also carries three live
 * facts computed from the lane, the session records read once per request and the live session lookups: `working`,
 * true while its leader session or a non-archived descendant is starting, running or waiting; `waitingOn`, what the
 * lane waits on while `working` is false and a watcher runs on one of those sessions (`pull request #<number>` for an
 * https GitHub pull request target, else the watcher's own purpose, then its clipped target, then `a watcher`, each
 * bounded to 120 characters), which is how a lane
 * whose shepherd ended its turn on a watcher is told apart from one with nothing behind it; and `lastActivityAt`,
 * the newest stamp among those sessions and the lane's own ledger, omitted only when no stamp exists. The watcher
 * source is the one the settle guard reads (`watchersOf`). A full lane payload also projects the live context report
 * of the lane's running attempt onto that attempt's run — what the session joined to it measures now, through the one
 * join the Agent Crew reads (`context.ts`) — and projects nothing when that session reported none: it is never
 * written to the ledger, which keeps only what an attempt recorded when it reported done.
 *
 * Every `/__hui/factory/…` request is gated first: while `Settings.labs.factory` is not exactly `true` the route
 * answers 409 `factory-disabled` naming the setting, before method or path is read. With the key on, these routes
 * parse and validate a request, gather the live facts a read needs (Settings, the worker stats, the lane store),
 * delegate every lane mutation to the engine (`POST /__hui/factory/lanes`, `…/close`, `…/pause`, `…/resume`,
 * `…/steer`, `…/takeover`, `…/decisions/:id/answer`) and the draft-spec compiler, and map the factory's typed errors
 * to HTTP: 404 for something unknown, 409 for a conflict or a worktree with work to lose, 400 for a body the factory
 * refuses, and 503 when no worker can take a lane. Every error carries a stable `code`. A lane request that names a
 * pending draft (`draftId`) is filled from it and claims it only after the lane exists, because a claim that cannot
 * be recorded must not fail a lane that is already running.
 *
 * Three more routes read the factory's concierge and its memory: `POST /__hui/factory/chief` ensures General Chief's
 * one conversation exists and answers its bounded digest, and never prompts that conversation; `GET
 * /__hui/factory/crew` answers the Agent Crew's bounded summary rows; and `GET /__hui/factory/memory/:repo` answers one
 * repository's distilled memory file, or a 404 when it has none. They answer 409 `factory-disabled` while
 * `labs.factory` is off, like every factory route: the Labs gate above runs before their path is looked at.
 */
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import { SessionBusyError } from "../sessions/live-sessions.ts";
import {
  FactoryAnswerDecisionResponse,
  FactoryChiefResponse,
  FactoryCloseLaneResponse,
  FactoryCrewResponse,
  FactoryDecisionListResponse,
  FactoryDraftResponse,
  FactoryDraftSpecResponse,
  FactoryError,
  FactoryFollowupAssignResponse,
  FactoryFollowupListResponse,
  FactoryFollowupResponse,
  FactoryLaneCreateResponse,
  FactoryLaneListResponse,
  FactoryLaneResponse,
  FactoryLaneSteerResponse,
  FactoryLaneTakeoverResponse,
  FactoryLaneWorker,
  FactoryLaneWorkersResponse,
  FactoryOutcomesResponse,
  FactoryPipelineListResponse,
  FactoryProjectMemoryResponse,
  FactoryWorkerPoolListResponse,
  FactoryWorkerSelection,
  FactoryStateResponse,
} from "../api/factory.ts";
export { routeSchemas } from "../api/factory.ts";
import type { FactoryDecisionAnswerEntry } from "../api/factory.ts";
import type { Settings } from "../hui-settings.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";
import { FACTORY_DIR, FACTORY_MEMORY_DIR, FACTORY_WORKERS_FILE } from "../paths.ts";
import { resolveWorkingDirectory } from "../git/working-directories.ts";
import { PipelineValidationError, listPipelines, resolvePipeline } from "../factory/pipelines.ts";
import type { FactoryPipeline } from "../factory/pipelines.ts";
import {
  WorkerPoolUnavailableError,
  WorkerPoolValidationError,
  readWorkerPools,
  selectFactoryWorker,
  validateWorkerPools,
  writeWorkerPools,
} from "../factory/worker-pools.ts";
import type { FactoryActiveLane, FactoryWorkerView } from "../factory/worker-pools.ts";
import { FactoryWorktreeRiskError, type FactoryEngine } from "../factory/engine.ts";
import { DraftSpecError } from "../factory/draft-spec.ts";
import {
  aggregateFollowups,
  assign,
  assignToNewLane,
  dismiss,
  promote,
  type FollowupActionStore,
  type FollowupLaneStarter,
} from "../factory/followups.ts";
import { aggregateOutcomes } from "../factory/outcomes.ts";
import type { TaskSuggestion } from "../api/task-suggestions.ts";
import {
  FACTORY_LANE_ARTIFACT_LIMIT,
  FACTORY_PROMPT_LIMIT,
  FACTORY_SLOT_LANE_STATUSES,
  FACTORY_TITLE_LIMIT,
  FactoryConflictError,
  FactoryNotFoundError,
  FactoryValidationError,
  draftPreview,
  groupBindingOf,
  roleLabelForStage,
  sortDecisionQueue,
  sortFollowups,
} from "../factory/state-machine.ts";
import type { FactoryDraft, FactoryFollowup, FactoryLane, FactoryLaneStatus, FactoryState } from "../factory/state-machine.ts";
import { WorktreeInputError } from "../factory/worktrees.ts";
import type { FactoryLaneWorktreeInspection, FactoryWorktreeRisk } from "../factory/worktrees.ts";
import type { FactoryStore } from "../factory/store.ts";
import { laneTreeSessionIds, mergeLaneCost, rollUpLaneCosts } from "../factory/cost.ts";
import type { LaneCostRollup, SessionSpend } from "../factory/cost.ts";
import { CREW_ACTIVE_LANE_STATUSES, CREW_MAX_LANES, buildCrew, collectCrewSessions } from "../factory/crew.ts";
import type { CrewMemoryBadge } from "../factory/crew.ts";
import { joinAttemptSessions } from "../factory/context.ts";
import type { StageRunContext } from "../factory/context.ts";
import { readProjectMemory } from "../factory/memory.ts";
import type { FactoryChief } from "../factory/chief.ts";
import { isPullRequestUrl } from "../factory/pull-request-url.ts";
import type { Watcher } from "../api/watchers.ts";
import { GROUP_PROJECT_MISSING } from "../sessions/group-session-defaults.ts";

/** Every Factory route lives under this prefix, and the Labs gate runs before any of them. */
const FACTORY_PREFIX = "/__hui/factory/";
/** The 409's message while `labs.factory` is off; it names the setting the operator turns on. */
export const FACTORY_DISABLED_MESSAGE = "The Software Factory is off. Turn on labs.factory in Settings → Labs.";

const STATE_ROUTE = /^\/__hui\/factory\/state$/u;
const LANES_ROUTE = /^\/__hui\/factory\/lanes$/u;
const ONE_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)$/u;
const CLOSE_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)\/close$/u;
const PAUSE_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)\/pause$/u;
const RESUME_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)\/resume$/u;
const STEER_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)\/steer$/u;
const TAKEOVER_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)\/takeover$/u;
const LANE_WORKERS_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)\/workers$/u;
const DECISIONS_ROUTE = /^\/__hui\/factory\/decisions$/u;
const ANSWER_DECISION_ROUTE = /^\/__hui\/factory\/decisions\/([^/]+)\/answer$/u;
const DRAFT_SPEC_ROUTE = /^\/__hui\/factory\/draft-spec$/u;
const DRAFT_ROUTE = /^\/__hui\/factory\/drafts\/([^/]+)$/u;
const DISMISS_DRAFT_ROUTE = /^\/__hui\/factory\/drafts\/([^/]+)\/dismiss$/u;
const FOLLOWUPS_ROUTE = /^\/__hui\/factory\/followups$/u;
const OUTCOMES_ROUTE = /^\/__hui\/factory\/outcomes$/u;
const PROMOTE_FOLLOWUP_ROUTE = /^\/__hui\/factory\/followups\/([^/]+)\/promote$/u;
const DISMISS_FOLLOWUP_ROUTE = /^\/__hui\/factory\/followups\/([^/]+)\/dismiss$/u;
const ASSIGN_FOLLOWUP_ROUTE = /^\/__hui\/factory\/followups\/([^/]+)\/assign$/u;
const PIPELINES_ROUTE = /^\/__hui\/factory\/pipelines$/u;
const WORKER_POOLS_ROUTE = /^\/__hui\/factory\/worker-pools$/u;
const SELECT_WORKER_ROUTE = /^\/__hui\/factory\/worker-pools\/select$/u;
const CHIEF_ROUTE = /^\/__hui\/factory\/chief$/u;
const CREW_ROUTE = /^\/__hui\/factory\/crew$/u;
// The repository may be a slug, an `owner/name` or a directory path: a `/` in it arrives literally or percent-encoded,
// so the route takes the rest of the path and decodes it as one value.
const MEMORY_ROUTE = /^\/__hui\/factory\/memory\/(.+)$/u;

/** A lane request carries a prompt, so its body is allowed the larger cap. */
const LANE_BODY_BYTES = 64_000;
const SMALL_BODY_BYTES = 16_000;

type FactoryStats = { workers: readonly FactoryWorkerView[]; activeLanes?: readonly FactoryActiveLane[] };

/** One session record the crew joins its live facts from: the narrow shape this file reads, never `SessionRecord`. */
type CrewSessionRecord = {
  id: string;
  parentId?: string;
  cwd: string;
  status: string;
  title?: string;
  model?: string;
  createdAt?: string;
  updatedAt?: string;
  archived?: boolean;
  /** Internal fields the lane cost rollup reads; never returned in an API payload. */
  piSessionFile?: string;
  worker?: string;
  runStartedAt?: string;
  group?: string;
  tool?: string;
};

export type FactoryRouteDeps = {
  store: FactoryStore;
  /** The Factory engine: starting a lane, closing it, answering a card and re-entering the leader all live there. */
  engine: FactoryEngine;
  settings: () => Promise<Settings>;
  workerStats: () => Promise<FactoryStats>;
  /** The utility model call a free-text pool strategy makes, injected so a test never reaches a provider. */
  run: typeof runPiUtilityPrompt;
  /** The follow-up routes' store, lane starter and `suggest_task` lister. */
  followups: FactoryFollowupRouteDeps;
  /** Removes one of a session's pending `suggest_task` cards (`TaskSuggestionStore.remove`): a lane the request names
   * a suggestion for resolves that card once it is running. */
  removeSuggestion?: (sessionId: string, suggestionId: string) => void;
  /** Compiles one session's transcript into a draft spec; injected so a test never reaches a provider. */
  draftSpec: FactoryDraftSpecCompiler;
  factoryDir?: () => string;
  workersFile?: () => string;
  now?: () => Date;
  /** General Chief's conversation: `createFactoryChief()` in services, a fake in a test. */
  chief: FactoryChief;
  /** The session records the Agent Crew joins its live facts from; absent: the crew is drawn from the store alone. */
  readSessions?: () => Promise<readonly CrewSessionRecord[]>;
  /** One live session's own context report, as `stageRunContext(LiveSessions.currentUsage(id))` maps it: the Agent
   * Crew's context bar, and the report a lane's running attempt projects onto its stage run. */
  usage?: (sessionId: string) => StageRunContext | undefined;
  /** Cumulative USD cost and token totals for the lane tree's sessions (live or counted from histories). */
  sessionCosts?: (sessions: readonly CrewSessionRecord[]) => Promise<ReadonlyMap<string, SessionSpend>>;
  /** The distilled project memory directory; defaults to `FACTORY_MEMORY_DIR`. */
  memoryDir?: () => string;
  /** One session's live status, as `LiveSessions.status` reports it; absent falls back to its record's `status`. */
  statusOf?: (sessionId: string) => string | undefined;
  /** One live session's last activity in ms, as `LiveSessions.lastActivityAt` reports it; absent falls back to the
   * session record's `updatedAt`. */
  lastActivityAt?: (sessionId: string) => number | undefined;
  /** One session's watchers, as `watchers.list(id)` reports them: a lane with nothing working in its session tree but
   * a running watcher on one of its sessions is waiting on that watcher, never dead. Absent: no watcher waits. */
  watchersOf?: (sessionId: string) => readonly Pick<Watcher, "state" | "target" | "purpose">[];
};

/** What the follow-up routes act through: the ledger's follow-up store, the lane starter and the suggestion lister. */
export type FactoryFollowupRouteDeps = {
  /** The `suggest_task` store's list for one session (`TaskSuggestionStore.list`). */
  listSuggestions?: (sessionId: string) => readonly TaskSuggestion[];
  store: FollowupActionStore;
  /** The lane starter a follow-up handed to a new lane runs on (the engine's `startLane`). */
  engine: FollowupLaneStarter;
};

/** What `POST /__hui/factory/draft-spec` compiles: one session's transcript into a title, spec and group. */
export type FactoryDraftSpecCompiler = (input: { sessionId: string }) => Promise<{ title: string; spec: string; group?: string }>;

const trimmed = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
/** A stamp compared as text: a missing one sorts as the oldest, never throwing. */
const stampOf = (value: unknown): string => (typeof value === "string" ? value : "");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One optional text field: absent and blank both mean nothing was said, a non-string is refused. */
function optionalText(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new FactoryValidationError(`${key} must be text.`);
  return value.trim() === "" ? undefined : value.trim();
}

/** Decode one path parameter, leaving it as written when its escapes are not valid. */
function decode(value: string | undefined): string {
  if (value === undefined) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const notAllowed = (): JsonResult => reply(FactoryError, { error: "method not allowed", code: "method-not-allowed" }, 405);

/** How far a lane's worker listing walks below its leader session; a subagent tree is never this deep. */
const FACTORY_LANE_WORKER_DEPTH = 16;
/** How many worker sessions one lane's listing carries: a lane at work holds a handful, never a transcript's worth. */
const FACTORY_LANE_WORKERS_LIMIT = 16;
/** How long a worker row's title may be. */
const FACTORY_LANE_WORKER_TITLE_LIMIT = 120;

/** `value` cut to at most `max` UTF-16 units without splitting a surrogate pair. */
function clippedText(value: string, max: number): string {
  if (value.length <= max) return value;
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Map a factory error to its HTTP answer: status, stable code and message. */
function failure(error: unknown, fallback: string): JsonResult {
  const message = error instanceof Error ? error.message : fallback;
  if (error instanceof FactoryNotFoundError) return reply(FactoryError, { error: message, code: "not-found" }, 404);
  if (error instanceof FactoryWorktreeRiskError) return worktreeRisk(error.risks, error.worktree);
  if (error instanceof FactoryConflictError) return reply(FactoryError, { error: message, code: "conflict" }, 409);
  // A steer or a resume racing a leader conversation that is busy is a conflict, never a 500.
  if (error instanceof SessionBusyError) return reply(FactoryError, { error: message, code: "conflict" }, 409);
  if (error instanceof DraftSpecError) return reply(FactoryError, { error: message, code: "draft-failed" }, 400);
  if (error instanceof PipelineValidationError) return reply(FactoryError, { error: message, code: "pipeline-invalid" }, 400);
  if (error instanceof WorkerPoolValidationError) return reply(FactoryError, { error: message, code: "worker-pool-invalid" }, 400);
  if (error instanceof FactoryValidationError) return reply(FactoryError, { error: message, code: "invalid-request" }, 400);
  if (error instanceof WorktreeInputError) return reply(FactoryError, { error: message, code: "worktree-invalid" }, 400);
  if (error instanceof WorkerPoolUnavailableError) return reply(FactoryError, { error: message, code: "worker-pool-unavailable" }, 503);
  // A group with no directory for a lane refuses the same sentence the session routes answer with a 400.
  if (message === GROUP_PROJECT_MISSING) return reply(FactoryError, { error: message, code: "invalid-request" }, 400);
  return reply(FactoryError, { error: message, code: "failed" }, 500);
}

/**
 * The 409 a close the worktree guard refused answers, whether the operator asked for the close on the lane's route or
 * through the escalation card's `abort` option: nothing was written or removed, and the answer carries the risks the
 * guard found and the inspection it read.
 */
function worktreeRisk(risks: FactoryWorktreeRisk[], worktree: FactoryLaneWorktreeInspection): JsonResult {
  return reply(FactoryError, {
    error: "The lane's worktree has uncommitted or unpushed work.",
    code: "worktree-risk",
    risks,
    worktree,
  }, 409);
}

/** A required JSON body. An unreadable one is a 400 with the factory's own code, never a 500. */
async function readBody(request: RouteRequest, maxBytes: number): Promise<unknown> {
  try {
    return await request.json(maxBytes);
  } catch (error) {
    if ((error as { name?: string } | null)?.name === "BodyTooLargeError") throw new FactoryValidationError("The request body is too large.");
    throw new FactoryValidationError("The request body is not valid JSON.");
  }
}

/** An optional JSON body: an absent or empty body means `{}`, a body past its cap is refused, any other unreadable
 * body is refused too, and anything but an object is refused. */
async function readOptionalBody(request: RouteRequest, maxBytes: number): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json(maxBytes);
  } catch (error) {
    // A body past its cap is never mistaken for an absent one.
    if ((error as { name?: string } | null)?.name === "BodyTooLargeError") throw new FactoryValidationError("The request body is too large.");
    // An empty body is not JSON at all, which is the same as sending nothing; anything else is a refusal.
    if (!(error instanceof SyntaxError)) throw new FactoryValidationError("The request body could not be read.");
    return {};
  }
  if (body === undefined || body === null) return {};
  if (!isRecord(body)) throw new FactoryValidationError("A request body must be a JSON object.");
  return body;
}

/** The live lookups a lane's liveness facts use; each optional, falling back to the session record. */
type LaneSessionLookups = {
  statusOf?: (sessionId: string) => string | undefined;
  lastActivityAt?: (sessionId: string) => number | undefined;
  watchersOf?: (sessionId: string) => readonly Pick<Watcher, "state" | "target" | "purpose">[];
};

/** One parent-link index over the session records a request read once, so each lane walks only its own tree. */
type LaneSessionIndex = {
  byId: ReadonlyMap<string, CrewSessionRecord>;
  children: ReadonlyMap<string, readonly CrewSessionRecord[]>;
};

/** The session statuses that mean a conversation is at work now, as the settle guard reads them. */
const LANE_ACTIVE_SESSION_STATUSES = new Set(["starting", "running", "waiting"]);
/** The watcher states that mean a wait is still in flight, as the settle guard reads them; a done, failed, stopped or
 * dead watcher waits for nothing. */
const LANE_ACTIVE_WATCHER_STATES = new Set<Watcher["state"]>(["running"]);
/** How long the `waitingOn` line may be: a watcher's purpose is a sentence, and a lane row draws it inline. */
const FACTORY_WAITING_ON_LIMIT = 120;
/** The pull request number an https GitHub pull request URL ends on. */
const PULL_REQUEST_NUMBER = /\/pull\/([0-9]+)$/u;

/** One line of text with its whitespace collapsed and cut to `limit` characters, ellipsis included. */
function waitingOnText(value: string): string {
  const clean = value.trim().replace(/\s+/gu, " ");
  if (clean.length <= FACTORY_WAITING_ON_LIMIT) return clean;
  return `${clippedText(clean, FACTORY_WAITING_ON_LIMIT - 1).trimEnd()}…`;
}

/**
 * What a lane with nothing working in its session tree waits on, from the watchers running on those sessions: a GitHub
 * pull request target first (`pull request #12`), otherwise the watcher's own purpose, otherwise its target, each cut
 * to one bounded line. Absent when no watcher runs, so a lane with nothing behind it still reads as dead.
 */
function waitingOnLabel(watchers: readonly Pick<Watcher, "state" | "target" | "purpose">[]): string | undefined {
  const running = watchers.filter((watcher) => LANE_ACTIVE_WATCHER_STATES.has(watcher.state));
  if (running.length === 0) return undefined;
  for (const watcher of running) {
    const target = watcher.target.trim();
    if (!isPullRequestUrl(target)) continue;
    const number = PULL_REQUEST_NUMBER.exec(target)?.[1];
    if (number !== undefined) return `pull request #${number}`;
  }
  for (const watcher of running) {
    if (watcher.purpose.trim() !== "") return waitingOnText(watcher.purpose);
  }
  for (const watcher of running) {
    if (watcher.target.trim() !== "") return waitingOnText(watcher.target);
  }
  return "a watcher";
}

/** Index one request's session records by id and by parent link, leaving archived records out of the child tree. */
function indexLaneSessions(records: readonly CrewSessionRecord[]): LaneSessionIndex {
  const byId = new Map<string, CrewSessionRecord>();
  const children = new Map<string, CrewSessionRecord[]>();
  for (const record of records) {
    byId.set(record.id, record);
    if (record.archived === true) continue;
    const parentId = record.parentId;
    if (parentId === undefined || parentId === "" || parentId === record.id) continue;
    const list = children.get(parentId);
    if (list) list.push(record);
    else children.set(parentId, [record]);
  }
  return { byId, children };
}

/** An ISO stamp as milliseconds, or nothing when it is absent or unparseable. */
function msOf(value: unknown): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * One lane's live liveness facts: `working` is true while its leader session or a non-archived descendant is starting,
 * running or waiting (false with no leader); `waitingOn` is what the lane waits on while `working` is false and a
 * running watcher sits on one of those sessions, omitted while a session works or no watcher runs; and
 * `lastActivityAt` is the newest stamp among those sessions' live activity and registry updates and the lane's own
 * ledger stamps, omitted only when no stamp exists. Pure: the same lane, session index and lookups always answer the
 * same facts.
 */
function laneActivity(
  lane: FactoryLane,
  sessions: LaneSessionIndex,
  lookups: LaneSessionLookups = {},
): { working: boolean; waitingOn?: string; lastActivityAt?: string } {
  let latestMs: number | undefined;
  const note = (ms: number | undefined): void => {
    if (ms !== undefined && (latestMs === undefined || ms > latestMs)) latestMs = ms;
  };
  note(msOf(lane.currentStageStartedAt));
  for (const run of lane.stageRuns) {
    note(msOf(run.startedAt));
    note(msOf(run.endedAt));
  }
  note(msOf(lane.updatedAt));

  let working = false;
  const runningWatchers: Pick<Watcher, "state" | "target" | "purpose">[] = [];
  const leader = lane.leaderSessionId;
  if (leader !== undefined && leader !== "") {
    const seen = new Set<string>([leader]);
    const visit = (id: string, record: CrewSessionRecord | undefined, depth: number): void => {
      const status = lookups.statusOf?.(id) ?? record?.status;
      if (status !== undefined && LANE_ACTIVE_SESSION_STATUSES.has(status)) working = true;
      for (const watcher of lookups.watchersOf?.(id) ?? []) {
        if (LANE_ACTIVE_WATCHER_STATES.has(watcher.state)) runningWatchers.push(watcher);
      }
      note(lookups.lastActivityAt?.(id));
      note(msOf(record?.updatedAt));
      if (depth >= FACTORY_LANE_WORKER_DEPTH) return;
      for (const child of sessions.children.get(id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        visit(child.id, child, depth + 1);
      }
    };
    visit(leader, sessions.byId.get(leader), 0);
  }
  const waitingOn = working ? undefined : waitingOnLabel(runningWatchers);
  return {
    working,
    ...(waitingOn !== undefined ? { waitingOn } : {}),
    ...(latestMs !== undefined ? { lastActivityAt: new Date(latestMs).toISOString() } : {}),
  };
}

/** A lane as the state snapshot draws it: no prompt, no full manifests, and the loop total + bounded recent timeline
 * already projected so the Control Room draws real role hand-offs without N+1 lane reads. */
function laneSummary(lane: FactoryLane, activity: { working: boolean; waitingOn?: string; lastActivityAt?: string }) {
  const loops = Object.values(lane.loopCounts).reduce((total, count) => total + (Number.isFinite(count) ? count : 0), 0);
  const stageCost = lane.stageRuns.reduce((sum, run) => sum + (typeof run.costUsd === "number" && Number.isFinite(run.costUsd) ? run.costUsd : 0), 0);
  const stageSum = (key: "tokens" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens"): number =>
    lane.stageRuns.reduce((sum, run) => sum + (typeof run[key] === "number" && Number.isFinite(run[key]) ? run[key] : 0), 0);
  const stored = (value: number | undefined, stage: number): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : stage > 0 ? stage : undefined;
  const leaderCostUsd = typeof lane.leaderCostUsd === "number" && Number.isFinite(lane.leaderCostUsd) ? lane.leaderCostUsd : undefined;
  const subagentCostUsd = typeof lane.subagentCostUsd === "number" && Number.isFinite(lane.subagentCostUsd)
    ? lane.subagentCostUsd
    : stageCost > 0 ? stageCost : undefined;
  const costUsd = typeof lane.costUsd === "number" && Number.isFinite(lane.costUsd)
    ? lane.costUsd
    : (leaderCostUsd !== undefined || subagentCostUsd !== undefined)
      ? (leaderCostUsd ?? 0) + (subagentCostUsd ?? 0)
      : undefined;
  const totalTokens = stored(lane.totalTokens, stageSum("tokens"));
  const totalInputTokens = stored(lane.totalInputTokens, stageSum("inputTokens"));
  const totalOutputTokens = stored(lane.totalOutputTokens, stageSum("outputTokens"));
  const totalCacheReadTokens = stored(lane.totalCacheReadTokens, stageSum("cacheReadTokens"));
  const totalCacheWriteTokens = stored(lane.totalCacheWriteTokens, stageSum("cacheWriteTokens"));
  const timeline = lane.stageRuns.slice(-24).map((run) => ({
    id: run.id,
    stageId: run.stageId,
    role: run.role ?? roleLabelForStage(run.stageId, run.skill, run.route),
    ...(run.route !== undefined ? { route: run.route } : {}),
    ...(run.model !== undefined ? { model: run.model } : {}),
    attempt: run.attempt,
    status: run.status,
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
    ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    ...(run.summary !== undefined ? { summary: run.summary } : {}),
    ...(run.decisionId !== undefined ? { decisionId: run.decisionId } : {}),
  }));
  return {
    id: lane.id,
    title: lane.title,
    group: lane.group,
    repoDir: lane.repoDir,
    cwd: lane.cwd,
    pipelineName: lane.pipeline.name,
    status: lane.status,
    working: activity.working,
    ...(activity.waitingOn !== undefined ? { waitingOn: activity.waitingOn } : {}),
    ...(activity.lastActivityAt !== undefined ? { lastActivityAt: activity.lastActivityAt } : {}),
    ...(lane.currentStageId !== undefined ? { currentStageId: lane.currentStageId } : {}),
    stageCount: lane.pipeline.stages.length,
    loopCount: loops,
    stageVisits: { ...lane.stageVisits },
    stageTimeMs: { ...lane.stageTimeMs },
    transitions: lane.transitions.map((transition) => ({ ...transition })),
    timeline,
    ...(lane.currentStageStartedAt !== undefined ? { currentStageStartedAt: lane.currentStageStartedAt } : {}),
    ...(lane.worker !== undefined ? { worker: lane.worker } : {}),
    ...(lane.workerPool !== undefined ? { workerPool: lane.workerPool } : {}),
    ...(lane.worktree !== undefined ? { worktree: { ...lane.worktree } } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(leaderCostUsd !== undefined ? { leaderCostUsd } : {}),
    ...(subagentCostUsd !== undefined ? { subagentCostUsd } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(totalInputTokens !== undefined ? { totalInputTokens } : {}),
    ...(totalOutputTokens !== undefined ? { totalOutputTokens } : {}),
    ...(totalCacheReadTokens !== undefined ? { totalCacheReadTokens } : {}),
    ...(totalCacheWriteTokens !== undefined ? { totalCacheWriteTokens } : {}),
    ...(lane.waitingDecisionId !== undefined ? { waitingDecisionId: lane.waitingDecisionId } : {}),
    ...(lane.leaderSessionId !== undefined ? { leaderSessionId: lane.leaderSessionId } : {}),
    ...(lane.pausedAt !== undefined ? { pausedAt: lane.pausedAt } : {}),
    createdAt: lane.createdAt,
    updatedAt: lane.updatedAt,
    ...(lane.closedAt !== undefined ? { closedAt: lane.closedAt } : {}),
  };
}

/** Pending drafts for the Control Room's state snapshot: newest first, clipped to a one-line preview and never
 * carrying the full spec. Claimed and dismissed drafts are never listed. */
function pendingDrafts(state: FactoryState) {
  return state.drafts
    .filter((draft) => draft.status === "pending")
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
    .map((draft) => ({
      id: draft.id,
      title: draft.title,
      preview: draftPreview(draft.spec),
      group: draft.group,
      ...(draft.pipeline !== undefined ? { pipeline: draft.pipeline } : {}),
      ...(draft.pool !== undefined ? { pool: draft.pool } : {}),
      ...(draft.sourceSessionId !== undefined ? { sourceSessionId: draft.sourceSessionId } : {}),
      createdAt: draft.createdAt,
    }));
}

/** The lanes the store already holds that still occupy a worker, as worker selection reads them. */
function occupiedLanes(state: FactoryState, injected: readonly FactoryActiveLane[] | undefined): FactoryActiveLane[] {
  const active: FactoryActiveLane[] = [];
  for (const lane of state.lanes) {
    if (lane.worker !== undefined && FACTORY_SLOT_LANE_STATUSES.includes(lane.status)) {
      active.push({ worker: lane.worker, createdAt: lane.createdAt, lastAssignedAt: lane.updatedAt });
    }
  }
  return [...active, ...(injected ?? [])];
}

/** The connected worker ids the implicit `default` pool lists beside this machine. */
const connectedWorkerIds = (workers: readonly FactoryWorkerView[]): string[] =>
  workers.filter((worker) => worker.connected && worker.id !== "local").map((worker) => worker.id);

/** The parts of a lane request the factory needs, validated before anything is created. `cwd` is absent when the
 * request named none: the engine resolves it from the group's `factory.cwd`, then the group's `cwd`, and refuses
 * `GROUP_PROJECT_MISSING` when the group has neither. */
type CreateLaneBody = {
  title: string;
  prompt: string;
  cwd?: string;
  group: string;
  pipeline?: string;
  workerPool?: string;
  worker?: string;
  worktree?: boolean;
  branchName?: string;
  baseRef?: string;
};

/** A lane request's own fields, before a named draft fills what it left out. Absent and blank both mean the request
 * said nothing about that field; a value of the wrong type is refused. */
type LaneRequestFields = {
  title?: string;
  prompt?: string;
  cwd?: string;
  draftId?: string;
  suggestion?: LaneSuggestionRef;
  group?: string;
  pipeline?: string;
  workerPool?: string;
  worker?: string;
  worktree?: boolean;
  branchName?: string;
  baseRef?: string;
};

/** The `suggest_task` card a lane request says it was started from: the conversation holding it and the card's id. */
type LaneSuggestionRef = { sessionId: string; id: string };

/** The longest draft id a request may name; a real one is a UUID and an unknown one is a 404 either way. */
const DRAFT_ID_LIMIT = 200;

/** The most one suggestion's session or card id may be; a real one is a UUID and a card that is gone is ignored. */
const SUGGESTION_ID_LIMIT = 200;

/** The `suggestion` a lane request may name: both ids, neither blank and neither over its bound. Nothing else the
 * request could carry is read: a card that is gone by the time the lane runs is ignored, never a refusal. */
function parseSuggestionRef(raw: unknown): LaneSuggestionRef | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw new FactoryValidationError("suggestion must name a sessionId and an id.");
  const sessionId = optionalText(raw, "sessionId");
  const id = optionalText(raw, "id");
  if (sessionId === undefined || id === undefined) {
    throw new FactoryValidationError("suggestion must name a sessionId and an id.");
  }
  if (sessionId.length > SUGGESTION_ID_LIMIT || id.length > SUGGESTION_ID_LIMIT) {
    throw new FactoryValidationError(`A suggestion's sessionId and id are at most ${SUGGESTION_ID_LIMIT} characters.`);
  }
  return { sessionId, id };
}

function parseCreateLane(body: unknown): LaneRequestFields {
  if (!isRecord(body)) throw new FactoryValidationError("A lane request is required.");
  const title = optionalText(body, "title");
  if (title !== undefined && title.length > FACTORY_TITLE_LIMIT) {
    throw new FactoryValidationError(`A lane title is at most ${FACTORY_TITLE_LIMIT} characters.`);
  }
  const rawPrompt = body["prompt"];
  if (rawPrompt !== undefined && rawPrompt !== null && typeof rawPrompt !== "string") {
    throw new FactoryValidationError("prompt must be text.");
  }
  // The prompt is kept as written, spaces included; only a blank one counts as not said.
  const prompt = typeof rawPrompt === "string" && rawPrompt.trim() !== "" ? rawPrompt : undefined;
  if (prompt !== undefined && Buffer.byteLength(prompt, "utf8") > FACTORY_PROMPT_LIMIT) {
    throw new FactoryValidationError(`A lane prompt is at most ${FACTORY_PROMPT_LIMIT} bytes.`);
  }
  const rawCwd = body["cwd"];
  let cwd: string | undefined;
  if (rawCwd !== undefined && rawCwd !== null) {
    if (typeof rawCwd !== "string") throw new FactoryValidationError("cwd must be text.");
    if (rawCwd.trim() === "") throw new FactoryValidationError("cwd must not be empty.");
    cwd = rawCwd.trim();
  }
  const worktreeValue = body["worktree"];
  if (worktreeValue !== undefined && typeof worktreeValue !== "boolean") throw new FactoryValidationError("worktree must be true or false.");
  const draftId = optionalText(body, "draftId");
  if (draftId !== undefined && draftId.length > DRAFT_ID_LIMIT) {
    throw new FactoryValidationError(`draftId is at most ${DRAFT_ID_LIMIT} characters.`);
  }
  const suggestion = parseSuggestionRef(body["suggestion"]);
  const pipeline = optionalText(body, "pipeline");
  const workerPool = optionalText(body, "workerPool");
  const worker = optionalText(body, "worker");
  const branchName = optionalText(body, "branchName");
  const baseRef = optionalText(body, "baseRef");
  const group = optionalText(body, "group");
  return {
    ...(title !== undefined ? { title } : {}),
    ...(prompt !== undefined ? { prompt } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(draftId !== undefined ? { draftId } : {}),
    ...(suggestion !== undefined ? { suggestion } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(pipeline !== undefined ? { pipeline } : {}),
    ...(workerPool !== undefined ? { workerPool } : {}),
    ...(worker !== undefined ? { worker } : {}),
    ...(worktreeValue !== undefined ? { worktree: worktreeValue } : {}),
    ...(branchName !== undefined ? { branchName } : {}),
    ...(baseRef !== undefined ? { baseRef } : {}),
  };
}

/**
 * The title a prompt asks for when neither the request nor its draft names one: the prompt's first line with content,
 * its whitespace runs collapsed to single spaces and clipped to the gateway's title bound. A prompt with no such line
 * names no title at all, which the caller refuses as it refuses a request with no title.
 */
export function laneTitleFromPrompt(prompt: string): string {
  const line = prompt.split(/\r\n|\r|\n/u).find((each) => each.trim() !== "");
  if (line === undefined) return "";
  return line.replace(/\s+/gu, " ").trim().slice(0, FACTORY_TITLE_LIMIT).trimEnd();
}

/** What a lane actually starts with: the request's own fields, and a draft's title, spec, group, pipeline and pool
 * for whatever the request left out. A lane still needs a prompt once both have spoken — a request with no prompt at
 * all is refused at that field rather than at the title it would have derived — and its title is the request's own,
 * else the draft's, else the prompt's first line. */
function laneStartBody(fields: LaneRequestFields, draft?: FactoryDraft): CreateLaneBody {
  const prompt = fields.prompt ?? (draft !== undefined && draft.spec.trim() !== "" ? draft.spec : undefined);
  if (prompt === undefined) throw new FactoryValidationError("A lane needs a prompt.");
  const title = fields.title
    ?? (draft !== undefined && draft.title.trim() !== "" ? draft.title.trim() : undefined)
    ?? laneTitleFromPrompt(prompt);
  if (!title) throw new FactoryValidationError("A lane needs a title.");
  const pipeline = fields.pipeline ?? draft?.pipeline;
  const workerPool = fields.workerPool ?? draft?.pool;
  return {
    title,
    prompt,
    ...(fields.cwd !== undefined ? { cwd: fields.cwd } : {}),
    group: fields.group ?? draft?.group ?? "default",
    ...(pipeline !== undefined ? { pipeline } : {}),
    ...(workerPool !== undefined ? { workerPool } : {}),
    ...(fields.worker !== undefined ? { worker: fields.worker } : {}),
    ...(fields.worktree !== undefined ? { worktree: fields.worktree } : {}),
    ...(fields.branchName !== undefined ? { branchName: fields.branchName } : {}),
    ...(fields.baseRef !== undefined ? { baseRef: fields.baseRef } : {}),
  };
}

export function createFactoryRoutes(deps: FactoryRouteDeps) {
  const factoryDir = (): string => (deps.factoryDir ?? (() => FACTORY_DIR))();
  const workersFile = (): string => (deps.workersFile ?? (() => FACTORY_WORKERS_FILE))();
  const memoryDir = (): string => (deps.memoryDir ?? (() => FACTORY_MEMORY_DIR))();
  const now = (): Date => (deps.now ?? (() => new Date()))();
  const followupStore = deps.followups.store;
  const followupEngine = deps.followups.engine;

  /** Cost & token rollup across each lane's leader session and all descendant sessions, including released workers.
   * Only the sessions in a lane's tree are looked up: crew-only records never reach the cost reader. */
  async function laneCosts(lanes: readonly FactoryLane[]): Promise<Map<string, LaneCostRollup>> {
    if (!deps.sessionCosts || !deps.readSessions) return new Map();
    const records = await deps.readSessions().catch(() => []);
    const treeIds = laneTreeSessionIds(lanes, records);
    const treeRecords = records.filter((record) => treeIds.has(record.id));
    const costs = treeRecords.length === 0 ? new Map() : await deps.sessionCosts(treeRecords).catch(() => new Map());
    return rollUpLaneCosts(lanes, treeRecords, costs);
  }

  /** The session records one request reads once for its lanes; absent deps answer none. */
  async function readLaneRecords(): Promise<readonly CrewSessionRecord[]> {
    if (deps.readSessions === undefined) return [];
    return deps.readSessions().catch(() => []);
  }

  /** One lane with its projected cost, its live liveness facts and its running attempt's live context attached, for a
   * control answer that reads lanes once. */
  async function withLaneActivity(
    lane: FactoryLane,
  ): Promise<FactoryLane & { working: boolean; waitingOn?: string; lastActivityAt?: string }> {
    const records = await readLaneRecords();
    const sessions = indexLaneSessions(records);
    const costed = await costedLane(lane);
    return { ...withAttemptContext(costed, records), ...laneActivity(costed, sessions, deps) };
  }

  /**
   * One lane with the live context report of its running attempt projected onto that attempt's run, or the lane
   * unchanged. The report is what the session joined to that attempt measures right now, through the one session join
   * the Agent Crew reads; a lane with no running attempt, no live session in its checkout or a session that reported
   * nothing projects nothing. It is projected, never written: the ledger keeps only the report an attempt recorded
   * when it reported done, so a settled attempt keeps its own and a running one shows what its session reports now.
   */
  function withAttemptContext(lane: FactoryLane, records: readonly CrewSessionRecord[]): FactoryLane {
    if (deps.usage === undefined) return lane;
    const run = [...lane.stageRuns].reverse().find((each) => each.status === "running");
    if (run === undefined) return lane;
    const live = collectCrewSessions({ records });
    const leaderId = typeof lane.leaderSessionId === "string" && lane.leaderSessionId !== "" ? lane.leaderSessionId : undefined;
    const taken = new Set<string>(leaderId === undefined ? [] : [leaderId]);
    const [joined] = joinAttemptSessions(lane, [{ skill: run.skill, row: run }], live, taken);
    const context = joined === undefined ? undefined : deps.usage(joined.session.id);
    if (context === undefined) return lane;
    const stageRuns = lane.stageRuns.map((each) => each.id !== run.id ? each : {
      ...each,
      contextUsed: context.contextUsed,
      contextWindow: context.contextWindow,
      ...(context.contextParts.length > 0 ? { contextParts: context.contextParts } : {}),
    });
    return { ...lane, stageRuns };
  }

  /** A lane with its projected cost: the Usage-counted rollup of its session tree merged with any stored figures. Every
   * response that carries a lane passes through here, so a raw stored lane can never reach a client and wipe the cost
   * it was already showing. */
  async function costedLane(lane: FactoryLane): Promise<FactoryLane> {
    const costs = await laneCosts([lane]);
    return mergeLaneCost(lane, costs.get(lane.id));
  }

  async function stateResponse() {
    const state = await deps.store.read();
    const costs = await laneCosts(state.lanes);
    const sessions = indexLaneSessions(await readLaneRecords());
    const lanes = state.lanes.map((lane) => laneSummary(mergeLaneCost(lane, costs.get(lane.id)), laneActivity(lane, sessions, deps)));
    const decisions = sortDecisionQueue(state.decisions);
    const followups = sortFollowups(state.followups);
    const drafts = pendingDrafts(state);
    const count = (status: FactoryLaneStatus): number => lanes.filter((lane) => lane.status === status).length;
    return {
      revision: state.revision,
      lanes,
      decisions,
      followups,
      drafts,
      counts: {
        lanes: lanes.length,
        running: count("running"),
        waitingDecision: count("waiting_decision"),
        paused: count("paused"),
        openDecisions: decisions.filter((decision) => decision.status === "open").length,
        completed: count("completed"),
        failed: count("failed"),
        closed: count("closed"),
      },
    };
  }

  /** The lane record, its decisions and its newest artifacts, as the one-lane route answers. */
  async function laneBody(id: string) {
    const state = await deps.store.read();
    const found = state.lanes.find((each) => each.id === id);
    if (!found) throw new FactoryNotFoundError(`Unknown factory lane: ${id}`);
    const lane = await costedLane(found);
    const records = await readLaneRecords();
    const activity = laneActivity(lane, indexLaneSessions(records), deps);
    const decisions = sortDecisionQueue(state.decisions.filter((decision) => decision.laneId === id));
    const artifacts = state.artifacts.filter((artifact) => artifact.laneId === id).slice(-FACTORY_LANE_ARTIFACT_LIMIT).reverse();
    return { lane: { ...withAttemptContext(lane, records), ...activity }, decisions, artifacts };
  }

  async function laneResponse(id: string): Promise<JsonResult> {
    return reply(FactoryLaneResponse, await laneBody(id));
  }

  /** Every lane as the state snapshot draws its summaries, in the ledger's own order. */
  async function laneList(): Promise<JsonResult> {
    const state = await deps.store.read();
    const costs = await laneCosts(state.lanes);
    const sessions = indexLaneSessions(await readLaneRecords());
    return reply(FactoryLaneListResponse, {
      lanes: state.lanes.map((lane) => laneSummary(mergeLaneCost(lane, costs.get(lane.id)), laneActivity(lane, sessions, deps))),
    });
  }

  /** The Decision Inbox across every lane, priority-sorted. */
  async function decisionList(): Promise<JsonResult> {
    const state = await deps.store.read();
    return reply(FactoryDecisionListResponse, { decisions: sortDecisionQueue(state.decisions) });
  }

  /** Pause a running or waiting lane; it keeps its stage run and card and starts nothing else. */
  async function pauseLane(request: RouteRequest, id: string): Promise<JsonResult> {
    await readOptionalBody(request, SMALL_BODY_BYTES);
    await deps.engine.pauseLane(id);
    return laneResponse(id);
  }

  /** Resume a paused lane and re-enter its leader from the ledger. */
  async function resumeLane(request: RouteRequest, id: string): Promise<JsonResult> {
    await readOptionalBody(request, SMALL_BODY_BYTES);
    await deps.engine.resumeLane(id);
    return laneResponse(id);
  }

  /** Prompt the lane's leader once. Steering is not lane state, so the answer is the ledger's own lane record plus
   * `queued`, which is true when the leader was mid-turn and the text waits behind its run. */
  async function steerLane(request: RouteRequest, id: string): Promise<JsonResult> {
    const body = await readOptionalBody(request, LANE_BODY_BYTES);
    const text = trimmed(body["text"]);
    if (text === undefined) throw new FactoryValidationError("A steer needs text.");
    if (Buffer.byteLength(text, "utf8") > FACTORY_PROMPT_LIMIT) {
      throw new FactoryValidationError(`A steer is at most ${FACTORY_PROMPT_LIMIT} bytes.`);
    }
    const steered = await deps.engine.steerLane(id, text);
    const state = await deps.store.read();
    const lane = state.lanes.find((each) => each.id === id);
    if (!lane) throw new FactoryNotFoundError(`Unknown factory lane: ${id}`);
    return reply(FactoryLaneSteerResponse, { lane: await withLaneActivity(lane), queued: steered.queued });
  }

  /** Pause the lane and answer the conversation the operator opens: its leader's, or the worker session the request
   * named. */
  async function takeoverLane(request: RouteRequest, id: string): Promise<JsonResult> {
    const body = await readOptionalBody(request, SMALL_BODY_BYTES);
    const sessionId = optionalText(body, "sessionId");
    const taken = await deps.engine.takeoverLane(id, sessionId === undefined ? {} : { sessionId });
    return reply(FactoryLaneTakeoverResponse, {
      lane: await withLaneActivity(taken.lane),
      sessionId: taken.sessionId,
      target: taken.target,
    });
  }

  /** The worker sessions one lane has at work: the node subagents below its leader session, as the takeover controls
   * name them. A worker that settled its attempt is not carried — the lane's history is its stage runs, not dead
   * chats — and neither is its task or its transcript: a row is its id, its clipped title and its live status. */
  async function laneWorkers(id: string): Promise<JsonResult> {
    const state = await deps.store.read();
    const lane = state.lanes.find((each) => each.id === id);
    if (!lane) throw new FactoryNotFoundError(`Unknown factory lane: ${id}`);
    return reply(FactoryLaneWorkersResponse, { workers: await laneWorkerSessions(lane) });
  }

  /** One lane's live worker sessions, read from the session records the crew joins on: the descendants of the lane's
   * leader that are still at work (any status but `idle`), newest first and capped, each with its clipped title. */
  async function laneWorkerSessions(lane: FactoryLane): Promise<FactoryLaneWorker[]> {
    const leader = lane.leaderSessionId;
    if (leader === undefined || leader === "" || deps.readSessions === undefined) return [];
    const records = await readLaneRecords();
    const children = new Map<string, CrewSessionRecord[]>();
    for (const record of records) {
      if (record.parentId === undefined || record.parentId === "" || record.archived === true) continue;
      const list = children.get(record.parentId);
      if (list) list.push(record);
      else children.set(record.parentId, [record]);
    }
    const workers: CrewSessionRecord[] = [];
    const seen = new Set<string>([leader]);
    const walk = (id: string, depth: number) => {
      if (depth > FACTORY_LANE_WORKER_DEPTH) return;
      for (const child of children.get(id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        workers.push(child);
        walk(child.id, depth + 1);
      }
    };
    walk(leader, 0);
    return workers
      .filter((record) => record.status !== "idle")
      .toSorted((left, right) => stampOf(right.updatedAt).localeCompare(stampOf(left.updatedAt)) || left.id.localeCompare(right.id))
      .slice(0, FACTORY_LANE_WORKERS_LIMIT)
      .map((record) => ({
        id: record.id,
        title: clippedText(record.title ?? "Worker session", FACTORY_LANE_WORKER_TITLE_LIMIT),
        status: record.status,
        ...(record.updatedAt !== undefined ? { updatedAt: record.updatedAt } : {}),
      }));
  }

  /** Compile one conversation into a draft spec; nothing starts a lane. */
  async function draftSpecRoute(request: RouteRequest): Promise<JsonResult> {
    const body = await readOptionalBody(request, SMALL_BODY_BYTES);
    const sessionId = optionalText(body, "sessionId");
    if (sessionId === undefined) throw new FactoryValidationError("A draft needs a sessionId.");
    const drafted = await deps.draftSpec({ sessionId });
    return reply(FactoryDraftSpecResponse, {
      title: drafted.title,
      spec: drafted.spec,
      ...(drafted.group !== undefined ? { group: drafted.group } : {}),
    });
  }

  /** One pending draft; reading it claims and dismisses nothing. */
  async function draftResponse(id: string): Promise<JsonResult> {
    const state = await deps.store.read();
    const draft = state.drafts.find((each) => each.id === id);
    if (!draft) throw new FactoryNotFoundError(`Unknown factory draft: ${id}`);
    return reply(FactoryDraftResponse, { draft });
  }

  /** Drop one pending draft the operator does not want; already dismissed is idempotent and claimed is 409. */
  async function dismissDraftRoute(request: RouteRequest, id: string): Promise<JsonResult> {
    await readOptionalBody(request, SMALL_BODY_BYTES);
    const draft = await deps.store.dismissDraft({ draftId: id });
    return reply(FactoryDraftResponse, { draft });
  }

  /** Every visible lane's follow-ups, the leader's promoted ones first; `group` narrows it to one group. */
  async function followupList(request: RouteRequest): Promise<JsonResult> {
    const group = trimmed(request.query.get("group"));
    const state = await deps.store.read();
    const followups = aggregateFollowups(state, group !== undefined ? { group } : {});
    return reply(FactoryFollowupListResponse, { followups });
  }

  /** The outcome aggregate over the retained ledger; `group` narrows it to one session group. */
  async function outcomes(request: RouteRequest): Promise<JsonResult> {
    const group = trimmed(request.query.get("group"));
    const state = await deps.store.read();
    return reply(FactoryOutcomesResponse, aggregateOutcomes(state, group !== undefined ? { group } : {}));
  }

  async function promoteFollowup(request: RouteRequest, id: string): Promise<JsonResult> {
    await readOptionalBody(request, SMALL_BODY_BYTES);
    const followup = await promote(followupStore, id);
    return reply(FactoryFollowupResponse, { followup });
  }

  async function dismissFollowup(request: RouteRequest, id: string): Promise<JsonResult> {
    await readOptionalBody(request, SMALL_BODY_BYTES);
    const followup = await dismiss(followupStore, id);
    return reply(FactoryFollowupResponse, { followup });
  }

  /**
   * Tell a running lane's leader that the operator handed the lane a follow-up, so the lane hears it now instead of
   * only in its next brief. Only a running lane is told now; every other lane (paused, waiting on a decision, blocked
   * or finished), a lane without a leader conversation and a steer the conversation refuses are left as the assignment
   * recorded it: the next brief still carries the follow-up.
   */
  async function steerFollowupAssignment(followup: FactoryFollowup, lane: FactoryLane | undefined): Promise<void> {
    if (lane === undefined || lane.leaderSessionId === undefined || lane.status !== "running") return;
    const text = `[factory] The operator assigned follow-up ${followup.id} ("${followup.title}") to lane ${lane.id} ("${lane.title}"): ${followup.problem}`;
    try {
      await deps.engine.steerLane(lane.id, text);
    } catch {
      // The assignment stays as recorded; the lane's next brief carries the follow-up (docs/factory-spec.md).
    }
  }

  /**
   * Hand a follow-up to an existing lane when the body names one, else start a lane from it and hand it to that new
   * lane; both answer the follow-up and the lane it belongs to.
   */
  async function assignFollowup(request: RouteRequest, id: string): Promise<JsonResult> {
    const body = await readOptionalBody(request, SMALL_BODY_BYTES);
    const laneId = optionalText(body, "lane");
    if (laneId !== undefined) {
      const followup = await assign(followupStore, id, laneId);
      const state = await deps.store.read();
      const lane = state.lanes.find((each) => each.id === laneId);
      await steerFollowupAssignment(followup, lane);
      return reply(FactoryFollowupAssignResponse, {
        followup,
        ...(lane !== undefined ? { lane: await withLaneActivity(lane) } : {}),
      });
    }
    const pipeline = optionalText(body, "pipeline");
    const pool = optionalText(body, "pool");
    const assigned = await assignToNewLane({
      store: followupStore,
      engine: followupEngine,
      id,
      request: {
        ...(pipeline !== undefined ? { pipeline } : {}),
        ...(pool !== undefined ? { workerPool: pool } : {}),
      },
    });
    return reply(FactoryFollowupAssignResponse, {
      followup: assigned.followup,
      lane: await withLaneActivity(assigned.lane),
    });
  }

  /**
   * The pending draft a lane request named, read before anything is created so an unknown, claimed or dismissed
   * draft refuses the request without a lane or a checkout behind it. What the request itself says wins over the
   * draft; the draft fills a title, prompt, group, pipeline or pool the request leaves out.
   */
  async function namedDraft(draftId: string): Promise<FactoryDraft> {
    const state = await deps.store.read();
    const draft = state.drafts.find((each) => each.id === draftId);
    if (!draft) throw new FactoryNotFoundError(`Unknown factory draft: ${draftId}`);
    if (draft.status === "claimed") throw new FactoryConflictError("That draft was already claimed.");
    if (draft.status === "dismissed") throw new FactoryConflictError("That draft was dismissed; record it again to claim it.");
    return draft;
  }

  /**
   * Claim the draft a lane was started from. The lane is already committed and running by now, so a claim that cannot
   * be recorded is never the request's failure: the answer carries the draft as the ledger now reads it — still
   * `pending`, or `dismissed` by someone else meanwhile — and the operator sees the claim did not record.
   */
  async function claimDraftAfterLaunch(draftId: string): Promise<FactoryDraft | undefined> {
    try {
      return await deps.store.claimDraft({ draftId });
    } catch {
      const state = await deps.store.read();
      return state.drafts.find((each) => each.id === draftId);
    }
  }

  /**
   * Resolve the `suggest_task` card a lane was started from. The lane is already running by now, so a card that is no
   * longer there — dismissed meanwhile, or started elsewhere — is never the request's failure; the card's own store
   * announces the removal, which is how the conversation that raised it stops drawing it.
   */
  function resolveSuggestion(ref: LaneSuggestionRef): void {
    try {
      deps.removeSuggestion?.(ref.sessionId, ref.id);
    } catch {
      // Already resolved: the card left its conversation while the lane was starting.
    }
  }

  async function createLane(request: RouteRequest): Promise<JsonResult> {
    const fields = parseCreateLane(await readBody(request, LANE_BODY_BYTES));
    const draft = fields.draftId !== undefined ? await namedDraft(fields.draftId) : undefined;
    const started = await deps.engine.startLane(laneStartBody(fields, draft));
    const launched = draft !== undefined ? await claimDraftAfterLaunch(draft.id) : undefined;
    if (fields.suggestion !== undefined) resolveSuggestion(fields.suggestion);
    return reply(FactoryLaneCreateResponse, {
      lane: await withLaneActivity(started.lane),
      decisions: started.decisions,
      artifacts: started.artifacts,
      ...(launched !== undefined ? { draft: launched } : {}),
    });
  }

  /**
   * Close a lane, worktree and all, through the engine's guarded cleanup. The engine returns the risk result when the
   * precheck refuses (409 with the risks and inspection, nothing committed or removed) or the closed lane with its
   * cleanup outcome (a cleanup that failed after the close committed is still a 200 carrying `cleanup.error`).
   */
  async function closeLane(request: RouteRequest, id: string): Promise<JsonResult> {
    const body = await readOptionalBody(request, SMALL_BODY_BYTES);
    const result = await deps.engine.closeLane(id, { force: body["force"] === true });
    if (result.kind === "risk") return worktreeRisk(result.risks, result.worktree);
    return reply(FactoryCloseLaneResponse, {
      lane: await withLaneActivity(result.lane),
      ...(result.cleanup !== undefined ? { cleanup: result.cleanup } : {}),
    });
  }

  async function answerDecision(request: RouteRequest, id: string): Promise<JsonResult> {
    // A structured answer may carry up to eight questions with a 4000-char custom text and long selected labels each:
    // the answer's validation caps sum past the small body limit, so it reads with the lane-sized body cap.
    const raw = await readOptionalBody(request, LANE_BODY_BYTES);
    const optionId = trimmed(raw["optionId"]);
    const text = trimmed(raw["text"]);
    const rawAnswers = raw["answers"];
    if (rawAnswers !== undefined && !Array.isArray(rawAnswers)) throw new FactoryValidationError("answers must be a list.");
    const answers = rawAnswers === undefined ? undefined : rawAnswers as FactoryDecisionAnswerEntry[];
    if (optionId === undefined && text === undefined && (answers === undefined || answers.length === 0)) {
      throw new FactoryValidationError("An answer needs structured answers, an option or some text.");
    }
    const requestId = trimmed(raw["requestId"]);
    const { decision, lane, delivery, action } = await deps.engine.answerDecision(id, {
      ...(answers !== undefined ? { answers } : {}),
      ...(optionId !== undefined ? { optionId } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
    });
    return reply(FactoryAnswerDecisionResponse, {
      decision,
      lane: await withLaneActivity(lane),
      ...(delivery !== undefined ? { delivery } : {}),
      ...(action !== undefined ? { action } : {}),
    });
  }

  async function pipelines(request: RouteRequest): Promise<JsonResult> {
    const rawCwd = trimmed(request.query.get("cwd"));
    // A folder the operator picked from the picker's suggestions is a display path (`~/repo/`): resolve it the way a
    // session's working directory is resolved, so the repository's `.hui/factory.yaml` is actually read.
    const cwd = rawCwd === undefined ? undefined : resolveWorkingDirectory(rawCwd);
    const group = trimmed(request.query.get("group"));
    const settings = await deps.settings();
    const binding = group !== undefined ? groupBindingOf(await deps.store.read(), group)?.pipeline : undefined;
    const entries = await listPipelines({
      configDir: factoryDir(),
      ...(cwd !== undefined ? { repoDir: cwd } : {}),
      routeNames: settings.models.routes.map((route) => route.name),
      ...(group !== undefined && binding !== undefined ? { groupBinding: binding } : {}),
    });
    return reply(FactoryPipelineListResponse, { pipelines: entries.map(({ pipeline, source }) => ({ ...pipeline, source })) });
  }

  async function workerPools(): Promise<JsonResult> {
    const stats = await deps.workerStats();
    const pools = await readWorkerPools({ file: workersFile(), connectedWorkers: connectedWorkerIds(stats.workers) });
    return reply(FactoryWorkerPoolListResponse, { pools });
  }

  async function saveWorkerPools(request: RouteRequest): Promise<JsonResult> {
    const raw = await readBody(request, LANE_BODY_BYTES);
    if (!isRecord(raw)) throw new WorkerPoolValidationError("pools must be a list");
    const pools = validateWorkerPools(raw["pools"]);
    const saved = await writeWorkerPools(pools, { file: workersFile() });
    // A saved higher cap or a newly listed worker opens a slot a queued lane can use at once.
    deps.engine.kickQueue();
    return reply(FactoryWorkerPoolListResponse, { pools: saved });
  }

  async function selectWorker(request: RouteRequest): Promise<JsonResult> {
    const body = await readOptionalBody(request, SMALL_BODY_BYTES);
    const poolName = optionalText(body, "pool");
    const pipelineName = optionalText(body, "pipeline");
    const groupName = optionalText(body, "group");
    const rawCwd = optionalText(body, "cwd");
    // Resolved as a session's working directory is: the repository file and the selector's own directory are local.
    const cwd = rawCwd === undefined ? undefined : resolveWorkingDirectory(rawCwd);
    const settings = await deps.settings();
    const state = await deps.store.read();
    const binding = groupName !== undefined ? groupBindingOf(state, groupName) : undefined;
    let pipeline: FactoryPipeline | undefined;
    if (pipelineName !== undefined || cwd !== undefined || binding?.pipeline !== undefined) {
      pipeline = await resolvePipeline({
        ...(pipelineName !== undefined ? { name: pipelineName } : {}),
        ...(pipelineName === undefined && binding?.pipeline !== undefined ? { groupBinding: binding.pipeline } : {}),
        configDir: factoryDir(),
        ...(cwd !== undefined ? { repoDir: cwd } : {}),
        routeNames: settings.models.routes.map((route) => route.name),
      });
    }
    const pool = poolName ?? binding?.workerPool ?? pipeline?.workerPool ?? "default";
    const stats = await deps.workerStats();
    const activeLanes = occupiedLanes(state, stats.activeLanes);
    const pools = await readWorkerPools({ file: workersFile(), connectedWorkers: connectedWorkerIds(stats.workers) });
    const selection = await selectFactoryWorker({
      pools,
      pool,
      stats: stats.workers,
      activeLanes,
      settings,
      ...(cwd !== undefined ? { cwd } : {}),
      ...(deps.now !== undefined ? { now: deps.now } : {}),
      run: deps.run,
    });
    return reply(FactoryWorkerSelection, selection);
  }

  /** General Chief's one conversation: ensure it exists and answer its bounded digest. Never prompts it. */
  async function chief(): Promise<JsonResult> {
    const ensured = await deps.chief.ensure();
    return reply(FactoryChiefResponse, ensured);
  }

  /** The Agent Crew as bounded summary rows: the lanes in hand, their attempts and the live facts joined to them. */
  async function crew(): Promise<JsonResult> {
    const state = await deps.store.read();
    const settings = await deps.settings();
    const routes = settings.models.routes;
    const routeModel = (route: string): string | undefined => routes.find((each) => each.name === route)?.model;
    const records = deps.readSessions ? await deps.readSessions() : [];
    // Each lane's recorded leader session keeps its row's live facts, so its id is handed to the join by name.
    const leaderIds = state.lanes
      .map((lane) => lane.leaderSessionId)
      .filter((id): id is string => typeof id === "string" && id !== "");
    const live = collectCrewSessions({
      records,
      ...(leaderIds.length > 0 ? { leaderIds } : {}),
      ...(deps.usage !== undefined ? { usage: deps.usage } : {}),
    });
    // One memory read per active repository, reused by every row of its lane — a miss cached too, so a repository with
    // no memory file is read once. The lanes are walked in the order the crew draws them, newest first, and only as
    // many as it draws: a long factory costs at most `CREW_MAX_LANES` reads per request.
    const badges = new Map<string, CrewMemoryBadge | undefined>();
    const drawn = state.lanes
      .filter((lane) => CREW_ACTIVE_LANE_STATUSES.includes(lane.status))
      .toSorted((left, right) =>
        stampOf(right.updatedAt).localeCompare(stampOf(left.updatedAt)) || right.id.localeCompare(left.id))
      .slice(0, CREW_MAX_LANES);
    for (const lane of drawn) {
      if (badges.has(lane.repoDir)) continue;
      const memory = await readProjectMemory({ dir: memoryDir(), repo: lane.repoDir });
      badges.set(lane.repoDir, memory.updatedAt === undefined
        ? undefined
        : { repo: memory.repo, bytes: memory.bytes, updatedAt: memory.updatedAt });
    }
    return reply(FactoryCrewResponse, buildCrew({ state, now: now(), live, routeModel, memory: (repoDir) => badges.get(repoDir) }));
  }

  /** One repository's distilled project memory, or a 404 when the repository has none. */
  async function repoMemory(repo: string): Promise<JsonResult> {
    const found = await readProjectMemory({ dir: memoryDir(), repo });
    if (found.updatedAt === undefined) throw new FactoryNotFoundError(`No project memory for ${found.repo}.`);
    return reply(FactoryProjectMemoryResponse, { repo: found.repo, text: found.text, bytes: found.bytes, updatedAt: found.updatedAt });
  }

  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    const { method, path } = request;
    // The Labs gate runs before method or path is handled: while `labs.factory` is off every factory route is dormant.
    if (!path.startsWith(FACTORY_PREFIX)) return undefined;
    try {
      const settings = await deps.settings();
      if (settings.labs.factory !== true) {
        return reply(FactoryError, { error: FACTORY_DISABLED_MESSAGE, code: "factory-disabled" }, 409);
      }
    } catch (error) {
      return failure(error, "The factory settings could not be read.");
    }
    if (STATE_ROUTE.test(path)) {
      if (method !== "GET") return notAllowed();
      try {
        return reply(FactoryStateResponse, await stateResponse());
      } catch (error) {
        return failure(error, "The factory state could not be read.");
      }
    }
    if (DECISIONS_ROUTE.test(path)) {
      if (method !== "GET") return notAllowed();
      try {
        return await decisionList();
      } catch (error) {
        return failure(error, "The factory decisions could not be read.");
      }
    }
    if (DRAFT_SPEC_ROUTE.test(path)) {
      if (method !== "POST") return notAllowed();
      try {
        return await draftSpecRoute(request);
      } catch (error) {
        return failure(error, "The spec could not be drafted.");
      }
    }
    if (OUTCOMES_ROUTE.test(path)) {
      if (method !== "GET") return notAllowed();
      try {
        return await outcomes(request);
      } catch (error) {
        return failure(error, "The factory outcomes could not be read.");
      }
    }
    if (FOLLOWUPS_ROUTE.test(path)) {
      if (method !== "GET") return notAllowed();
      try {
        return await followupList(request);
      } catch (error) {
        return failure(error, "The factory follow-ups could not be read.");
      }
    }
    const promoting = PROMOTE_FOLLOWUP_ROUTE.exec(path);
    if (promoting) {
      if (method !== "POST") return notAllowed();
      try {
        return await promoteFollowup(request, decode(promoting[1]));
      } catch (error) {
        return failure(error, "The follow-up could not be promoted.");
      }
    }
    const dismissing = DISMISS_FOLLOWUP_ROUTE.exec(path);
    if (dismissing) {
      if (method !== "POST") return notAllowed();
      try {
        return await dismissFollowup(request, decode(dismissing[1]));
      } catch (error) {
        return failure(error, "The follow-up could not be dismissed.");
      }
    }
    const assigning = ASSIGN_FOLLOWUP_ROUTE.exec(path);
    if (assigning) {
      if (method !== "POST") return notAllowed();
      try {
        return await assignFollowup(request, decode(assigning[1]));
      } catch (error) {
        return failure(error, "The follow-up could not be assigned.");
      }
    }
    const dismissingDraft = DISMISS_DRAFT_ROUTE.exec(path);
    if (dismissingDraft) {
      if (method !== "POST") return notAllowed();
      try {
        return await dismissDraftRoute(request, decode(dismissingDraft[1]));
      } catch (error) {
        return failure(error, "The draft could not be dismissed.");
      }
    }
    const draft = DRAFT_ROUTE.exec(path);
    if (draft) {
      if (method !== "GET") return notAllowed();
      try {
        return await draftResponse(decode(draft[1]));
      } catch (error) {
        return failure(error, "The draft could not be read.");
      }
    }
    if (PIPELINES_ROUTE.test(path)) {
      if (method !== "GET") return notAllowed();
      try {
        return await pipelines(request);
      } catch (error) {
        return failure(error, "The factory pipelines could not be listed.");
      }
    }
    if (WORKER_POOLS_ROUTE.test(path)) {
      if (method === "GET") {
        try {
          return await workerPools();
        } catch (error) {
          return failure(error, "The worker pools could not be read.");
        }
      }
      if (method === "PUT") {
        try {
          return await saveWorkerPools(request);
        } catch (error) {
          return failure(error, "The worker pools could not be saved.");
        }
      }
      return notAllowed();
    }
    if (SELECT_WORKER_ROUTE.test(path)) {
      if (method !== "POST") return notAllowed();
      try {
        return await selectWorker(request);
      } catch (error) {
        return failure(error, "No worker could be selected.");
      }
    }
    if (LANES_ROUTE.test(path)) {
      if (method === "GET") {
        try {
          return await laneList();
        } catch (error) {
          return failure(error, "The factory lanes could not be read.");
        }
      }
      if (method !== "POST") return notAllowed();
      try {
        return await createLane(request);
      } catch (error) {
        return failure(error, "The lane could not be created.");
      }
    }
    const closing = CLOSE_LANE_ROUTE.exec(path);
    if (closing) {
      if (method !== "POST") return notAllowed();
      try {
        return await closeLane(request, decode(closing[1]));
      } catch (error) {
        return failure(error, "The lane could not be closed.");
      }
    }
    const pausing = PAUSE_LANE_ROUTE.exec(path);
    if (pausing) {
      if (method !== "POST") return notAllowed();
      try {
        return await pauseLane(request, decode(pausing[1]));
      } catch (error) {
        return failure(error, "The lane could not be paused.");
      }
    }
    const resuming = RESUME_LANE_ROUTE.exec(path);
    if (resuming) {
      if (method !== "POST") return notAllowed();
      try {
        return await resumeLane(request, decode(resuming[1]));
      } catch (error) {
        return failure(error, "The lane could not be resumed.");
      }
    }
    const steering = STEER_LANE_ROUTE.exec(path);
    if (steering) {
      if (method !== "POST") return notAllowed();
      try {
        return await steerLane(request, decode(steering[1]));
      } catch (error) {
        return failure(error, "The lane could not be steered.");
      }
    }
    const takingOver = TAKEOVER_LANE_ROUTE.exec(path);
    if (takingOver) {
      if (method !== "POST") return notAllowed();
      try {
        return await takeoverLane(request, decode(takingOver[1]));
      } catch (error) {
        return failure(error, "The lane could not be taken over.");
      }
    }
    const workers = LANE_WORKERS_ROUTE.exec(path);
    if (workers) {
      if (method !== "GET") return notAllowed();
      try {
        return await laneWorkers(decode(workers[1]));
      } catch (error) {
        return failure(error, "The lane's workers could not be read.");
      }
    }
    const answering = ANSWER_DECISION_ROUTE.exec(path);
    if (answering) {
      if (method !== "POST") return notAllowed();
      try {
        return await answerDecision(request, decode(answering[1]));
      } catch (error) {
        return failure(error, "The answer could not be recorded.");
      }
    }
    const lane = ONE_LANE_ROUTE.exec(path);
    if (lane) {
      if (method !== "GET") return notAllowed();
      try {
        return await laneResponse(decode(lane[1]));
      } catch (error) {
        return failure(error, "The lane could not be read.");
      }
    }
    if (CREW_ROUTE.test(path)) {
      if (method !== "GET") return notAllowed();
      try {
        return await crew();
      } catch (error) {
        return failure(error, "The Agent Crew telemetry could not be read.");
      }
    }
    if (CHIEF_ROUTE.test(path)) {
      if (method !== "POST") return notAllowed();
      try {
        return await chief();
      } catch (error) {
        return failure(error, "General Chief's conversation could not be opened.");
      }
    }
    const memory = MEMORY_ROUTE.exec(path);
    if (memory) {
      if (method !== "GET") return notAllowed();
      try {
        return await repoMemory(decode(memory[1]));
      } catch (error) {
        return failure(error, "The project memory could not be read.");
      }
    }
    return undefined;
  }

  return { handle, state: stateResponse };
}
