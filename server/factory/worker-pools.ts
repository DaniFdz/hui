/**
 * The Software Factory's worker pools: which workers a lane may run on, how busy each may get, and which one a lane
 * actually gets.
 *
 * `workers.yaml` in the factory config directory lists named pools. A missing file means the implicit `default` pool
 * over this machine and every connected worker, so a fresh install runs without configuration. Selection is
 * deterministic for every built-in strategy and only reaches for the utility model when an operator writes their own
 * strategy text; a model's answer is never trusted blindly, because a worker that is offline, unknown or already at
 * its lane cap is refused whoever named it.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";

import { runPiUtilityPrompt } from "../runtimes/pi.ts";
import type { Settings } from "../api/settings.ts";
import { FACTORY_WORKERS_FILE } from "../paths.ts";

/** The workers file format this module reads and writes. */
export const FACTORY_WORKERS_VERSION = 1;
/** How many lanes one worker runs at once when a pool does not say. */
export const DEFAULT_MAX_LANES_PER_WORKER = 3;
/** The cap range a pool may declare, inclusive. */
export const MAX_LANES_PER_WORKER_LIMIT = 50;

/** A slug, as pool and strategy-embedded worker names use. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/u;
/** A worker id as HUI's worker registry spells it (`local`, or a configured worker's id). */
const WORKER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const MAX_STRATEGY_LENGTH = 200;

/** One named pool of workers and the strategy that picks among them. */
export type FactoryWorkerPool = {
  name: string;
  /** Worker ids in the order that breaks every tie. */
  workers: string[];
  /** `least-loaded`, `split-evenly`, `round-robin`, `pinned`, `prefer:<worker>`, or free text for the utility model. */
  strategy: string;
  /** How many active lanes one worker may hold, 1..50; 3 when absent. */
  maxLanesPerWorker?: number;
  /** Another pool to try when this one has no eligible worker. */
  fallback?: string;
};

/** What the factory knows about one worker right now. */
export type FactoryWorkerView = {
  id: string;
  name?: string;
  connected: boolean;
  cpuPercent?: number;
  memoryPercent?: number;
};

/** One lane already occupying a worker, as much as selection reads of it. */
export type FactoryActiveLane = {
  worker?: string;
  createdAt: string;
  lastAssignedAt?: string;
};

/** The worker a lane was given, and why. */
export type FactoryWorkerSelection = {
  pool: string;
  worker: { id: string; name?: string };
  strategy: string;
  reason: string;
  /** Eligible worker ids in pool order, so a caller can show what was considered. */
  candidates: string[];
  /** Whether the pool named as fallback answered instead of the requested one. */
  fallbackUsed: boolean;
};

/** A workers file or pool definition that cannot be used. */
export class WorkerPoolValidationError extends Error {
  override name = "WorkerPoolValidationError";
}

/** No pool or worker could take the lane: the pool is missing, or every worker is offline or at its cap. */
export class WorkerPoolUnavailableError extends Error {
  override name = "WorkerPoolUnavailableError";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const POOL_KEYS = ["name", "workers", "strategy", "maxLanesPerWorker", "fallback"] as const;
const POOL_YAML: Record<string, (typeof POOL_KEYS)[number]> = {
  name: "name",
  workers: "workers",
  strategy: "strategy",
  max_lanes_per_worker: "maxLanesPerWorker",
  fallback: "fallback",
};

function fail(message: string, source?: string): never {
  throw new WorkerPoolValidationError(source ? `${source}: ${message}` : message);
}

/**
 * Validate a list of pools (or a `{ pools }` object) and return fresh, normalized copies. Pool names are unique
 * slugs, every pool lists at least one distinct worker, the cap is an integer 1..50, and a `fallback` must name
 * another pool in the same file without forming a cycle.
 */
export function validateWorkerPools(input: unknown, options: { source?: string } = {}): FactoryWorkerPool[] {
  const source = options.source;
  const raw = Array.isArray(input) ? input : isRecord(input) ? input["pools"] : undefined;
  if (!Array.isArray(raw)) fail("pools must be a list", source);
  const pools: FactoryWorkerPool[] = [];
  const names = new Set<string>();
  raw.forEach((entry, index) => {
    const where = `pools[${index}]`;
    if (!isRecord(entry)) fail(`${where} must be a mapping`, source);
    for (const key of Object.keys(entry)) {
      if (!(POOL_KEYS as readonly string[]).includes(key)) fail(`${where} has unknown key "${key}"`, source);
    }
    const name = entry["name"];
    if (typeof name !== "string" || !SLUG.test(name)) fail(`${where}.name must be a lowercase slug`, source);
    if (names.has(name)) fail(`${where}.name "${name}" is used twice`, source);
    names.add(name);

    const workers = entry["workers"];
    if (!Array.isArray(workers) || workers.length === 0) fail(`${where}.workers must list at least one worker`, source);
    const seen = new Set<string>();
    const workerIds: string[] = [];
    for (const worker of workers) {
      if (typeof worker !== "string" || !WORKER_ID.test(worker)) fail(`${where}.workers has an invalid worker id`, source);
      if (seen.has(worker)) fail(`${where}.workers lists "${worker}" twice`, source);
      seen.add(worker);
      workerIds.push(worker);
    }

    const strategy = entry["strategy"];
    if (typeof strategy !== "string" || strategy.trim() === "") fail(`${where}.strategy must not be empty`, source);
    if (strategy.length > MAX_STRATEGY_LENGTH) fail(`${where}.strategy must be at most ${MAX_STRATEGY_LENGTH} characters`, source);

    const pool: FactoryWorkerPool = { name, workers: workerIds, strategy: strategy.trim(), maxLanesPerWorker: DEFAULT_MAX_LANES_PER_WORKER };
    if (entry["maxLanesPerWorker"] !== undefined) {
      const cap = entry["maxLanesPerWorker"];
      if (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > MAX_LANES_PER_WORKER_LIMIT) {
        fail(`${where}.max_lanes_per_worker must be an integer between 1 and ${MAX_LANES_PER_WORKER_LIMIT}`, source);
      }
      pool.maxLanesPerWorker = cap;
    }
    if (entry["fallback"] !== undefined) {
      const fallback = entry["fallback"];
      if (typeof fallback !== "string" || !SLUG.test(fallback)) fail(`${where}.fallback must be a pool name`, source);
      if (fallback === name) fail(`${where}.fallback must name another pool`, source);
      pool.fallback = fallback;
    }
    pools.push(pool);
  });

  for (const pool of pools) {
    if (pool.fallback === undefined) continue;
    if (!names.has(pool.fallback)) fail(`pool "${pool.name}" falls back to unknown pool "${pool.fallback}"`, source);
    // A fallback cycle would make "no eligible worker" spin instead of refusing.
    const walked = new Set<string>([pool.name]);
    let next: string | undefined = pool.fallback;
    while (next !== undefined) {
      if (walked.has(next)) fail(`pool "${pool.name}" falls back in a cycle through "${next}"`, source);
      walked.add(next);
      next = pools.find((candidate) => candidate.name === next)?.fallback;
    }
  }
  return pools;
}

/** The pool a fresh install uses: this machine first, then every connected worker, three lanes each. */
export function implicitDefaultPool(connectedWorkerIds: readonly string[] = []): FactoryWorkerPool {
  const workers = ["local", ...connectedWorkerIds.filter((id, index, all) => id !== "local" && all.indexOf(id) === index)];
  return { name: "default", workers, strategy: "least-loaded", maxLanesPerWorker: DEFAULT_MAX_LANES_PER_WORKER };
}

/** The snake_case YAML document `writeWorkerPools` writes and `readWorkerPools` reads. */
function toYaml(pools: readonly FactoryWorkerPool[]): string {
  return stringify({
    version: FACTORY_WORKERS_VERSION,
    pools: pools.map((pool) => ({
      name: pool.name,
      workers: [...pool.workers],
      strategy: pool.strategy,
      max_lanes_per_worker: pool.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER,
      ...(pool.fallback !== undefined ? { fallback: pool.fallback } : {}),
    })),
  });
}

/** Parse a workers YAML document into validated pools. */
function fromYaml(source: string, label?: string): FactoryWorkerPool[] {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (error) {
    fail(`invalid YAML: ${error instanceof Error ? error.message : String(error)}`, label);
  }
  if (!isRecord(raw)) fail("the workers file must hold a mapping", label);
  for (const key of Object.keys(raw)) {
    if (key !== "version" && key !== "pools") fail(`unknown key "${key}" in the workers file`, label);
  }
  if (raw["version"] !== FACTORY_WORKERS_VERSION) fail(`version must be ${FACTORY_WORKERS_VERSION}`, label);
  const pools = raw["pools"];
  if (!Array.isArray(pools)) fail("pools must be a list", label);
  const mapped = pools.map((entry, index) => {
    if (!isRecord(entry)) fail(`pools[${index}] must be a mapping`, label);
    const converted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry)) {
      const target = POOL_YAML[key];
      if (!target) fail(`unknown key "${key}" in pools[${index}]`, label);
      converted[target] = value;
    }
    return converted;
  });
  return validateWorkerPools(mapped, { source: label });
}

/**
 * The configured pools. A missing file is not an error: it means the implicit `default` pool over `local` and each
 * connected worker id. A file that exists but cannot be read or validated throws, naming the file.
 */
export async function readWorkerPools(options: {
  file?: string;
  connectedWorkers?: readonly string[];
} = {}): Promise<FactoryWorkerPool[]> {
  const file = options.file ?? FACTORY_WORKERS_FILE;
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [implicitDefaultPool(options.connectedWorkers ?? [])];
    throw new WorkerPoolValidationError(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return fromYaml(source, file);
}

/** Write the pools atomically (temporary file, then rename), mode 0600, creating the directory if needed. */
export async function writeWorkerPools(
  pools: readonly FactoryWorkerPool[],
  options: { file?: string; uuid?: () => string } = {},
): Promise<FactoryWorkerPool[]> {
  const file = options.file ?? FACTORY_WORKERS_FILE;
  const validated = validateWorkerPools(pools.map((pool) => ({ ...pool, workers: [...pool.workers] })));
  const temporary = `${file}.${(options.uuid ?? randomUUID)()}.tmp`;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(temporary, toYaml(validated), { mode: 0o600 });
  await rename(temporary, file);
  return validated;
}

const normalizedStrategy = (pool: FactoryWorkerPool): string => pool.strategy.trim().toLowerCase();

/** One candidate worker, with the facts both the deterministic strategies and the prompt read. */
type Candidate = {
  id: string;
  name?: string;
  view?: FactoryWorkerView;
  order: number;
  lanes: number;
  /** The most recent moment this worker was given a lane, as epoch millis; `-Infinity` when it holds none. */
  lastAssigned: number;
  cpu: number;
  memory: number;
};

function viewLookup(stats: readonly FactoryWorkerView[]): (id: string) => FactoryWorkerView | undefined {
  const byId = new Map<string, FactoryWorkerView>();
  const byName = new Map<string, FactoryWorkerView>();
  for (const view of stats) {
    byId.set(view.id, view);
    if (view.name) byName.set(view.name, view);
  }
  return (id) => {
    const found = byId.get(id) ?? byName.get(id);
    if (found) return found;
    // This machine holds lanes even before it has reported metrics.
    return id === "local" ? { id: "local", connected: true } : undefined;
  };
}

const finiteOr = (value: number | undefined, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

function latestAssignment(lanes: readonly FactoryActiveLane[]): number {
  let latest = Number.NEGATIVE_INFINITY;
  for (const lane of lanes) {
    const at = Date.parse(lane.lastAssignedAt ?? lane.createdAt);
    if (Number.isFinite(at) && at > latest) latest = at;
  }
  return latest;
}

/** Fewest active lanes, then lower CPU, then lower memory, then pool order. */
function byLeastLoaded(left: Candidate, right: Candidate): number {
  return left.lanes - right.lanes
    || left.cpu - right.cpu
    || left.memory - right.memory
    || left.order - right.order;
}

/** Fewest active lanes, then the worker whose last assignment is oldest, then pool order. */
function bySplitEvenly(left: Candidate, right: Candidate): number {
  return left.lanes - right.lanes
    || left.lastAssigned - right.lastAssigned
    || left.order - right.order;
}

function eligibleCandidates(
  pool: FactoryWorkerPool,
  stats: readonly FactoryWorkerView[],
  activeLanes: readonly FactoryActiveLane[],
): { eligible: Candidate[]; ineligible: string[] } {
  const lookup = viewLookup(stats);
  const cap = pool.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
  const eligible: Candidate[] = [];
  const ineligible: string[] = [];
  pool.workers.forEach((id, order) => {
    const view = lookup(id);
    if (!view) {
      ineligible.push(`${id} (unknown)`);
      return;
    }
    const connected = id === "local" ? true : view.connected === true;
    if (!connected) {
      ineligible.push(`${id} (offline)`);
      return;
    }
    const mine = activeLanes.filter((lane) => lane.worker === id || (view.name !== undefined && lane.worker === view.name));
    if (mine.length >= cap) {
      ineligible.push(`${id} (${mine.length}/${cap} lanes)`);
      return;
    }
    eligible.push({
      id,
      ...(view.name !== undefined ? { name: view.name } : {}),
      view,
      order,
      lanes: mine.length,
      lastAssigned: latestAssignment(mine),
      cpu: finiteOr(view.cpuPercent, Number.POSITIVE_INFINITY),
      memory: finiteOr(view.memoryPercent, Number.POSITIVE_INFINITY),
    });
  });
  return { eligible, ineligible };
}

const SELECTOR_PROMPT = [
  "You choose which worker runs one Software Factory lane.",
  "Answer with strict JSON and nothing else: {\"worker\":\"<id>\"}",
  "The worker must be one of the eligible ids listed. Choose with the operator's strategy text in mind.",
  "",
  "Eligible workers:",
].join("\n");

function candidateLines(candidates: readonly Candidate[], now: Date): string {
  return candidates.map((candidate) => {
    const parts = [
      `- id: ${candidate.id}`,
      `name: ${candidate.name ?? candidate.id}`,
      `active lanes: ${candidate.lanes}`,
      `cpu: ${Number.isFinite(candidate.cpu) ? `${Math.round(candidate.cpu)}%` : "unknown"}`,
      `memory: ${Number.isFinite(candidate.memory) ? `${Math.round(candidate.memory)}%` : "unknown"}`,
    ];
    if (Number.isFinite(candidate.lastAssigned)) {
      const hours = Math.max(0, (now.getTime() - candidate.lastAssigned) / 3_600_000);
      parts.push(`last assigned: ${hours.toFixed(1)}h ago`);
    }
    return parts.join(", ");
  }).join("\n");
}

/** Read the model's answer: a JSON object with a `worker` string, fenced or bare. */
function parseSelection(answer: string): string | undefined {
  const stripped = answer.trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "").trim();
  try {
    const parsed: unknown = JSON.parse(stripped);
    if (isRecord(parsed) && typeof parsed["worker"] === "string" && parsed["worker"].trim() !== "") {
      return parsed["worker"].trim();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function describeIneligible(pool: FactoryWorkerPool, ineligible: readonly string[]): string {
  return ineligible.length === 0
    ? `pool "${pool.name}" lists no workers`
    : `no eligible worker in pool "${pool.name}" (${ineligible.join(", ")})`;
}

async function selectFromPool(options: {
  pool: FactoryWorkerPool;
  stats: readonly FactoryWorkerView[];
  activeLanes: readonly FactoryActiveLane[];
  settings?: Pick<Settings, "models">;
  cwd?: string;
  run: typeof runPiUtilityPrompt;
  now: () => Date;
}): Promise<{ selection?: FactoryWorkerSelection; unavailable?: string }> {
  const { pool, stats, activeLanes, run, now } = options;
  const trimmedStrategy = pool.strategy.trim();
  const strategy = normalizedStrategy(pool);
  const { eligible, ineligible } = eligibleCandidates(pool, stats, activeLanes);
  if (eligible.length === 0) return { unavailable: describeIneligible(pool, ineligible) };
  const candidateIds = eligible.map((candidate) => candidate.id);

  const choose = (chosen: Candidate, reason: string): { selection: FactoryWorkerSelection } => ({
    selection: {
      pool: pool.name,
      worker: { id: chosen.id, ...(chosen.name !== undefined ? { name: chosen.name } : {}) },
      strategy,
      reason,
      candidates: candidateIds,
      fallbackUsed: false,
    },
  });

  const leastLoaded = (): Candidate => [...eligible].sort(byLeastLoaded)[0]!;

  if (strategy === "least-loaded") {
    const chosen = leastLoaded();
    return choose(chosen, `strategy "least-loaded" chose "${chosen.id}" (${chosen.lanes} active lane(s)) of ${eligible.length} eligible worker(s).`);
  }
  if (strategy === "split-evenly" || strategy === "round-robin") {
    const chosen = [...eligible].sort(bySplitEvenly)[0]!;
    return choose(chosen, `strategy "${strategy}" chose "${chosen.id}" (${chosen.lanes} active lane(s), oldest assignment first) of ${eligible.length} eligible worker(s).`);
  }
  if (strategy === "pinned") {
    const chosen = eligible[0]!;
    return choose(chosen, `strategy "pinned" chose "${chosen.id}", the first eligible worker in pool order.`);
  }
  if (strategy.startsWith("prefer:")) {
    // The `prefer:` prefix is case-insensitive, but the worker token keeps the case it was written in: worker ids
    // may carry capitals, so lowercasing it would miss them.
    const target = trimmedStrategy.slice("prefer:".length).trim();
    const exact = eligible.find((candidate) => candidate.id === target || candidate.name === target);
    const lowered = target.toLowerCase();
    const preferred = exact ?? eligible.find((candidate) =>
      candidate.id.toLowerCase() === lowered || (candidate.name !== undefined && candidate.name.toLowerCase() === lowered));
    if (preferred) return choose(preferred, `strategy "${strategy}" chose its preferred worker "${preferred.id}".`);
    const chosen = leastLoaded();
    return choose(chosen, `preferred worker "${target}" is not eligible; "least-loaded" chose "${chosen.id}" (${chosen.lanes} active lane(s)) instead.`);
  }

  // An operator's own strategy text: only here does the utility model get a say.
  const model = options.settings?.models.utility || options.settings?.models.primary || "";
  if (!model) {
    const chosen = leastLoaded();
    return choose(chosen, `no utility model is configured for strategy "${pool.strategy}"; "least-loaded" chose "${chosen.id}" instead.`);
  }
  const at = now();
  let answer: string;
  try {
    answer = await run({
      cwd: options.cwd ?? process.cwd(),
      model,
      prompt: `${SELECTOR_PROMPT}\n${candidateLines(eligible, at)}\n\nStrategy: ${pool.strategy.trim()}\n\nAnswer with the JSON only.`,
    });
  } catch (error) {
    const chosen = leastLoaded();
    return choose(chosen, `the selector model failed (${error instanceof Error ? error.message : String(error)}); "least-loaded" chose "${chosen.id}" instead.`);
  }
  const picked = parseSelection(answer);
  const chosen = picked === undefined ? undefined : eligible.find((candidate) => candidate.id === picked);
  if (!chosen) {
    const fallback = leastLoaded();
    const why = picked === undefined
      ? "its answer was not a {\"worker\":\"<id>\"} object"
      : `it named "${picked}", which is not eligible`;
    return choose(fallback, `the selector model was ignored because ${why}; "least-loaded" chose "${fallback.id}" instead.`);
  }
  return choose(chosen, `strategy "${pool.strategy.trim()}" chose "${chosen.id}" (${chosen.lanes} active lane(s)) from ${eligible.length} eligible worker(s).`);
}

/**
 * Whether a lane that found no eligible worker in `pool` may wait in its queue instead of being refused: a worker in
 * the pool or its fallback chain is known and connected, so a slot can free for it later. An unknown pool, or a chain
 * whose workers are all unknown or disconnected, answers false: nothing could ever take the lane.
 */
export function poolCanQueue(options: {
  pools: readonly FactoryWorkerPool[];
  pool?: string;
  stats: readonly FactoryWorkerView[];
}): boolean {
  const requested = options.pool ?? "default";
  const first = options.pools.find((each) => each.name === requested);
  if (!first) return false;
  const lookup = viewLookup(options.stats);
  const tried = new Set<string>();
  let pool: FactoryWorkerPool | undefined = first;
  while (pool !== undefined && !tried.has(pool.name)) {
    tried.add(pool.name);
    for (const id of pool.workers) {
      const view = lookup(id);
      if (view === undefined) continue;
      if (id === "local" || view.connected === true) return true;
    }
    const next: string | undefined = pool.fallback;
    if (next === undefined || tried.has(next)) break;
    pool = options.pools.find((candidate) => candidate.name === next);
  }
  return false;
}

/**
 * Pick the worker one lane runs on. Deterministic strategies (`least-loaded`, `split-evenly`/`round-robin`, `pinned`,
 * `prefer:<worker>`) never call `run`. Any other strategy text is a request to the utility model, whose answer must
 * name an eligible worker; a failed call, unusable answer or ineligible worker falls back to `least-loaded` with the
 * reason recorded. When the pool has no eligible worker its `fallback` pool is tried (once per pool; a cycle is
 * refused), and when nothing can take the lane `WorkerPoolUnavailableError` is thrown naming the pool and why.
 */
export async function selectFactoryWorker(options: {
  pools: readonly FactoryWorkerPool[];
  pool?: string;
  stats: readonly FactoryWorkerView[];
  activeLanes: readonly FactoryActiveLane[];
  settings?: Pick<Settings, "models">;
  cwd?: string;
  run?: typeof runPiUtilityPrompt;
  now?: () => Date;
}): Promise<FactoryWorkerSelection> {
  const requested = options.pool ?? "default";
  const first = options.pools.find((pool) => pool.name === requested);
  if (!first) throw new WorkerPoolUnavailableError(`Unknown worker pool: ${requested}`);
  const run = options.run ?? runPiUtilityPrompt;
  const now = options.now ?? (() => new Date());

  const tried = new Set<string>();
  let pool: FactoryWorkerPool | undefined = first;
  let fallbackUsed = false;
  let firstUnavailable: string | undefined;
  while (pool !== undefined && !tried.has(pool.name)) {
    tried.add(pool.name);
    const outcome = await selectFromPool({
      pool,
      stats: options.stats,
      activeLanes: options.activeLanes,
      run,
      now,
      ...(options.settings ? { settings: options.settings } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    if (outcome.selection) {
      const reason = fallbackUsed && firstUnavailable
        ? `${outcome.selection.reason} Pool "${requested}" was unavailable (${firstUnavailable}), so fallback pool "${pool.name}" answered.`
        : outcome.selection.reason;
      return { ...outcome.selection, reason, fallbackUsed };
    }
    firstUnavailable ??= outcome.unavailable;
    const next: string | undefined = pool.fallback;
    if (next === undefined || tried.has(next)) break;
    pool = options.pools.find((candidate) => candidate.name === next);
    if (pool === undefined) break;
    fallbackUsed = true;
  }
  throw new WorkerPoolUnavailableError(firstUnavailable ?? `no eligible worker in pool "${requested}"`);
}
