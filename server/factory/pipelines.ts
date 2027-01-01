/**
 * The Software Factory's pipelines: what a lane runs, in order, and what it is allowed to do when a stage fails.
 *
 * A pipeline is a list of stages, each naming the skill that does the work and optionally the route or the model it
 * runs on, how many times it may loop back, what the Leader hands the node to read, and how wide it may fan out. The built-in
 * `default-sdlc` always exists; user YAML files in the factory directory override a built-in of the same name, a
 * repository's `.hui/factory.yaml` overrides both, and a group binding or per-run override chooses what one lane
 * actually runs. `arena` and `fanout` are hints for the Leader's judgment, never gates: the state machine does not
 * read them, and a node decides for itself whether a fork is real. Everything here is agent-only: no browser
 * payload, no routes (a resolved entry carries its file for server-side refusals, never a route's payload). YAML is
 * snake_case on disk and camelCase in memory, and validation is strict so a typo in a pipeline file is an error
 * naming the file instead of a stage that silently does nothing. A lane stores its own copy of the pipeline it
 * started on, so the previous built-in `default-sdlc` snapshots are kept here beside the current one:
 * `isLegacyBuiltinPipeline` and `upgradeLegacyBuiltinPipeline` compare a stored pipeline to each snapshot exactly,
 * never by name, so a start-time migration or `hui doctor --fix` can upgrade a built-in lane without ever rewriting an
 * operator's own pipeline, even one that happens to be called `default-sdlc`.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, stringify } from "yaml";

import { FACTORY_PIPELINES_DIR } from "../paths.ts";

/** The pipeline every lane runs when nothing else is named. */
export const DEFAULT_PIPELINE_NAME = "default-sdlc";

/** How many times a stage may loop back by default when it does not say. */
export const DEFAULT_STAGE_MAX_RETRIES = 3;
/** The retry budget a stage may declare, inclusive. */
export const MAX_STAGE_RETRIES = 10;
/** The widest a stage may fan a unit of work out, inclusive. */
export const MAX_STAGE_FANOUT = 16;
/** The most `reads` paths one stage may name, and how long each may be. */
export const MAX_STAGE_READS = 64;
export const MAX_STAGE_READ_PATH = 500;

/** A slug: lowercase letters, digits and single dashes, as pipeline names, routes, worker pools and skills use. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/u;
/** `provider/id`, the one shape a model name takes, as `session-route.ts` reads it. */
const MODEL_ID = /^[^/\s]+\/\S+$/u;
/** The longest model name a stage may pin. */
const MAX_STAGE_MODEL = 200;
/** A stage id is a slug too, so `${stageId}->${targetId}` is a stable budget key. */
const STAGE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

/** One stage of a pipeline, in the shape the factory works with. Defaults are already applied. */
export type FactoryStage = {
  /** Unique within the pipeline; loop budgets and stage runs key on it. */
  id: string;
  /** The agent skill that does this stage's work, such as `factory-implement`. */
  skill: string;
  /** The model route name to run the stage on, when it is pinned to one. */
  route?: string;
  /** Model route names the stage may choose between (an arena or a fallback list). */
  routes?: string[];
  /** The raw `provider/id` model to run the stage on, when it is pinned to one instead of a route. Never beside
   * `route` or `routes`: a stage that names a model has no route for its Leader to pass or its Arena to cycle. */
  model?: string;
  /** The earlier or same stage a failure loops back to. */
  loopTo?: string;
  /** How many loops this stage may spend, 0..10. */
  maxRetries: number;
  /** How many units of work the stage may run at once, 1..16. A hint for the Leader's judgment, never a gate: nothing
   * here slices a node's work. */
  fanout?: number;
  /** Whether the stage runs its candidates as an arena instead of one attempt. A hint too: the Leader opens an Arena
   * whenever it judges a fork real, and no transition reads this. */
  arena?: boolean;
  /** Whether the stage runs without asking the operator anything. */
  silent?: boolean;
  /** The artifact kinds the stage is expected to record. */
  artifacts?: string[];
  /** The paths the Leader hands the node as its brief: the specifications, maps, instructions and earlier reports that
   * stage must read. Wiring only; a node reads what it is given rather than finding its own. */
  reads?: string[];
};

/** One whole pipeline: an ordered, non-empty list of stages plus how lanes running it are set up. */
export type FactoryPipeline = {
  name: string;
  description?: string;
  /** The worker pool lanes use unless a lane names its own. */
  workerPool?: string;
  /** Whether a lane checks out its own git worktree; true unless a pipeline says otherwise. */
  worktree: boolean;
  stages: FactoryStage[];
};

/** Where a pipeline definition came from, lowest precedence first. */
export type FactoryPipelineSource = "builtin" | "user" | "repo";

/** A pipeline definition together with the layer that supplied it and, for a file, the file it came from. */
export type FactoryPipelineEntry = {
  pipeline: FactoryPipeline;
  source: FactoryPipelineSource;
  /** The user or repository file that supplied this definition; absent for the built-in. */
  file?: string;
};

/** Options every validator and loader shares: the file a bad definition came from, and the routes settings knows. */
export type PipelineOptions = {
  /** Named in every error message, so a bad YAML file can be found without guessing. */
  source?: string;
  /** When given, every `route`/`routes` entry must be one of these names. */
  routeNames?: readonly string[];
};

/** A pipeline definition that cannot be used: a bad file, a bad key, a bad value or an unknown name. */
export class PipelineValidationError extends Error {
  override name = "PipelineValidationError";
}

const BUILTIN_PIPELINE: FactoryPipeline = {
  name: DEFAULT_PIPELINE_NAME,
  description: "Plan the work, implement it, verify and review it, open the pull request and shepherd it.",
  worktree: true,
  // Each stage names the same route the staff pack offers (`staff/routes.json`: planner, worker, verifier, reviewer),
  // so a fresh install's lane leader has a valid subagent route to run every node on without configuring one first.
  stages: [
    { id: "plan", skill: "factory-plan", route: "planner", loopTo: "plan", maxRetries: DEFAULT_STAGE_MAX_RETRIES, silent: true },
    { id: "implement", skill: "factory-implement", route: "worker", loopTo: "implement", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
    { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3 },
    { id: "review", skill: "factory-review", route: "reviewer", loopTo: "implement", maxRetries: 2 },
    { id: "pr", skill: "factory-pr", route: "worker", loopTo: "implement", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
    // A failed shepherd pass loops back to implement instead of ending the lane: the loop-back goes to the stage that
    // fixes the work, and the lane re-verifies, re-reviews and updates its pull request on the same branch.
    { id: "shepherd", skill: "factory-shepherd", route: "reviewer", loopTo: "implement", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
  ],
};

/**
 * The built-in `default-sdlc` as two earlier builds shipped it: one with the shepherd stage looping back to
 * implement while plan, implement and pr named no `loop_to`, and an earlier one with a shepherd stage that named no
 * `loop_to` either. A lane stores its own copy of the pipeline it started on, so every lane created before a later
 * built-in still carries one of these snapshots in the ledger. They are only ever compared as a whole, never by
 * name.
 */
const PREVIOUS_BUILTIN_PIPELINE: FactoryPipeline = {
  name: DEFAULT_PIPELINE_NAME,
  description: "Plan the work, implement it, verify and review it, open the pull request and shepherd it.",
  worktree: true,
  stages: [
    { id: "plan", skill: "factory-plan", route: "planner", maxRetries: DEFAULT_STAGE_MAX_RETRIES, silent: true },
    { id: "implement", skill: "factory-implement", route: "worker", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
    { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3 },
    { id: "review", skill: "factory-review", route: "reviewer", loopTo: "implement", maxRetries: 2 },
    { id: "pr", skill: "factory-pr", route: "worker", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
    { id: "shepherd", skill: "factory-shepherd", route: "reviewer", loopTo: "implement", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
  ],
};

/** The earliest built-in `default-sdlc`: the same stages and budgets, with no early-stage or shepherd loop. */
const LEGACY_BUILTIN_PIPELINE: FactoryPipeline = {
  name: DEFAULT_PIPELINE_NAME,
  description: "Plan the work, implement it, verify and review it, open the pull request and shepherd it.",
  worktree: true,
  stages: [
    { id: "plan", skill: "factory-plan", route: "planner", maxRetries: DEFAULT_STAGE_MAX_RETRIES, silent: true },
    { id: "implement", skill: "factory-implement", route: "worker", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
    { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3 },
    { id: "review", skill: "factory-review", route: "reviewer", loopTo: "implement", maxRetries: 2 },
    { id: "pr", skill: "factory-pr", route: "worker", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
    { id: "shepherd", skill: "factory-shepherd", route: "reviewer", maxRetries: DEFAULT_STAGE_MAX_RETRIES },
  ],
};

const LEGACY_BUILTIN_PIPELINES: readonly FactoryPipeline[] = [PREVIOUS_BUILTIN_PIPELINE, LEGACY_BUILTIN_PIPELINE];

/** A fresh copy of the built-in `default-sdlc` pipeline, so a caller can never mutate the built-in. */
export function defaultPipeline(): FactoryPipeline {
  return structuredClone(BUILTIN_PIPELINE);
}

/**
 * Whether a stored pipeline is exactly one of the previous built-in `default-sdlc` snapshots — every stage, route,
 * loop and budget alike. An operator's own pipeline named `default-sdlc` is not one, and neither is a copy of either
 * with a single field changed: the comparison is exact and never by name.
 */
export function isLegacyBuiltinPipeline(pipeline: unknown): boolean {
  return LEGACY_BUILTIN_PIPELINES.some((snapshot) => isDeepStrictEqual(pipeline, snapshot));
}

/**
 * The current built-in pipeline for a lane whose stored pipeline is exactly one of the previous built-in snapshots,
 * or `undefined` for any other pipeline. Pure: the caller decides what to do with the answer, and nothing is
 * rewritten here. A lane on the current built-in, a custom YAML pipeline and a pipeline named `default-sdlc` that is
 * not the built-in all answer `undefined`.
 */
export function upgradeLegacyBuiltinPipeline(pipeline: unknown): FactoryPipeline | undefined {
  return isLegacyBuiltinPipeline(pipeline) ? defaultPipeline() : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const TOP_LEVEL_KEYS = ["name", "description", "workerPool", "worktree", "stages"] as const;
const STAGE_KEYS = ["id", "skill", "route", "routes", "model", "loopTo", "maxRetries", "fanout", "arena", "silent", "artifacts", "reads"] as const;

/** snake_case on disk, camelCase in memory: the one mapping both directions. */
const TOP_LEVEL_YAML: Record<string, (typeof TOP_LEVEL_KEYS)[number]> = {
  name: "name",
  description: "description",
  worker_pool: "workerPool",
  worktree: "worktree",
  stages: "stages",
};
const STAGE_YAML: Record<string, (typeof STAGE_KEYS)[number]> = {
  id: "id",
  skill: "skill",
  route: "route",
  routes: "routes",
  model: "model",
  loop_to: "loopTo",
  max_retries: "maxRetries",
  fanout: "fanout",
  arena: "arena",
  silent: "silent",
  artifacts: "artifacts",
  reads: "reads",
};

function fail(message: string, source?: string): never {
  throw new PipelineValidationError(source ? `${source}: ${message}` : message);
}

function slug(value: unknown, field: string, source?: string): string {
  if (typeof value !== "string" || !SLUG.test(value)) fail(`${field} must be a lowercase slug`, source);
  return value;
}

function boundedString(value: unknown, field: string, max: number, source?: string): string {
  if (typeof value !== "string") fail(`${field} must be a string`, source);
  if (value.trim() === "") fail(`${field} must not be empty`, source);
  if (value.length > max) fail(`${field} must be at most ${max} characters`, source);
  return value;
}

function integerInRange(value: unknown, field: string, min: number, max: number, source?: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) fail(`${field} must be an integer`, source);
  if (value < min || value > max) fail(`${field} must be between ${min} and ${max}`, source);
  return value;
}

function optionalBoolean(value: unknown, field: string, source?: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") fail(`${field} must be true or false`, source);
  return value;
}

function routeList(value: unknown, routeNames: readonly string[] | undefined, field: string, source?: string): string[] {
  const list = Array.isArray(value) ? value.map((entry, index) => slug(entry, `${field}[${index}]`, source)) : fail(`${field} must be a list of route names`, source);
  if (list.length === 0) fail(`${field} must list at least one route`, source);
  if (routeNames) {
    for (const route of list) {
      if (!routeNames.includes(route)) fail(`${field} names unknown route "${route}"`, source);
    }
  }
  return list;
}

/** Strict field mapping: an unknown key is an error, because a mistyped stage key would otherwise do nothing. */
function mapKeys(
  raw: Record<string, unknown>,
  mapping: Record<string, string>,
  where: string,
  source?: string,
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const target = mapping[key];
    if (!target) fail(`unknown key "${key}" in ${where}`, source);
    mapped[target] = value;
  }
  return mapped;
}

function validateStage(
  raw: unknown,
  index: number,
  earlier: ReadonlySet<string>,
  routeNames: readonly string[] | undefined,
  source?: string,
): { stage: FactoryStage; id: string } {
  const where = `stages[${index}]`;
  if (!isRecord(raw)) fail(`${where} must be a mapping`, source);
  for (const key of Object.keys(raw)) {
    if (!(STAGE_KEYS as readonly string[]).includes(key)) fail(`unknown key "${key}" in ${where}`, source);
  }
  const keys = raw;
  if (typeof keys["id"] !== "string" || !STAGE_ID.test(keys["id"])) fail(`${where}.id must be a non-empty lowercase id`, source);
  const id = keys["id"];
  if (earlier.has(id)) fail(`${where}.id "${id}" is used twice`, source);
  const skill = slug(keys["skill"], `${where}.skill`, source);

  const stage: FactoryStage = { id, skill, maxRetries: DEFAULT_STAGE_MAX_RETRIES };
  if (keys["route"] !== undefined) {
    stage.route = slug(keys["route"], `${where}.route`, source);
    if (routeNames && !routeNames.includes(stage.route)) fail(`${where}.route names unknown route "${stage.route}"`, source);
  }
  if (keys["routes"] !== undefined) stage.routes = routeList(keys["routes"], routeNames, `${where}.routes`, source);
  if (keys["model"] !== undefined) {
    if (stage.route !== undefined || stage.routes !== undefined) {
      fail(`${where}.model cannot be set beside route or routes; name one model or the routes it may run on`, source);
    }
    const model = keys["model"];
    if (typeof model !== "string" || model.trim() === "") fail(`${where}.model must be a provider/id model name`, source);
    const trimmed = model.trim();
    if (!MODEL_ID.test(trimmed)) fail(`${where}.model must use provider/id format`, source);
    if (trimmed.length > MAX_STAGE_MODEL) fail(`${where}.model must be at most ${MAX_STAGE_MODEL} characters`, source);
    stage.model = trimmed;
  }
  if (keys["loopTo"] !== undefined) {
    const loopTo = keys["loopTo"];
    if (typeof loopTo !== "string" || loopTo.trim() === "") fail(`${where}.loop_to must be a stage id`, source);
    // Only an earlier stage, or the stage itself, may be a loop target: a loop forwards would never end.
    if (loopTo !== id && !earlier.has(loopTo)) fail(`${where}.loop_to names unknown or later stage "${loopTo}"`, source);
    stage.loopTo = loopTo;
  }
  if (keys["maxRetries"] !== undefined) {
    stage.maxRetries = integerInRange(keys["maxRetries"], `${where}.max_retries`, 0, MAX_STAGE_RETRIES, source);
  }
  if (keys["fanout"] !== undefined) {
    stage.fanout = integerInRange(keys["fanout"], `${where}.fanout`, 1, MAX_STAGE_FANOUT, source);
  }
  const arena = optionalBoolean(keys["arena"], `${where}.arena`, source);
  if (arena !== undefined) stage.arena = arena;
  const silent = optionalBoolean(keys["silent"], `${where}.silent`, source);
  if (silent !== undefined) stage.silent = silent;
  if (keys["artifacts"] !== undefined) {
    if (!Array.isArray(keys["artifacts"])) fail(`${where}.artifacts must be a list of strings`, source);
    stage.artifacts = keys["artifacts"].map((entry, at) =>
      boundedString(entry, `${where}.artifacts[${at}]`, 100, source));
  }
  if (keys["reads"] !== undefined) {
    const reads = keys["reads"];
    if (!Array.isArray(reads)) fail(`${where}.reads must be a list of paths`, source);
    if (reads.length > MAX_STAGE_READS) fail(`${where}.reads names at most ${MAX_STAGE_READS} paths`, source);
    stage.reads = reads.map((entry, at) => boundedString(entry, `${where}.reads[${at}]`, MAX_STAGE_READ_PATH, source));
  }
  return { stage, id };
}

/**
 * Validate and normalize one pipeline, in memory's camelCase shape. Defaults are applied (`worktree: true`,
 * `maxRetries: 3`), unknown keys and wrong types are errors, stage ids are unique, and a `loop_to` may only name an
 * earlier stage or the stage itself. Returns a fresh object the caller owns.
 */
export function validatePipeline(input: unknown, options: PipelineOptions = {}): FactoryPipeline {
  const { source, routeNames } = options;
  if (!isRecord(input)) fail("a pipeline must be a mapping", source);
  for (const key of Object.keys(input)) {
    if (!(TOP_LEVEL_KEYS as readonly string[]).includes(key)) fail(`unknown key "${key}" in pipeline`, source);
  }
  const name = slug(input["name"], "name", source);
  const pipeline: FactoryPipeline = { name, worktree: true, stages: [] };
  if (input["description"] !== undefined) {
    pipeline.description = boundedString(input["description"], "description", 500, source);
  }
  if (input["workerPool"] !== undefined) pipeline.workerPool = slug(input["workerPool"], "worker_pool", source);
  const worktree = optionalBoolean(input["worktree"], "worktree", source);
  if (worktree !== undefined) pipeline.worktree = worktree;
  if (!Array.isArray(input["stages"]) || input["stages"].length === 0) fail("stages must be a non-empty list", source);
  const seen = new Set<string>();
  input["stages"].forEach((raw, index) => {
    const { stage, id } = validateStage(raw, index, seen, routeNames, source);
    seen.add(id);
    pipeline.stages.push(stage);
  });
  return pipeline;
}

/** The raw snake_case YAML mapping of one pipeline into the camelCase shape `validatePipeline` reads. */
function fromYaml(source: string, label?: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (error) {
    fail(`invalid YAML: ${error instanceof Error ? error.message : String(error)}`, label);
  }
  if (!isRecord(raw)) fail("a pipeline file must hold a mapping", label);
  const mapped = mapKeys(raw, TOP_LEVEL_YAML, "pipeline", label);
  if (Array.isArray(mapped["stages"])) {
    mapped["stages"] = (mapped["stages"] as unknown[]).map((stage, index) => {
      if (!isRecord(stage)) fail(`stages[${index}] must be a mapping`, label);
      return mapKeys(stage, STAGE_YAML, `stages[${index}]`, label);
    });
  }
  return mapped;
}

/** Parse and validate one pipeline YAML document (`name`, `description?`, `worker_pool?`, `worktree?`, `stages`). */
export function parsePipelineYaml(source: string, options: PipelineOptions = {}): FactoryPipeline {
  return validatePipeline(fromYaml(source, options.source), options);
}

/** One pipeline as the snake_case YAML document `parsePipelineYaml` reads back. */
export function pipelineToYaml(pipeline: FactoryPipeline): string {
  const stages = pipeline.stages.map((stage) => ({
    id: stage.id,
    skill: stage.skill,
    ...(stage.route !== undefined ? { route: stage.route } : {}),
    ...(stage.routes !== undefined ? { routes: [...stage.routes] } : {}),
    ...(stage.model !== undefined ? { model: stage.model } : {}),
    ...(stage.loopTo !== undefined ? { loop_to: stage.loopTo } : {}),
    max_retries: stage.maxRetries,
    ...(stage.fanout !== undefined ? { fanout: stage.fanout } : {}),
    ...(stage.arena !== undefined ? { arena: stage.arena } : {}),
    ...(stage.silent !== undefined ? { silent: stage.silent } : {}),
    ...(stage.artifacts !== undefined ? { artifacts: [...stage.artifacts] } : {}),
    ...(stage.reads !== undefined ? { reads: [...stage.reads] } : {}),
  }));
  return stringify({
    name: pipeline.name,
    ...(pipeline.description !== undefined ? { description: pipeline.description } : {}),
    ...(pipeline.workerPool !== undefined ? { worker_pool: pipeline.workerPool } : {}),
    worktree: pipeline.worktree,
    stages,
  });
}

/** Where the user's pipeline files live: the configured directory's `pipelines` subdirectory, or the factory's own
 * `pipelines` directory when no config directory is given. */
export function pipelineDirectory(configDir?: string): string {
  return configDir === undefined ? FACTORY_PIPELINES_DIR : join(configDir, "pipelines");
}

/** The one pipeline a repository may carry, overriding any user or built-in definition of the same name. */
export function repoPipelineFile(repoDir: string): string {
  return join(repoDir, ".hui", "factory.yaml");
}

/** Every pipeline definition, lowest precedence first: built-in, user files in name order, then the repository file. */
async function definitions(options: {
  configDir?: string;
  repoDir?: string;
  routeNames?: readonly string[];
}): Promise<Map<string, FactoryPipelineEntry>> {
  const { routeNames } = options;
  const found = new Map<string, FactoryPipelineEntry>();
  const builtin = defaultPipeline();
  found.set(builtin.name, { pipeline: builtin, source: "builtin" });

  const directory = pipelineDirectory(options.configDir);
  let entries: string[] = [];
  try {
    entries = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.ya?ml$/u.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const file = join(directory, entry);
    const pipeline = parsePipelineYaml(await readFile(file, "utf8"), { source: file, routeNames });
    found.set(pipeline.name, { pipeline, source: "user", file });
  }

  if (options.repoDir) {
    const file = repoPipelineFile(options.repoDir);
    let source: string | undefined;
    try {
      source = await readFile(file, "utf8");
    } catch {
      source = undefined;
    }
    if (source !== undefined) {
      const pipeline = parsePipelineYaml(source, { source: file, routeNames });
      found.set(pipeline.name, { pipeline, source: "repo", file });
    }
  }
  return found;
}

/** Every pipeline the factory can resolve, in a stable order: `default-sdlc` first, then definition order. When a
 * `groupBinding` is given it must name one of them, so a binding left pointing at a deleted pipeline is reported
 * instead of silently ignored. */
export async function listPipelines(options: {
  configDir?: string;
  repoDir?: string;
  routeNames?: readonly string[];
  groupBinding?: string;
} = {}): Promise<FactoryPipelineEntry[]> {
  const found = await definitions(options);
  if (options.groupBinding !== undefined && !found.has(options.groupBinding)) {
    throw new PipelineValidationError(`Unknown pipeline bound to the group: ${options.groupBinding}`);
  }
  return [...found.values()];
}

/** Merge an inline partial pipeline over its base: top-level fields win, and a stage replaces the base stage with
 * the same id (keeping the base stage's other fields) or is appended as a new stage. */
function applyPartial(base: FactoryPipeline, partial: Partial<FactoryPipeline>): unknown {
  const merged: Record<string, unknown> = { ...base, ...partial };
  if (partial.stages !== undefined) {
    if (!Array.isArray(partial.stages)) return merged;
    merged["stages"] = partial.stages.map((stage) => {
      const baseStage = typeof stage?.id === "string" ? base.stages.find((each) => each.id === stage.id) : undefined;
      return baseStage ? { ...baseStage, ...stage } : stage;
    });
  }
  return merged;
}

/** A resolved pipeline plus the file or label a refusal names as its source. */
export type ResolvedFactoryPipeline = {
  pipeline: FactoryPipeline;
  /** A user/repository file path, `pipeline override for <chosen>`, or `built-in pipeline <chosen>`. */
  source: string;
};

/**
 * The pipeline one lane runs, chosen by the highest layer that speaks: a per-run override (a pipeline name or an
 * inline partial), then the group's binding, then an explicit name, then `default-sdlc`. Every layer is validated, so
 * an override can never produce a pipeline the factory would not have accepted from a file. The result also carries
 * the source label for a later refusal (such as a stage naming a missing node skill) without changing the browser
 * pipeline payload.
 */
export async function resolvePipelineWithSource(options: {
  name?: string;
  configDir?: string;
  repoDir?: string;
  routeNames?: readonly string[];
  groupBinding?: string;
  override?: string | Partial<FactoryPipeline>;
} = {}): Promise<ResolvedFactoryPipeline> {
  const { routeNames } = options;
  const found = await definitions(options);
  const inline = options.override !== undefined && typeof options.override !== "string" ? options.override : undefined;
  const named = typeof options.override === "string" ? options.override : undefined;
  const chosen = named ?? options.groupBinding ?? options.name ?? DEFAULT_PIPELINE_NAME;
  const entry = found.get(chosen);
  if (!entry) throw new PipelineValidationError(`Unknown pipeline: ${chosen}`);
  if (inline) {
    const source = `pipeline override for ${chosen}`;
    return {
      pipeline: validatePipeline(applyPartial(entry.pipeline, inline), {
        ...(routeNames ? { routeNames } : {}),
        source,
      }),
      source,
    };
  }
  return { pipeline: structuredClone(entry.pipeline), source: entry.file ?? `built-in pipeline ${chosen}` };
}

/** The pipeline alone, for callers that do not need to name where it came from. */
export async function resolvePipeline(options: {
  name?: string;
  configDir?: string;
  repoDir?: string;
  routeNames?: readonly string[];
  groupBinding?: string;
  override?: string | Partial<FactoryPipeline>;
} = {}): Promise<FactoryPipeline> {
  return (await resolvePipelineWithSource(options)).pipeline;
}
