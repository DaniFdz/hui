/**
 * The Software Factory's `/__hui/factory/…` routes: the lane state snapshot and one lane in full, creating and closing a
 * lane (its pipeline, its worker and its worktree), answering a decision card, the pipelines the factory can resolve,
 * and the worker pools file with the selector that picks a worker for a lane.
 *
 * The state machine, the store, the pipelines and the worker pools are `server/factory/`. These routes only validate
 * input, gather the live facts a decision needs (Settings, the worker stats, the lane store), and map the factory's
 * typed errors to HTTP: 404 for something unknown, 409 for a conflict or a worktree with work to lose, 400 for a body
 * the factory refuses, and 503 when no worker can take a lane. Every error carries a stable `code`. A close is the one
 * mutation that also touches disk in `server/factory/worktrees.ts`, and it commits before it deletes: the worktree is
 * inspected, the lane is closed, and only then is the checkout removed, so no failed write can take a change with it.
 *
 * Three more routes read the factory's concierge and its memory: `POST /__hui/factory/chief` ensures General Chief's
 * one conversation exists and answers its bounded digest, and never prompts that conversation; `GET
 * /__hui/factory/crew` answers the Agent Crew's bounded summary rows; and `GET /__hui/factory/memory/:repo` answers one
 * repository's distilled memory file, or a 404 when it has none.
 */
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import {
  FactoryAnswerDecisionResponse,
  FactoryChiefResponse,
  FactoryCloseLaneResponse,
  FactoryCrewResponse,
  FactoryError,
  FactoryLaneResponse,
  FactoryPipelineListResponse,
  FactoryProjectMemoryResponse,
  FactoryWorkerPoolListResponse,
  FactoryWorkerSelection,
  FactoryStateResponse,
} from "../api/factory.ts";
export { routeSchemas } from "../api/factory.ts";
import type { Settings } from "../hui-settings.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";
import { FACTORY_DIR, FACTORY_MEMORY_DIR, FACTORY_WORKERS_FILE } from "../paths.ts";
import { PipelineValidationError, listPipelines, resolvePipeline } from "../factory/pipelines.ts";
import type { FactoryPipeline } from "../factory/pipelines.ts";
import {
  DEFAULT_MAX_LANES_PER_WORKER,
  WorkerPoolUnavailableError,
  WorkerPoolValidationError,
  readWorkerPools,
  selectFactoryWorker,
  validateWorkerPools,
  writeWorkerPools,
} from "../factory/worker-pools.ts";
import type { FactoryActiveLane, FactoryWorkerPool, FactoryWorkerView } from "../factory/worker-pools.ts";
import {
  FACTORY_LANE_ARTIFACT_LIMIT,
  FACTORY_PROMPT_LIMIT,
  FACTORY_TITLE_LIMIT,
  FactoryConflictError,
  FactoryNotFoundError,
  FactoryValidationError,
  groupBindingOf,
  sortDecisionQueue,
  sortFollowups,
} from "../factory/state-machine.ts";
import type { FactoryLane, FactoryLaneStatus, FactoryLaneWorktree, FactoryState } from "../factory/state-machine.ts";
import { createLaneWorktree, inspectLaneWorktree, removeLaneWorktree, WorktreeInputError } from "../factory/worktrees.ts";
import type { FactoryLaneWorktreeCreation, FactoryLaneWorktreeInspection, FactoryLaneWorktreeRemoval } from "../factory/worktrees.ts";
import type { FactoryStore } from "../factory/store.ts";
import { CREW_ACTIVE_LANE_STATUSES, CREW_MAX_LANES, buildCrew, collectCrewSessions } from "../factory/crew.ts";
import type { CrewContextWindow, CrewMemoryBadge } from "../factory/crew.ts";
import { readProjectMemory } from "../factory/memory.ts";
import type { FactoryChief } from "../factory/chief.ts";

const STATE_ROUTE = /^\/__hui\/factory\/state$/u;
const LANES_ROUTE = /^\/__hui\/factory\/lanes$/u;
const ONE_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)$/u;
const CLOSE_LANE_ROUTE = /^\/__hui\/factory\/lanes\/([^/]+)\/close$/u;
const ANSWER_DECISION_ROUTE = /^\/__hui\/factory\/decisions\/([^/]+)\/answer$/u;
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

/** The lane statuses that still occupy a worker. */
const ACTIVE_LANE_STATUSES: readonly FactoryLaneStatus[] = ["queued", "running", "waiting_decision"];

type FactoryStats = { workers: readonly FactoryWorkerView[]; activeLanes?: readonly FactoryActiveLane[] };

/** One session record the crew joins its live facts from: the narrow shape this file reads, never `SessionRecord`. */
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

export type FactoryRouteDeps = {
  store: FactoryStore;
  settings: () => Promise<Settings>;
  workerStats: () => Promise<FactoryStats>;
  /** The utility model call a free-text pool strategy makes, injected so a test never reaches a provider. */
  run: typeof runPiUtilityPrompt;
  factoryDir?: () => string;
  workersFile?: () => string;
  createWorktree?: typeof createLaneWorktree;
  /** The read-only inspection a close runs before it commits, injected so a test can stage a race. */
  inspectWorktree?: typeof inspectLaneWorktree;
  removeWorktree?: typeof removeLaneWorktree;
  now?: () => Date;
  /** General Chief's conversation: `createFactoryChief()` in services, a fake in a test. */
  chief: FactoryChief;
  /** The session records the Agent Crew joins its live facts from; absent: the crew is drawn from the store alone. */
  readSessions?: () => Promise<readonly CrewSessionRecord[]>;
  /** One live session's context bar, as `LiveSessions.currentUsage` reports it. */
  usage?: (sessionId: string) => CrewContextWindow | undefined;
  /** The distilled project memory directory; defaults to `FACTORY_MEMORY_DIR`. */
  memoryDir?: () => string;
};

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

/** Map a factory error to its HTTP answer: status, stable code and message. */
function failure(error: unknown, fallback: string): JsonResult {
  const message = error instanceof Error ? error.message : fallback;
  if (error instanceof FactoryNotFoundError) return reply(FactoryError, { error: message, code: "not-found" }, 404);
  if (error instanceof FactoryConflictError) return reply(FactoryError, { error: message, code: "conflict" }, 409);
  if (error instanceof PipelineValidationError) return reply(FactoryError, { error: message, code: "pipeline-invalid" }, 400);
  if (error instanceof WorkerPoolValidationError) return reply(FactoryError, { error: message, code: "worker-pool-invalid" }, 400);
  if (error instanceof FactoryValidationError) return reply(FactoryError, { error: message, code: "invalid-request" }, 400);
  if (error instanceof WorktreeInputError) return reply(FactoryError, { error: message, code: "worktree-invalid" }, 400);
  if (error instanceof WorkerPoolUnavailableError) return reply(FactoryError, { error: message, code: "worker-pool-unavailable" }, 503);
  return reply(FactoryError, { error: message, code: "failed" }, 500);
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

/** A lane as the state snapshot draws it: no prompt, no stage runs, and the loop total already added up. Its visits,
 * timings and transitions are aggregates, so drawing them costs the same whether the lane ran twice or a hundred
 * times. */
function laneSummary(lane: FactoryLane) {
  const loops = Object.values(lane.loopCounts).reduce((total, count) => total + (Number.isFinite(count) ? count : 0), 0);
  return {
    id: lane.id,
    title: lane.title,
    group: lane.group,
    repoDir: lane.repoDir,
    cwd: lane.cwd,
    pipelineName: lane.pipeline.name,
    status: lane.status,
    ...(lane.currentStageId !== undefined ? { currentStageId: lane.currentStageId } : {}),
    stageCount: lane.pipeline.stages.length,
    loopCount: loops,
    stageVisits: { ...lane.stageVisits },
    stageTimeMs: { ...lane.stageTimeMs },
    transitions: lane.transitions.map((transition) => ({ ...transition })),
    ...(lane.currentStageStartedAt !== undefined ? { currentStageStartedAt: lane.currentStageStartedAt } : {}),
    ...(lane.worker !== undefined ? { worker: lane.worker } : {}),
    ...(lane.workerPool !== undefined ? { workerPool: lane.workerPool } : {}),
    ...(lane.worktree !== undefined ? { worktree: { ...lane.worktree } } : {}),
    ...(lane.waitingDecisionId !== undefined ? { waitingDecisionId: lane.waitingDecisionId } : {}),
    createdAt: lane.createdAt,
    updatedAt: lane.updatedAt,
    ...(lane.closedAt !== undefined ? { closedAt: lane.closedAt } : {}),
  };
}

/** The lanes the store already holds that still occupy a worker, as worker selection reads them. */
function occupiedLanes(state: FactoryState, injected: readonly FactoryActiveLane[] | undefined): FactoryActiveLane[] {
  const active: FactoryActiveLane[] = [];
  for (const lane of state.lanes) {
    if (lane.worker !== undefined && ACTIVE_LANE_STATUSES.includes(lane.status)) {
      active.push({ worker: lane.worker, createdAt: lane.createdAt, lastAssignedAt: lane.updatedAt });
    }
  }
  return [...active, ...(injected ?? [])];
}

/** The connected worker ids the implicit `default` pool lists beside this machine. */
const connectedWorkerIds = (workers: readonly FactoryWorkerView[]): string[] =>
  workers.filter((worker) => worker.connected && worker.id !== "local").map((worker) => worker.id);

/** A worker the caller named: it must be connected and under its pool's lane cap, or the lane is refused. */
function pinnedWorker(options: {
  worker: string;
  pools: readonly FactoryWorkerPool[];
  pool: string;
  stats: readonly FactoryWorkerView[];
  activeLanes: readonly FactoryActiveLane[];
}): { id: string } {
  const view = options.stats.find((each) => each.id === options.worker || (each.name !== undefined && each.name === options.worker));
  if (!view) throw new WorkerPoolUnavailableError(`Unknown worker: ${options.worker}`);
  if (view.id !== "local" && !view.connected) throw new WorkerPoolUnavailableError(`Worker "${view.id}" is not connected.`);
  const cap = options.pools.find((each) => each.name === options.pool)?.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
  const running = options.activeLanes.filter((lane) => lane.worker === view.id || (view.name !== undefined && lane.worker === view.name)).length;
  if (running >= cap) throw new WorkerPoolUnavailableError(`Worker "${view.id}" already runs ${running} lane(s); its pool allows ${cap}.`);
  return { id: view.id };
}

/** The parts of a lane request the factory needs, validated before anything is created. */
type CreateLaneBody = {
  title: string;
  prompt: string;
  cwd: string;
  group: string;
  pipeline?: string;
  workerPool?: string;
  worker?: string;
  worktree?: boolean;
  branchName?: string;
  baseRef?: string;
};

function parseCreateLane(body: unknown): CreateLaneBody {
  if (!isRecord(body)) throw new FactoryValidationError("A lane request is required.");
  const title = trimmed(body["title"]);
  if (!title) throw new FactoryValidationError("A lane needs a title.");
  if (title.length > FACTORY_TITLE_LIMIT) throw new FactoryValidationError(`A lane title is at most ${FACTORY_TITLE_LIMIT} characters.`);
  const prompt = typeof body["prompt"] === "string" ? body["prompt"] : "";
  if (prompt.trim() === "") throw new FactoryValidationError("A lane needs a prompt.");
  if (Buffer.byteLength(prompt, "utf8") > FACTORY_PROMPT_LIMIT) {
    throw new FactoryValidationError(`A lane prompt is at most ${FACTORY_PROMPT_LIMIT} bytes.`);
  }
  const cwd = trimmed(body["cwd"]);
  if (!cwd) throw new FactoryValidationError("A lane needs a working directory.");
  const worktreeValue = body["worktree"];
  if (worktreeValue !== undefined && typeof worktreeValue !== "boolean") throw new FactoryValidationError("worktree must be true or false.");
  const pipeline = optionalText(body, "pipeline");
  const workerPool = optionalText(body, "workerPool");
  const worker = optionalText(body, "worker");
  const branchName = optionalText(body, "branchName");
  const baseRef = optionalText(body, "baseRef");
  return {
    title,
    prompt,
    cwd,
    group: optionalText(body, "group") ?? "default",
    ...(pipeline !== undefined ? { pipeline } : {}),
    ...(workerPool !== undefined ? { workerPool } : {}),
    ...(worker !== undefined ? { worker } : {}),
    ...(worktreeValue !== undefined ? { worktree: worktreeValue } : {}),
    ...(branchName !== undefined ? { branchName } : {}),
    ...(baseRef !== undefined ? { baseRef } : {}),
  };
}

export function createFactoryRoutes(deps: FactoryRouteDeps) {
  const factoryDir = (): string => (deps.factoryDir ?? (() => FACTORY_DIR))();
  const workersFile = (): string => (deps.workersFile ?? (() => FACTORY_WORKERS_FILE))();
  const createWorktree = deps.createWorktree ?? createLaneWorktree;
  const inspectWorktree = deps.inspectWorktree ?? inspectLaneWorktree;
  const removeWorktree = deps.removeWorktree ?? removeLaneWorktree;
  const memoryDir = (): string => (deps.memoryDir ?? (() => FACTORY_MEMORY_DIR))();
  const now = (): Date => (deps.now ?? (() => new Date()))();

  async function stateResponse() {
    const state = await deps.store.read();
    const lanes = state.lanes.map(laneSummary);
    const decisions = sortDecisionQueue(state.decisions);
    const followups = sortFollowups(state.followups);
    const count = (status: FactoryLaneStatus): number => lanes.filter((lane) => lane.status === status).length;
    return {
      revision: state.revision,
      lanes,
      decisions,
      followups,
      counts: {
        lanes: lanes.length,
        running: count("running"),
        waitingDecision: count("waiting_decision"),
        openDecisions: decisions.filter((decision) => decision.status === "open").length,
        completed: count("completed"),
        failed: count("failed"),
        closed: count("closed"),
      },
    };
  }

  async function laneResponse(id: string): Promise<JsonResult> {
    const state = await deps.store.read();
    const lane = state.lanes.find((each) => each.id === id);
    if (!lane) throw new FactoryNotFoundError(`Unknown factory lane: ${id}`);
    const decisions = sortDecisionQueue(state.decisions.filter((decision) => decision.laneId === id));
    const artifacts = state.artifacts.filter((artifact) => artifact.laneId === id).slice(-FACTORY_LANE_ARTIFACT_LIMIT).reverse();
    return reply(FactoryLaneResponse, { lane, decisions, artifacts });
  }

  async function createLane(request: RouteRequest): Promise<JsonResult> {
    const body = parseCreateLane(await readBody(request, LANE_BODY_BYTES));
    const settings = await deps.settings();
    const state = await deps.store.read();
    const binding = groupBindingOf(state, body.group);
    // The lane's own pipeline wins over the group's binding, which wins over the default the factory resolves.
    const pipeline: FactoryPipeline = await resolvePipeline({
      ...(body.pipeline !== undefined ? { name: body.pipeline } : {}),
      ...(body.pipeline === undefined && binding?.pipeline !== undefined ? { groupBinding: binding.pipeline } : {}),
      repoDir: body.cwd,
      configDir: factoryDir(),
      routeNames: settings.models.routes.map((route) => route.name),
    });
    const stats = await deps.workerStats();
    const activeLanes = occupiedLanes(state, stats.activeLanes);
    const pool = body.workerPool ?? binding?.workerPool ?? pipeline.workerPool ?? "default";
    const pools = await readWorkerPools({ file: workersFile(), connectedWorkers: connectedWorkerIds(stats.workers) });
    // The pool is resolved by name first, whoever picks the worker: a request naming its own worker must not slip
    // past a pool that is not there.
    const named = pools.find((each) => each.name === pool);
    if (!named) throw new WorkerPoolUnavailableError(`Unknown worker pool: ${pool}`);
    let worker: string;
    let workerPool: string;
    let maxLanesPerWorker: number;
    if (body.worker !== undefined) {
      worker = pinnedWorker({ worker: body.worker, pools, pool, stats: stats.workers, activeLanes }).id;
      workerPool = pool;
      maxLanesPerWorker = named.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
    } else {
      const selection = await selectFactoryWorker({
        pools,
        pool,
        stats: stats.workers,
        activeLanes,
        settings,
        cwd: body.cwd,
        ...(deps.now !== undefined ? { now: deps.now } : {}),
        run: deps.run,
      });
      worker = selection.worker.id;
      workerPool = selection.pool;
      // A fallback pool's cap is the one the lane it is about to hold answers to.
      maxLanesPerWorker = pools.find((each) => each.name === selection.pool)?.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
    }
    let created: FactoryLaneWorktreeCreation | undefined;
    if (pipeline.worktree && body.worktree !== false) {
      created = await createWorktree({
        repository: body.cwd,
        title: body.title,
        ...(body.branchName !== undefined ? { branchName: body.branchName } : {}),
        ...(body.baseRef !== undefined ? { baseRef: body.baseRef } : {}),
      });
    }
    const worktree: FactoryLaneWorktree | undefined = created
      ? { path: created.path, branch: created.branch, repository: body.cwd }
      : undefined;
    try {
      const lane = await deps.store.createLane({
        title: body.title,
        prompt: body.prompt,
        group: body.group,
        repoDir: body.cwd,
        cwd: created?.cwd ?? body.cwd,
        pipeline,
        worker,
        workerPool,
        maxLanesPerWorker,
        ...(worktree !== undefined ? { worktree } : {}),
      });
      return reply(FactoryLaneResponse, { lane, decisions: [], artifacts: [] });
    } catch (error) {
      // The checkout's branch must not outlive a lane that was never registered.
      if (created) await created.rollback().catch(() => undefined);
      throw error;
    }
  }

  /**
   * Close a lane, worktree and all. The order matters: the inspection is a precheck, the close is committed first and
   * only then is anything deleted. A store that refuses therefore leaves the checkout and its branch exactly as they
   * were, so a retry loses nothing; a cleanup that fails after the commit answers the closed lane with `cleanup`
   * (`removed: false`, the risks and the error) instead of a 409, so the caller can see a half-handled cleanup and
   * finish it by closing again with `force`. Cleanup fails both ways — it reports a refusal and it can throw, as
   * `removeSessionWorktree` does when git refuses to delete the branch — and both answer the same 200, because the
   * close is already on disk either way.
   */
  async function closeLane(request: RouteRequest, id: string): Promise<JsonResult> {
    const body = await readOptionalBody(request, SMALL_BODY_BYTES);
    const force = body["force"] === true;
    const state = await deps.store.read();
    const existing = state.lanes.find((lane) => lane.id === id);
    if (!existing) throw new FactoryNotFoundError(`Unknown factory lane: ${id}`);
    const worktree = existing.worktree;
    // The precheck's own read, reused by a failed cleanup so the answer describes what was decided on.
    let checked: FactoryLaneWorktreeInspection | undefined;
    if (worktree) {
      checked = await inspectWorktree({ repository: worktree.repository, path: worktree.path, branch: worktree.branch });
      // Uncommitted or unpushed work is the operator's to keep: refuse before anything is committed or removed, and
      // the answer says what was found and why nothing was touched.
      if (checked.risks.length > 0 && !force) {
        return reply(FactoryError, {
          error: "The lane's worktree has uncommitted or unpushed work.",
          code: "worktree-risk",
          risks: checked.risks,
          worktree: checked,
        }, 409);
      }
    }
    const lane = await deps.store.closeLane({ laneId: id });
    if (!worktree) return reply(FactoryCloseLaneResponse, { lane });
    let cleanup: FactoryLaneWorktreeRemoval;
    try {
      cleanup = await removeWorktree({
        repository: worktree.repository,
        path: worktree.path,
        branch: worktree.branch,
        force,
      });
    } catch (error) {
      // The lane is closed, so a removal that threw cannot make the answer a failure: it is reported as the cleanup
      // that did not finish, and closing again with `force` retries it.
      const inspection = checked
        ?? await inspectWorktree({ repository: worktree.repository, path: worktree.path, branch: worktree.branch });
      return reply(FactoryCloseLaneResponse, {
        lane,
        cleanup: {
          removed: false,
          risks: inspection.risks,
          inspection,
          error: error instanceof Error ? error.message : "Worktree cleanup failed.",
        },
      });
    }
    return reply(FactoryCloseLaneResponse, { lane, cleanup });
  }

  async function answerDecision(request: RouteRequest, id: string): Promise<JsonResult> {
    const raw = await readOptionalBody(request, SMALL_BODY_BYTES);
    const optionId = trimmed(raw["optionId"]);
    const text = trimmed(raw["text"]);
    if (optionId === undefined && text === undefined) throw new FactoryValidationError("An answer needs an option or some text.");
    const requestId = trimmed(raw["requestId"]);
    const { decision, lane } = await deps.store.answerDecision({
      decisionId: id,
      ...(optionId !== undefined ? { optionId } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
    });
    return reply(FactoryAnswerDecisionResponse, { decision, lane });
  }

  async function pipelines(request: RouteRequest): Promise<JsonResult> {
    const cwd = trimmed(request.query.get("cwd"));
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
    return reply(FactoryWorkerPoolListResponse, { pools: saved });
  }

  async function selectWorker(request: RouteRequest): Promise<JsonResult> {
    const body = await readOptionalBody(request, SMALL_BODY_BYTES);
    const poolName = optionalText(body, "pool");
    const pipelineName = optionalText(body, "pipeline");
    const groupName = optionalText(body, "group");
    const cwd = optionalText(body, "cwd");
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
    const live = collectCrewSessions({ records, ...(deps.usage !== undefined ? { usage: deps.usage } : {}) });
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
    if (STATE_ROUTE.test(path)) {
      if (method !== "GET") return notAllowed();
      try {
        return reply(FactoryStateResponse, await stateResponse());
      } catch (error) {
        return failure(error, "The factory state could not be read.");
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
