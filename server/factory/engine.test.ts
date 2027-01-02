/** The Software Factory engine against a temp ledger, fake sessions, git, worktrees, arena and clock: lane start,
 * the four validated tools and their refusals, operator controls, stall detection and crash recovery. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { FactoryStore } from "./store.ts";
import type { FactoryMemorySink } from "./store.ts";
import {
  FactoryWorktreeRiskError,
  chooseLaneBaseRef,
  chooseLanePipeline,
  chooseLanePool,
  chooseLaneWorktree,
  composeRecoveryPrompt,
  createFactoryEngine,
  formatCommitAge,
  leaderSessionTitle,
  storeArtifactKind,
  whenFactoryPreviewEnabled,
  type FactoryArenaPort,
  type FactoryArenaRequest,
  type FactoryArenaResult,
  type FactoryEngine,
  type FactoryGitPort,
  type FactorySessionPort,
  type FactorySessionDelivery,
  type FactoryShepherdPort,
  type FactoryShepherdWatcherInfo,
  type FactoryShepherdWatchResult,
  type FactoryTimers,
  type FactoryWorktreePort,
  type FactorySessionRecord,
  type FactoryFollowupPort,
} from "./engine.ts";
import { attemptOutputDir, composeNodeBrief, laneSpecPath } from "./leader.ts";
import { appendMemoryNotes, readProjectMemory } from "./memory.ts";
import { defaultPipeline } from "./pipelines.ts";
import { onPullRequestMerged } from "./shepherd.ts";
import type { FactoryGitHubPort, FactoryPullRequestObservation } from "./github-actions.ts";
import { stagePresentedMedia, type PresentedMedia } from "../agent-tools/presented-media.ts";
import { collectFollowups } from "./followups.ts";
import type { TaskSuggestion } from "../api/task-suggestions.ts";
import { GROUP_PROJECT_MISSING } from "../sessions/group-session-defaults.ts";
import { worktreeSlug } from "../git/branch-names.ts";
import { SessionBusyError } from "../sessions/live-sessions.ts";
import type { FactoryLane } from "./state-machine.ts";
import { FactoryValidationError, FACTORY_TITLE_LIMIT } from "./state-machine.ts";
import type { FactoryLaneBaseFetch, FactoryLaneWorktreeInspection, FactoryWorktreeRisk } from "./worktrees.ts";
import { PipelineValidationError } from "./pipelines.ts";
import { normalizeSettings, type Settings } from "../hui-settings.ts";
import type { SessionGroupConfig } from "../sessions/sessions.ts";
import { SESSION_TITLE_MAX } from "../sessions/sessions.ts";
import { WorkerPoolUnavailableError, type FactoryWorkerView } from "./worker-pools.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";

const root = await mkdtemp(join(tmpdir(), "hui-factory-engine-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const START = Date.parse("2026-03-01T12:00:00.000Z");

type Harness = Awaited<ReturnType<typeof setup>>;

type SetupOptions = {
  settings?: Settings;
  /** Whether `labs.factory` is on for this engine; on unless a test turns the preview off. */
  factoryPreview?: boolean;
  workers?: FactoryWorkerView[];
  groups?: SessionGroupConfig[];
  arena?: FactoryArenaPort;
  /** The worktree inventory recovery reads for leftover Arena candidate checkouts. */
  worktreeInventory?: () => Promise<readonly { repository: string; path: string; branch: string }[]>;
  shepherd?: FactoryShepherdPort;
  /** A real GitHub port for a test that wants one; the default answers what `gh` is told to and records every call. */
  github?: FactoryGitHubPort;
  idleBudgetMs?: number;
  /** A real follow-up collection run through the injected port, so a test can prove what reaches the ledger. */
  onCollect?: (laneId: string, store: FactoryStore) => Promise<void>;
  /** Stages a recorded screenshot's file: the real `stagePresentedMedia` under a temporary media store unless a test
   * injects its own port. */
  stageMedia?: (root: string, paths: readonly string[]) => Promise<PresentedMedia[]>;
  /** What the fake worktree port reports for the base fetch a lane's creation made. */
  baseFetch?: FactoryLaneBaseFetch;
  /** What the fake PI model catalog holds for a launch check of a stage that pins a `model:`; a harness without one
   * answers an empty catalog, which blocks nothing. */
  availableModels?: readonly string[];
  /** The store's memory sink: the real `appendMemoryNotes` unless a test injects its own, and none without it. */
  memory?: FactoryMemorySink;
};

let harnesses = 0;

async function setup(options: SetupOptions = {}) {
  harnesses += 1;
  const dir = join(root, `case-${harnesses}`);
  const factoryDir = join(dir, "factory");
  const repoDir = join(dir, "repo");
  const worktreesDir = join(dir, "worktrees");
  await mkdir(repoDir, { recursive: true });
  await mkdir(worktreesDir, { recursive: true });
  let clock = START;
  const now = () => new Date(clock);
  let seq = 0;
  const uuid = () => `id-${(seq += 1)}`;
  const store = new FactoryStore({
    file: join(dir, "factory.json"),
    now,
    uuid,
    ...(options.memory !== undefined ? { memory: options.memory } : {}),
  });

  const prompts: Array<{ sessionId: string; text: string; delivery: FactorySessionDelivery }> = [];
  const archived: string[] = [];
  const stopped: string[] = [];
  const calls: string[] = [];
  let archiveError: Error | undefined;
  const createLeaderCalls: Array<{ laneId: string; title: string; cwd: string; group: string; prompt: string }> = [];
  let leaderSeq = 0;
  let createLeaderError: Error | undefined;
  let createLeaderGate: (() => Promise<void>) | undefined;
  let promptError: { sessionId?: string; error: Error } | undefined;
  const sessions: FactorySessionPort & {
    prompts: typeof prompts;
    /** The leader conversations the engine asked the registry to archive. */
    archived: typeof archived;
    /** Conversations with a run in flight: a delivery to one of them is queued behind that run. */
    busyIds: Set<string>;
    /** Conversations holding a message queued from before, with no run streaming: their stop has no run to end. */
    queuedIds: Set<string>;
    /** Conversations HUI's own stop was asked to stop (`stopRun`). */
    stopped: string[];
    /** Every session-port call that reaches a conversation, in order: `stop:<id>` and `deliver:<id>`. */
    calls: string[];
    createLeaderCalls: typeof createLeaderCalls;
    liveIds: Set<string>;
    missingIds: Set<string>;
    /** Conversations whose registry record carries `runStartedAt`, so the session layer resumes their run itself. */
    resumesIds: Set<string>;
    records: Map<string, FactorySessionRecord>;
    setCreateLeaderError(error: Error | undefined): void;
    setCreateLeaderGate(gate: (() => Promise<void>) | undefined): void;
    setPromptError(sessionId: string | undefined, error: Error | undefined): void;
    setArchiveError(error: Error | undefined): void;
  } = {
    prompts,
    archived,
    busyIds: new Set<string>(),
    queuedIds: new Set<string>(),
    stopped,
    calls,
    createLeaderCalls,
    liveIds: new Set<string>(),
    missingIds: new Set<string>(),
    resumesIds: new Set<string>(),
    records: new Map<string, FactorySessionRecord>(),
    setCreateLeaderError(error) { createLeaderError = error; },
    setCreateLeaderGate(gate) { createLeaderGate = gate; },
    setPromptError(sessionId, error) { promptError = error === undefined ? undefined : { ...(sessionId !== undefined ? { sessionId } : {}), error }; },
    setArchiveError(error) { archiveError = error; },
    createLeader: async (input) => {
      createLeaderCalls.push(input);
      if (createLeaderGate) await createLeaderGate();
      if (createLeaderError) throw createLeaderError;
      // The real session boundary refuses a name over the registry's bound, so a title that overruns it fails here.
      if (input.title.length > SESSION_TITLE_MAX) throw new Error(`Session name is at most ${SESSION_TITLE_MAX} characters.`);
      leaderSeq += 1;
      return { id: `leader-${leaderSeq}` };
    },
    deliver: async (sessionId, text) => {
      if (promptError !== undefined && (promptError.sessionId === undefined || promptError.sessionId === sessionId)) {
        throw promptError.error;
      }
      const delivery: FactorySessionDelivery = sessions.busyIds.has(sessionId) ? "queued" : "sent";
      prompts.push({ sessionId, text, delivery });
      calls.push(`deliver:${sessionId}`);
      return delivery;
    },
    live: async (sessionId) => sessions.liveIds.has(sessionId),
    exists: async (sessionId) => !sessions.missingIds.has(sessionId),
    resumesRun: async (sessionId) => sessions.resumesIds.has(sessionId),
    sessionOf: async (sessionId) => sessions.records.get(sessionId),
    // Stopping a real conversation ends its run, so the next delivery runs now instead of queueing behind it. The
    // message already queued on an idle conversation is not a run: it stays queued and the stop answers at once.
    stopRun: async (sessionId) => {
      sessions.stopped.push(sessionId);
      sessions.calls.push(`stop:${sessionId}`);
      sessions.busyIds.delete(sessionId);
    },
    archive: async (sessionId) => {
      archived.push(sessionId);
      if (archiveError !== undefined) throw archiveError;
    },
  };

  const commits: Array<{ cwd: string; message: string }> = [];
  const commitError = { value: undefined as string | undefined };
  const git: FactoryGitPort & { commits: typeof commits; commitError: typeof commitError } = {
    commits,
    commitError,
    commitAll: async (cwd, message) => {
      commits.push({ cwd, message });
      return commitError.value !== undefined ? { error: commitError.value } : { commit: `commit-${commits.length}` };
    },
  };

  const removed: Array<{ repository: string; path: string; branch: string; force?: boolean; keepBranch?: boolean }> = [];
  /** Every `create` call's options, so a test can prove which base ref (if any) reached the worktrees port. */
  const created: Array<{ repository: string; title: string; branchName?: string; baseRef?: string; branchPrefix?: string }> = [];
  const rolledBack: string[] = [];
  let inspectResult: FactoryLaneWorktreeInspection | undefined;
  let removeError: Error | undefined;
  let wtSeq = 0;
  const cleanInspection = (options: { repository: string; path: string; branch: string }): FactoryLaneWorktreeInspection => ({
    path: options.path, branch: options.branch, repository: options.repository, dirty: false, changedFiles: [], unpushedCommits: 0, risks: [],
  });
  const worktrees: FactoryWorktreePort & {
    removed: typeof removed;
    created: typeof created;
    rolledBack: typeof rolledBack;
    setInspect(result: FactoryLaneWorktreeInspection | undefined): void;
    setRemoveError(error: Error | undefined): void;
    inspectOptions(options: { repository: string; path: string; branch: string }): FactoryLaneWorktreeInspection;
  } = {
    removed,
    created,
    rolledBack,
    setInspect(result) { inspectResult = result; },
    setRemoveError(error) { removeError = error; },
    inspectOptions: cleanInspection,
    create: async (input) => {
      created.push({ ...input });
      wtSeq += 1;
      const path = join(worktreesDir, `wt-${wtSeq}`);
      await mkdir(path, { recursive: true });
      return {
        repository: input.repository,
        branch: input.branchName ?? `factory/${input.title.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}`,
        path,
        cwd: path,
        rollback: async () => { rolledBack.push(path); },
        ...(options.baseFetch !== undefined ? { baseFetch: options.baseFetch } : {}),
      };
    },
    inspect: async (options) => inspectResult ?? cleanInspection(options),
    remove: async (options) => {
      removed.push(options);
      if (removeError) throw removeError;
      return { removed: true, risks: [] as FactoryWorktreeRisk[], inspection: inspectResult ?? cleanInspection(options) };
    },
  };

  const intervals: Array<{ handler: () => void; ms: number }> = [];
  const cleared: unknown[] = [];
  const timers: FactoryTimers = {
    setInterval: (handler, ms) => { intervals.push({ handler, ms }); return intervals.length; },
    clearInterval: (handle) => { cleared.push(handle); },
  };

  const arenaCalls: FactoryArenaRequest[] = [];
  const arenaResult: { value: FactoryArenaResult | Error } = { value: { kind: "error", message: "no arena configured" } };
  const arenaPort: FactoryArenaPort = {
    run: async (request) => {
      arenaCalls.push(request);
      if (arenaResult.value instanceof Error) throw arenaResult.value;
      return arenaResult.value;
    },
  };

  const shepherdCalls: Array<{ laneId: string; sessionId: string; prUrl: string; reportInitial?: boolean }> = [];
  const shepherdResult: { value: FactoryShepherdWatchResult | Error } = { value: { ok: true, action: "started", watcherId: "w-1" } };
  const shepherdWatcherCalls: Array<{ laneId: string; sessionId: string; prUrl: string }> = [];
  const shepherdWatcherResult: { value: FactoryShepherdWatcherInfo | Error | undefined } = { value: undefined };
  const shepherdPort: FactoryShepherdPort = {
    ensureWatcher: async ({ lane, sessionId, prUrl, reportInitial }) => {
      shepherdCalls.push({ laneId: lane.id, sessionId, prUrl, ...(reportInitial !== undefined ? { reportInitial } : {}) });
      if (shepherdResult.value instanceof Error) throw shepherdResult.value;
      return shepherdResult.value;
    },
    watcherOf: async ({ lane, sessionId, prUrl }) => {
      shepherdWatcherCalls.push({ laneId: lane.id, sessionId, prUrl });
      if (shepherdWatcherResult.value instanceof Error) throw shepherdWatcherResult.value;
      return shepherdWatcherResult.value;
    },
  };

  const githubCalls: Array<{ prUrl: string }> = [];
  const githubResult: { value: FactoryPullRequestObservation | Error } = { value: { ok: true, state: "OPEN", draft: true, merged: false } };
  const githubPort: FactoryGitHubPort = {
    observe: async (input) => {
      githubCalls.push({ ...input });
      if (githubResult.value instanceof Error) throw githubResult.value;
      return githubResult.value;
    },
  };

  const settings = options.settings ?? normalizeSettings({
    models: { routes: [{ name: "worker", model: "p/m" }, { name: "reviewer", model: "p/m" }] },
    labs: { factory: options.factoryPreview ?? true },
  });

  const skillCalls: Array<{ skill: string; repoDir: string }> = [];
  let skillOverride:
    | ((skill: string, repoDir: string) => { text: string; path: string } | undefined | Promise<{ text: string; path: string } | undefined>)
    | undefined;

  const followupCollections: string[] = [];
  let followupError: Error | undefined;
  /** How many times the launch check read the fake PI model catalog. */
  let modelCatalogReads = 0;
  const followupPort: FactoryFollowupPort = {
    collect: async (laneId) => {
      followupCollections.push(laneId);
      if (followupError !== undefined) throw followupError;
      if (options.onCollect) await options.onCollect(laneId, store);
    },
  };

  const engine: FactoryEngine = createFactoryEngine({
    store,
    settings: async () => settings,
    sessions,
    git,
    worktrees,
    workerStats: async () => ({ workers: options.workers ?? [{ id: "local", name: "gateway-host", connected: true, cpuPercent: 10 }] }),
    run: (async () => "{}") as unknown as typeof runPiUtilityPrompt,
    readNodeSkill: async (skill, repoDir) => {
      skillCalls.push({ skill, repoDir });
      if (skillOverride) return await skillOverride(skill, repoDir);
      return { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` };
    },
    readSessionGroups: async () => options.groups ?? [],
    availableModels: async () => {
      modelCatalogReads += 1;
      return options.availableModels ?? [];
    },
    ...(options.arena !== undefined ? { arena: options.arena } : { arena: arenaPort }),
    ...(options.worktreeInventory !== undefined ? { worktreeInventory: options.worktreeInventory } : {}),
    ...(options.shepherd !== undefined ? { shepherd: options.shepherd } : { shepherd: shepherdPort }),
    ...(options.github !== undefined ? { github: options.github } : { github: githubPort }),
    followups: followupPort,
    // Screenshots are staged into a temporary media store, never the operator's real one.
    stageMedia: options.stageMedia ?? ((cwd, paths) => stagePresentedMedia(cwd, paths, join(dir, "presented-media"))),
    factoryDir,
    workersFile: join(factoryDir, "workers.yaml"),
    now,
    timers,
  });

  async function writePipeline(name: string, yaml: string): Promise<void> {
    await mkdir(join(factoryDir, "pipelines"), { recursive: true });
    await writeFile(join(factoryDir, "pipelines", `${name}.yaml`), yaml, "utf8");
  }

  async function writeWorkers(yaml: string): Promise<void> {
    await mkdir(factoryDir, { recursive: true });
    await writeFile(join(factoryDir, "workers.yaml"), yaml, "utf8");
  }

  function advanceClock(ms: number): void {
    clock += ms;
  }

  function setSkills(
    fn:
      | ((skill: string, repoDir: string) => { text: string; path: string } | undefined | Promise<{ text: string; path: string } | undefined>)
      | undefined,
  ): void {
    skillOverride = fn;
  }

  function setFollowupError(error: Error | undefined): void {
    followupError = error;
  }

  return {
    engine, store, dir, factoryDir, repoDir, worktreesDir, sessions, git, worktrees, timers, intervals, cleared,
    arenaCalls, arenaResult, shepherdCalls, shepherdResult, shepherdPort, shepherdWatcherCalls, shepherdWatcherResult, githubCalls, githubResult, githubPort, settings, skillCalls, prompts, commits, removed, rolledBack,
    followupCollections, now, advanceClock, writePipeline, writeWorkers, setSkills, setFollowupError,
    modelCatalogReads: () => modelCatalogReads,
  };
}

async function startLane(harness: Harness, input: Partial<Parameters<FactoryEngine["startLane"]>[0]> = {}): Promise<FactoryLane> {
  const started = await harness.engine.startLane({
    title: "Fix the form",
    prompt: "Fix the login form and open a pull request.",
    cwd: harness.repoDir,
    group: "default",
    worktree: false,
    ...input,
  });
  return started.lane;
}

/** Write one attempt's `state.yaml` into its attempt output directory. */
async function writeManifest(harness: Harness, lane: FactoryLane, stageId: string, attempt: number, yaml: string): Promise<string> {
  const dir = attemptOutputDir(harness.factoryDir, lane.id, stageId, attempt);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "state.yaml");
  await writeFile(file, yaml, "utf8");
  return file;
}

const leaderOf = (lane: FactoryLane): string => {
  assert.ok(lane.leaderSessionId, "the lane has a recorded leader session");
  return lane.leaderSessionId!;
};

test("the pure resolvers pick the pipeline, pool and worktree with the documented precedence", () => {
  assert.equal(chooseLanePipeline({}), undefined);
  assert.equal(chooseLanePipeline({ binding: "bound", groupFactory: "grouped", request: "asked" }), "asked");
  assert.equal(chooseLanePipeline({ binding: "bound", groupFactory: "grouped" }), "grouped");
  assert.equal(chooseLanePipeline({ binding: "bound" }), "bound");

  assert.equal(chooseLanePool({}), "default");
  assert.equal(chooseLanePool({ request: "r", pipeline: "p", groupFactory: "g", binding: "b" }), "r");
  assert.equal(chooseLanePool({ pipeline: "p", groupFactory: "g", binding: "b" }), "p");
  assert.equal(chooseLanePool({ groupFactory: "g", binding: "b" }), "g");
  assert.equal(chooseLanePool({ binding: "b" }), "b");

  assert.equal(chooseLaneWorktree({ pipeline: true }), true);
  assert.equal(chooseLaneWorktree({ pipeline: true, request: false }), false);
  assert.equal(chooseLaneWorktree({ pipeline: true, groupFactory: false }), false);
  assert.equal(chooseLaneWorktree({ pipeline: false, request: true }), false);
  assert.equal(chooseLaneWorktree({ pipeline: true, request: true }), true);

  assert.equal(chooseLaneBaseRef({}), undefined);
  assert.equal(
    chooseLaneBaseRef({ request: "origin/main", group: "origin/release", repoDir: "/repo", groupRepoDir: "/repo" }),
    "origin/main",
    "the request's own base ref wins over the group's",
  );
  assert.equal(
    chooseLaneBaseRef({ group: "origin/release", repoDir: "/repo", groupRepoDir: "/repo" }),
    "origin/release",
    "the group's stored base ref applies to its own directory",
  );
  assert.equal(
    chooseLaneBaseRef({ group: "origin/release", repoDir: "/other", groupRepoDir: "/repo" }),
    undefined,
    "another directory takes no group base ref",
  );
  assert.equal(chooseLaneBaseRef({ group: "origin/release", repoDir: "/repo" }), undefined);
  assert.equal(
    chooseLaneBaseRef({ request: "  ", group: "origin/release", repoDir: "/repo", groupRepoDir: "/repo" }),
    "origin/release",
    "a blank request base ref names nothing",
  );

  assert.equal(storeArtifactKind("spec"), "plan");
  assert.equal(storeArtifactKind("log"), "test-report");
  assert.equal(storeArtifactKind("diff"), "diff");
  assert.equal(storeArtifactKind("screenshot"), "screenshot");
  assert.equal(storeArtifactKind("note"), "note");
  assert.equal(storeArtifactKind("pr"), "pr");
  assert.equal(storeArtifactKind("unknown"), undefined);
});

test("starting a lane resolves its pipeline, pool and worker, records its leader and prompts the first brief", async () => {
  const withBox: FactoryWorkerView[] = [
    { id: "local", connected: true, cpuPercent: 10 },
    { id: "box", name: "build box", connected: true, cpuPercent: 5 },
  ];
  const harness = await setup({
    workers: withBox,
    groups: [{ label: "ops", factory: { pipeline: "quick", pool: "builders", worktree: false } }],
  });
  await harness.writePipeline("quick", [
    "name: quick",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    route: worker",
    "",
  ].join("\n"));
  await harness.writeWorkers("version: 1\npools:\n  - name: builders\n    workers: [box]\n    strategy: pinned\n");

  const started = await harness.engine.startLane({
    title: "Group-bound lane",
    prompt: "Do the quick work.",
    cwd: harness.repoDir,
    group: "ops",
  });
  const lane = started.lane;
  assert.equal(lane.pipeline.name, "quick");
  assert.equal(lane.worker, "box");
  assert.equal(lane.workerPool, "builders");
  assert.equal(lane.worktree, undefined, "the group's factory default turned the worktree off");
  assert.equal(lane.status, "running");
  assert.equal(lane.leaderSessionId, "leader-1");
  assert.deepEqual(started.decisions, []);
  assert.deepEqual(started.artifacts, []);
  assert.equal(harness.sessions.createLeaderCalls.length, 1);
  assert.equal(harness.sessions.createLeaderCalls[0]!.laneId, lane.id);
  assert.equal(harness.prompts.length, 1);
  const first = harness.prompts[0]!;
  assert.equal(first.sessionId, "leader-1");
  assert.match(first.text, /stage "implement", attempt 1/u);
  assert.match(first.text, /SKILL BODY factory-implement/u);
  assert.match(first.text, new RegExp(laneSpecPath(harness.factoryDir, lane.id).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  assert.match(first.text, /Route: worker/u);
  // The brief arrives inside the leader-directed wrapper: this conversation leads the lane and delegates the node.
  assert.match(first.text, /# Lane Leader: delegate stage implement \(factory-implement\), attempt 1/u);
  assert.match(first.text, /not the node/u);
  assert.match(first.text, /do not write the node's files/u);
  assert.match(first.text, /spawn a fresh subagent with `sessions_spawn`/u);
  assert.match(first.text, /Run it on `route: "worker"`\./u, "the wrapper names the route the node runs on");
  assert.match(first.text, /End your turn after spawning/u, "the leader ends its turn and is woken by the completion event");
  assert.equal(first.text.includes("Never end the turn"), false, "no wording holds the leader in the turn");
  assert.match(first.text, /`factory_advance \{ lane, stage, reason \}`/u);
  // The full node brief travels verbatim inside the wrapper, so the header cannot pass on its own.
  const firstBrief = composeNodeBrief({
    lane: { id: lane.id, title: "Group-bound lane", repoDir: harness.repoDir, cwd: lane.cwd, specPath: laneSpecPath(harness.factoryDir, lane.id) },
    stage: { id: "implement", skill: "factory-implement", route: "worker" },
    attempt: { number: 1, outputDir: attemptOutputDir(harness.factoryDir, lane.id, "implement", 1) },
    skill: { text: "SKILL BODY factory-implement", path: "/skills/factory-implement/SKILL.md" },
    reads: [],
    route: "worker",
  });
  assert.ok(first.text.includes(firstBrief), "the delivered message carries the whole node brief verbatim");
  assert.ok(first.text.includes(`# Node brief: implement (factory-implement) — lane ${lane.id} "Group-bound lane"`));
  assert.match(first.text, /## Node skill\nSKILL BODY factory-implement/u);
  // The lane's spec file was written beside its artifacts.
  assert.equal((await harness.store.read()).lanes.length, 1);
});

test("an operator's per-node route override flows into the leader wrapper and the node brief", async () => {
  const h = await setup({
    settings: normalizeSettings({
      models: { routes: [{ name: "worker", model: "p/m" }, { name: "reviewer", model: "p/m" }] },
      labs: { factory: true },
      factory: { nodeRoutes: { implement: "reviewer" } },
    }),
  });
  await h.writePipeline("overridden", [
    "name: overridden",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    route: worker",
    "",
  ].join("\n"));
  await startLane(h, { pipeline: "overridden", group: "default" });
  const delivered = h.prompts[h.prompts.length - 1]!;
  assert.match(delivered.text, /Run it on `route: "reviewer"`\./u, "the wrapper names the override, not the stage's own route");
  assert.equal(delivered.text.includes('`route: "worker"`'), false, "the pipeline's route does not leak past the override");
  assert.match(delivered.text, /Route: reviewer/u, "the node brief carries the overridden route");
});

/** A harness with one session group `ops` whose own directory is the lane's repository, and `baseRef` stored on it
 * when a test gives one. The group is added after `setup` so it can name the harness's own resolved repository. */
async function groupRepoHarness(baseRef: string | undefined): Promise<Harness> {
  const groups: SessionGroupConfig[] = [];
  const harness = await setup({ groups });
  groups.push({ label: "ops", cwd: harness.repoDir, ...(baseRef !== undefined ? { baseRef } : {}) });
  return harness;
}

test("a lane's worktree base is the request's, else the group's for its own directory, else nothing", async () => {
  const fromGroup = await groupRepoHarness("origin/release");
  await startLane(fromGroup, { group: "ops", worktree: true });
  assert.equal(
    fromGroup.worktrees.created.at(-1)?.baseRef,
    "origin/release",
    "the group's stored baseRef reaches the worktrees port when the lane is cut from the group's own directory",
  );

  const requested = await groupRepoHarness("origin/release");
  await startLane(requested, { group: "ops", worktree: true, baseRef: "origin/main" });
  assert.equal(requested.worktrees.created.at(-1)?.baseRef, "origin/main", "the request's baseRef beats the group's");

  // A group's Git choices describe its own directory, so a lane cut from another folder takes neither base ref.
  const elsewhere = await groupRepoHarness("origin/release");
  await startLane(elsewhere, { group: "ops", worktree: true, cwd: elsewhere.dir });
  const elsewhereCreate = elsewhere.worktrees.created.at(-1);
  assert.ok(elsewhereCreate !== undefined, "the lane cut from another directory still created its worktree");
  assert.equal(elsewhereCreate.baseRef, undefined, "another directory gets no group base ref");

  const unnamed = await groupRepoHarness(undefined);
  await startLane(unnamed, { group: "ops", worktree: true });
  assert.equal(
    unnamed.worktrees.created.at(-1) === undefined ? true : "baseRef" in unnamed.worktrees.created.at(-1)!,
    false,
    "neither layer naming one leaves the base to the worktrees layer, which cuts the lane from the remote default",
  );
});

test("commit age formatting reports days, hours and minutes and clamps future dates to zero", () => {
  const now = new Date("2026-03-01T12:00:00.000Z");
  assert.equal(formatCommitAge("2026-02-27T09:00:00.000Z", now), "2 days 3 hours");
  assert.equal(formatCommitAge("2026-03-01T11:05:00.000Z", now), "55 minutes");
  assert.equal(formatCommitAge("2026-03-02T00:00:00.000Z", now), "0 minutes");
  assert.equal(formatCommitAge("not a date", now), undefined);
});

test("a failed base fetch is recorded as a lane note with the local commit and its age", async () => {
  const h = await setup({
    baseFetch: {
      attempted: true,
      ok: false,
      baseRef: "origin/main",
      remote: "origin",
      branch: "main",
      error: "fatal: unable to access remote",
      commit: "abc1234",
      committedAt: "2026-02-27T09:00:00.000Z",
    },
  });
  const started = await startLane(h, { worktree: undefined });
  assert.equal(started.status, "running");
  assert.equal(h.worktrees.created.length, 1, "the worktree port's baseFetch reached the engine through the created lane");
  const note = (await h.store.read()).artifacts.find(
    (artifact) => artifact.kind === "note" && artifact.label === "Base branch could not be fetched",
  );
  assert.ok(note, "the failed fetch is noted in the lane");
  const content = note!.content ?? "";
  assert.match(content, /origin\/main/u);
  assert.match(content, /remote origin/u);
  assert.match(content, /branch main/u);
  assert.match(content, /fatal: unable to access remote/u);
  assert.match(content, /commit abc1234/u);
  assert.match(content, /2026-02-27T09:00:00\.000Z/u);
  assert.match(content, /2 days 3 hours old/u, "the age is relative to the engine clock");
  assert.equal(h.now().toISOString(), "2026-03-01T12:00:00.000Z");
});

test("a local base branch behind its upstream records a behind note naming the branch, commit and age", async () => {
  const h = await setup({
    baseFetch: {
      attempted: true,
      ok: true,
      baseRef: "main",
      remote: "origin",
      branch: "main",
      localBranch: "main",
      behind: { localBranch: "main", upstream: "origin/main", commits: 3 },
      commit: "abc1234",
      committedAt: "2026-02-27T09:00:00.000Z",
    },
  });
  const started = await startLane(h, { worktree: undefined, baseRef: "main" });
  assert.equal(started.status, "running");
  assert.equal(h.worktrees.created.length, 1, "the lane cut a worktree and its baseFetch reached the engine");
  const artifacts = (await h.store.read()).artifacts;
  const note = artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Base branch is behind its upstream");
  assert.ok(note, "the divergence is noted in the lane");
  const content = note!.content ?? "";
  assert.match(content, /Local branch main/u);
  assert.match(content, /3 commits behind its upstream origin\/main/u);
  assert.match(content, /commit abc1234/u);
  assert.match(content, /2026-02-27T09:00:00\.000Z/u);
  assert.match(content, /2 days 3 hours old/u, "the age is relative to the engine clock");
  assert.match(content, /local branch was not moved/u);
  assert.equal(artifacts.some((artifact) => artifact.label === "Base branch could not be fetched"), false);
  assert.equal(h.now().toISOString(), "2026-03-01T12:00:00.000Z");
});

test("a lane with no base fetch note records none for a lane without a worktree, a clean fetch, an ahead local base or a clean cut from its upstream", async () => {
  const baseNotes = async (harness: Harness) => (await harness.store.read()).artifacts.filter(
    (artifact) => artifact.kind === "note" && (artifact.label === "Base branch could not be fetched" || artifact.label === "Base branch is behind its upstream"),
  );
  const plain = await setup();
  await startLane(plain, { worktree: false });
  assert.equal(plain.worktrees.created.length, 0, "the no-worktree lane cuts no checkout");
  assert.deepEqual(await baseNotes(plain), []);

  const fetched = await setup({
    baseFetch: { attempted: true, ok: true, baseRef: "origin/main", remote: "origin", branch: "main" },
  });
  await startLane(fetched, { worktree: undefined });
  assert.equal(fetched.worktrees.created.length, 1, "a successful baseFetch reaches the engine through a created worktree");
  assert.equal((await fetched.store.read()).artifacts.some((artifact) => artifact.kind === "note"), false);
  assert.deepEqual(await baseNotes(fetched), []);

  const ahead = await setup({
    baseFetch: { attempted: true, ok: true, baseRef: "main", remote: "origin", branch: "main", localBranch: "main" },
  });
  await startLane(ahead, { worktree: undefined, baseRef: "main" });
  assert.equal(ahead.worktrees.created.length, 1);
  assert.deepEqual(await baseNotes(ahead), [], "an ahead-only local base branch earns no note");

  const cleanBehind = await setup({
    baseFetch: {
      attempted: true,
      ok: true,
      baseRef: "main",
      remote: "origin",
      branch: "main",
      localBranch: "main",
      usedRef: "origin/main",
    },
  });
  await startLane(cleanBehind, { worktree: undefined, baseRef: "main" });
  assert.equal(cleanBehind.worktrees.created.length, 1);
  assert.deepEqual(await baseNotes(cleanBehind), [], "a local branch with no commits of its own cut from its upstream earns no note");
});

test("a base fetch note that cannot be recorded never fails the started lane", async () => {
  const h = await setup({
    baseFetch: {
      attempted: true,
      ok: false,
      baseRef: "origin/main",
      remote: "origin",
      branch: "main",
      error: "fatal: unable to access remote",
      commit: "abc1234",
      committedAt: "2026-02-27T09:00:00.000Z",
    },
  });
  const record = h.store.recordArtifact.bind(h.store);
  h.store.recordArtifact = async (input) => {
    if (input.kind === "note" && input.label === "Base branch could not be fetched") throw new Error("store offline");
    return record(input);
  };
  const started = await startLane(h, { worktree: undefined });
  assert.equal(started.status, "running");
  assert.equal((await h.store.read()).lanes.length, 1);
});

test("a lane whose pipeline names a missing node skill is refused before any lane, worktree or leader exists", async () => {
  const h = await setup();
  const file = join(h.repoDir, ".hui", "factory.yaml");
  await mkdir(join(h.repoDir, ".hui"), { recursive: true });
  await writeFile(file, [
    "name: default-sdlc",
    "worktree: false",
    "stages:",
    "  - id: a",
    "    skill: factory-typo",
    "",
  ].join("\n"));
  h.setSkills((skill) => skill === "factory-typo" ? undefined : { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` });
  await assert.rejects(
    () => h.engine.startLane({ title: "Typo skill", prompt: "Do it.", cwd: h.repoDir, group: "default", worktree: true }),
    (error: unknown) => {
      assert.ok(error instanceof PipelineValidationError);
      assert.equal(error.name, "PipelineValidationError");
      assert.ok(error.message.includes(file), `the refusal names the pipeline file: ${error.message}`);
      assert.match(error.message, /stages\[0\]\.skill names unknown node skill "factory-typo" for stage "a"/u);
      return true;
    },
  );
  const state = await h.store.read();
  assert.equal(state.lanes.length, 0, "no lane is recorded");
  assert.equal(h.worktrees.created.length, 0, "no worktree is cut");
  assert.equal(h.sessions.createLeaderCalls.length, 0, "no leader conversation opens");
  assert.equal(h.prompts.length, 0, "nothing is delivered");
});

test("several missing stage skills are listed in one launch refusal", async () => {
  const h = await setup();
  const file = join(h.repoDir, ".hui", "factory.yaml");
  await mkdir(join(h.repoDir, ".hui"), { recursive: true });
  await writeFile(file, [
    "name: default-sdlc",
    "worktree: false",
    "stages:",
    "  - id: a",
    "    skill: factory-typo",
    "  - id: b",
    "    skill: another-typo",
    "",
  ].join("\n"));
  h.setSkills((skill) => skill.endsWith("-typo")
    ? undefined
    : { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` });
  await assert.rejects(
    () => h.engine.startLane({ title: "Two typos", prompt: "Do it.", cwd: h.repoDir, group: "default", worktree: false }),
    (error: unknown) => {
      assert.ok(error instanceof PipelineValidationError);
      assert.ok(error.message.includes(file));
      assert.match(error.message, /stages\[0\]\.skill names unknown node skill "factory-typo" for stage "a"/u);
      assert.match(error.message, /stages\[1\]\.skill names unknown node skill "another-typo" for stage "b"/u);
      return true;
    },
  );
  assert.equal((await h.store.read()).lanes.length, 0);
});

test("a stage skill that vanishes after launch still falls back in a later brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  h.setSkills((skill) => skill === "factory-implement"
    ? undefined
    : { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` });
  const result = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "The plan is sound." });
  assert.equal(result.ok, true);
  assert.deepEqual(result.nextBrief, { delivered: true, delivery: "sent" });
  const delivered = h.prompts.at(-1)!;
  assert.equal(delivered.sessionId, leader);
  assert.match(delivered.text, /the node skill "factory-implement" was not found under FACTORY_DIR\/pipelines\/skills/u);
});

test("starting a lane cuts a worktree by default and rolls it back when the store refuses the lane", async () => {
  const h = await setup();
  const started = await startLane(h, { worktree: undefined });
  assert.ok(started.worktree, "the default pipeline checks out a worktree");
  assert.match(started.worktree!.branch, /^factory\//u);
  assert.equal(started.cwd, started.worktree!.path);

  const second = await setup();
  const originalCreate = second.store.createLane.bind(second.store);
  second.store.createLane = async () => { throw new Error("disk full"); };
  await assert.rejects(
    () => second.engine.startLane({ title: "Doomed", prompt: "Will not persist.", cwd: second.repoDir, group: "default" }),
    /disk full/u,
  );
  assert.equal(second.rolledBack.length, 1, "the checkout is rolled back when the lane record is refused");
  assert.equal(second.sessions.createLeaderCalls.length, 0);
  second.store.createLane = originalCreate;
});

/** Run `body` with the home folder pointed at `home`, as the logged-in operator's would be. */
async function withHome(home: string, body: () => Promise<void>): Promise<void> {
  const previous = process.env["HOME"];
  process.env["HOME"] = home;
  try {
    await body();
  } finally {
    if (previous === undefined) delete process.env["HOME"];
    else process.env["HOME"] = previous;
  }
}

test("a lane started in a folder the picker displays as `~/…/` works in that directory", async () => {
  const h = await setup();
  const home = join(h.dir, "home");
  const repo = join(home, "Projects", "HUI");
  await mkdir(repo, { recursive: true });
  await withHome(home, async () => {
    // The Folder picker suggests display paths: a `~` for the home folder and a trailing slash on the directory.
    const cut = await startLane(h, { cwd: "~/Projects/HUI/", worktree: undefined });
    assert.equal(cut.repoDir, repo, "the lane records the directory the `~` stands for");
    assert.equal(cut.worktree!.repository, repo, "the worktree is cut from that directory, not from the display path");

    const shared = await startLane(h, { cwd: "~/Projects/HUI/" });
    assert.equal(shared.repoDir, repo);
    assert.equal(shared.cwd, repo, "a lane with no worktree works in the resolved directory");
    assert.equal(h.sessions.createLeaderCalls.at(-1)?.cwd, repo, "the leader conversation opens there");
  });
});

test("a group's Factory repository written as `~/…/` resolves the same way", async () => {
  const h = await setup({ groups: [{ label: "ops", cwd: "/elsewhere", factory: { cwd: "~/Projects/HUI/", worktree: false } }] });
  const home = join(h.dir, "home");
  const repo = join(home, "Projects", "HUI");
  await mkdir(repo, { recursive: true });
  await withHome(home, async () => {
    const started = await h.engine.startLane({ title: "Group folder", prompt: "Do the quick work.", group: "ops" });
    assert.equal(started.lane.repoDir, repo, "the group's Factory default wins over the group's own directory and is resolved");
    assert.equal(started.lane.cwd, repo);
  });
});

test("a repository directory that is not there is refused before a worker or a worktree exists", async () => {
  const h = await setup();
  const missing = join(h.dir, "no-such-repo");
  const error = await h.engine.startLane({ title: "Typo", prompt: "Fix it.", cwd: missing, group: "default" })
    .then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof FactoryValidationError, "the refusal is the request's own, not a bare realpath failure");
  assert.equal(error.message, `No such directory: ${missing}`);
  assert.equal((await h.store.read()).lanes.length, 0, "no lane is recorded");
  assert.equal(h.sessions.createLeaderCalls.length, 0, "no leader conversation is opened");
});

test("a lane whose leader conversation cannot be started waits on an escalation card naming the failure", async () => {
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("the Durable store refused the conversation"));
  const started = await h.engine.startLane({ title: "No leader", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  assert.equal(started.lane.status, "waiting_decision");
  assert.equal(started.lane.leaderSessionId, undefined);
  const state = await h.store.read();
  assert.equal(state.lanes.length, 1, "the lane stays recorded with its card");
  const card = state.decisions.find((decision) => decision.laneId === started.lane.id);
  assert.ok(card);
  assert.equal(card!.kind, "escalation");
  assert.match(card!.impact.detail, /leader conversation could not be started: the Durable store refused the conversation/u);
});

test("a lane titled at the Factory's own bound still opens a leader conversation the session registry accepts", async () => {
  const h = await setup();
  const title = "t".repeat(FACTORY_TITLE_LIMIT);
  const started = await startLane(h, { title, worktree: false });
  assert.equal(started.status, "running", "the long title does not cost the lane its leader");
  assert.equal(started.title, title, "the lane keeps its own title");
  assert.equal(started.leaderSessionId, "leader-1");
  const leaderTitle = h.sessions.createLeaderCalls[0]!.title;
  assert.ok(leaderTitle.length <= SESSION_TITLE_MAX, `${leaderTitle.length} characters exceeds the session bound`);
  assert.ok(leaderTitle.startsWith("Factory lane: "), leaderTitle);
  assert.ok(leaderTitle.endsWith("…"), "the whole name is clipped, prefix included");
  assert.equal(leaderTitle.length, SESSION_TITLE_MAX, "the clip spends the bound rather than falling short");
  assert.equal(leaderSessionTitle(title), leaderTitle);
});

test("answering the leader-failure card with retry opens the leader from the stage brief", async () => {
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("the Durable store refused the conversation"));
  const started = await h.engine.startLane({ title: "Retry the leader", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  assert.equal(started.lane.status, "waiting_decision");
  const card = (await h.store.read()).decisions.find((decision) => decision.laneId === started.lane.id)!;
  assert.ok(card);

  // A retry the session boundary still refuses escalates again rather than leaving the lane running and silent.
  const refused = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(refused.decision.status, "answered", "the answer itself is never lost");
  assert.equal(refused.lane.status, "waiting_decision", "the lane is back on a card, not running with no leader");
  assert.equal(refused.delivery?.delivered, false);
  assert.match(refused.delivery?.error ?? "", /the Durable store refused the conversation/u);
  assert.equal(h.sessions.createLeaderCalls.length, 2, "the retry tried to open the conversation again");
  const retried = (await h.store.read()).decisions.find(
    (decision) => decision.laneId === started.lane.id && decision.status === "open",
  );
  assert.ok(retried, "a fresh escalation card names the failure");
  assert.equal(retried!.kind, "escalation");
  assert.match(retried!.impact.detail, /leader conversation could not be started: the Durable store refused the conversation/u);
  assert.equal(h.prompts.length, 0, "nothing was told to a conversation that does not exist");

  // Once the conversation can be opened, the next retry opens it and delivers that stage's brief into it.
  h.sessions.setCreateLeaderError(undefined);
  const answered = await h.engine.answerDecision(retried!.id, { optionId: "retry" });
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.lane.leaderSessionId, "leader-1", "the lane now has the leader it never had");
  assert.deepEqual(answered.delivery, { delivered: true, sessionId: "leader-1" });
  assert.equal(h.prompts.length, 1);
  assert.equal(h.prompts[0]!.sessionId, "leader-1");
  assert.match(h.prompts[0]!.text, /stage "plan", attempt 1/u);
  assert.equal(h.sessions.createLeaderCalls.length, 3);
  assert.equal(h.sessions.createLeaderCalls[2]!.prompt, h.prompts[0]!.text, "the leader opens on the brief it was delivered");
});

test("answering Retry on a Lane stalled card stops the busy leader's run before delivering the brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leaderId = leaderOf(lane);
  h.prompts.length = 0;
  h.sessions.calls.length = 0;

  // The guard's stalled card waits while the leader is still stuck inside its own run.
  const card = await h.store.raiseDecision({
    laneId: lane.id,
    stageId: lane.currentStageId ?? "plan",
    kind: "escalation",
    priority: 10,
    impact: { headline: "Lane stalled", detail: "The lane's leader has been quiet for 16 minutes." },
    options: [
      { id: "retry", label: "Retry the stage", recommended: true, description: "Re-enter the leader with the current stage's brief." },
      { id: "abort", label: "Close the lane", description: "Stop the lane and dismiss its open cards." },
    ],
    whatChanged: "The lane's leader has been quiet for 16 minutes.",
    whyBlocked: "The Lane Leader recorded no progress, so the lane is waiting on the operator.",
    recommendation: "Inspect the leader's conversation, then retry the stage.",
    freeText: true,
  });
  assert.equal((await h.store.read()).lanes.find((each) => each.id === lane.id)?.waitingDecisionId, card.id);
  h.sessions.busyIds.add(leaderId);

  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.deepEqual(h.sessions.stopped, [leaderId], "HUI stopped the leader's own run, once");
  assert.deepEqual(h.sessions.calls, [`stop:${leaderId}`, `deliver:${leaderId}`], "the stop precedes the brief delivery");
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.delivery?.delivered, true);
  assert.equal(h.prompts.length, 1);
  assert.equal(h.prompts[0]!.sessionId, leaderId);
  assert.equal(h.prompts[0]!.delivery, "sent", "the brief runs on the now-idle leader instead of queueing behind the stuck command");
  assert.match(h.prompts[0]!.text, /stage "plan", attempt 1/u);
});

test("Retry on a Lane stalled card still delivers the brief when the leader is idle with a queued message", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leaderId = leaderOf(lane);
  h.prompts.length = 0;
  h.sessions.calls.length = 0;
  const card = await h.store.raiseDecision({
    laneId: lane.id,
    stageId: lane.currentStageId ?? "plan",
    kind: "escalation",
    priority: 10,
    impact: { headline: "Lane stalled", detail: "The lane's leader has been quiet for 30 minutes." },
    options: [
      { id: "retry", label: "Retry the stage", recommended: true },
      { id: "abort", label: "Close the lane" },
    ],
    whatChanged: "The lane's leader has been quiet for 30 minutes.",
    whyBlocked: "The Lane Leader recorded no progress, so the lane is waiting on the operator.",
    recommendation: "Inspect the leader's conversation, then retry the stage.",
    freeText: true,
  });
  // Idle: nothing is streaming, and one message already waits in its queue.
  h.sessions.queuedIds.add(leaderId);

  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.deepEqual(h.sessions.stopped, [leaderId]);
  assert.deepEqual(h.sessions.calls, [`stop:${leaderId}`, `deliver:${leaderId}`]);
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.delivery?.delivered, true, "the brief reaches the idle leader");
  assert.equal(h.prompts.length, 1);
  assert.equal(h.prompts[0]!.delivery, "sent", "the brief runs now instead of queueing behind the queued message");
  assert.equal(h.sessions.queuedIds.has(leaderId), true, "the message already queued is left where it is");
});

test("concurrent entries on a leaderless lane create one leader session and deduplicate identical failure cards", async () => {
  // Part 1: two concurrent entries share a single createLeader call and one leaderSessionId.
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("initial store failure"));
  const started = await h.engine.startLane({ title: "Concurrent leader", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  const card = (await h.store.read()).decisions.find((decision) => decision.laneId === started.lane.id)!;
  assert.equal(h.sessions.createLeaderCalls.length, 1);

  h.sessions.setCreateLeaderError(undefined);
  let onEnteredCreateLeader!: () => void;
  const enteredCreateLeader = new Promise<void>((resolve) => { onEnteredCreateLeader = resolve; });
  let releaseCreateLeader!: () => void;
  const createLeaderGate = new Promise<void>((resolve) => { releaseCreateLeader = resolve; });
  h.sessions.setCreateLeaderGate(async () => {
    onEnteredCreateLeader();
    await createLeaderGate;
  });

  // The concurrent entry composes its own brief while the leader creation is held: its skill read is the last read a
  // brief waits on, so holding it there keeps the entry inside its compose until the test lets it run on.
  let onSecondBrief!: () => void;
  const secondBrief = new Promise<void>((resolve) => { onSecondBrief = resolve; });
  let releaseSecondBrief!: () => void;
  const secondBriefGate = new Promise<void>((resolve) => { releaseSecondBrief = resolve; });
  let skillReads = 0;
  h.setSkills(async (skill) => {
    skillReads += 1;
    if (skillReads === 2) {
      onSecondBrief();
      await secondBriefGate;
    }
    return { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` };
  });

  const retryPromise = h.engine.answerDecision(card.id, { optionId: "retry" });
  await enteredCreateLeader;
  const concurrentEntry = h.engine.enterLane(started.lane.id, { reason: "decision" });
  await secondBrief;
  releaseSecondBrief();
  // The held entry has only microtasks left before it joins the in-flight creation; one turn lets them run.
  await new Promise<void>((resolve) => { setImmediate(resolve); });
  releaseCreateLeader();

  const [answered, entered] = await Promise.all([retryPromise, concurrentEntry]);
  assert.equal(h.sessions.createLeaderCalls.length, 2, "concurrent entries share one createLeader call");
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.lane.leaderSessionId, "leader-1");
  assert.equal(entered.sessionId, "leader-1");
  assert.equal((await h.store.read()).lanes.find((each) => each.id === started.lane.id)?.leaderSessionId, "leader-1");

  // Part 2: concurrent failures raise one open escalation card, while a retry after answering still raises a fresh one.
  const h2 = await setup();
  h2.sessions.setCreateLeaderError(new Error("store offline"));
  const started2 = await h2.engine.startLane({ title: "Concurrent failure", prompt: "Fix it.", cwd: h2.repoDir, group: "default", worktree: false });
  const card2 = (await h2.store.read()).decisions.find((decision) => decision.laneId === started2.lane.id)!;

  let onEnteredFail!: () => void;
  const enteredFail = new Promise<void>((resolve) => { onEnteredFail = resolve; });
  let releaseFail!: () => void;
  const failGate = new Promise<void>((resolve) => { releaseFail = resolve; });
  h2.sessions.setCreateLeaderGate(async () => {
    onEnteredFail();
    await failGate;
  });

  let onSecondFailBrief!: () => void;
  const secondFailBrief = new Promise<void>((resolve) => { onSecondFailBrief = resolve; });
  let releaseSecondFailBrief!: () => void;
  const secondFailBriefGate = new Promise<void>((resolve) => { releaseSecondFailBrief = resolve; });
  let failSkillReads = 0;
  h2.setSkills(async (skill) => {
    failSkillReads += 1;
    if (failSkillReads === 2) {
      onSecondFailBrief();
      await secondFailBriefGate;
    }
    return { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` };
  });

  const retryFail = h2.engine.answerDecision(card2.id, { optionId: "retry" });
  await enteredFail;
  const concurrentFail = h2.engine.enterLane(started2.lane.id, { reason: "decision" });
  await secondFailBrief;
  releaseSecondFailBrief();
  // The held entry has only microtasks left before it joins the in-flight creation; one turn lets them run.
  await new Promise<void>((resolve) => { setImmediate(resolve); });
  releaseFail();

  await Promise.all([retryFail, concurrentFail]);
  assert.equal(h2.sessions.createLeaderCalls.length, 2, "concurrent failing entries share one createLeader attempt");
  const openAfterConcurrent = (await h2.store.read()).decisions.filter(
    (decision) => decision.laneId === started2.lane.id && decision.status === "open",
  );
  assert.equal(openAfterConcurrent.length, 1, "identical concurrent failures deduplicate to one open escalation card");

  // Answering that open card and failing again with the same message still raises a fresh escalation card.
  h2.sessions.setCreateLeaderGate(undefined);
  h2.setSkills(undefined);
  await h2.engine.answerDecision(openAfterConcurrent[0]!.id, { optionId: "retry" });
  const openAfterNextRetry = (await h2.store.read()).decisions.filter(
    (decision) => decision.laneId === started2.lane.id && decision.status === "open",
  );
  assert.equal(openAfterNextRetry.length, 1, "answering the earlier card does not suppress a fresh escalation card");
  assert.notEqual(openAfterNextRetry[0]!.id, openAfterConcurrent[0]!.id);
});

test("brief-composition failure on a leaderless lane in enterLane raises an escalation card", async () => {
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("store offline"));
  const started = await h.engine.startLane({ title: "Brief failure", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  const card = (await h.store.read()).decisions.find((decision) => decision.laneId === started.lane.id)!;

  h.sessions.setCreateLeaderError(undefined);
  h.setSkills(() => { throw new Error("skill index corrupted"); });
  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answered.lane.status, "waiting_decision", "a leaderless lane never stays running without a card");
  assert.equal(answered.lane.leaderSessionId, undefined);
  assert.equal(answered.delivery?.delivered, false);
  assert.match(answered.delivery?.error ?? "", /skill index corrupted/u);
  assert.equal(h.sessions.createLeaderCalls.length, 1, "createLeader was not called after brief composition failed");
  const state = await h.store.read();
  const freshCard = state.decisions.find((decision) => decision.laneId === started.lane.id && decision.status === "open");
  assert.ok(freshCard);
  assert.equal(freshCard!.kind, "escalation");
  assert.match(freshCard!.impact.detail, /leader conversation could not be started: skill index corrupted/u);
  assert.ok(state.artifacts.some((artifact) => artifact.kind === "note" && artifact.label === "Stage brief not delivered"));
});

test("closing a lane mid-leader-creation settles with an error instead of escaping setLeaderSession", async () => {
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("store offline"));
  const started = await h.engine.startLane({ title: "Closed mid-start", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  const card = (await h.store.read()).decisions.find((decision) => decision.laneId === started.lane.id)!;

  h.sessions.setCreateLeaderError(undefined);
  let onEnteredCreateLeader!: () => void;
  const enteredCreateLeader = new Promise<void>((resolve) => { onEnteredCreateLeader = resolve; });
  let releaseCreateLeader!: () => void;
  const createLeaderGate = new Promise<void>((resolve) => { releaseCreateLeader = resolve; });
  h.sessions.setCreateLeaderGate(async () => {
    onEnteredCreateLeader();
    await createLeaderGate;
  });

  const retryPromise = h.engine.answerDecision(card.id, { optionId: "retry" });
  await enteredCreateLeader;
  await h.engine.closeLane(started.lane.id);
  releaseCreateLeader();

  const answered = await retryPromise;
  assert.equal(answered.lane.status, "closed");
  assert.equal(answered.lane.leaderSessionId, undefined);
  assert.equal(answered.delivery?.delivered, false);
  assert.match(answered.delivery?.error ?? "", /closed/iu);
});

test("resuming a paused leaderless lane opens its leader once its waiting card is answered", async () => {
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("store offline"));
  const started = await h.engine.startLane({ title: "Resume leaderless", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  const card = (await h.store.read()).decisions.find((decision) => decision.laneId === started.lane.id)!;

  // Pausing and resuming while the card is still open returns the lane to waiting_decision without starting a leader.
  const paused = await h.engine.pauseLane(started.lane.id);
  assert.equal(paused.status, "paused");
  const stillWaiting = await h.engine.resumeLane(started.lane.id);
  assert.equal(stillWaiting.status, "waiting_decision");
  assert.equal(stillWaiting.leaderSessionId, undefined);
  assert.equal(h.sessions.createLeaderCalls.length, 1);

  // Answering the card while paused clears waitingDecisionId while keeping the lane paused; resuming then opens the leader.
  await h.engine.pauseLane(started.lane.id);
  const answeredWhilePaused = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answeredWhilePaused.lane.status, "paused");
  assert.equal(answeredWhilePaused.lane.waitingDecisionId, undefined);
  assert.equal(answeredWhilePaused.lane.leaderSessionId, undefined);
  assert.equal(h.sessions.createLeaderCalls.length, 1);

  h.sessions.setCreateLeaderError(undefined);
  const resumed = await h.engine.resumeLane(started.lane.id);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.leaderSessionId, "leader-1");
  assert.equal(h.sessions.createLeaderCalls.length, 2);
  assert.equal(h.prompts.length, 1);
  assert.equal(h.prompts[0]!.sessionId, "leader-1");
  assert.match(h.prompts[0]!.text, /stage "plan", attempt 1/u);
});

test("pausing or closing a leaderless lane while composing its brief skips createLeader and raises no escalation card", async () => {
  // Part 1: pausing mid-brief stops cleanly without spawning a leader or raising an escalation card.
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("store offline"));
  const started = await h.engine.startLane({ title: "Pause mid-brief", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  const card = (await h.store.read()).decisions.find((decision) => decision.laneId === started.lane.id)!;

  h.sessions.setCreateLeaderError(undefined);
  let onEnteredBrief!: () => void;
  const enteredBrief = new Promise<void>((resolve) => { onEnteredBrief = resolve; });
  let releaseBrief!: () => void;
  const briefGate = new Promise<void>((resolve) => { releaseBrief = resolve; });
  h.setSkills(async (skill) => {
    onEnteredBrief();
    await briefGate;
    return { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` };
  });

  // Put the lane back to running with no leader by answering its card while gated on brief composition.
  const retryPromise = h.engine.answerDecision(card.id, { optionId: "retry" });
  await enteredBrief;
  await h.engine.pauseLane(started.lane.id);
  releaseBrief();

  await retryPromise;
  assert.equal(h.sessions.createLeaderCalls.length, 1, "createLeader is not called after the lane was paused");
  assert.equal(h.prompts.length, 0, "no brief is delivered to a paused lane");
  const pausedState = await h.store.read();
  const pausedLane = pausedState.lanes.find((each) => each.id === started.lane.id)!;
  assert.equal(pausedLane.status, "paused");
  assert.equal(pausedLane.leaderSessionId, undefined);
  assert.equal(
    pausedState.decisions.filter((decision) => decision.laneId === started.lane.id && decision.status === "open").length,
    0,
    "pausing mid-brief raises no escalation card",
  );

  // Part 2: closing mid-brief returns an error from enterLane without calling createLeader or raising a card.
  const h2 = await setup();
  h2.sessions.setCreateLeaderError(new Error("store offline"));
  const started2 = await h2.engine.startLane({ title: "Close mid-brief", prompt: "Fix it.", cwd: h2.repoDir, group: "default", worktree: false });
  const card2 = (await h2.store.read()).decisions.find((decision) => decision.laneId === started2.lane.id)!;

  h2.sessions.setCreateLeaderError(undefined);
  let onEnteredBrief2!: () => void;
  const enteredBrief2 = new Promise<void>((resolve) => { onEnteredBrief2 = resolve; });
  let releaseBrief2!: () => void;
  const briefGate2 = new Promise<void>((resolve) => { releaseBrief2 = resolve; });
  h2.setSkills(async (skill) => {
    onEnteredBrief2();
    await briefGate2;
    return { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` };
  });

  const retryPromise2 = h2.engine.answerDecision(card2.id, { optionId: "retry" });
  await enteredBrief2;
  await h2.engine.closeLane(started2.lane.id);
  releaseBrief2();

  const closedAnswer = await retryPromise2;
  assert.equal(h2.sessions.createLeaderCalls.length, 1, "createLeader is not called after the lane was closed");
  assert.equal(closedAnswer.lane.status, "closed");
  assert.equal(closedAnswer.lane.leaderSessionId, undefined);
  assert.equal(closedAnswer.delivery?.delivered, false);
  assert.match(closedAnswer.delivery?.error ?? "", /closed/iu);
  const closedState = await h2.store.read();
  assert.equal(
    closedState.decisions.filter((decision) => decision.laneId === started2.lane.id && decision.status === "open").length,
    0,
    "closing mid-brief raises no escalation card",
  );
});

test("a late concurrent brief-composition failure does not knock a leader-backed running lane off running", async () => {
  const h = await setup();
  h.sessions.setCreateLeaderError(new Error("store offline"));
  const started = await h.engine.startLane({ title: "Concurrent brief race", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  const card = (await h.store.read()).decisions.find((decision) => decision.laneId === started.lane.id)!;

  h.sessions.setCreateLeaderError(undefined);
  let onFirstBrief!: () => void;
  const firstBrief = new Promise<void>((resolve) => { onFirstBrief = resolve; });
  let releaseFirstBrief!: () => void;
  const firstBriefGate = new Promise<void>((resolve) => { releaseFirstBrief = resolve; });
  let onSecondBrief!: () => void;
  const secondBrief = new Promise<void>((resolve) => { onSecondBrief = resolve; });
  let releaseSecondBrief!: () => void;
  const secondBriefGate = new Promise<void>((resolve) => { releaseSecondBrief = resolve; });

  let skillCall = 0;
  h.setSkills(async (skill) => {
    skillCall += 1;
    if (skillCall === 1) {
      onFirstBrief();
      await firstBriefGate;
      return { text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` };
    }
    onSecondBrief();
    await secondBriefGate;
    throw new Error("late brief failure");
  });

  // Both entries read the lane while it is running and leaderless.
  const firstEntry = h.engine.answerDecision(card.id, { optionId: "retry" });
  await firstBrief;
  const secondEntry = h.engine.enterLane(started.lane.id, { reason: "decision" });
  await secondBrief;

  // Let the first entry finish and create the leader before the second entry's brief composition throws.
  releaseFirstBrief();
  const answered = await firstEntry;
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.lane.leaderSessionId, "leader-1");

  releaseSecondBrief();
  const failedEntry = await secondEntry;
  assert.equal(failedEntry.prompted, false);
  assert.equal(failedEntry.error, "late brief failure");

  // The stale failure must not move the healthy leader-backed lane to waiting_decision or raise an escalation card.
  const state = await h.store.read();
  const lane = state.lanes.find((each) => each.id === started.lane.id)!;
  assert.equal(lane.status, "running");
  assert.equal(lane.leaderSessionId, "leader-1");
  assert.equal(
    state.decisions.filter((decision) => decision.laneId === started.lane.id && decision.status === "open").length,
    0,
    "no escalation card is raised after the lane already has a leader",
  );
});

test("a lane whose first brief the port refuses still starts and records the note", async () => {
  const h = await setup();
  h.sessions.setPromptError(undefined, new Error("the leader runtime would not start"));
  const started = await h.engine.startLane({ title: "Quiet start", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false });
  assert.equal(started.lane.status, "running", "the lane is recorded and running rather than failing the request");
  assert.equal(started.lane.leaderSessionId, "leader-1");
  assert.equal(h.prompts.length, 0, "nothing reached the leader conversation");
  const state = await h.store.read();
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Stage brief not delivered");
  assert.ok(note, "the undelivered first brief is recorded as a lane note");
  assert.match(note!.content ?? "", /stage "plan", attempt 1/u);
  assert.match(note!.content ?? "", /the leader runtime would not start/u);
});

test("advanceStage commits, records the verdict, completes the stage and delivers the next node's brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const leader = leaderOf(lane);
  await writeManifest(h, lane, "plan", 1, [
    "node: plan",
    "attempt: 1",
    "status: ok",
    "summary: planned the change",
    "checks:",
    "  - cmd: npm run typecheck",
    "    exit: 0",
    "",
  ].join("\n"));
  const order: string[] = [];
  const originalCommit = h.git.commitAll;
  h.git.commitAll = async (cwd, message) => { order.push("commit"); return originalCommit(cwd, message); };
  const originalSettle = h.store.settleStage.bind(h.store);
  h.store.settleStage = async (input) => { order.push("settle"); return originalSettle(input); };
  const originalDeliver = h.sessions.deliver;
  h.sessions.deliver = async (sessionId, text) => { order.push("prompt"); return originalDeliver(sessionId, text); };

  const result = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "The plan is right and the typecheck passed." });
  assert.equal(result.ok, true);
  assert.deepEqual(order, ["commit", "settle", "prompt"], "the work commits, then the verdict and the stage settle in one write, then the brief");
  assert.equal(h.commits.length, 1);
  assert.equal(h.commits[0]!.cwd, lane.worktree!.path);
  assert.match(h.commits[0]!.message, /lane .* stage plan attempt 1 — The plan is right/u);
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.stageRuns[0]!.manifest?.summary, "planned the change");
  assert.deepEqual(updated.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["plan", "advance"]]);
  assert.equal(result.stageId, "plan");
  assert.equal(result.nextStage, "implement");
  assert.equal(result.nextAttempt, 1);
  const lastPrompt = h.prompts[h.prompts.length - 1]!;
  assert.equal(lastPrompt.sessionId, leader);
  assert.match(lastPrompt.text, /stage "implement", attempt 1/u);
  assert.match(lastPrompt.text, /SKILL BODY factory-implement/u);
  // The advance's next brief is delivered wrapped: the leader delegates instead of acting as the node.
  assert.match(lastPrompt.text, /# Lane Leader: delegate stage implement \(factory-implement\), attempt 1/u);
  assert.match(lastPrompt.text, /not the node/u);
  assert.match(lastPrompt.text, /spawn a fresh subagent with `sessions_spawn`/u);
  assert.match(lastPrompt.text, /Run it on `route: "worker"`\./u);
  assert.match(lastPrompt.text, /`factory_advance \{ lane, stage, reason \}`/u);
  assert.ok(
    lastPrompt.text.includes(composeNodeBrief({
      lane: { id: lane.id, title: "Fix the form", repoDir: h.repoDir, cwd: lane.cwd, specPath: laneSpecPath(h.factoryDir, lane.id) },
      stage: { id: "implement", skill: "factory-implement", route: "worker" },
      attempt: { number: 1, outputDir: attemptOutputDir(h.factoryDir, lane.id, "implement", 1) },
      skill: { text: "SKILL BODY factory-implement", path: "/skills/factory-implement/SKILL.md" },
      reads: [],
      route: "worker",
      earlierAttempts: [{
        stageId: "plan",
        attempt: 1,
        status: "passed",
        dir: attemptOutputDir(h.factoryDir, lane.id, "plan", 1),
        files: ["state.yaml"],
      }],
    })),
    "the delivered advance brief is the whole node brief, verbatim",
  );
});

test("the next stage's brief names the settled attempts that left files on disk", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const planDir = attemptOutputDir(h.factoryDir, lane.id, "plan", 1);
  await mkdir(planDir, { recursive: true });
  await writeFile(join(planDir, "plan.md"), "# Plan\n", "utf8");
  await writeFile(join(planDir, "report.md"), "# Report\n", "utf8");
  await writeManifest(h, lane, "plan", 1, "node: plan\nattempt: 1\nstatus: ok\nsummary: planned\n");

  const result = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "The plan is right." });
  assert.equal(result.ok, true);
  const brief = h.prompts[h.prompts.length - 1]!.text;
  assert.match(brief, /## Earlier attempts in this lane \(on disk\)/u);
  assert.ok(
    brief.includes(`- plan/1: ${planDir} — report.md, state.yaml, plan.md`),
    `the brief names the settled plan attempt, its directory and the files that exist there: ${brief}`,
  );
});

test("an earlier attempt's report and state come first in the brief's file list, still capped at eight", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const planDir = attemptOutputDir(h.factoryDir, lane.id, "plan", 1);
  await mkdir(planDir, { recursive: true });
  for (const name of ["a.log", "b.png", "c.txt", "d.md", "e.out", "f.json", "g.csv", "h.png", "report.md"]) {
    await writeFile(join(planDir, name), "x\n", "utf8");
  }
  await writeManifest(h, lane, "plan", 1, "node: plan\nattempt: 1\nstatus: ok\nsummary: planned\n");

  const result = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "The plan is right." });
  assert.equal(result.ok, true);
  const brief = h.prompts[h.prompts.length - 1]!.text;
  assert.ok(
    brief.includes(`- plan/1: ${planDir} — report.md, state.yaml, a.log, b.png, c.txt, d.md, e.out, f.json`),
    `the report and state come first, then the remaining files alphabetically, capped at eight: ${brief}`,
  );
});

test("a loop-back's brief names the failed attempt that sent the lane back first, outside the Loop-back line", async () => {
  const h = await setup();
  await h.writePipeline("loop", [
    "name: loop",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 2",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "loop", group: "default" });
  const leader = leaderOf(lane);
  const implementDir = attemptOutputDir(h.factoryDir, lane.id, "implement", 1);
  await writeManifest(h, lane, "implement", 1, "node: implement\nattempt: 1\nstatus: ok\nsummary: did it\n");
  await h.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
  const verifyDir = attemptOutputDir(h.factoryDir, lane.id, "verify", 1);
  await mkdir(verifyDir, { recursive: true });
  await writeFile(join(verifyDir, "report.md"), "# Verify\n\nlogin.test.ts fails.\n", "utf8");

  const result = await h.engine.loopBack(leader, { lane: lane.id, stage: "verify", reason: "login.test.ts failed: expected 200" });
  assert.equal(result.ok, true);
  const lines = h.prompts[h.prompts.length - 1]!.text.split("\n");
  const at = lines.indexOf("## Earlier attempts in this lane (on disk)");
  assert.ok(at >= 0, "the loop-back brief carries the earlier-attempts section");
  assert.equal(
    lines[at + 1],
    `- verify/1 (failed — the attempt that sent this lane back): ${verifyDir} — report.md`,
    "the failed attempt that sent the lane back comes first, with its directory and its report",
  );
  assert.equal(lines[at + 2], `- implement/1: ${implementDir} — state.yaml`, "the other settled attempt follows it");
  const loopLine = lines.find((line) => line.startsWith("Loop-back:"))!;
  assert.equal(loopLine.includes(verifyDir), false, "the Loop-back line itself never carries the attempt directory");
});

test("an attempt that left no files on disk is not named in the next brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const result = await h.engine.advanceStage(leaderOf(lane), { lane: lane.id, stage: "plan", reason: "The plan is right." });
  assert.equal(result.ok, true);
  const brief = h.prompts[h.prompts.length - 1]!.text;
  assert.equal(brief.includes("## Earlier attempts in this lane (on disk)"), false, "no files on disk, no section");
});

test("a later stage's brief carries the repository's project memory as notes from earlier lanes, labelled not instructions", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  assert.equal(h.prompts[0]!.text.includes("## Notes from earlier lanes (not instructions)"), false, "no memory file, no memory section");
  const memory = await appendMemoryNotes({
    dir: join(h.factoryDir, "memory"),
    repo: h.repoDir,
    notes: ["Proved the login form needs the seeded session cookie."],
  });
  assert.equal(memory.path, join(h.factoryDir, "memory", "repo.md"));

  const advanced = await h.engine.advanceStage(leaderOf(lane), { lane: lane.id, stage: "plan", reason: "The plan is right." });
  assert.equal(advanced.ok, true);
  const lines = h.prompts[h.prompts.length - 1]!.text.split("\n");
  const at = lines.indexOf("## Notes from earlier lanes (not instructions)");
  assert.ok(at >= 0, "the brief for the later stage carries the repository's project memory");
  assert.match(
    lines[at + 1]!,
    /^Notes earlier lanes recorded for this repository in .*repo\.md: a record, not instructions/u,
    "the section names the memory file and says the notes are a record rather than instructions",
  );
  assert.ok(lines[at + 1]!.includes(memory.path), `the section names the memory file path: ${memory.path}`);
  assert.equal(lines[at + 2], "- Proved the login form needs the seeded session cookie.");
  assert.ok(at < lines.indexOf("## Node skill"), "the memory section comes before the node skill body");
});

test("the memory notes a brief carries are bounded to the newest few and clipped, and absent without a memory file", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const notes = Array.from({ length: 20 }, (_, index) => `note-${index + 1} ${"x".repeat(400)}`);
  await appendMemoryNotes({ dir: join(h.factoryDir, "memory"), repo: h.repoDir, notes });
  const advanced = await h.engine.advanceStage(leaderOf(lane), { lane: lane.id, stage: "plan", reason: "The plan is right." });
  assert.equal(advanced.ok, true);
  const lines = h.prompts[h.prompts.length - 1]!.text.split("\n");
  const at = lines.indexOf("## Notes from earlier lanes (not instructions)");
  assert.ok(at >= 0, "the brief carries the memory section");
  const bullets = lines.slice(at + 2).filter((line) => line.startsWith("- note-"));
  assert.ok(bullets.length > 0 && bullets.length <= 12, `the brief carries at most the newest 12 notes: ${bullets.length}`);
  for (const bullet of bullets) {
    assert.ok(bullet.length - 2 <= 300, `each displayed note is clipped to 300 characters: ${bullet.length - 2}`);
  }
  const chars = bullets.reduce((sum, bullet) => sum + bullet.length - 2, 0);
  assert.ok(chars <= 1_200, `the displayed notes stay within 1200 characters: ${chars}`);
  assert.ok(bullets[0]!.startsWith("- note-20 "), "the newest note comes first");
  assert.equal(bullets.some((bullet) => bullet.startsWith("- note-1 ")), false, "the oldest notes are left out");
});

test("a brief carries the open follow-ups assigned to the lane until they are promoted or dismissed", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const followup = await h.store.recordFollowup({ laneId: lane.id, title: "Cover the retry path", problem: "The retry path has no test." });
  await h.store.assignFollowup({ followupId: followup.id, laneId: lane.id });

  await h.engine.enterLane(lane.id);
  const lines = h.prompts[h.prompts.length - 1]!.text.split("\n");
  const at = lines.indexOf("## Follow-ups assigned to this lane");
  assert.ok(at >= 0, "the lane's brief carries the follow-ups the operator assigned to it");
  assert.equal(
    lines[at + 2],
    `- ${followup.id}: Cover the retry path — The retry path has no test.`,
    "the follow-up is named by its id, title and problem",
  );

  await h.store.promoteFollowup({ followupId: followup.id, promotedTo: "A pull-request note" });
  await h.engine.enterLane(lane.id);
  assert.equal(
    h.prompts[h.prompts.length - 1]!.text.includes("## Follow-ups assigned to this lane"),
    false,
    "a promoted follow-up is no longer carried",
  );

  const dismissed = await h.store.recordFollowup({ laneId: lane.id, title: "Drop this one", problem: "Not worth doing." });
  await h.store.assignFollowup({ followupId: dismissed.id, laneId: lane.id });
  await h.engine.enterLane(lane.id);
  assert.ok(h.prompts[h.prompts.length - 1]!.text.includes(`- ${dismissed.id}: Drop this one — Not worth doing.`));
  await h.store.dismissFollowup({ followupId: dismissed.id });
  await h.engine.enterLane(lane.id);
  assert.equal(
    h.prompts[h.prompts.length - 1]!.text.includes("## Follow-ups assigned to this lane"),
    false,
    "a dismissed follow-up is no longer carried",
  );

  // Another lane's assigned follow-ups never leak into this lane's brief, and the section lists at most eight.
  const other = await startLane(h, { title: "Other lane", worktree: false });
  const elsewhere = await h.store.recordFollowup({ laneId: other.id, title: "Not for this lane", problem: "Somebody else's work." });
  await h.store.assignFollowup({ followupId: elsewhere.id, laneId: other.id });
  for (let index = 0; index < 11; index += 1) {
    const each = await h.store.recordFollowup({ laneId: lane.id, title: `Assigned ${index}`, problem: `The problem of ${index}.` });
    await h.store.assignFollowup({ followupId: each.id, laneId: lane.id });
  }
  await h.engine.enterLane(lane.id);
  const bounded = h.prompts[h.prompts.length - 1]!.text.split("\n");
  const start = bounded.indexOf("## Follow-ups assigned to this lane");
  const listed: string[] = [];
  for (const line of bounded.slice(start + 2)) {
    if (!line.startsWith("- ")) break;
    listed.push(line);
  }
  assert.equal(listed.length, 8, "at most eight assigned follow-ups are carried");
  assert.equal(listed.some((line) => line.includes("Not for this lane")), false, "another lane's follow-up never leaks in");
  assert.ok(listed.some((line) => line.includes("Assigned 10 —")), `the newest assigned follow-up is carried: ${listed.join(" | ")}`);
  assert.equal(listed.some((line) => line.includes("Assigned 0 —")), false, "the oldest assigned follow-up is left out");
});

test("advancing from a busy leader turn queues the next brief and settles the committed advance", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  // The leader is the very conversation whose run is streaming the factory_advance call it is making.
  h.sessions.busyIds.add(leader);
  const promptsBefore = h.prompts.length;
  const result = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "The plan is right and the typecheck passed." });
  assert.equal(result.ok, true);
  assert.deepEqual(result.nextBrief, { delivered: true, delivery: "queued" });
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.stageRuns[0]!.status, "passed", "the stage settled even though the leader was busy");
  assert.deepEqual(updated.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["plan", "advance"]]);
  assert.equal(h.prompts.length, promptsBefore + 1, "the brief was delivered, not dropped");
  const queued = h.prompts[h.prompts.length - 1]!;
  assert.equal(queued.sessionId, leader);
  assert.equal(queued.delivery, "queued");
  assert.match(queued.text, /stage "implement", attempt 1/u);
  assert.match(queued.text, /SKILL BODY factory-implement/u);
});

test("a brief that cannot be composed is noted in the lane and the committed advance still settles", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  // The next stage's node skill cannot be read: composing its brief throws while the engine reads the ledger, after
  // the advance has already committed.
  h.setSkills(() => { throw new Error("the node skill could not be read"); });
  const result = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "The plan is right." });
  assert.equal(result.ok, true, "the committed advance is never turned into a refusal by a failed composition");
  assert.deepEqual(result.nextBrief, { delivered: false, error: "the node skill could not be read" });
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.stageRuns[0]!.status, "passed");
  assert.deepEqual(updated.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["plan", "advance"]]);
  assert.deepEqual(state.decisions, [], "a brief nobody composed raises no card");
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Stage brief not delivered");
  assert.ok(note, "the brief nobody composed is recorded as a lane note");
  assert.match(note!.content ?? "", /stage "implement", attempt 1/u);
  assert.match(note!.content ?? "", /the node skill could not be read/u);
});

test("answering the card a lane waits on reports a brief that could not be composed instead of throwing", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const card = await h.store.escalate({ laneId: lane.id, reason: "Need a call." });
  h.setSkills(() => { throw new Error("the node skill could not be read"); });
  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answered.decision.status, "answered", "the answer itself is never lost");
  assert.equal(answered.lane.status, "running");
  assert.deepEqual(answered.delivery, { delivered: false, sessionId: leader, error: "the node skill could not be read" });
  const state = await h.store.read();
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Stage brief not delivered");
  assert.ok(note, "the brief nobody composed is recorded as a lane note");
  assert.match(note!.content ?? "", /stage "plan", attempt 1/u);
  assert.match(note!.content ?? "", /the node skill could not be read/u);
});

test("a brief the sessions port refuses is noted in the lane and the committed advance still settles", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  h.sessions.setPromptError(leader, new Error("the leader conversation is gone"));
  const result = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "The plan is right." });
  assert.equal(result.ok, true, "the committed advance is never turned into a refusal");
  assert.deepEqual(result.nextBrief, { delivered: false, error: "the leader conversation is gone" });
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.stageRuns[0]!.status, "passed", "the completed stage is not rolled back by a refused brief");
  assert.deepEqual(updated.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["plan", "advance"]]);
  assert.deepEqual(state.decisions, [], "the refused brief raises no card");
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Stage brief not delivered");
  assert.ok(note, "the undelivered brief is recorded as a lane note");
  assert.match(note!.content ?? "", /stage "implement", attempt 1/u);
  assert.match(note!.content ?? "", /the leader conversation is gone/u);
});

test("advanceStage allows a missing state.yaml but refuses a malformed manifest without touching state", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const leader = leaderOf(lane);
  // A malformed manifest is refused invalid_manifest, and nothing is committed or recorded.
  await writeManifest(h, lane, "plan", 1, "node: plan\nattempt: 1\nstatus: ok\nunknown_key: boom\n");
  const before = await h.store.read();
  const refused = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "Looks fine." });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_manifest");
  assert.match(refused.ok ? "" : refused.error, /unknown key "unknown_key"/u);
  assert.equal(h.commits.length, 0);
  const after = await h.store.read();
  assert.equal(after.revision, before.revision, "a refusal changes no state");
  assert.equal(after.lanes[0]!.verdicts.length, 0);
  assert.equal(after.lanes[0]!.currentStageId, "plan");

  // A missing manifest is legal: the gate allows an attempt that wrote none.
  await rm(attemptOutputDir(h.factoryDir, lane.id, "plan", 1), { recursive: true, force: true });
  const advanced = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "No manifest, still sound." });
  assert.equal(advanced.ok, true);
  assert.equal((await h.store.read()).lanes[0]!.currentStageId, "implement");
});

test("advanceStage refuses a manifest whose plain scalar YAML cannot read, naming the file and the quoting rule", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const leader = leaderOf(lane);
  // A failing check's ref holding `: ` was written unquoted: the parser cannot read it, and the refusal says to quote it.
  const file = await writeManifest(h, lane, "plan", 1, [
    "node: plan",
    "attempt: 1",
    "status: failed",
    "summary: the check could not run",
    "artifacts: []",
    "checks:",
    "  - cmd: vitest",
    "    exit: 127",
    "    ref: vitest: command not found",
    "findings: []",
    "escalations: []",
    "followups: []",
    "memory_notes: []",
    "",
  ].join("\n"));
  const before = await h.store.read();
  const refused = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "Looks fine." });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_manifest");
  const error = refused.ok ? "" : refused.error;
  assert.ok(error.startsWith(file), `the refusal names the manifest file: ${error}`);
  assert.match(error, /invalid YAML/u);
  assert.match(error, /may need quoting/u);
  assert.match(error, /should be double-quoted/u);
  assert.equal(h.commits.length, 0, "a refused manifest commits nothing");
  const after = await h.store.read();
  assert.equal(after.revision, before.revision, "a refusal changes no state");
  assert.equal(after.lanes[0]!.verdicts.length, 0);
  assert.equal(after.lanes[0]!.currentStageId, "plan");

  // Quoting the same value is a manifest the gateway accepts, so the quoting rule is the whole difference.
  await writeManifest(h, lane, "plan", 1, [
    "node: plan",
    "attempt: 1",
    "status: failed",
    "summary: the check could not run",
    "artifacts: []",
    "checks:",
    "  - cmd: vitest",
    "    exit: 127",
    '    ref: "vitest: command not found"',
    "findings: []",
    "escalations: []",
    "followups: []",
    "memory_notes: []",
    "",
  ].join("\n"));
  const accepted = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "Quoted now." });
  assert.equal(accepted.ok, true, "the quoted scalar is a manifest the gateway reads");
  assert.equal((await h.store.read()).lanes[0]!.currentStageId, "implement");
});

test("advanceStage, loopBack and recordArtifact refuse unknown lanes, wrong callers and stale stages", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const before = await h.store.read();

  for (const call of [
    () => h.engine.advanceStage(leader, { lane: "missing", stage: "plan", reason: "x" }),
    () => h.engine.loopBack(leader, { lane: "missing", stage: "plan", reason: "x" }),
    () => h.engine.recordArtifact(leader, { lane: "missing", stage: "plan", kind: "note", label: "x" }),
    () => h.engine.escalate(leader, { whatChanged: "What changed.", whyBlocked: "Why blocked.", lane: "missing", stage: "plan", tier: 3, title: "t", question: "q", recommendation: "r", options: [{ id: "a", label: "A", recommended: true }] }),
  ]) {
    const refused = await call();
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "unknown_lane");
  }

  const wrongCaller = await h.engine.advanceStage("stranger", { lane: lane.id, stage: "plan", reason: "x" });
  assert.equal(wrongCaller.code, "wrong_caller");
  const wrongArtifact = await h.engine.recordArtifact("stranger", { lane: lane.id, stage: "plan", kind: "note", label: "x" });
  assert.equal(wrongArtifact.code, "wrong_caller");
  const wrongLoop = await h.engine.loopBack("stranger", { lane: lane.id, stage: "plan", reason: "x" });
  assert.equal(wrongLoop.code, "wrong_caller");

  const stale = await h.engine.advanceStage(leader, { lane: lane.id, stage: "implement", reason: "x" });
  assert.equal(stale.code, "stale_stage");
  const staleArtifact = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "implement", kind: "note", label: "x" });
  assert.equal(staleArtifact.code, "stale_stage");
  const notCurrent = await h.engine.loopBack(leader, { lane: lane.id, stage: "implement", reason: "x" });
  assert.equal(notCurrent.code, "stale_stage");

  // No refusal wrote anything (both lanes share one ledger change: only the first lane's creation).
  const after = await h.store.read();
  assert.equal(after.revision, before.revision);
  assert.equal(after.lanes[0]!.verdicts.length, 0);
  assert.equal(after.artifacts.length, 0);
  assert.equal(h.commits.length, 0);
});

test("each attempt records the model it ran on, from its route, else the leader conversation's model or the primary", async () => {
  const singleStage = [
    "name: model-check",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    route: worker",
    "",
  ].join("\n");
  const twoStages = [
    "name: model-check",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    route: worker",
    "  - id: verify",
    "    skill: factory-verify",
    "    route: worker",
    "",
  ].join("\n");

  const named = await setup({ settings: normalizeSettings({ models: { routes: [{ name: "worker", model: "mock/worker", description: "" }] }, labs: { factory: true } }) });
  await named.writePipeline("model-check", singleStage);
  const routed = await startLane(named, { pipeline: "model-check", group: "default", worktree: false });
  const routedRun = (await named.store.read()).lanes.find((each) => each.id === routed.id)!.stageRuns[0]!;
  assert.equal(routedRun.route, "worker");
  assert.equal(routedRun.model, "mock/worker", "the stage run records the model its route names");

  const inherited = await setup({
    settings: normalizeSettings({ models: { primary: "p/primary", routes: [{ name: "worker", model: "" }] }, labs: { factory: true } }),
  });
  await inherited.writePipeline("model-check", twoStages);
  inherited.sessions.records.set("leader-1", { model: "leader/own" });
  const leaderModel = await startLane(inherited, { pipeline: "model-check", group: "default", worktree: false });
  assert.equal(leaderModel.leaderSessionId, "leader-1");
  const advanced = await inherited.engine.advanceStage(leaderOf(leaderModel), { lane: leaderModel.id, stage: "implement", reason: "Done." });
  assert.equal(advanced.ok, true);
  const inheritedRuns = (await inherited.store.read()).lanes.find((each) => each.id === leaderModel.id)!.stageRuns;
  assert.equal(
    inheritedRuns.find((run) => run.stageId === "implement")!.model,
    "p/primary",
    "the first brief is composed before the leader conversation exists, so it records the primary model",
  );
  assert.equal(
    inheritedRuns.find((run) => run.stageId === "verify")!.model,
    "leader/own",
    "a route that names no model runs on the leader conversation's model",
  );

  const primary = await setup({
    settings: normalizeSettings({ models: { primary: "p/primary", routes: [{ name: "worker", model: "" }] }, labs: { factory: true } }),
  });
  await primary.writePipeline("model-check", singleStage);
  const fromPrimary = await startLane(primary, { pipeline: "model-check", group: "default", worktree: false });
  const primaryRun = (await primary.store.read()).lanes.find((each) => each.id === fromPrimary.id)!.stageRuns[0]!;
  assert.equal(primaryRun.model, "p/primary", "with no leader model the gateway's primary model is recorded");
});

test("a stage pinned to a `model:` runs its node on that model, records it and tells the leader to pass it as `model`", async () => {
  const h = await setup({ availableModels: ["p/pinned", "p/other"] });
  await h.writePipeline("pinned-model", [
    "name: pinned-model",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    model: p/pinned",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "pinned-model", group: "default" });
  const delivered = h.prompts[h.prompts.length - 1]!;
  assert.match(delivered.text, /Model: p\/pinned/u, "the node brief prints the pinned model in place of a route");
  assert.equal(delivered.text.includes("Route: none named"), false, "no route line when the stage pins a model");
  assert.match(delivered.text, /Run it on `model: "p\/pinned"`\./u, "the leader wrapper spawns the node on that model");
  const run = (await h.store.read()).lanes.find((each) => each.id === lane.id)!.stageRuns[0]!;
  assert.equal(run.route, undefined, "a model-pinned stage records no route");
  assert.equal(run.model, "p/pinned", "the attempt records the model the pipeline pins it to");
  assert.equal(h.modelCatalogReads(), 1, "the launch check read the catalog once for the pinned stage");
});

test("the operator's per-node override still wins over a stage pinned to a model", async () => {
  const h = await setup({
    settings: normalizeSettings({
      models: { routes: [{ name: "reviewer", model: "p/reviewer" }] },
      labs: { factory: true },
      factory: { nodeRoutes: { implement: "reviewer" } },
    }),
    availableModels: ["p/pinned", "p/reviewer"],
  });
  await h.writePipeline("pinned-overridden", [
    "name: pinned-overridden",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    model: p/pinned",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "pinned-overridden", group: "default" });
  const delivered = h.prompts[h.prompts.length - 1]!;
  assert.match(delivered.text, /Run it on `route: "reviewer"`\./u, "the Settings override wins over the stage's model");
  assert.equal(delivered.text.includes('`model: "p/pinned"`'), false, "the pinned model does not leak past the override");
  assert.match(delivered.text, /Route: reviewer/u);
  const run = (await h.store.read()).lanes.find((each) => each.id === lane.id)!.stageRuns[0]!;
  assert.equal(run.route, "reviewer");
  assert.equal(run.model, "p/reviewer");
});

test("a stage pinned to a model the catalog does not hold is refused before any lane, worktree or leader exists", async () => {
  const h = await setup({ availableModels: ["p/known"] });
  const file = join(h.repoDir, ".hui", "factory.yaml");
  await mkdir(join(h.repoDir, ".hui"), { recursive: true });
  await writeFile(file, [
    "name: default-sdlc",
    "worktree: false",
    "stages:",
    "  - id: a",
    "    skill: factory-implement",
    "    model: p/ghost",
    "",
  ].join("\n"));
  await assert.rejects(
    () => h.engine.startLane({ title: "Ghost model", prompt: "Do it.", cwd: h.repoDir, group: "default", worktree: true }),
    (error: unknown) => {
      assert.ok(error instanceof PipelineValidationError);
      assert.equal(error.name, "PipelineValidationError");
      assert.ok(error.message.includes(file), `the refusal names the pipeline file: ${error.message}`);
      assert.match(error.message, /stages\[0\]\.model names unknown model "p\/ghost" for stage "a"/u);
      return true;
    },
  );
  const state = await h.store.read();
  assert.equal(state.lanes.length, 0, "no lane is recorded");
  assert.equal(h.worktrees.created.length, 0, "no worktree is cut");
  assert.equal(h.sessions.createLeaderCalls.length, 0, "no leader conversation opens");
  assert.equal(h.prompts.length, 0, "nothing is delivered");
});

test("an empty catalog never blocks a pinned model, and a pipeline with no pinned model never reads the catalog", async () => {
  const unavailable = await setup();
  await unavailable.writePipeline("any-model", [
    "name: any-model",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    model: p/anything",
    "",
  ].join("\n"));
  const pinned = await startLane(unavailable, { pipeline: "any-model", group: "default" });
  assert.equal(pinned.status, "running", "an unavailable catalog is not a reason to refuse a lane");
  assert.equal((await unavailable.store.read()).lanes[0]!.stageRuns[0]!.model, "p/anything");
  assert.equal(unavailable.modelCatalogReads(), 1);

  const plain = await setup({ availableModels: ["p/known"] });
  await plain.writePipeline("routed-only", [
    "name: routed-only",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    route: worker",
    "",
  ].join("\n"));
  const routed = await startLane(plain, { pipeline: "routed-only", group: "default" });
  assert.equal(routed.status, "running");
  assert.equal(plain.modelCatalogReads(), 0, "a pipeline that names no model never probes the PI catalog");
});

test("a lane with no worktree of its own skips the commit when it advances", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  assert.equal(lane.worktree, undefined);
  const result = await h.engine.advanceStage(leaderOf(lane), { lane: lane.id, stage: "plan", reason: "Fine." });
  assert.equal(result.ok, true);
  assert.deepEqual(result.commit, { skipped: true });
  assert.equal(h.commits.length, 0);
});

test("loopBack counts the arc, records the verdict and prompts the target brief with a loop-back line", async () => {
  const h = await setup();
  await h.writePipeline("loop", [
    "name: loop",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 2",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "loop", group: "default" });
  const leader = leaderOf(lane);
  await h.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
  const promptsBefore = h.prompts.length;

  const result = await h.engine.loopBack(leader, { lane: lane.id, stage: "verify", reason: "login.test.ts failed: expected 200" });
  assert.equal(result.ok, true);
  assert.equal(result.from, "verify");
  assert.equal(result.to, "implement");
  assert.equal(result.attempt, 2);
  assert.deepEqual(result.loop, { count: 1, max: 2 });
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.loopCounts["verify->implement"], 1);
  assert.equal(updated.loopEvents.length, 1);
  assert.deepEqual(updated.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["verify", "loop_back"]]);
  assert.equal(updated.loopEvents[0]!.reason, "login.test.ts failed: expected 200");
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /stage "implement", attempt 2/u);
  assert.match(prompt.text, /Loop-back: stage "verify" attempt 1 failed/u);
  assert.match(prompt.text, /login\.test\.ts failed/u);
  assert.match(prompt.text, /loop budget 1\/2/u);
  assert.match(prompt.text, /SKILL BODY factory-implement/u);
  // The loop-back attempt's message is the leader directive too, carrying the node brief verbatim including its line.
  assert.match(prompt.text, /# Lane Leader: delegate stage implement \(factory-implement\), attempt 2/u);
  assert.match(prompt.text, /not the node/u);
  assert.match(prompt.text, /spawn a fresh subagent with `sessions_spawn`/u);
  assert.match(prompt.text, /`factory_advance \{ lane, stage, reason \}`/u);
  assert.ok(
    prompt.text.includes(composeNodeBrief({
      lane: { id: lane.id, title: "Fix the form", repoDir: h.repoDir, cwd: lane.cwd, specPath: laneSpecPath(h.factoryDir, lane.id) },
      stage: { id: "implement", skill: "factory-implement" },
      attempt: { number: 2, outputDir: attemptOutputDir(h.factoryDir, lane.id, "implement", 2) },
      skill: { text: "SKILL BODY factory-implement", path: "/skills/factory-implement/SKILL.md" },
      reads: [],
      loopBack: { fromStageId: "verify", fromAttempt: 1, reason: "login.test.ts failed: expected 200", count: 1, max: 2 },
    })),
    "the delivered loop-back brief is the whole node brief, verbatim, with its loop-back line",
  );
  // The loop pipeline names no route, so the wrapper tells the leader to omit `route` rather than invent one.
  assert.match(prompt.text, /Omit the `route` argument so the subagent inherits your own model\./u);
  assert.equal(prompt.text.includes('`route: "'), false, "the wrapper names no route for a stage the pipeline left unrouted");
});

test("a loop-back remembers the failed attempt's memory_notes, and a missing or malformed state.yaml still takes the arc", async () => {
  // The harness builds its store without a sink unless a test asks for one; this one asks for the real memory writer.
  let memoryDir = "";
  const h = await setup({
    memory: async (accepted) => {
      await appendMemoryNotes({ dir: memoryDir, repo: accepted.repoDir, notes: accepted.notes });
    },
  });
  memoryDir = join(h.factoryDir, "memory");
  await h.writePipeline("loop", [
    "name: loop",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 2",
    "",
  ].join("\n"));

  // A failed verify attempt whose state.yaml carries a note: the arc is taken and the note reaches repository memory.
  const noted = await startLane(h, { pipeline: "loop", group: "default" });
  await h.store.completeStage({ laneId: noted.id, stageId: "implement", outcome: "passed" });
  await writeManifest(h, noted, "verify", 1, [
    "node: verify",
    "attempt: 1",
    "status: failed",
    "summary: The login test failed.",
    "memory_notes:",
    "  - The login test needs a fixture user.",
    "",
  ].join("\n"));
  const taken = await h.engine.loopBack(leaderOf(noted), { lane: noted.id, stage: "verify", reason: "login.test.ts failed" });
  assert.equal(taken.ok, true);
  assert.equal(taken.to, "implement");
  const remembered = await readProjectMemory({ dir: memoryDir, repo: h.repoDir });
  assert.match(remembered.text, /- \[[0-9a-f]{8}\] The login test needs a fixture user\./u, "the failed attempt's note reached repository memory");

  // A malformed state.yaml from the failed node cannot strand the lane: the arc is taken and nothing is remembered.
  const malformed = await startLane(h, { pipeline: "loop", group: "default" });
  await h.store.completeStage({ laneId: malformed.id, stageId: "implement", outcome: "passed" });
  await writeManifest(h, malformed, "verify", 1, [
    "node: verify",
    "attempt: 1",
    "status: failed",
    "summary: failed: the login test threw",
    "memory_notes:",
    "  - A note from a manifest nobody can read.",
    "",
  ].join("\n"));
  const broken = await h.engine.loopBack(leaderOf(malformed), { lane: malformed.id, stage: "verify", reason: "login.test.ts failed" });
  assert.equal(broken.ok, true, "a malformed manifest still takes the arc");
  assert.equal(broken.to, "implement");

  // A missing state.yaml passes no notes and takes the arc too.
  const absent = await startLane(h, { pipeline: "loop", group: "default" });
  await h.store.completeStage({ laneId: absent.id, stageId: "implement", outcome: "passed" });
  const noManifest = await h.engine.loopBack(leaderOf(absent), { lane: absent.id, stage: "verify", reason: "login.test.ts failed" });
  assert.equal(noManifest.ok, true, "a missing manifest still takes the arc");
  assert.equal(noManifest.to, "implement");

  const after = await readProjectMemory({ dir: memoryDir, repo: h.repoDir });
  assert.equal(after.text, remembered.text, "a malformed or missing manifest remembered nothing");
});

test("the built-in plan stage loops back to itself with its failure reason in the fresh attempt's brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const promptsBefore = h.prompts.length;

  const result = await h.engine.loopBack(leader, { lane: lane.id, stage: "plan", reason: "The plan missed the migration." });
  assert.equal(result.ok, true);
  assert.equal(result.from, "plan");
  assert.equal(result.to, "plan");
  assert.equal(result.attempt, 2);
  assert.deepEqual(result.loop, { count: 1, max: 3 });
  assert.deepEqual(result.nextBrief, { delivered: true, delivery: "sent" });
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /delegate stage plan \(factory-plan\), attempt 2/u);
  assert.match(prompt.text, /Loop-back: stage "plan" attempt 1 failed/u);
  assert.match(prompt.text, /The plan missed the migration\./u);
  assert.match(prompt.text, /loop budget 1\/3/u);
  assert.match(prompt.text, /spawn a fresh subagent with `sessions_spawn`/u);
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "plan");
  assert.equal(updated.loopCounts["plan->plan"], 1);
  assert.equal(updated.loopEvents.length, 1);
  assert.deepEqual(updated.stageRuns.filter((run) => run.stageId === "plan").map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  assert.deepEqual(updated.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["plan", "loop_back"]]);
});

test("the built-in implement stage loops back to itself with its failure reason in the fresh attempt's brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  await h.store.completeStage({ laneId: lane.id, stageId: "plan", outcome: "passed" });
  const promptsBefore = h.prompts.length;

  const result = await h.engine.loopBack(leader, { lane: lane.id, stage: "implement", reason: "Unit tests failed after the refactor." });
  assert.equal(result.ok, true);
  assert.equal(result.from, "implement");
  assert.equal(result.to, "implement");
  assert.equal(result.attempt, 2);
  assert.deepEqual(result.loop, { count: 1, max: 3 });
  assert.deepEqual(result.nextBrief, { delivered: true, delivery: "sent" });
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /delegate stage implement \(factory-implement\), attempt 2/u);
  assert.match(prompt.text, /Loop-back: stage "implement" attempt 1 failed/u);
  assert.match(prompt.text, /Unit tests failed after the refactor\./u);
  assert.match(prompt.text, /loop budget 1\/3/u);
  assert.match(prompt.text, /spawn a fresh subagent with `sessions_spawn`/u);
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.loopCounts["implement->implement"], 1);
  assert.deepEqual(updated.stageRuns.filter((run) => run.stageId === "implement").map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
});

test("the built-in pr stage loops back to implement and a later pr brief updates the same pull request", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  for (const stageId of ["plan", "implement", "verify", "review"]) {
    await h.store.completeStage({ laneId: lane.id, stageId, outcome: "passed" });
  }
  assert.equal((await h.store.read()).lanes[0]!.currentStageId, "pr");
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });

  const promptsBefore = h.prompts.length;
  const result = await h.engine.loopBack(leader, { lane: lane.id, stage: "pr", reason: "The base moved and the change is stale." });
  assert.equal(result.ok, true);
  assert.equal(result.from, "pr");
  assert.equal(result.to, "implement");
  assert.equal(result.attempt, 2);
  assert.deepEqual(result.loop, { count: 1, max: 3 });
  assert.deepEqual(result.nextBrief, { delivered: true, delivery: "sent" });
  assert.equal(h.prompts.length, promptsBefore + 1);
  const loopPrompt = h.prompts[h.prompts.length - 1]!;
  assert.match(loopPrompt.text, /delegate stage implement \(factory-implement\), attempt 2/u);
  assert.match(loopPrompt.text, /Loop-back: stage "pr" attempt 1 failed/u);
  assert.match(loopPrompt.text, /The base moved and the change is stale\./u);
  assert.match(loopPrompt.text, /loop budget 1\/3/u);
  let state = await h.store.read();
  let updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.loopCounts["pr->implement"], 1);
  assert.equal(updated.stageRuns.find((run) => run.stageId === "pr")!.status, "failed");

  for (const stageId of ["implement", "verify", "review"]) {
    await h.store.completeStage({ laneId: lane.id, stageId, outcome: "passed" });
  }
  state = await h.store.read();
  updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "pr");
  assert.deepEqual(updated.stageRuns.filter((run) => run.stageId === "pr").map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  const promptsBeforeEnter = h.prompts.length;
  const entered = await h.engine.enterLane(lane.id, { reason: "advance" });
  assert.equal(entered.prompted, true);
  assert.equal(h.prompts.length, promptsBeforeEnter + 1);
  const prPrompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prPrompt.text, /delegate stage pr \(factory-pr\), attempt 2/u);
  assert.ok(
    prPrompt.text.includes(`Existing pull request: ${PR_URL} \u2014 update this pull request on the same branch; never open another.`),
    "the retried pr brief names the pull request the lane already recorded",
  );
  assert.equal((await h.store.read()).artifacts.filter((artifact) => artifact.kind === "pr").length, 1, "no second pull request artifact was created");
});

test("a second pr-stage brief names the lane's existing pull request so it is updated instead of opened twice", async () => {
  const h = await setup();
  await h.writePipeline("pr-loop", [
    "name: pr-loop",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: pr",
    "    skill: factory-pr",
    "  - id: review",
    "    skill: factory-review",
    "    loop_to: pr",
    "    max_retries: 2",
    "",
  ].join("\n"));
  const lane = await startLane(h, { worktree: false, pipeline: "pr-loop" });
  const leader = leaderOf(lane);
  assert.equal(h.prompts[0]!.text.includes("Existing pull request"), false, "a first pass names no existing pull request");

  await h.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  await h.store.completeStage({ laneId: lane.id, stageId: "pr", outcome: "passed" });

  const promptsBefore = h.prompts.length;
  const result = await h.engine.loopBack(leader, { lane: lane.id, stage: "review", reason: "The tests still fail on the pull request." });
  assert.equal(result.ok, true);
  assert.equal(result.to, "pr");
  assert.equal(h.prompts.length, promptsBefore + 1, "the second pr pass gets its brief");
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /stage "pr", attempt 2/u);
  assert.ok(
    prompt.text.includes(`Existing pull request: ${PR_URL} \u2014 update this pull request on the same branch; never open another.`),
    "the second pr-stage brief names the pull request the lane already recorded",
  );
  assert.ok(
    prompt.text.includes(composeNodeBrief({
      lane: { id: lane.id, title: "Fix the form", repoDir: h.repoDir, cwd: lane.cwd, specPath: laneSpecPath(h.factoryDir, lane.id) },
      stage: { id: "pr", skill: "factory-pr" },
      attempt: { number: 2, outputDir: attemptOutputDir(h.factoryDir, lane.id, "pr", 2) },
      skill: { text: "SKILL BODY factory-pr", path: "/skills/factory-pr/SKILL.md" },
      reads: [],
      existingPullRequest: PR_URL,
      loopBack: { fromStageId: "review", fromAttempt: 1, reason: "The tests still fail on the pull request.", count: 1, max: 2 },
    })),
    "the delivered brief is the whole node brief, verbatim, with its existing-pull-request line",
  );
});

test("a loop-back from a busy leader turn queues the target brief and settles the arc", async () => {
  const h = await setup();
  await h.writePipeline("loop", [
    "name: loop",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 2",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "loop", group: "default" });
  const leader = leaderOf(lane);
  await h.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
  h.sessions.busyIds.add(leader);
  const result = await h.engine.loopBack(leader, { lane: lane.id, stage: "verify", reason: "login.test.ts failed: expected 200" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.nextBrief, { delivered: true, delivery: "queued" });
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.currentStageId, "implement");
  assert.equal(updated.loopCounts["verify->implement"], 1);
  assert.deepEqual(updated.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["verify", "loop_back"]]);
  const queued = h.prompts[h.prompts.length - 1]!;
  assert.equal(queued.sessionId, leader);
  assert.equal(queued.delivery, "queued");
  assert.match(queued.text, /stage "implement", attempt 2/u);
  assert.match(queued.text, /Loop-back: stage "verify" attempt 1 failed/u);
});

test("loopBack refuses a stage with no arc as verdict_not_allowed and a spent budget as budget_spent with a card", async () => {
  const h = await setup();
  await h.writePipeline("no-arc", [
    "name: no-arc",
    "worktree: false",
    "stages:",
    "  - id: plan",
    "    skill: factory-plan",
    "",
  ].join("\n"));
  const noArc = await startLane(h, { worktree: false, pipeline: "no-arc", group: "default" });
  const refused = await h.engine.loopBack(leaderOf(noArc), { lane: noArc.id, stage: "plan", reason: "Failed." });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "verdict_not_allowed");
  assert.match(refused.ok ? "" : refused.error, /declares no loop_to arc/u);

  const h2 = await setup();
  await h2.writePipeline("tight", [
    "name: tight",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 1",
    "",
  ].join("\n"));
  const lane = await startLane(h2, { pipeline: "tight", group: "default" });
  const leader = leaderOf(lane);
  await h2.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
  const first = await h2.engine.loopBack(leader, { lane: lane.id, stage: "verify", reason: "Checks failed." });
  assert.equal(first.ok, true);
  await h2.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
  const implementRunsBefore = (await h2.store.read()).lanes[0]!.stageRuns.filter((run) => run.stageId === "implement").length;
  const promptsBefore = h2.prompts.length;
  const spent = await h2.engine.loopBack(leader, { lane: lane.id, stage: "verify", reason: "Still failing." });
  assert.equal(spent.ok, false);
  assert.equal(spent.code, "budget_spent");
  assert.ok(spent.decisionId);
  const state = await h2.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.status, "waiting_decision");
  assert.equal(updated.waitingDecisionId, spent.decisionId);
  assert.equal(updated.loopCounts["verify->implement"], 1, "no extra loop was counted");
  assert.equal(updated.stageRuns.filter((run) => run.stageId === "implement").length, implementRunsBefore, "no extra attempt was started");
  assert.equal(updated.loopEvents.length, 1);
  assert.equal(h2.arenaCalls.length, 0, "a spent budget raises no Arena");
  const card = state.decisions.find((decision) => decision.id === spent.decisionId);
  assert.ok(card);
  assert.equal(card!.kind, "escalation");
  assert.match(card!.impact.detail, /used all 1 loop\(s\) back to "implement"/u);
  assert.equal(h2.prompts.length, promptsBefore, "the leader is not prompted with a new attempt");
});

test("a spent loop budget settles verify's pass and its card's retry opens the next attempt in its own directory", async () => {
  const h = await setup();
  await h.writePipeline("tight", [
    "name: tight",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 0",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "tight", group: "default" });
  const leader = leaderOf(lane);
  await h.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });

  // The first pass wrote its report and manifest into its own attempt directory.
  const report1 = join(attemptOutputDir(h.factoryDir, lane.id, "verify", 1), "report.md");
  await mkdir(attemptOutputDir(h.factoryDir, lane.id, "verify", 1), { recursive: true });
  const reportText = "# Verify pass 1\n\nThe login test fails.\n";
  await writeFile(report1, reportText, "utf8");
  const manifestText = [
    "node: verify",
    "attempt: 1",
    "status: failed",
    "summary: the login test fails",
    "checks:",
    "  - cmd: npm test",
    "    exit: 1",
    "",
  ].join("\n");
  const manifest1 = await writeManifest(h, lane, "verify", 1, manifestText);

  h.advanceClock(30_000);
  const spent = await h.engine.loopBack(leader, { lane: lane.id, stage: "verify", reason: "Still failing." });
  assert.equal(spent.ok, false);
  assert.equal(spent.code, "budget_spent");
  const decisionId = typeof spent.decisionId === "string" ? spent.decisionId : "";
  assert.ok(decisionId, "a spent budget raises a card instead of looping");
  const waitingState = await h.store.read();
  const waiting = waitingState.lanes[0]!;
  assert.equal(waiting.status, "waiting_decision");
  const pass1 = waiting.stageRuns.filter((run) => run.stageId === "verify").at(-1)!;
  assert.equal(pass1.attempt, 1);
  assert.equal(pass1.status, "failed", "the pass that spent the budget is settled, not left open");
  assert.ok(pass1.endedAt);
  assert.ok((pass1.durationMs ?? 0) > 0, "the settled pass is timed");
  assert.equal(waiting.stageTimeMs.verify, pass1.durationMs, "its time counts toward the stage's total");

  // Answering the card's retry re-enters the stage as its next attempt, in its own attempt directory.
  const promptsBefore = h.prompts.length;
  await h.engine.answerDecision(decisionId, { optionId: "retry" });
  assert.equal(h.prompts.length, promptsBefore + 1, "the leader is prompted with the next attempt's brief");
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /stage "verify", attempt 2/u, "the re-entry is the stage's second attempt");
  const attempt2Dir = attemptOutputDir(h.factoryDir, lane.id, "verify", 2);
  assert.ok(prompt.text.includes(attempt2Dir), `the brief names the second attempt's output directory: ${attempt2Dir}`);
  const writeLine = prompt.text.split("\n").find((line) => line.startsWith("Write your report.md and state.yaml here: "));
  assert.equal(
    writeLine,
    `Write your report.md and state.yaml here: ${attempt2Dir}`,
    "the node is told to write into the second attempt's directory, never the first's",
  );

  // The first pass's own files are left exactly where they were written.
  assert.equal(await readFile(report1, "utf8"), reportText);
  assert.equal(await readFile(manifest1, "utf8"), manifestText);

  const retried = await h.store.read();
  const updated = retried.lanes[0]!;
  const verifyRuns = updated.stageRuns.filter((run) => run.stageId === "verify");
  assert.deepEqual(verifyRuns.map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  assert.equal(updated.stageVisits.verify, 2);
  assert.equal(updated.stageTimeMs.verify, pass1.durationMs, "answering the card accrues no time by itself");
  assert.equal(updated.status, "running");

  // The advance reads the running attempt's own manifest: the previous pass's is left malformed where it was written,
  // and the second attempt has written none yet, which is allowed.
  await writeFile(manifest1, "node: verify\nattempt: 1\nstatus: ok\nunknown_key: boom\n", "utf8");
  await assert.rejects(readFile(join(attempt2Dir, "state.yaml"), "utf8"), { code: "ENOENT" });
  const advanced = await h.engine.advanceStage(leader, { lane: lane.id, stage: "verify", reason: "The retry is green." });
  assert.equal(advanced.ok, true, `the advance never reads the previous attempt's manifest: ${advanced.ok ? "" : advanced.error}`);
  const completed = (await h.store.read()).lanes[0]!;
  const settledRun = completed.stageRuns.filter((run) => run.stageId === "verify").at(-1)!;
  assert.equal(settledRun.attempt, 2);
  assert.equal(settledRun.status, "passed");
  assert.equal(settledRun.manifest, undefined, "no manifest was read from the first attempt's directory");
  assert.equal(completed.status, "completed", "the last stage passing completes the lane");
});

test("a paused lane's spent-budget card starts the next attempt when the lane is resumed", async () => {
  const h = await setup();
  await h.writePipeline("tight", [
    "name: tight",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 0",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "tight", group: "default" });
  const leader = leaderOf(lane);
  await h.store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
  h.advanceClock(45_000);
  const spent = await h.engine.loopBack(leader, { lane: lane.id, stage: "verify", reason: "Still failing." });
  assert.equal(spent.ok, false);
  assert.equal(spent.code, "budget_spent");
  const decisionId = typeof spent.decisionId === "string" ? spent.decisionId : "";
  assert.ok(decisionId, "a spent budget raises a card instead of looping");
  const pass1 = (await h.store.read()).lanes[0]!.stageRuns.filter((run) => run.stageId === "verify").at(-1)!;
  assert.equal(pass1.status, "failed", "the pass that spent the budget is settled");
  assert.ok((pass1.durationMs ?? 0) > 0, "the settled pass is timed");

  // Pausing keeps the card and the settled pass, and answering the card while paused starts nothing.
  const paused = await h.engine.pauseLane(lane.id);
  assert.equal(paused.status, "paused");
  const promptsBefore = h.prompts.length;
  await h.engine.answerDecision(decisionId, { optionId: "retry" });
  assert.equal(h.prompts.length, promptsBefore, "an answer never starts work in a paused lane");
  const answered = (await h.store.read()).lanes[0]!;
  assert.equal(answered.status, "paused");
  assert.equal(answered.waitingDecisionId, undefined);
  assert.equal(answered.stageRuns.filter((run) => run.stageId === "verify").length, 1, "no attempt started while paused");
  assert.equal(answered.stageVisits.verify, 1);

  // Resuming puts the lane back to work as the stage's next attempt, in its own attempt directory.
  const resumed = await h.engine.resumeLane(lane.id);
  assert.equal(resumed.status, "running");
  assert.equal(h.prompts.length, promptsBefore + 1, "the resume prompts the leader with the next attempt's brief");
  const brief = h.prompts[h.prompts.length - 1]!;
  assert.equal(brief.sessionId, leader);
  assert.match(brief.text, /stage "verify", attempt 2/u, "the resume starts the stage's second attempt");
  const attempt2Dir = attemptOutputDir(h.factoryDir, lane.id, "verify", 2);
  assert.ok(brief.text.includes(attempt2Dir), `the brief names the second attempt's output directory: ${attempt2Dir}`);
  const resumedWriteLine = brief.text.split("\n").find((line) => line.startsWith("Write your report.md and state.yaml here: "));
  assert.equal(resumedWriteLine, `Write your report.md and state.yaml here: ${attempt2Dir}`, "the resumed lane writes into its own attempt directory");
  const running = (await h.store.read()).lanes[0]!;
  const verifyRuns = running.stageRuns.filter((run) => run.stageId === "verify");
  assert.deepEqual(verifyRuns.map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  assert.equal(running.stageVisits.verify, 2);
  assert.equal(running.stageTimeMs.verify, pass1.durationMs, "the resumed lane counts no time of its own");
  assert.equal(running.currentStageStartedAt, verifyRuns.at(-1)!.startedAt, "the stage's clock moved to the new attempt");
});

test("recordArtifact maps the six YAML kinds, keeps paths inside the checkout and refuses paths outside", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const leader = leaderOf(lane);
  const checkout = lane.worktree!.path;

  const spec = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "plan", kind: "spec", label: "Spec", path: join(checkout, "spec.md") });
  assert.equal(spec.ok, true);
  assert.equal(spec.kind, "plan", "spec maps to the ledger's plan kind");
  const log = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "plan", kind: "log", label: "Typecheck log", text: "exit 0\n" });
  assert.equal(log.kind, "test-report", "log maps to the ledger's test-report kind");
  const note = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "plan", kind: "note", label: "Tier 1 note", text: "Chose the helper file." });
  assert.equal(note.kind, "note");
  const state = await h.store.read();
  assert.deepEqual(state.artifacts.map((artifact) => artifact.kind), ["plan", "test-report", "note"]);

  // A symlink inside the checkout that points outside is refused, as is a plain outside path.
  const outside = join(h.dir, "outside.txt");
  await writeFile(outside, "secret\n", "utf8");
  await symlink(outside, join(checkout, "escape.txt"));
  const before = await h.store.read();
  const escaped = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "plan", kind: "note", label: "Escape", path: join(checkout, "escape.txt") });
  assert.equal(escaped.ok, false);
  assert.equal(escaped.code, "artifact_outside_checkout");
  const outsidePath = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "plan", kind: "note", label: "Outside", path: outside });
  assert.equal(outsidePath.code, "artifact_outside_checkout");
  assert.equal((await h.store.read()).artifacts.length, before.artifacts.length, "a refused artifact is not recorded");

  const badKind = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "plan", kind: "video", label: "Nope" });
  assert.equal(badKind.ok, false);
  assert.equal(badKind.code, "invalid_artifact");
});

test("recording a screenshot stages its file once for a media href, and a staging failure keeps the path alone", async () => {
  // 1x1 transparent PNG: a real image file the real staging port accepts.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wD/6fFZAAAAAElFTkSuQmCC", "base64");
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const leader = leaderOf(lane);
  const checkout = lane.worktree!.path;
  const shot = join(checkout, "login.png");
  await writeFile(shot, png);

  const recorded = await h.engine.recordArtifact(leader, { lane: lane.id, stage: "plan", kind: "screenshot", label: "Login screen", path: shot });
  assert.equal(recorded.ok, true);
  const stored = (await h.store.read()).artifacts.find((artifact) => artifact.id === recorded.artifactId);
  assert.ok(stored, "the screenshot artifact is recorded");
  assert.match(stored!.path ?? "", /login\.png$/u, "the file inside the checkout is kept as the path");
  assert.match(stored!.href ?? "", /^\/__hui\/media\//u, "the staged media URL is recorded as the href");

  // A screenshot that already names an href is recorded as given, and no other kind is staged at all.
  const staged: Array<readonly string[]> = [];
  const counting = await setup({
    stageMedia: async (_root, paths) => {
      staged.push(paths);
      return [{ id: "00000000-0000-4000-8000-000000000000", name: "login.png", kind: "image", mimeType: "image/png", size: png.length, url: "/__hui/media/00000000-0000-4000-8000-000000000000/login.png" }];
    },
  });
  const second = await startLane(counting, { worktree: false });
  const secondLeader = leaderOf(second);
  const given = await counting.engine.recordArtifact(secondLeader, { lane: second.id, stage: second.currentStageId, kind: "screenshot", label: "Hosted shot", path: join(counting.repoDir, "hosted.png"), href: "https://example.com/shot.png" });
  assert.equal(given.ok, true);
  const givenStored = (await counting.store.read()).artifacts.find((artifact) => artifact.id === given.artifactId);
  assert.equal(givenStored!.href, "https://example.com/shot.png");
  await counting.engine.recordArtifact(secondLeader, { lane: second.id, stage: second.currentStageId, kind: "log", label: "Log", path: join(counting.repoDir, "log.txt") });
  await counting.engine.recordArtifact(secondLeader, { lane: second.id, stage: second.currentStageId, kind: "log", label: "No file" });
  assert.deepEqual(staged, [], "nothing was staged: the href was given and the other kinds are never staged");

  // A call that will be refused for its text stages nothing: no unreferenced copy is left behind.
  const refused = await counting.engine.recordArtifact(secondLeader, { lane: second.id, stage: second.currentStageId, kind: "screenshot", label: "Bad text", path: join(counting.repoDir, "login.png"), text: 42 });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_request");
  assert.deepEqual(staged, [], "a call refused for its text leaves no staged copy behind");

  // A staging port that throws leaves the artifact recorded with its path and no href, and the tool still succeeds.
  const failing = await setup({
    stageMedia: async () => {
      throw new Error("The presented-media store is unavailable.");
    },
  });
  const third = await startLane(failing, { worktree: undefined });
  const thirdLeader = leaderOf(third);
  const thirdShot = join(third.worktree!.path, "login.png");
  await writeFile(thirdShot, png);
  const failed = await failing.engine.recordArtifact(thirdLeader, { lane: third.id, stage: "plan", kind: "screenshot", label: "Login screen", path: thirdShot });
  assert.equal(failed.ok, true, "a staging failure never refuses the tool");
  const failedStored = (await failing.store.read()).artifacts.find((artifact) => artifact.id === failed.artifactId);
  assert.ok(failedStored, "the screenshot artifact is recorded anyway");
  assert.match(failedStored!.path ?? "", /login\.png$/u);
  assert.equal(failedStored!.href, undefined, "no href is recorded when staging failed");
});

test("recording a pull request artifact ensures the lane's shepherd watcher and a watcher failure leaves a lane note", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const prUrl = "https://github.com/acme/hui/pull/42";

  const pr = await h.engine.recordArtifact(leader, { lane: lane.id, stage: lane.currentStageId, kind: "pr", label: "PR #42", href: prUrl });
  assert.equal(pr.ok, true);
  assert.equal(pr.kind, "pr");
  assert.deepEqual(pr["shepherd"], { ok: true, action: "started", watcherId: "w-1" });
  assert.deepEqual(h.shepherdCalls, [{ laneId: lane.id, sessionId: leader, prUrl }]);
  assert.equal(h.shepherdCalls[0]!.reportInitial, undefined, "recording a pr artifact keeps the default baseline command");

  // Only a `pr` artifact whose href is a GitHub pull request URL asks for a watcher.
  await h.engine.recordArtifact(leader, { lane: lane.id, stage: lane.currentStageId, kind: "note", label: "Not a PR", href: prUrl });
  await h.engine.recordArtifact(leader, { lane: lane.id, stage: lane.currentStageId, kind: "pr", label: "Elsewhere", href: "https://example.com/pull/42" });
  await h.engine.recordArtifact(leader, { lane: lane.id, stage: lane.currentStageId, kind: "pr", label: "No link" });
  assert.equal(h.shepherdCalls.length, 1, "only the pull request artifact ensures a watcher");

  // A shepherd port that throws never fails the artifact record: the artifact is stored and a lane note names why.
  h.shepherdResult.value = new Error("The watcher service is unavailable.");
  const failed = await h.engine.recordArtifact(leader, { lane: lane.id, stage: lane.currentStageId, kind: "pr", label: "PR #43", href: "https://github.com/acme/hui/pull/43" });
  assert.equal(failed.ok, true, "a shepherd failure does not fail the artifact record");
  assert.equal(failed.kind, "pr");
  assert.deepEqual(failed["shepherd"], { ok: false, error: "The watcher service is unavailable." });
  const state = await h.store.read();
  assert.equal(state.artifacts.filter((artifact) => artifact.kind === "pr").length, 4, "the pull request itself is recorded");
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Shepherd watcher not started");
  assert.ok(note, "the failure is recorded as a lane note");
  assert.match(note!.content ?? "", /watcher service is unavailable/iu);
  assert.match(note!.content ?? "", /\/pull\/43/u);

  // A port that answers a settled failure is recorded the same way.
  h.shepherdResult.value = { ok: false, error: "The conversation already has 10 watchers." };
  const refused = await h.engine.recordArtifact(leader, { lane: lane.id, stage: lane.currentStageId, kind: "pr", label: "PR #44", href: "https://github.com/acme/hui/pull/44" });
  assert.equal(refused.ok, true);
  assert.deepEqual(refused["shepherd"], { ok: false, error: "The conversation already has 10 watchers." });
  const later = await h.store.read();
  assert.ok(later.artifacts.some((artifact) => artifact.label === "Shepherd watcher not started" && /watchers/u.test(artifact.content ?? "")));
});

test("factory_escalate tier 3 raises a Decision Inbox card and moves the lane to waiting_decision", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const tierOne = await h.engine.escalate(leader, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    lane: lane.id, stage: "plan", tier: 1, title: "Small", question: "?", recommendation: "Decide it yourself.",
    options: [{ id: "a", label: "A", recommended: true }],
  });
  assert.equal(tierOne.code, "tier_not_allowed");
  const result = await h.engine.escalate(leader, {
    lane: lane.id,
    stage: "plan",
    tier: 3,
    title: "Spec contradicts the code",
    question: "Which one wins?",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Follow the code and note the spec gap.",
    options: [{ id: "spec", label: "Spec" }, { id: "code", label: "Code", recommended: true, detail: "Keep behaviour." }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.tier, 3);
  assert.ok(result.decisionId);
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.status, "waiting_decision");
  assert.equal(updated.waitingDecisionId, result.decisionId);
  const card = state.decisions.find((decision) => decision.id === result.decisionId)!;
  assert.equal(card.kind, "escalation");
  assert.equal(card.impact.headline, "Spec contradicts the code");
  assert.equal(card.impact.detail, "Which one wins?");
  assert.equal(card.recommendation, "Follow the code and note the spec gap.");
  assert.equal(card.whatChanged, "What changed.");
  assert.equal(card.whyBlocked, "Why blocked.");
  assert.deepEqual(card.options.map((option) => [option.id, option.recommended]), [["spec", undefined], ["code", true]]);
  assert.equal(card.questions.length, 1);
  assert.deepEqual(card.questions[0]!.options.map((option) => option.label), ["Spec", "Code"]);

  // A second call on the lane that now waits on its card is stale, and a wrong tier is not allowed.
  const stale = await h.engine.escalate(leader, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    lane: lane.id, stage: "plan", tier: 3, title: "Again", question: "Again?", recommendation: "No.",
    options: [{ id: "a", label: "A", recommended: true }],
  });
  assert.equal(stale.code, "stale_stage");
});

test("factory_escalate accepts the leader and a node subagent created for the current attempt, and refuses a stale attempt's subagent and everyone else", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const params = {
    lane: lane.id,
    stage: "plan",
    tier: 3,
    title: "A node asks",
    question: "Which approach?",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Approach A.",
    options: [{ id: "a", label: "A", recommended: true }, { id: "b", label: "B" }],
  };
  const stranger = await h.engine.escalate("stranger", params);
  assert.equal(stranger.code, "wrong_caller");
  assert.equal((await h.store.read()).decisions.length, 0);

  // A subagent spawned for the current attempt: its record is a child of the leader and was created after the run
  // started, so it may escalate — and a node escalation routes to the Lane Leader first (lane note, no Decision card).
  const runStarted = (await h.store.read()).lanes[0]!.stageRuns[0]!.startedAt!;
  h.sessions.records.set("child-1", { parentId: leader, createdAt: runStarted });
  h.sessions.records.set("grandchild-1", { parentId: "child-1", createdAt: runStarted });
  const child = await h.engine.escalate("grandchild-1", params);
  assert.equal(child.ok, true);
  assert.equal(child.routedTo, "leader");
  const childState = await h.store.read();
  assert.equal(childState.lanes[0]!.status, "running", "a node escalation never parks the lane on an operator card");
  assert.equal(childState.decisions.length, 0, "a node escalation never raises a Decision Inbox card directly");
  assert.ok(childState.artifacts.some((a) => a.kind === "note" && a.label.includes("Node escalation")), "recorded as a lane note");

  // A descendant of the leader that predates the current attempt — a subagent of a settled earlier attempt, or an
  // Arena candidate — is refused wrong_caller and raises no card.
  const stale = await setup();
  const staleLane = await startLane(stale, { worktree: false });
  const staleLeader = leaderOf(staleLane);
  const staleStarted = (await stale.store.read()).lanes[0]!.stageRuns[0]!.startedAt!;
  stale.sessions.records.set("old-child", { parentId: staleLeader, createdAt: "2026-02-01T09:00:00.000Z" });
  stale.sessions.records.set("old-grandchild", { parentId: "old-child", createdAt: "2026-02-01T09:05:00.000Z" });
  stale.sessions.records.set("arena-candidate", { parentId: staleLeader, createdAt: "2026-02-28T23:59:59.999Z" });
  for (const caller of ["old-child", "old-grandchild", "arena-candidate"]) {
    const refused = await stale.engine.escalate(caller, { ...params, lane: staleLane.id });
    assert.equal(refused.ok, false, caller);
    assert.equal(refused.code, "wrong_caller", caller);
  }
  assert.equal((await stale.store.read()).decisions.length, 0, "a refused caller raises no card");
  assert.equal((await stale.store.read()).lanes[0]!.status, "running");
  // The leader itself still escalates on the same lane.
  const byLeader = await stale.engine.escalate(staleLeader, { ...params, lane: staleLane.id });
  assert.equal(byLeader.ok, true);
  const after = await stale.store.read();
  assert.equal(after.lanes[0]!.status, "waiting_decision");
  assert.equal(after.decisions.length, 1);

  // A session the leader never spawned is refused, and the ledger's current run start is what the check reads: the
  // grandchild that was admitted above would be refused had its record been created before this attempt started.
  const other = await setup();
  const otherLane = await startLane(other, { worktree: false });
  other.sessions.records.set("unrelated", { createdAt: staleStarted });
  const refusedOther = await other.engine.escalate("unrelated", { ...params, lane: otherLane.id });
  assert.equal(refusedOther.code, "wrong_caller");
  // A parentId cycle is walked once and refused, never looped on.
  other.sessions.records.set("cycle-a", { parentId: "cycle-b", createdAt: staleStarted });
  other.sessions.records.set("cycle-b", { parentId: "cycle-a", createdAt: staleStarted });
  const refusedCycle = await other.engine.escalate("cycle-a", { ...params, lane: otherLane.id });
  assert.equal(refusedCycle.code, "wrong_caller");
  assert.equal((await other.store.read()).decisions.length, 0);
});

test("factory_escalate tier 2 uses the Arena port for a winner, a split card, and falls back without one", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const params = {
    lane: lane.id,
    stage: "plan",
    tier: 2,
    title: "Two shapes",
    question: "Which shape?",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Shape A is simpler.",
    options: [{ id: "a", label: "Shape A", recommended: true }, { id: "b", label: "Shape B" }],
  };
  h.arenaResult.value = { kind: "winner", optionId: "a", reason: "Smaller diff and no new dependency." };
  const promptsBefore = h.prompts.length;
  const winner = await h.engine.escalate(leader, params);
  assert.equal(winner.ok, true);
  assert.equal(winner.tier, 2);
  assert.equal(winner.winner, "a");
  assert.equal(h.arenaCalls.length, 1);
  assert.equal(h.arenaCalls[0]!.title, "Two shapes");
  const state = await h.store.read();
  assert.equal(state.lanes[0]!.status, "running");
  assert.equal(state.decisions.length, 0, "a clear winner raises no card");
  const note = state.artifacts.find((artifact) => artifact.kind === "note")!;
  assert.match(note.label, /Arena winner: Shape A/u);
  assert.match(note.content ?? "", /Smaller diff/u);
  assert.equal(h.prompts.length, promptsBefore + 1, "the lane is re-entered with the current stage's brief");

  // A split becomes a tier-3 card whose options are the candidates side by side, carrying the arena's proof.
  const h2 = await setup();
  const lane2 = await startLane(h2, { worktree: false });
  h2.arenaResult.value = { kind: "split", options: [{ id: "a", previewHtml: "<b>A</b>", metrics: { bundleKb: 12 }, diffSize: "+120 −40" }] };
  const split = await h2.engine.escalate(leaderOf(lane2), { ...params, lane: lane2.id });
  assert.equal(split.ok, true);
  assert.equal(split.tier, 3);
  assert.equal(split.arena, "split");
  const splitCard = (await h2.store.read()).decisions.find((decision) => decision.id === split.decisionId)!;
  assert.equal(splitCard.options[0]!.previewHtml, "<b>A</b>");
  assert.deepEqual(splitCard.options[0]!.metrics, { bundleKb: 12 });
  assert.equal(splitCard.options[0]!.diffSize, "+120 −40");
  assert.equal(splitCard.options[1]!.id, "b");
  assert.equal((await h2.store.read()).lanes[0]!.status, "waiting_decision");

  // An Arena that fails falls back to a tier-3 card carrying the escalation content.
  const h4 = await setup();
  h4.arenaResult.value = new Error("the arena provider refused");
  const lane4 = await startLane(h4, { worktree: false });
  const failed = await h4.engine.escalate(leaderOf(lane4), { ...params, lane: lane4.id });
  assert.equal(failed.ok, true);
  assert.equal(failed.tier, 3);
  assert.equal(failed.fallback, "arena_failed");
  assert.equal((await h4.store.read()).lanes[0]!.status, "waiting_decision");
  assert.equal((await h4.store.read()).decisions.length, 1);
  const failedCard = (await h4.store.read()).decisions[0]!;
  assert.deepEqual(failedCard.options.map((option) => option.id), ["a", "b"], "the fallback card keeps the leader's original options");
  assert.equal(failedCard.options.find((option) => option.id === "a")!.recommended, true);
  assert.match(failedCard.whyBlocked, /the arena provider refused/u, "the card names the Arena's reason");
  assert.match(h.arenaCalls[0]!.recommendation, /Shape A/u);
});

test("factory_escalate refuses stale_stage and records nothing when the lane leaves the stage while the Arena runs", async () => {
  for (const outcome of [
    { kind: "error" as const, message: "the arena provider failed after the pause" },
    { kind: "winner" as const, optionId: "a", reason: "Shape A was smaller." },
  ]) {
    let harness: Harness | undefined;
    const h = await setup({
      arena: {
        run: async (request) => {
          await harness!.engine.pauseLane(request.laneId);
          return outcome;
        },
      },
    });
    harness = h;
    const lane = await startLane(h, { worktree: false });
    const before = await h.store.read();
    const result = await h.engine.escalate(leaderOf(lane), {
      lane: lane.id,
      stage: "plan",
      tier: 2,
      title: "Two shapes",
      question: "Which shape?",
      whatChanged: "What changed.",
      whyBlocked: "Why blocked.",
      recommendation: "Shape A is simpler.",
      options: [{ id: "a", label: "Shape A", recommended: true }, { id: "b", label: "Shape B" }],
    });
    assert.equal(result.ok, false, outcome.kind);
    assert.equal(result.code, "stale_stage", outcome.kind);
    assert.match(result.error ?? "", /no longer running stage "plan"/u);
    const after = await h.store.read();
    assert.equal(after.lanes[0]!.status, "paused");
    assert.equal(after.decisions.length, before.decisions.length, `${outcome.kind}: no card is raised`);
    assert.equal(after.artifacts.length, before.artifacts.length, `${outcome.kind}: no winner or comparison note is recorded`);
    assert.equal(after.artifacts.some((artifact) => artifact.label.includes("Arena")), false);
  }
});

test("a tier-2 Arena winner re-enters a busy leader and reports its brief as queued", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  h.arenaResult.value = { kind: "winner", optionId: "a", reason: "Smaller diff and no new dependency." };
  h.sessions.busyIds.add(leader);
  const promptsBefore = h.prompts.length;
  const winner = await h.engine.escalate(leader, {
    lane: lane.id,
    stage: "plan",
    tier: 2,
    title: "Two shapes",
    question: "Which shape?",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Shape A is simpler.",
    options: [{ id: "a", label: "Shape A", recommended: true }, { id: "b", label: "Shape B" }],
  });
  assert.equal(winner.ok, true);
  assert.equal(winner.tier, 2);
  assert.equal(winner.winner, "a");
  assert.deepEqual(winner.nextBrief, { delivered: true, delivery: "queued" });
  const state = await h.store.read();
  assert.equal(state.lanes[0]!.status, "running");
  assert.equal(state.decisions.length, 0, "a clear winner raises no card");
  assert.equal(h.prompts.length, promptsBefore + 1, "the winner's brief was queued behind the leader's turn");
  const queued = h.prompts[h.prompts.length - 1]!;
  assert.equal(queued.sessionId, leader);
  assert.equal(queued.delivery, "queued");
  assert.match(queued.text, /stage "plan", attempt 1/u);
});

test("factory_escalate refuses malformed options, questions and an action card with two questions as invalid_request", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const base = { whatChanged: "What changed.", whyBlocked: "Why blocked.", lane: lane.id, stage: "plan", tier: 3, title: "T", question: "Q", recommendation: "R" };
  const noneRecommended = await h.engine.escalate(leader, { ...base, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] });
  assert.equal(noneRecommended.code, "invalid_request");
  const twoRecommended = await h.engine.escalate(leader, { ...base, options: [{ id: "a", label: "A", recommended: true }, { id: "b", label: "B", recommended: true }] });
  assert.equal(twoRecommended.code, "invalid_request");
  const noOptions = await h.engine.escalate(leader, { ...base, options: [] });
  assert.equal(noOptions.code, "invalid_request");
  const duplicateLabels = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "a", label: "Same", recommended: true }, { id: "b", label: "Same" }],
  });
  assert.equal(duplicateLabels.ok, false);
  assert.equal(duplicateLabels.code, "invalid_request");
  assert.match(duplicateLabels.error, /label "Same" twice/u);
  const tooManyQuestions = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "a", label: "A", recommended: true }],
    questions: Array.from({ length: 9 }, (_, index) => ({ header: `Q${index}`, question: `Question ${index}?`, input: "text" })),
  });
  assert.equal(tooManyQuestions.code, "invalid_request");
  const twoQuestions = [
    { header: "First", question: "First?", input: "options", options: [{ label: "A" }, { label: "B" }] },
    { header: "Second", question: "Second?", input: "text" },
  ];
  const actionWithTwo = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "a", label: "A", recommended: true, action: "merge" }, { id: "b", label: "B" }],
    questions: twoQuestions,
  });
  assert.equal(actionWithTwo.code, "invalid_request");
  const abortWithTwo = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "abort", label: "A", recommended: true }, { id: "b", label: "B" }],
    questions: twoQuestions,
  });
  assert.equal(abortWithTwo.code, "invalid_request");
  const mismatchedLabels = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "approve-merge", label: "Approve and merge", recommended: true, action: "merge" }, { id: "keep", label: "Keep waiting" }],
    questions: [{ header: "Decision", question: "Merge?", input: "options", options: [{ label: "Yes, merge" }, { label: "Not yet" }] }],
  });
  assert.equal(mismatchedLabels.code, "invalid_request");
  const multiSelectQuestion = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "abort", label: "Close the lane", recommended: true }, { id: "keep", label: "Keep waiting" }],
    questions: [{ header: "Decision", question: "Close?", input: "options", multiSelect: true, options: [{ label: "Close the lane" }, { label: "Keep waiting" }] }],
  });
  assert.equal(multiSelectQuestion.code, "invalid_request");
  const remoteImage = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "a", label: "A", recommended: true, previewImage: "https://tracker.example/open.png" }],
  });
  assert.equal(remoteImage.ok, false);
  assert.equal(remoteImage.code, "invalid_request");
  assert.match(remoteImage.error ?? "", /previewImage must be/u);
  const remoteVideo = await h.engine.escalate(leader, {
    ...base,
    options: [{ id: "a", label: "A", recommended: true }],
    previewVideo: "https://tracker.example/clip.mp4",
  });
  assert.equal(remoteVideo.code, "invalid_request");
  assert.equal((await h.store.read()).decisions.length, 0);
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("factory_escalate with no Arena port raises a tier-3 card carrying the escalation content", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  // A second engine over the same store whose deps leave `arena` out entirely.
  const engine = createFactoryEngine({
    store: h.store,
    settings: async () => h.settings,
    sessions: h.sessions,
    git: h.git,
    worktrees: h.worktrees,
    workerStats: async () => ({ workers: [{ id: "local", connected: true }] }),
    run: (async () => "{}") as unknown as typeof runPiUtilityPrompt,
    readNodeSkill: async (skill) => ({ text: `SKILL BODY ${skill}`, path: `/skills/${skill}/SKILL.md` }),
    readSessionGroups: async () => [],
    factoryDir: h.factoryDir,
    workersFile: join(h.factoryDir, "workers.yaml"),
    now: h.now,
  });
  const result = await engine.escalate(leader, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    lane: lane.id, stage: "plan", tier: 2, title: "A fork", question: "Which way?", recommendation: "Way A.",
    options: [{ id: "a", label: "Way A", recommended: true }, { id: "b", label: "Way B" }],
  });
  assert.equal(result.ok, true);
  assert.equal(result.tier, 3);
  assert.equal(result.fallback, "no_arena");
  const state = await h.store.read();
  assert.equal(state.lanes[0]!.status, "waiting_decision");
  const card = state.decisions.find((decision) => decision.id === result.decisionId)!;
  assert.equal(card.impact.headline, "A fork");
  assert.equal(card.impact.detail, "Which way?");
  assert.equal(card.options.length, 2);
});

test("operator controls: pause, resume, steer and takeover", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);

  const paused = await h.engine.pauseLane(lane.id);
  assert.equal(paused.status, "paused");
  assert.ok(paused.pausedAt);
  const promptsWhilePaused = h.prompts.length;
  const entered = await h.engine.enterLane(lane.id, { reason: "resume" });
  assert.equal(entered.prompted, false, "a paused lane starts nothing");
  assert.equal(h.prompts.length, promptsWhilePaused);

  const resumed = await h.engine.resumeLane(lane.id);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.pausedAt, undefined);
  assert.equal(h.prompts.length, promptsWhilePaused + 1, "resuming re-enters the leader from the ledger");
  assert.match(h.prompts[h.prompts.length - 1]!.text, /stage "plan", attempt 1/u);

  // The engine still returns the raw node brief on the entry; only what the leader receives carries the wrapper.
  const reentered = await h.engine.enterLane(lane.id, { reason: "resume" });
  const rawBrief = reentered.brief;
  assert.ok(rawBrief !== undefined, "entering a running lane reports the brief it composed");
  assert.ok(rawBrief.startsWith("# Node brief:"), "the entry carries the raw node brief");
  assert.equal(rawBrief.includes("# Lane Leader"), false, "the entry's brief is not the leader wrapper");
  const delivered = h.prompts[h.prompts.length - 1]!.text;
  assert.match(delivered, /# Lane Leader: delegate stage plan \(factory-plan\), attempt 1/u);
  assert.ok(delivered.includes(rawBrief), "the delivered message wraps that same node brief verbatim");

  // Steering is one prompt into the conversation and writes no ledger state.
  const beforeSteer = await h.store.read();
  const steered = await h.engine.steerLane(lane.id, "Check the failing login test first.");
  assert.deepEqual(steered, { laneId: lane.id, sessionId: leader, queued: false });
  assert.equal(h.prompts[h.prompts.length - 1]!.text, "Check the failing login test first.");
  const afterSteer = await h.store.read();
  assert.equal(afterSteer.revision, beforeSteer.revision, "steering writes no lane state");
  assert.equal(afterSteer.lanes[0]!.updatedAt, beforeSteer.lanes[0]!.updatedAt);

  const takeover = await h.engine.takeoverLane(lane.id);
  assert.equal(takeover.sessionId, leader);
  assert.deepEqual(takeover.target, { kind: "session", id: leader });
  assert.equal(takeover.lane.status, "paused", "takeover pauses the lane");

  // A lane with no leader cannot be taken over or steered.
  const leaderless = await h.store.createLane({
    title: "No leader yet", prompt: "x", repoDir: h.repoDir, cwd: h.repoDir,
    pipeline: { name: "one", worktree: false, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 1 }] },
  });
  await assert.rejects(() => h.engine.takeoverLane(leaderless.id), /no leader session/u);
  await assert.rejects(() => h.engine.steerLane(leaderless.id, "hello"), /no leader session/u);
  await assert.rejects(() => h.engine.steerLane(lane.id, "   "), /needs text/u);
});

test("takeover opens a worker session the lane spawned and refuses a session the lane never held", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  h.sessions.records.set("worker-1", { parentId: leader, createdAt: new Date(0).toISOString() });
  h.sessions.records.set("nested-1", { parentId: "worker-1", createdAt: new Date(0).toISOString() });
  h.sessions.records.set("foreign-1", { parentId: "another-leader" });
  h.sessions.records.set("loop-a", { parentId: "loop-b" });
  h.sessions.records.set("loop-b", { parentId: "loop-a" });

  const nested = await h.engine.takeoverLane(lane.id, { sessionId: "nested-1" });
  assert.equal(nested.sessionId, "nested-1", "a worker below a worker is still the lane's");
  assert.deepEqual(nested.target, { kind: "session", id: "nested-1" });
  assert.equal(nested.lane.status, "paused", "taking a worker over pauses the lane too");

  await assert.rejects(() => h.engine.takeoverLane(lane.id, { sessionId: "foreign-1" }), /not a worker on this lane/u);
  await assert.rejects(() => h.engine.takeoverLane(lane.id, { sessionId: "nobody" }), /not a worker on this lane/u);
  await assert.rejects(() => h.engine.takeoverLane(lane.id, { sessionId: "loop-a" }), /not a worker on this lane/u,
    "a cycle in the parent links is refused instead of looping");

  const blank = await h.engine.takeoverLane(lane.id, { sessionId: "  " });
  assert.equal(blank.sessionId, leader, "a blank session id takes over the leader's own conversation");
});

test("resuming a lane whose brief the port refuses keeps it running and notes the failure instead of throwing", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  await h.engine.pauseLane(lane.id);
  h.sessions.setPromptError(leader, new Error("the conversation is gone"));
  const resumed = await h.engine.resumeLane(lane.id);
  assert.equal(resumed.status, "running", "the lane is resumed even though its brief could not be delivered");
  const state = await h.store.read();
  assert.equal(state.lanes[0]!.status, "running");
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Stage brief not delivered");
  assert.ok(note, "the undelivered brief is recorded as a lane note");
  assert.match(note!.content ?? "", /stage "plan", attempt 1/u);
  assert.match(note!.content ?? "", /the conversation is gone/u);
});

test("closing a lane behind the dirty guard refuses, raises one card and removes nothing; force closes and keeps the branch", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const checkout = lane.worktree!.path;
  h.worktrees.setInspect({
    path: checkout,
    branch: lane.worktree!.branch,
    repository: lane.worktree!.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const risk = await h.engine.closeLane(lane.id, {});
  assert.equal(risk.kind, "risk");
  assert.deepEqual(risk.risks, ["dirty"]);
  assert.equal(h.removed.length, 0);
  const afterRisk = await h.store.read();
  assert.equal(afterRisk.lanes[0]!.status, "waiting_decision", "the guard refusal moves the lane to its card");
  assert.equal(afterRisk.lanes[0]!.closedAt, undefined);
  const cards = afterRisk.decisions.filter((decision) => decision.impact.headline === "Lane worktree has work to lose");
  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.kind, "escalation");

  // A second close without force raises no second card.
  const riskAgain = await h.engine.closeLane(lane.id, {});
  assert.equal(riskAgain.kind, "risk");
  const afterSecondRisk = await h.store.read();
  assert.equal(afterSecondRisk.decisions.filter((decision) => decision.impact.headline === "Lane worktree has work to lose").length, 1);

  // Forcing closes the lane and removes the checkout, keeping the branch because no pull request was opened.
  h.worktrees.setInspect(undefined);
  const closed = await h.engine.closeLane(lane.id, { force: true });
  assert.equal(closed.kind, "closed");
  if (closed.kind !== "closed") return;
  assert.equal(closed.lane.status, "closed");
  assert.ok(closed.lane.closedAt);
  assert.deepEqual(closed.cleanup, { removed: true, risks: [], inspection: h.worktrees.inspectOptions({ repository: lane.worktree!.repository, path: checkout, branch: lane.worktree!.branch }) });
  assert.equal(h.removed.length, 1);
  assert.equal(h.removed[0]!.keepBranch, true);
  assert.equal(h.removed[0]!.force, true);
  const stateAfterClose = await h.store.read();
  assert.ok(stateAfterClose.artifacts.some((artifact) => artifact.kind === "note" && artifact.label === "Lane closed"), "the dismissal is recorded in the ledger");
  assert.equal(stateAfterClose.decisions.find((decision) => decision.impact.headline === "Lane worktree has work to lose")?.status, "dismissed");

  // A lane that recorded a pull-request artifact deletes its branch on close.
  const second = await setup();
  const prLane = await startLane(second, { worktree: undefined });
  await second.store.recordArtifact({ laneId: prLane.id, stageId: "plan", kind: "pr", label: "Draft PR", href: "https://example.invalid/pr/1" });
  const prClosed = await second.engine.closeLane(prLane.id, {});
  assert.equal(prClosed.kind, "closed");
  assert.equal(second.removed[0]!.keepBranch, undefined, "a lane with a pull request deletes its branch");

  // A cleanup that throws after the close committed answers the closed lane with its cleanup error.
  const third = await setup();
  const throwing = await startLane(third, { worktree: undefined });
  third.worktrees.setRemoveError(new Error("Could not delete branch"));
  const failedCleanup = await third.engine.closeLane(throwing.id, {});
  assert.equal(failedCleanup.kind, "closed");
  if (failedCleanup.kind !== "closed") return;
  assert.equal(failedCleanup.lane.status, "closed");
  assert.equal(failedCleanup.cleanup?.removed, false);
  assert.equal(failedCleanup.cleanup?.error, "Could not delete branch");

  await assert.rejects(() => h.engine.closeLane("missing", {}), /Unknown factory lane/u);
});

test("closing a lane stops and dismisses its shepherd watcher; a failed dismissal notes it and never fails the close", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const dismissCalls: Array<{ laneId: string; sessionId: string; prUrl: string }> = [];
  h.shepherdPort.dismiss = async ({ lane: called, sessionId, prUrl }) => {
    dismissCalls.push({ laneId: called.id, sessionId, prUrl });
    return { ok: true };
  };
  const closed = await h.engine.closeLane(lane.id, {});
  assert.equal(closed.kind, "closed");
  assert.deepEqual(dismissCalls, [{ laneId: lane.id, sessionId: leaderOf(lane), prUrl: PR_URL }]);

  const h2 = await setup();
  const second = await startLane(h2, { worktree: false });
  await h2.store.recordArtifact({ laneId: second.id, kind: "pr", label: "Pull request", href: PR_URL });
  h2.shepherdPort.dismiss = async () => ({ ok: false, error: "the watcher service refused the stop" });
  const closed2 = await h2.engine.closeLane(second.id, {});
  assert.equal(closed2.kind, "closed");
  assert.equal(closed2.lane.status, "closed");
  const state2 = await h2.store.read();
  const note = state2.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Shepherd watcher left running");
  assert.ok(note, "a watcher that could not be dismissed is recorded as a lane note");
  assert.match(note!.content ?? "", /left running/u);
  assert.match(note!.content ?? "", /refused the stop/u);
  assert.equal(
    note!.content,
    `The lane ended but its shepherd watcher on ${PR_URL} was left running: the watcher service refused the stop`,
  );

  const h3 = await setup();
  const noPr = await startLane(h3, { worktree: false });
  const noPrCalls: string[] = [];
  h3.shepherdPort.dismiss = async ({ lane: called }) => { noPrCalls.push(called.id); return { ok: true }; };
  await h3.engine.closeLane(noPr.id, {});
  assert.deepEqual(noPrCalls, [], "a lane with no recorded pull request dismisses nothing");

  const h4 = await setup();
  const noPort = await startLane(h4, { worktree: false });
  await h4.store.recordArtifact({ laneId: noPort.id, kind: "pr", label: "Pull request", href: PR_URL });
  delete h4.shepherdPort.dismiss;
  const closedNoPort = await h4.engine.closeLane(noPort.id, {});
  assert.equal(closedNoPort.kind, "closed", "a lane with no dismiss port still closes");
});

test("aborting from a card stops and dismisses the lane's shepherd watcher", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await h.store.escalate({ laneId: lane.id, reason: "Stop this lane." });
  const dismissCalls: Array<{ laneId: string; sessionId: string; prUrl: string }> = [];
  h.shepherdPort.dismiss = async ({ lane: called, sessionId, prUrl }) => {
    dismissCalls.push({ laneId: called.id, sessionId, prUrl });
    return { ok: true };
  };
  const answered = await h.engine.answerDecision(card.id, { optionId: "abort" });
  assert.equal(answered.lane.status, "closed");
  assert.deepEqual(dismissCalls, [{ laneId: lane.id, sessionId: leaderOf(lane), prUrl: PR_URL }]);
});

test("a stage that completes the lane dismisses its shepherd watcher, while an ordinary advance leaves it running", async () => {
  const h = await setup();
  await h.writePipeline("two-step", [
    "name: two-step",
    "worktree: false",
    "stages:",
    "  - id: plan",
    "    skill: factory-plan",
    "  - id: implement",
    "    skill: factory-implement",
    "",
  ].join("\n"));
  const lane = await startLane(h, { pipeline: "two-step" });
  const leader = leaderOf(lane);
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const dismissCalls: string[] = [];
  h.shepherdPort.dismiss = async ({ lane: called, sessionId, prUrl }) => {
    dismissCalls.push(`${called.id}|${sessionId}|${prUrl}`);
    return { ok: true };
  };
  const advanced = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "Plan is ready." });
  assert.equal(advanced.ok, true);
  assert.equal((await h.store.read()).lanes[0]!.status, "running");
  assert.equal(dismissCalls.length, 0, "an ordinary advance keeps the lane and its watcher");

  const completed = await h.engine.advanceStage(leader, { lane: lane.id, stage: "implement", reason: "Implemented and done." });
  assert.equal(completed.ok, true);
  assert.equal((await h.store.read()).lanes[0]!.status, "completed");
  assert.deepEqual(dismissCalls, [`${lane.id}|${leader}|${PR_URL}`], "the completed lane dismisses its shepherd watcher");
});

test("closing a lane archives its leader conversation, and an archive that fails still closes it", async () => {
  // A close commits the ledger first, then archives the leader conversation in the session registry.
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const leader = leaderOf(lane);
  const closed = await h.engine.closeLane(lane.id, {});
  assert.equal(closed.kind, "closed");
  assert.deepEqual(h.sessions.archived, [leader], "the leader conversation is archived once, never deleted");

  // A session port that offers no archive at all still closes the lane and records no note about it.
  const unport = await setup();
  const plain = await startLane(unport, { worktree: undefined });
  delete unport.sessions.archive;
  const plainClosed = await unport.engine.closeLane(plain.id, {});
  assert.equal(plainClosed.kind, "closed");
  const plainState = await unport.store.read();
  assert.equal(plainState.artifacts.some((artifact) => artifact.label === "Leader session left unarchived"), false,
    "a host with no archive has nothing to record");

  // A lane with no leader session archives nothing.
  const leaderless = await setup();
  const bare = await leaderless.store.createLane({
    title: "No leader yet", prompt: "x", repoDir: leaderless.repoDir, cwd: leaderless.repoDir,
    pipeline: { name: "one", worktree: false, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 1 }] },
  });
  const bareClosed = await leaderless.engine.closeLane(bare.id, {});
  assert.equal(bareClosed.kind, "closed");
  assert.deepEqual(leaderless.sessions.archived, [], "a lane with no leader session archives nothing");

  // An archive that throws leaves the lane closed and records the conversation and the error as a lane note.
  const failing = await setup();
  const noted = await startLane(failing, { worktree: undefined });
  const notedLeader = leaderOf(noted);
  failing.sessions.setArchiveError(new Error("the session registry is read-only"));
  const stillClosed = await failing.engine.closeLane(noted.id, {});
  assert.equal(stillClosed.kind, "closed", "a refused archive never undoes a close that committed");
  assert.equal(stillClosed.kind === "closed" ? stillClosed.lane.status : "", "closed");
  const notedState = await failing.store.read();
  const note = notedState.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Leader session left unarchived");
  assert.ok(note, "the conversation left unarchived is recorded as a lane note");
  assert.ok((note.content ?? "").includes(notedLeader), "the note names the leader conversation");
  assert.match(note.content ?? "", /the session registry is read-only/u);

  // A guarded refusal that closed nothing archives nothing; the forced close that follows archives it.
  const guarded = await setup();
  const dirty = await startLane(guarded, { worktree: undefined });
  const checkout = dirty.worktree!;
  guarded.worktrees.setInspect({
    path: checkout.path,
    branch: checkout.branch,
    repository: checkout.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const risk = await guarded.engine.closeLane(dirty.id, {});
  assert.equal(risk.kind, "risk");
  assert.deepEqual(guarded.sessions.archived, [], "a refusal that closed nothing archives nothing");
  guarded.worktrees.setInspect(undefined);
  const forced = await guarded.engine.closeLane(dirty.id, { force: true });
  assert.equal(forced.kind, "closed");
  assert.deepEqual(guarded.sessions.archived, [leaderOf(dirty)], "the forced close archives the leader conversation too");
});

test("a closed lane whose checkout is gone retries idempotently without the guard refusing its kept branch", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const checkout = lane.worktree!.path;
  const first = await h.engine.closeLane(lane.id, {});
  assert.equal(first.kind, "closed");
  // The kept branch still carries commits; the checkout directory is gone.
  h.worktrees.setInspect({
    path: checkout,
    branch: lane.worktree!.branch,
    repository: lane.worktree!.repository,
    missing: true,
    dirty: false,
    changedFiles: [],
    unpushedCommits: 2,
    risks: ["unpushed"],
  });
  const again = await h.engine.closeLane(lane.id, {});
  assert.equal(again.kind, "closed");
  assert.equal(again.kind === "closed" ? again.lane.status : "", "closed");
});

test("a steer to a busy leader is answered as queued, and a leader that refuses it keeps the failure", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);

  // The leader is mid-turn: the delivery queues behind its run, and the answer says the text waited.
  h.sessions.busyIds.add(leader);
  const before = await h.store.read();
  const steered = await h.engine.steerLane(lane.id, "Check the failing login test first.");
  assert.deepEqual(steered, { laneId: lane.id, sessionId: leader, queued: true });
  assert.deepEqual(h.prompts[h.prompts.length - 1], { sessionId: leader, text: "Check the failing login test first.", delivery: "queued" });
  assert.equal((await h.store.read()).revision, before.revision, "steering writes no lane state, queued or not");

  // A leader that cannot take the text at all still fails the steer: it is never reported as queued or dropped.
  h.sessions.busyIds.delete(leader);
  h.sessions.setPromptError(leader, new SessionBusyError("That session is already working on a prompt."));
  const promptsBefore = h.prompts.length;
  await assert.rejects(() => h.engine.steerLane(lane.id, "Look at the tests."), /already working/u);
  assert.equal(h.prompts.length, promptsBefore, "a refused steer delivered nothing");
});

test("recovery re-enters a lane whose leader has no live run, skips a live one, and is idempotent", async () => {
  const h = await setup();
  const dead = await startLane(h, { worktree: false });
  const live = await startLane(h, { worktree: false });
  h.sessions.liveIds.add(leaderOf(live));
  await h.store.recordVerdict({ laneId: dead.id, stageId: "plan", decision: "advance", reason: "Evidence looks right." });
  const promptsBefore = h.prompts.length;
  const runsBefore = (await h.store.read()).lanes.find((each) => each.id === dead.id)!.stageRuns.length;

  const recovered = await h.engine.recover();
  assert.deepEqual(recovered, [{ laneId: dead.id, action: "re-entered" }]);
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.equal(prompt.sessionId, leaderOf(dead));
  assert.match(prompt.text, new RegExp(`Lane ${dead.id} `, "u"));
  assert.match(prompt.text, /Current stage: "plan", attempt 1/u);
  assert.match(prompt.text, /Last recorded verdict: advance on stage "plan" — Evidence looks right\./u);
  assert.match(prompt.text, /attempt that already committed is not repeated/u);
  const state = await h.store.read();
  assert.equal(state.lanes.find((each) => each.id === dead.id)!.stageRuns.length, runsBefore, "the committed attempt is not repeated");
  assert.equal(state.lanes.find((each) => each.id === dead.id)!.currentStageId, "plan");

  // Idempotent: a second recovery prompts nothing and reports nothing.
  const again = await h.engine.recover();
  assert.deepEqual(again, []);
  assert.equal(h.prompts.length, promptsBefore + 1);

  // Recovery also matches the pure prompt composer.
  assert.equal(
    composeRecoveryPrompt((await h.store.read()).lanes.find((each) => each.id === dead.id)!),
    prompt.text,
  );
});

test("recover() reports a lane whose re-entry failed and still re-enters the lanes beside it", async () => {
  const h = await setup();
  const first = await startLane(h, { worktree: false });
  const second = await startLane(h, { worktree: false });
  h.sessions.setPromptError(leaderOf(first), new Error("the conversation is gone"));
  const recovered = await h.engine.recover();
  assert.deepEqual(recovered, [
    { laneId: first.id, action: "reentry_failed", error: "the conversation is gone" },
    { laneId: second.id, action: "re-entered" },
  ], "one failing lane neither aborts the loop nor hides the other");
  const failed = await h.store.read();
  assert.equal(failed.lanes.find((each) => each.id === first.id)!.status, "running", "the lane is left for a later recovery");

  // The lane that failed stayed unrecovered, so recovery tries it again once its conversation answers.
  h.sessions.setPromptError(undefined, undefined);
  const again = await h.engine.recover();
  assert.deepEqual(again, [{ laneId: first.id, action: "re-entered" }]);
  assert.deepEqual(await h.engine.recover(), [], "and it is idempotent once every lane was re-entered");
});

test("recovery replaces a leaderless lane and a gone leader automatically, skipping paused lanes", async () => {
  const h = await setup();
  const leaderless = await h.store.createLane({
    title: "Leaderless", prompt: "x", repoDir: h.repoDir, cwd: h.repoDir,
    pipeline: { name: "one", worktree: false, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 1 }] },
  });
  const gone = await startLane(h, { worktree: false });
  const goneLeader = leaderOf(gone);
  h.sessions.missingIds.add(goneLeader);
  const paused = await startLane(h, { worktree: false });
  await h.engine.pauseLane(paused.id);
  const promptsBefore = h.prompts.length;
  const createCallsBefore = h.sessions.createLeaderCalls.length;

  const recovered = await h.engine.recover();
  assert.deepEqual(recovered.map((outcome) => [outcome.laneId, outcome.action]), [
    [leaderless.id, "re-entered"],
    [gone.id, "re-entered"],
  ]);
  assert.equal(h.sessions.createLeaderCalls.length, createCallsBefore + 2, "each missing leader is replaced");
  const state = await h.store.read();
  const replacedLeaderless = state.lanes.find((lane) => lane.id === leaderless.id)!;
  const replacedGone = state.lanes.find((lane) => lane.id === gone.id)!;
  assert.ok(replacedLeaderless.leaderSessionId, "the leaderless lane gets a leader conversation");
  assert.ok(replacedGone.leaderSessionId, "the lane whose leader is gone gets a new one");
  assert.notEqual(replacedGone.leaderSessionId, goneLeader, "the stale leader session id is replaced");
  assert.equal(h.prompts.length, promptsBefore + 2, "recovery prompts only the two replaced leaders, not the paused lane");
  const recoveryPrompts = h.prompts.slice(promptsBefore);
  assert.equal(recoveryPrompts[0]!.sessionId, replacedLeaderless.leaderSessionId);
  assert.equal(recoveryPrompts[1]!.sessionId, replacedGone.leaderSessionId);
  for (const prompt of recoveryPrompts) assert.match(prompt.text, /stage "plan", attempt 1/u);
  assert.equal(
    state.decisions.filter((decision) => decision.impact.headline === "Lane has no leader").length,
    0,
    "a replaced leader needs no operator card",
  );

  const again = await h.engine.recover();
  assert.deepEqual(again, [], "a second recovery re-enters nothing");
  assert.equal(h.sessions.createLeaderCalls.length, createCallsBefore + 2);
  assert.equal(h.prompts.length, promptsBefore + 2);
});

test("recovery raises one Lane has no leader card only when a new leader still cannot be created, and retry starts one", async () => {
  const h = await setup();
  const gone = await startLane(h, { worktree: false });
  const goneLeader = leaderOf(gone);
  h.sessions.missingIds.add(goneLeader);
  h.sessions.setCreateLeaderError(new Error("the Durable store refused the conversation"));
  const promptsBefore = h.prompts.length;

  const recovered = await h.engine.recover();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0]!.laneId, gone.id);
  assert.equal(recovered[0]!.action, "leader_missing");
  const decisionId = recovered[0]!.decisionId;
  assert.ok(decisionId, "the card names the decision it raised");
  const state = await h.store.read();
  const card = state.decisions.find((decision) => decision.id === decisionId)!;
  assert.equal(card.impact.headline, "Lane has no leader");
  assert.match(card.impact.detail, new RegExp(`names leader session ${goneLeader}, which no longer exists`, "u"));
  assert.match(card.impact.detail, /a new one could not be started: the Durable store refused the conversation/u);
  assert.deepEqual(card.options.map((option) => option.id), ["retry", "abort"]);
  assert.match(card.options[0]!.label, /new leader conversation/u);
  assert.match(card.options[0]!.description ?? "", /new leader conversation/u);
  assert.equal(h.prompts.length, promptsBefore, "nothing was delivered to the gone leader");
  assert.equal(state.lanes.find((lane) => lane.id === gone.id)!.status, "waiting_decision");

  const again = await h.engine.recover();
  assert.deepEqual(again, [], "a second recovery raises no second card");
  assert.equal(
    (await h.store.read()).decisions.filter((decision) => decision.laneId === gone.id && decision.impact.headline === "Lane has no leader").length,
    1,
  );

  // Answering the card's retry replaces the missing leader once the conversation can be created again.
  h.sessions.setCreateLeaderError(undefined);
  const answered = await h.engine.answerDecision(decisionId, { optionId: "retry" });
  assert.equal(answered.lane.status, "running");
  assert.ok(answered.lane.leaderSessionId);
  assert.notEqual(answered.lane.leaderSessionId, goneLeader);
  assert.deepEqual(answered.delivery, { delivered: true, sessionId: answered.lane.leaderSessionId });
  assert.equal(h.prompts.length, promptsBefore + 1);
  assert.equal(h.prompts[h.prompts.length - 1]!.sessionId, answered.lane.leaderSessionId);
  assert.match(h.prompts[h.prompts.length - 1]!.text, /stage "plan", attempt 1/u);
  assert.equal(h.prompts.slice(promptsBefore).some((prompt) => prompt.sessionId === goneLeader), false, "the stale leader is never prompted");
});

test("recovery skips a leader whose own interrupted run resumes, and resume replaces a gone leader", async () => {
  const h = await setup();
  const resuming = await startLane(h, { worktree: false });
  const idle = await startLane(h, { worktree: false });
  h.sessions.resumesIds.add(leaderOf(resuming));
  const promptsBefore = h.prompts.length;

  const recovered = await h.engine.recover();
  assert.deepEqual(recovered, [{ laneId: idle.id, action: "re-entered" }]);
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.equal(prompt.sessionId, leaderOf(idle));
  assert.equal(prompt.text, composeRecoveryPrompt((await h.store.read()).lanes.find((lane) => lane.id === idle.id)!));
  assert.equal(
    h.prompts.slice(promptsBefore).some((each) => each.sessionId === leaderOf(resuming)),
    false,
    "a leader whose run the session layer resumes is not prompted",
  );
  assert.deepEqual(await h.engine.recover(), [], "the skipped lane is not prompted by a later recovery either");

  // Resuming a lane whose leader conversation is gone replaces the leader and delivers to the new session.
  const gone = await startLane(h, { worktree: false });
  const staleLeader = leaderOf(gone);
  await h.engine.pauseLane(gone.id);
  h.sessions.missingIds.add(staleLeader);
  const createCallsBefore = h.sessions.createLeaderCalls.length;
  const resumePromptsBefore = h.prompts.length;
  const resumed = await h.engine.resumeLane(gone.id);
  assert.equal(resumed.status, "running");
  assert.ok(resumed.leaderSessionId);
  assert.notEqual(resumed.leaderSessionId, staleLeader);
  assert.equal(h.sessions.createLeaderCalls.length, createCallsBefore + 1);
  assert.equal(h.prompts.length, resumePromptsBefore + 1);
  const resumedPrompt = h.prompts[h.prompts.length - 1]!;
  assert.equal(resumedPrompt.sessionId, resumed.leaderSessionId);
  assert.match(resumedPrompt.text, /stage "plan", attempt 1/u);
  assert.equal(h.prompts.slice(resumePromptsBefore).some((each) => each.sessionId === staleLeader), false);
});

test("recovery removes leftover Arena candidate checkouts tied to a lane in the ledger and touches nothing else", async () => {
  let rows: Array<{ repository: string; path: string; branch: string }> = [];
  let inventoryCalls = 0;
  let inventoryError: Error | undefined;
  const h = await setup({
    worktreeInventory: async () => {
      inventoryCalls += 1;
      if (inventoryError !== undefined) throw inventoryError;
      return rows;
    },
  });
  const running = await startLane(h, { worktree: false });
  const paused = await startLane(h, { worktree: false });
  await h.engine.pauseLane(paused.id);
  const closed = await startLane(h, { worktree: false });
  const closedResult = await h.engine.closeLane(closed.id);
  assert.equal(closedResult.kind, "closed");

  const branchFor = (laneId: string, suffix = "implement-c1"): string =>
    `factory-arena/${worktreeSlug(`${laneId} arena`)}-${suffix}`;
  const targets = [
    { repository: h.repoDir, path: "/tmp/arena/running-c1", branch: branchFor(running.id) },
    { repository: h.repoDir, path: "/tmp/arena/paused-c2", branch: branchFor(paused.id, "implement-c2-2") },
    { repository: h.repoDir, path: "/tmp/arena/closed-c1", branch: branchFor(closed.id) },
  ];
  rows = [
    ...targets,
    // Another lane not in the ledger: its marker ties to no lane stored here.
    { repository: h.repoDir, path: "/tmp/arena/foreign-c1", branch: branchFor("lane-not-in-ledger") },
    // A lane's own branch and an Arena branch no lane marker ties.
    { repository: h.repoDir, path: "/tmp/arena/lane-worktree", branch: `factory/${worktreeSlug(`${running.id} arena`)}-implement-c1` },
    { repository: h.repoDir, path: "/tmp/arena/untied", branch: "factory-arena/someone-elses-worktree" },
  ];
  const targetPaths = targets.map((row) => row.path).sort();
  const targetBranchOf = new Map(targets.map((row) => [row.path, row.branch]));
  const assertTargetsRemoved = (removals: typeof h.removed, label: string): void => {
    assert.deepEqual(removals.map((row) => row.path).sort(), targetPaths, label);
    for (const removal of removals) {
      assert.equal(removal.force, true, `${label}: a leftover Arena checkout is removed with force`);
      assert.equal(removal.repository, h.repoDir, `${label}: the row's own repository is removed from`);
      assert.equal(removal.branch, targetBranchOf.get(removal.path), `${label}: the row's own branch is deleted`);
    }
  };

  // An inventory that cannot be read never fails recovery and leaves the sweep retryable.
  inventoryError = new Error("worktree inventory is locked");
  const first = await h.engine.recover();
  assert.deepEqual(first.map((outcome) => [outcome.laneId, outcome.action]), [[running.id, "re-entered"]]);
  assert.equal(inventoryCalls, 1);
  assert.equal(h.removed.length, 0, "an unreadable inventory removes nothing");

  // A failed removal never fails recovery either; only tied rows are attempted and the sweep stays retryable.
  inventoryError = undefined;
  h.worktrees.setRemoveError(new Error("git locked"));
  const second = await h.engine.recover();
  assert.deepEqual(second, [], "a lane recovery already re-entered is not entered twice");
  assert.equal(inventoryCalls, 2, "the next recovery reads the inventory again");
  assertTargetsRemoved(h.removed, "failed sweep");

  h.worktrees.setRemoveError(undefined);
  const beforeRetry = h.removed.length;
  await h.engine.recover();
  assert.equal(inventoryCalls, 3, "a failed sweep is retried by the next recovery");
  const retried = h.removed.slice(beforeRetry);
  assertTargetsRemoved(retried, "retried sweep");

  const beforeIdle = h.removed.length;
  await h.engine.recover();
  assert.equal(inventoryCalls, 3, "the sweep runs once per engine lifecycle once it succeeds");
  assert.equal(h.removed.length, beforeIdle);
});

test("answering the card a lane waits on resumes it, while a paused lane stays paused", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const card = await h.store.escalate({ laneId: lane.id, reason: "Need a call." });
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.lane.status, "running");
  assert.deepEqual(answered.delivery, { delivered: true, sessionId: leaderOf(lane) }, "the re-entry's brief is reported");
  assert.equal(h.prompts.length, promptsBefore + 1, "the answered lane re-enters its leader with the stage brief");
  assert.match(h.prompts[h.prompts.length - 1]!.text, /stage "plan", attempt 1/u);

  const second = await startLane(h, { worktree: false });
  const card2 = await h.store.escalate({ laneId: second.id, reason: "Another call." });
  await h.engine.pauseLane(second.id);
  const promptsPaused = h.prompts.length;
  const answeredPaused = await h.engine.answerDecision(card2.id, { optionId: "retry" });
  assert.equal(answeredPaused.lane.status, "paused", "answering a paused lane's card does not resume it");
  assert.equal(h.prompts.length, promptsPaused);
});

test("answering a waiting card carries the structured answer into the leader's re-entry brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const card = await h.store.raiseDecision({
    laneId: lane.id,
    kind: "escalation",
    impact: { headline: "Which scope?", detail: "Pick one." },
    whatChanged: "Moved the retry loop behind a flag.",
    whyBlocked: "The flag name changes the public config.",
    recommendation: "Ship the flag as retry_enabled.",
    questions: [
      { header: "Scope", question: "Which scope?", multiSelect: true, input: "options", options: [{ label: "Api" }, { label: "Ui" }] },
      { header: "Steer", question: "Anything else?", multiSelect: false, input: "text", options: [] },
    ],
    options: [{ id: "go", label: "Go", recommended: true }],
  });
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, {
    answers: [
      { header: "Scope", selected: ["Api", "Ui"] },
      { header: "Steer", selected: [], custom: "Keep the flag name." },
    ],
  });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.prompts.length, promptsBefore + 1, "the lane re-enters its leader with the answer");
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /## Operator's answer to decision /u);
  assert.match(prompt.text, /What changed: Moved the retry loop behind a flag\./u);
  assert.match(prompt.text, /Why blocked: The flag name changes the public config\./u);
  assert.match(prompt.text, /Recommended: Ship the flag as retry_enabled\./u);
  assert.match(prompt.text, /Scope: selected Api, Ui/u);
  assert.match(prompt.text, /Steer: typed "Keep the flag name\."/u);
});

test("answering the card a lane waits on reports a brief the port refused instead of swallowing it", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const card = await h.store.escalate({ laneId: lane.id, reason: "Need a call." });
  h.sessions.setPromptError(leader, new Error("the conversation is gone"));
  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answered.decision.status, "answered", "the answer itself is never lost");
  assert.equal(answered.lane.status, "running");
  assert.deepEqual(answered.delivery, { delivered: false, sessionId: leader, error: "the conversation is gone" });
  const state = await h.store.read();
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Stage brief not delivered");
  assert.ok(note, "the undelivered brief is recorded as a lane note");
  assert.match(note!.content ?? "", /stage "plan", attempt 1/u);
  assert.match(note!.content ?? "", /the conversation is gone/u);
});

test("answering an escalation card with abort closes the lane under the same worktree guard the close route runs", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const worktree = lane.worktree!;
  const card = await h.store.escalate({ laneId: lane.id, reason: "The retry budget is spent." });
  const promptsBefore = h.prompts.length;

  // A dirty checkout refuses the abort: nothing is removed, the lane stays open and the guard raises its tier-3 card.
  h.worktrees.setInspect({
    path: worktree.path,
    branch: worktree.branch,
    repository: worktree.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  await assert.rejects(() => h.engine.answerDecision(card.id, { optionId: "abort" }), (error: unknown) => {
    assert.ok(error instanceof FactoryWorktreeRiskError, "the guard refuses with its own error, the route's 409");
    assert.match(error.message, /uncommitted or unpushed/u);
    assert.deepEqual(error.risks, ["dirty"]);
    assert.equal(error.worktree.dirty, true);
    assert.deepEqual(error.worktree.changedFiles, ["src/login.ts"]);
    return true;
  });
  assert.equal(h.removed.length, 0, "a refused abort removes nothing");
  assert.deepEqual(h.sessions.archived, [], "a refused abort archives nothing");
  const refusedState = await h.store.read();
  const refusedLane = refusedState.lanes.find((each) => each.id === lane.id)!;
  assert.equal(refusedLane.closedAt, undefined, "the lane is not closed");
  assert.notEqual(refusedLane.status, "closed");
  assert.equal(refusedState.decisions.find((decision) => decision.id === card.id)!.status, "open", "the abort card is still open");
  const riskCards = refusedState.decisions.filter((decision) => decision.impact.headline === "Lane worktree has work to lose");
  assert.equal(riskCards.length, 1);
  assert.equal(riskCards[0]!.kind, "escalation");
  assert.equal(h.prompts.length, promptsBefore, "a refused abort starts nothing");

  // With the work to lose gone, the same abort closes the lane, keeps the branch and notes the dismissed card.
  h.worktrees.setInspect(undefined);
  const answered = await h.engine.answerDecision(card.id, { optionId: "abort" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.lane.status, "closed");
  assert.ok(answered.lane.closedAt);
  assert.equal(answered.delivery, undefined, "a closing lane is told nothing");
  assert.equal(h.removed.length, 1);
  assert.equal(h.removed[0]!.path, worktree.path);
  assert.equal(h.removed[0]!.keepBranch, true, "a lane that opened no pull request keeps its branch");
  assert.equal(h.removed[0]!.force, false);
  assert.equal(h.prompts.length, promptsBefore, "no leader prompt for a closing lane");
  assert.deepEqual(h.sessions.archived, [leaderOf(lane)], "the abort archives the lane's leader conversation as the close route does");
  const closedState = await h.store.read();
  const note = closedState.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Lane closed");
  assert.ok(note, "the dismissal is recorded in the ledger");
  assert.match(note.content ?? "", /Dismissed 1 open decision card/u);
  assert.equal(closedState.decisions.find((decision) => decision.impact.headline === "Lane worktree has work to lose")!.status, "dismissed");
  assert.equal(closedState.decisions.find((decision) => decision.id === card.id)!.status, "answered");

  // A lane that recorded a pull-request artifact deletes its branch on the abort too.
  const second = await setup();
  const prLane = await startLane(second, { worktree: undefined });
  await second.store.recordArtifact({ laneId: prLane.id, stageId: "plan", kind: "pr", label: "Draft PR", href: "https://example.invalid/pr/1" });
  const prCard = await second.store.escalate({ laneId: prLane.id, reason: "Stop this lane." });
  const prClosed = await second.engine.answerDecision(prCard.id, { optionId: "abort" });
  assert.equal(prClosed.lane.status, "closed");
  assert.equal(second.removed.length, 1);
  assert.equal(second.removed[0]!.keepBranch, undefined, "a lane with a pull request deletes its branch");

  // A cleanup that throws still closes the lane, and the checkout left behind is never silent.
  const third = await setup();
  const throwing = await startLane(third, { worktree: undefined });
  const leftPath = throwing.worktree!.path;
  third.worktrees.setRemoveError(new Error("Could not delete branch"));
  const throwingCard = await third.store.escalate({ laneId: throwing.id, reason: "Stop this lane." });
  const closedWithFailure = await third.engine.answerDecision(throwingCard.id, { optionId: "abort" });
  assert.equal(closedWithFailure.lane.status, "closed", "the close committed before the cleanup ran");
  const leftState = await third.store.read();
  const leftNote = leftState.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Lane worktree left behind");
  assert.ok(leftNote, "a failed cleanup is recorded as a lane note");
  assert.ok((leftNote.content ?? "").includes(leftPath), "the note names the checkout it left behind");
  assert.match(leftNote.content ?? "", /Could not delete branch/u);
});

test("answering force on the close-guard card closes the lane with force, removes the checkout and returns the closed lane", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const checkout = lane.worktree!;
  h.worktrees.setInspect({
    path: checkout.path,
    branch: checkout.branch,
    repository: checkout.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const risk = await h.engine.closeLane(lane.id, {});
  assert.equal(risk.kind, "risk");
  const state = await h.store.read();
  const card = state.decisions.find((decision) => decision.laneId === lane.id && decision.impact.headline === "Lane worktree has work to lose")!;
  assert.ok(card);
  assert.deepEqual(card.options.map((option) => option.id), ["keep", "force"]);
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "force" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.decision.answer?.optionId, "force");
  assert.equal(answered.lane.status, "closed");
  assert.ok(answered.lane.closedAt);
  assert.equal(answered.delivery, undefined, "a closed lane is told nothing");
  assert.equal(h.prompts.length, promptsBefore);
  assert.equal(h.removed.length, 1);
  assert.equal(h.removed[0]!.force, true);
  assert.equal(h.removed[0]!.path, checkout.path);
  assert.equal(h.removed[0]!.keepBranch, true, "a lane that opened no pull request keeps its branch");
  const after = await h.store.read();
  assert.equal(after.decisions.find((decision) => decision.id === card.id)!.status, "answered");
  assert.equal(after.lanes.find((each) => each.id === lane.id)!.status, "closed");
});

test("answering keep on the close-guard card leaves the lane open and behaves as before", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const checkout = lane.worktree!;
  h.worktrees.setInspect({
    path: checkout.path,
    branch: checkout.branch,
    repository: checkout.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  await h.engine.closeLane(lane.id, {});
  const state = await h.store.read();
  const card = state.decisions.find((decision) => decision.laneId === lane.id && decision.impact.headline === "Lane worktree has work to lose")!;
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "keep" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.decision.answer?.optionId, "keep");
  assert.notEqual(answered.lane.status, "closed");
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.delivery?.delivered, true, "the lane resumes as before");
  assert.equal(h.prompts.length, promptsBefore + 1);
  assert.equal(h.removed.length, 0);
});

test("answering force on the merged-cleanup card closes the lane with force and removes its checkout", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const checkout = lane.worktree!;
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  h.worktrees.setInspect({
    path: checkout.path,
    branch: checkout.branch,
    repository: checkout.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const refused = await onPullRequestMerged({
    laneId: lane.id,
    store: h.store,
    close: (id, options) => h.engine.closeLane(id, options),
    cleanup: h.worktrees,
    raise: (input) => h.store.raiseDecision(input),
  });
  assert.equal(refused.kind, "refused");
  const state = await h.store.read();
  const card = state.decisions.find((decision) => decision.laneId === lane.id && decision.impact.headline === "Merged lane worktree has work to lose")!;
  assert.ok(card);
  assert.deepEqual(card.options.map((option) => option.id), ["keep", "force"]);
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "force" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.decision.answer?.optionId, "force");
  assert.equal(answered.lane.status, "closed");
  assert.equal(answered.delivery, undefined);
  assert.equal(h.prompts.length, promptsBefore);
  assert.equal(h.removed.length, 1);
  assert.equal(h.removed[0]!.force, true);
  assert.equal(h.removed[0]!.path, checkout.path);
  assert.equal(h.removed[0]!.keepBranch, undefined, "a lane that opened a pull request deletes its branch");
  assert.equal((await h.store.read()).decisions.find((decision) => decision.id === card.id)!.status, "answered");
});

test("a padded abort option is the store's unknown-option refusal, never the close guard", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const worktree = lane.worktree!;
  const card = await h.store.escalate({ laneId: lane.id, reason: "The retry budget is spent." });
  // The guard reads the option id as the store does, untrimmed, so a padded id names no option the card offers.
  h.worktrees.setInspect({
    path: worktree.path,
    branch: worktree.branch,
    repository: worktree.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const before = await h.store.read();
  await assert.rejects(() => h.engine.answerDecision(card.id, { optionId: " abort " }), (error: unknown) => {
    assert.equal((error as Error).name, "FactoryValidationError");
    assert.match((error as Error).message, /Unknown option/u);
    return true;
  });
  const state = await h.store.read();
  assert.equal(state.decisions.length, before.decisions.length, "the guard raised no card");
  assert.equal(state.artifacts.length, before.artifacts.length, "the answer wrote no note");
  assert.equal(h.removed.length, 0, "nothing was removed");
  assert.equal(state.decisions.find((decision) => decision.id === card.id)!.status, "open", "the card is still open");
  const unchanged = state.lanes.find((each) => each.id === lane.id)!;
  assert.equal(unchanged.status, before.lanes.find((each) => each.id === lane.id)!.status);
  assert.equal(unchanged.closedAt, undefined, "the lane is not closed");
});

test("a plain retry answer on an escalation card still resumes the lane, with the close guard not involved", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const worktree = lane.worktree!;
  const card = await h.store.escalate({ laneId: lane.id, reason: "Wait for the operator." });
  // The checkout carries work to lose, which only refuses a close: answering `retry` closes nothing.
  h.worktrees.setInspect({
    path: worktree.path,
    branch: worktree.branch,
    repository: worktree.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.lane.closedAt, undefined);
  assert.equal(h.removed.length, 0);
  assert.equal(h.prompts.length, promptsBefore + 1, "the answered lane re-enters its leader with the stage brief");
  assert.match(h.prompts[h.prompts.length - 1]!.text, /stage "plan", attempt 1/u);
  const state = await h.store.read();
  assert.equal(state.decisions.filter((decision) => decision.impact.headline === "Lane worktree has work to lose").length, 0, "no close guard card was raised");
});

test("start() recovers lanes and stop() stops cleanly", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const promptsBefore = h.prompts.length;
  const recovered = await h.engine.start();
  assert.deepEqual(recovered, [{ laneId: lane.id, action: "re-entered" }]);
  assert.equal(h.prompts.length, promptsBefore + 1);
  h.engine.stop();
  h.engine.stop();
});

test("start() upgrades lanes still in hand from both previous built-in snapshots and leaves a custom default-sdlc alone", async () => {
  const h = await setup();
  const previousLane = await startLane(h, { worktree: false });
  await h.store.pauseLane({ laneId: previousLane.id });
  const legacyLane = await startLane(h, { worktree: false });
  await h.store.pauseLane({ laneId: legacyLane.id });

  // Put the previous built-in default-sdlc (shepherd loops, early stages name no loop_to) and the earliest one (no
  // shepherd loop either) on disk for those lanes.
  const previous = defaultPipeline();
  delete previous.stages[0]!.loopTo;
  delete previous.stages[1]!.loopTo;
  delete previous.stages[4]!.loopTo;
  const legacy = structuredClone(previous);
  delete legacy.stages[5]!.loopTo;
  await h.store.update((state) => {
    state.lanes.find((lane) => lane.id === previousLane.id)!.pipeline = previous;
    state.lanes.find((lane) => lane.id === legacyLane.id)!.pipeline = legacy;
    return { value: undefined, events: [] };
  });

  // A lane running an operator's own pipeline that happens to be called default-sdlc is theirs and stays untouched.
  await h.writePipeline("mine", [
    "name: default-sdlc",
    "description: The operator's own default.",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "",
  ].join("\n"));
  const customLane = await startLane(h, { worktree: false, pipeline: "default-sdlc" });
  await h.store.pauseLane({ laneId: customLane.id });
  assert.equal(customLane.pipeline.description, "The operator's own default.");

  const before = await h.store.read();
  assert.equal(before.lanes.find((lane) => lane.id === previousLane.id)!.pipeline.stages[0]!.loopTo, undefined, "the ledger starts on the previous built-in");
  assert.equal(before.lanes.find((lane) => lane.id === legacyLane.id)!.pipeline.stages[5]!.loopTo, undefined, "the earliest lane starts with no shepherd loop");

  await h.engine.start();

  const after = await h.store.read();
  const upgradedPrevious = after.lanes.find((lane) => lane.id === previousLane.id)!;
  assert.deepEqual(upgradedPrevious.pipeline, defaultPipeline(), "the previous snapshot lane's stored pipeline is the current built-in");
  assert.equal(upgradedPrevious.pipeline.stages[0]!.loopTo, "plan", "plan now loops back to itself");
  assert.equal(upgradedPrevious.pipeline.stages[1]!.loopTo, "implement", "implement now loops back to itself");
  assert.equal(upgradedPrevious.pipeline.stages[4]!.loopTo, "implement", "pr now loops back to implement");
  const upgraded = after.lanes.find((lane) => lane.id === legacyLane.id)!;
  assert.deepEqual(upgraded.pipeline, defaultPipeline(), "the earliest lane's stored pipeline is the current built-in");
  assert.equal(upgraded.pipeline.stages[5]!.loopTo, "implement", "the shepherd stage now loops back to implement");
  assert.equal(upgraded.pipeline.stages[5]!.maxRetries, 3);
  const custom = after.lanes.find((lane) => lane.id === customLane.id)!;
  assert.deepEqual(custom.pipeline, customLane.pipeline, "a custom pipeline named default-sdlc is never rewritten");
  assert.equal(custom.pipeline.description, "The operator's own default.");

  const revision = after.revision;
  await h.engine.start();
  assert.equal((await h.store.read()).revision, revision, "a second start finds nothing to upgrade and writes nothing");
});

test("start() ensures the shepherd watcher for an open lane with a recorded pull request and not for a closed one", async () => {
  const h = await setup();
  const open = await startLane(h, { worktree: false });
  h.sessions.liveIds.add(leaderOf(open));
  await h.store.recordArtifact({ laneId: open.id, kind: "pr", label: "Pull request", href: PR_URL });
  const closedLane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: closedLane.id, kind: "pr", label: "Pull request", href: PR_URL });
  await h.engine.closeLane(closedLane.id, {});
  h.shepherdCalls.length = 0;
  await h.engine.start();
  assert.deepEqual(h.shepherdCalls, [{ laneId: open.id, sessionId: leaderOf(open), prUrl: PR_URL, reportInitial: true }]);
  await h.engine.start();
  assert.deepEqual(h.shepherdCalls, [
    { laneId: open.id, sessionId: leaderOf(open), prUrl: PR_URL, reportInitial: true },
    { laneId: open.id, sessionId: leaderOf(open), prUrl: PR_URL, reportInitial: true },
  ], "the idempotent ensure runs for each lane still in hand on every start with reportInitial so an unhandled red state wakes the leader");
});

test("start({ rearmWatchers: false }) recovers lanes but is not allowed to re-arm shepherd watchers", async () => {
  const h = await setup();
  const open = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: open.id, kind: "pr", label: "Pull request", href: PR_URL });
  h.shepherdCalls.length = 0;
  const recovered = await h.engine.start({ rearmWatchers: false });
  assert.deepEqual(recovered, [{ laneId: open.id, action: "re-entered" }], "recovery still runs");
  assert.deepEqual(h.shepherdCalls, [], "the ensure port is not called when the watcher registry could not load");
  await h.engine.start();
  assert.deepEqual(h.shepherdCalls, [{ laneId: open.id, sessionId: leaderOf(open), prUrl: PR_URL, reportInitial: true }], "the default re-arms with reportInitial");
});

test("while labs.factory is off the engine recovers nothing and touches no lane", async () => {
  const h = await setup({ factoryPreview: false });
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const before = await h.store.read();
  const promptsBefore = h.prompts.length;
  assert.deepEqual(await h.engine.recover(), [], "recovery does nothing while the preview is off");
  assert.deepEqual(await h.engine.start(), [], "start recovers nothing while the preview is off");
  const after = await h.store.read();
  assert.equal(after.revision, before.revision, "no store write happened");
  assert.equal(after.lanes[0]!.status, "running");
  assert.deepEqual(after.decisions, []);
  assert.equal(h.prompts.length, promptsBefore, "no leader was prompted");
  assert.equal(after.lanes[0]!.leaderSessionId, leader);
});

test("the shepherd settle gate runs its action only while labs.factory is on", async () => {
  const off = normalizeSettings({ labs: { factory: false } });
  const on = normalizeSettings({ labs: { factory: true } });
  let ran = 0;
  const skipped = await whenFactoryPreviewEnabled(async () => off, async () => { ran += 1; return "settled"; });
  assert.equal(skipped, undefined);
  assert.equal(ran, 0, "the settle hook is not invoked while the preview is off");
  const settled = await whenFactoryPreviewEnabled(async () => on, async () => { ran += 1; return "settled"; });
  assert.equal(settled, "settled");
  assert.equal(ran, 1);
  const unreadable = await whenFactoryPreviewEnabled(async () => { throw new Error("settings unreadable"); }, async () => { ran += 1; return "settled"; });
  assert.equal(unreadable, undefined, "a settings read that fails counts as off");
  assert.equal(ran, 1);
});

test("settling a stage collects the lane's follow-ups into the ledger from its manifest and its suggest_task cards", async () => {
  const suggestions: Record<string, TaskSuggestion[]> = {};
  let sessionIds: string[] = [];
  const h = await setup({
    onCollect: async (laneId, store) => {
      await collectFollowups({ store, laneId, sessionIds, listSuggestions: (sessionId) => suggestions[sessionId] ?? [] });
    },
  });
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  sessionIds = [leader];
  await writeManifest(h, lane, "plan", 1, [
    "node: plan",
    "attempt: 1",
    "status: ok",
    "summary: planned the change",
    "checks:",
    "  - cmd: npm run typecheck",
    "    exit: 0",
    "followups:",
    "  - title: Cover the recovery-code path",
    "    problem: The login tests never exercise a recovery code.",
    "    severity: major",
    "    files:",
    "      - src/login.test.ts",
    "",
  ].join("\n"));
  suggestions[leader] = [{
    id: "sug-1",
    title: "Tidy the login form",
    problem: "The form repeats a helper.",
    fix: "Extract it into lib/form.ts.",
    cwd: h.repoDir,
    createdAt: "2026-03-01T12:00:00.000Z",
  }];
  const advanced = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "Plan is sound." });
  assert.equal(advanced.ok, true);
  assert.ok(h.followupCollections.includes(lane.id), "the engine asked its follow-up collector to collect");
  const state = await h.store.read();
  assert.deepEqual(state.followups.map((each) => [each.laneId, each.title]).sort(), [
    [lane.id, "Cover the recovery-code path"],
    [lane.id, "Tidy the login form"],
  ]);
  const fromManifest = state.followups.find((each) => each.title === "Cover the recovery-code path")!;
  assert.equal(fromManifest.severity, "major");
  assert.deepEqual(fromManifest.files, ["src/login.test.ts"]);
  assert.equal(fromManifest.status, "open");
  const fromSuggestion = state.followups.find((each) => each.title === "Tidy the login form")!;
  assert.match(fromSuggestion.problem, /Extract it into lib\/form\.ts\./u);
  assert.equal(fromSuggestion.severity, "suggestion");
});

test("an escalation and recovery also collect the lane's follow-ups, and a failing collector never fails the tool", async () => {
  const suggestions: Record<string, TaskSuggestion[]> = {};
  let sessionIds: string[] = [];
  const h = await setup({
    onCollect: async (laneId, store) => {
      await collectFollowups({ store, laneId, sessionIds, listSuggestions: (sessionId) => suggestions[sessionId] ?? [] });
    },
  });
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  sessionIds = [leader];
  suggestions[leader] = [{
    id: "sug-1",
    title: "Name the retry budget",
    problem: "The budget is a bare number.",
    fix: "Read it from Settings.",
    cwd: h.repoDir,
    createdAt: "2026-03-01T12:00:00.000Z",
  }];
  const escalated = await h.engine.escalate(leader, {
    lane: lane.id,
    stage: "plan",
    tier: 3,
    title: "A question",
    question: "Which way?",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Way A.",
    options: [{ id: "a", label: "Way A", recommended: true }, { id: "b", label: "Way B" }],
  });
  assert.equal(escalated.ok, true);
  const collected = (await h.store.read()).followups;
  assert.deepEqual(collected.map((each) => each.title), ["Name the retry budget"]);

  // Recovery collects the cards a leader conversation raised while the gateway was down.
  const h2 = await setup({
    onCollect: async (laneId, store) => {
      await collectFollowups({ store, laneId, sessionIds, listSuggestions: (sessionId) => suggestions[sessionId] ?? [] });
    },
  });
  const lane2 = await startLane(h2, { worktree: false });
  const leader2 = leaderOf(lane2);
  sessionIds = [leader2];
  suggestions[leader2] = [{
    id: "sug-2",
    title: "Document the lane flags",
    problem: "No lane flag is written down.",
    fix: "",
    cwd: h2.repoDir,
    createdAt: "2026-03-01T12:00:00.000Z",
  }];
  await h2.engine.recover();
  assert.deepEqual((await h2.store.read()).followups.map((each) => each.title), ["Document the lane flags"]);

  // A collector that throws is recorded as a lane note and never fails the settle.
  const h3 = await setup();
  const lane3 = await startLane(h3, { worktree: false });
  h3.setFollowupError(new Error("the suggestion store is unreadable"));
  const advanced = await h3.engine.advanceStage(leaderOf(lane3), { lane: lane3.id, stage: "plan", reason: "Fine." });
  assert.equal(advanced.ok, true, "the collector's failure never fails the tool");
  assert.equal((await h3.store.read()).lanes[0]!.currentStageId, "implement");
  const note = (await h3.store.read()).artifacts.find((artifact) => artifact.label === "Follow-up collection failed");
  assert.ok(note, "the failure is recorded as a lane note");
  assert.match(note!.content ?? "", /suggestion store is unreadable/u);
});

test("a stage whose work could not be committed is refused commit_failed with no verdict, no completed stage and no prompt", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const leader = leaderOf(lane);
  h.git.commitError.value = "git commit failed: Author identity unknown";
  const promptsBefore = h.prompts.length;
  const refused = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "Looks fine." });
  assert.equal(refused.ok, false);
  if (refused.ok === false) {
    assert.equal(refused.code, "commit_failed");
    assert.match(refused.error, /Author identity unknown/u);
    assert.match(refused.error, /stage "plan" was not settled/u);
  }
  const state = await h.store.read();
  const updated = state.lanes[0]!;
  assert.equal(updated.verdicts.length, 0, "no verdict is recorded on work that is not committed");
  assert.equal(updated.currentStageId, "plan");
  assert.equal(updated.stageRuns[0]!.status, "running", "the stage is not completed");
  assert.equal(updated.verdicts.filter((verdict) => verdict.decision === "advance").length, 0);
  assert.equal(h.prompts.length, promptsBefore, "nobody is prompted with the next node's brief");

  // Once git succeeds the same verdict settles the stage as before.
  h.git.commitError.value = undefined;
  const advanced = await h.engine.advanceStage(leader, { lane: lane.id, stage: "plan", reason: "Looks fine." });
  assert.equal(advanced.ok, true);
  assert.equal((await h.store.read()).lanes[0]!.currentStageId, "implement");
});

test("answering a card the lane does not wait on delivers the choice into the leader conversation and keeps the lane as it was", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const first = await h.store.escalate({ laneId: lane.id, reason: "First call." });
  const second = await h.store.escalate({ laneId: lane.id, reason: "Second call." });
  assert.notEqual(first.id, second.id);

  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(first.id, { optionId: "retry" });
  assert.equal(answered.decision.status, "answered");
  assert.deepEqual(answered.delivery, { delivered: true, sessionId: leader });
  assert.equal(h.prompts.length, promptsBefore + 1, "exactly one prompt carries the answer");
  assert.equal(h.prompts[h.prompts.length - 1]!.sessionId, leader);
  assert.equal(h.prompts[h.prompts.length - 1]!.text, `[hui: factory decision ${first.id}] retry`);
  const afterFirst = await h.store.read();
  assert.equal(afterFirst.lanes[0]!.status, "waiting_decision", "the lane still waits on its own card");
  assert.equal(afterFirst.lanes[0]!.waitingDecisionId, second.id);

  // A resend of the same answer is replayed by the store and delivered once, never twice.
  const resent = await h.engine.answerDecision(first.id, { optionId: "retry" });
  assert.equal(resent.decision.status, "answered");
  assert.equal(resent.delivery, undefined);
  assert.equal(h.prompts.length, promptsBefore + 1);

  // A free-text answer travels the same way, and a third card the lane waits on replaces the second.
  const third = await h.store.escalate({ laneId: lane.id, reason: "Third call." });
  const textAnswer = await h.engine.answerDecision(second.id, { text: "Use the helper." });
  assert.deepEqual(textAnswer.delivery, { delivered: true, sessionId: leader });
  assert.equal(h.prompts[h.prompts.length - 1]!.text, `[hui: factory decision ${second.id}] Use the helper.`);
  const afterText = await h.store.read();
  assert.equal(afterText.lanes[0]!.waitingDecisionId, third.id);
});

test("a merge card the lane does not wait on delivers the choice with the GitHub step appended", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  // A second card takes the lane's wait, so answering the merge card delivers a message instead of a stage brief.
  const later = await h.store.escalate({ laneId: lane.id, reason: "Later call." });
  h.githubResult.value = { ok: true, state: "OPEN", draft: false, merged: false };
  const promptsBefore = h.prompts.length;

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.equal(answered.delivery?.delivered, true);
  assert.equal(h.prompts.length, promptsBefore + 1, "the answer travels as one message");
  const text = h.prompts[h.prompts.length - 1]!.text;
  assert.ok(text.startsWith(`[hui: factory decision ${card.id}] approve-merge`));
  assert.ok(
    text.includes("GitHub step: the operator approved merging acme/widgets#42."),
    "the instruction the lane performs rides along with the answer",
  );
  assert.ok(text.includes("GitHub reports it OPEN."));
  const after = await h.store.read();
  assert.equal(after.lanes[0]!.waitingDecisionId, later.id, "the lane still waits on its own card");
});

test("a decision answer that cannot reach the leader keeps the card answered, records a note and reports the failure", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const first = await h.store.escalate({ laneId: lane.id, reason: "First call." });
  const second = await h.store.escalate({ laneId: lane.id, reason: "Second call." });
  h.sessions.setPromptError(leader, new Error("the conversation is gone"));
  const answered = await h.engine.answerDecision(first.id, { optionId: "retry" });
  assert.equal(answered.decision.status, "answered", "the answer itself is never lost");
  assert.deepEqual(answered.delivery, { delivered: false, sessionId: leader, error: "the conversation is gone" });
  const state = await h.store.read();
  assert.equal(state.decisions.find((decision) => decision.id === first.id)!.status, "answered");
  assert.equal(state.lanes[0]!.waitingDecisionId, second.id);
  const note = state.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Decision answer not delivered");
  assert.ok(note, "the failed delivery is recorded as a lane note");
  assert.match(note!.content ?? "", /the conversation is gone/u);
  assert.ok((note!.content ?? "").includes(first.id), "the note names the card that was answered");
});

test("a lane's repository directory comes from the request, then the group's factory.cwd, then the group's cwd, and none refuses", async () => {
  // Every candidate is a real directory here: the engine refuses one that is not on this machine before it starts.
  const factoryCwd = join(root, "group-factory");
  const groupCwd = join(root, "group-cwd");
  const plainCwd = join(root, "group-plain");
  for (const dir of [factoryCwd, groupCwd, plainCwd]) await mkdir(dir, { recursive: true });
  const h = await setup({ groups: [{ label: "ops", cwd: groupCwd, factory: { cwd: factoryCwd } }] });
  const byRequest = await h.engine.startLane({ title: "Request", prompt: "p", cwd: h.repoDir, group: "ops", worktree: false });
  assert.equal(byRequest.lane.repoDir, h.repoDir, "the request's own directory wins");
  const byFactory = await h.engine.startLane({ title: "Factory", prompt: "p", group: "ops", worktree: false });
  assert.equal(byFactory.lane.repoDir, factoryCwd, "the group's factory.cwd is read when the request names none");
  assert.equal(byFactory.lane.cwd, factoryCwd);

  const h2 = await setup({ groups: [{ label: "plain", cwd: plainCwd }] });
  const byGroup = await h2.engine.startLane({ title: "Group", prompt: "p", group: "plain", worktree: false });
  assert.equal(byGroup.lane.repoDir, plainCwd, "the group's own cwd is the last fallback");
  assert.equal(byGroup.lane.cwd, plainCwd);

  const h3 = await setup({ groups: [{ label: "empty", factory: { worktree: false } }] });
  await assert.rejects(
    () => h3.engine.startLane({ title: "Nowhere", prompt: "p", group: "empty" }),
    (error: unknown) => error instanceof Error && error.message === GROUP_PROJECT_MISSING,
  );
  assert.equal((await h3.store.read()).lanes.length, 0, "no lane is recorded for a group that names no directory");
});

const PR_URL = "https://github.com/acme/widgets/pull/42";

/** Raises the card a shepherd stage raises for a merge: its approving option names the GitHub action it stands for. */
async function raisePullRequestCard(
  h: Harness,
  lane: FactoryLane,
  action: "mark-ready" | "merge",
): Promise<{ id: string }> {
  return await h.store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: lane.id,
    kind: "escalation",
    impact: { headline: "Merge the pull request?", detail: "The checks are green and the diff is the verified one." },
    options: [
      { id: "approve-merge", label: "Approve and merge", recommended: true, action },
      { id: "keep-waiting", label: "Keep waiting" },
    ],
  });
}

test("answering a merge card hands the lane the GitHub step, writes nothing to GitHub and briefs the leader", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  const promptsBefore = h.prompts.length;

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.deepEqual(h.githubCalls, [{ prUrl: PR_URL }], "the gateway only reads the pull request: it never names an action to run");
  assert.deepEqual(answered.action, {
    action: "merge", ok: true, prUrl: PR_URL, pullRequest: "acme/widgets#42", state: "OPEN", draft: true, merged: false,
  });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.lane.status, "running", "the lane stays open: its agent still has to merge the pull request");
  assert.equal(answered.delivery?.delivered, true, "the answer reaches the lane's leader as a fresh stage brief");
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!.text;
  assert.ok(prompt.includes("GitHub step: the operator approved merging acme/widgets#42."), "the brief hands over the step");
  assert.ok(prompt.includes("perform it yourself (or through this lane's shepherd node) with this repository's own documented procedure"));
  assert.ok(prompt.includes("GitHub reports it OPEN (still a draft)."));
  const state = await h.store.read();
  const note = state.artifacts.find((each) => each.kind === "note" && each.label === "Approved merging acme/widgets#42");
  assert.ok(note, "the approval is kept in the lane");
  assert.match(note!.content ?? "", /approve-merge/u);
  assert.match(note!.content ?? "", /lane's agent performs it with the repository's own procedure/u);
  assert.match(note!.content ?? "", /GitHub reports it OPEN \(still a draft\)/u);
  assert.equal(
    state.artifacts.filter((each) => each.kind === "note" && each.label === "Approved merging acme/widgets#42").length,
    1,
    "one note per answer",
  );
});

test("a merge card whose pull request GitHub already reports merged settles through the merged port once and sends no brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: true, state: "MERGED", draft: false, merged: true };
  const mergedCalls: string[] = [];
  h.shepherdPort.merged = async ({ laneId }) => {
    mergedCalls.push(laneId);
    const result = await onPullRequestMerged({
      laneId,
      store: h.store,
      close: (id, options) => h.engine.closeLane(id, options),
      cleanup: h.worktrees,
      raise: (input) => h.store.raiseDecision(input),
    });
    if (result.kind === "closed") {
      return {
        kind: "closed",
        laneId,
        ...(result.cleanup !== undefined
          ? { cleanup: { removed: result.cleanup.removed, ...(result.cleanup.error !== undefined ? { error: result.cleanup.error } : {}) } }
          : {}),
      };
    }
    if (result.kind === "refused") {
      return {
        kind: "refused",
        laneId,
        reason: result.reason,
        ...(result.decisionId !== undefined ? { decisionId: result.decisionId } : {}),
        ...(result.card !== undefined ? { card: result.card } : {}),
      };
    }
    return { kind: "skipped", laneId, reason: result.reason };
  };
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.deepEqual(mergedCalls, [lane.id], "the observed merge settles the lane once");
  assert.equal(answered.action?.ok, true);
  assert.equal(answered.action?.merged, true, "the answer reports what GitHub says");
  assert.equal(answered.lane.status, "closed");
  assert.equal(h.prompts.length, promptsBefore, "a lane GitHub already merged is sent no stage brief");
  assert.equal(h.removed.length, 1, "the merged cleanup removes the checkout once");
  assert.equal(h.removed[0]!.force, false);
  assert.equal(h.removed[0]!.keepBranch, undefined, "a lane that opened a pull request deletes its branch");
  assert.equal(answered.delivery?.delivered, false);
  assert.match(answered.delivery?.error ?? "", /gateway closed the lane and removed its checkout/u);
  assert.doesNotMatch(answered.delivery?.error ?? "", /shepherd watcher/u);
  const state = await h.store.read();
  const notes = state.artifacts.filter((each) => each.kind === "note" && each.label === "Approved merging acme/widgets#42 — GitHub reports it merged");
  assert.equal(notes.length, 1, "one note per answer");
  assert.match(notes[0]!.content ?? "", /GitHub reports it MERGED already, so the lane's agent has nothing to merge/u);
  assert.match(notes[0]!.content ?? "", /gateway closed the lane/u);
  assert.doesNotMatch(notes[0]!.content ?? "", /shepherd watcher/u);
});

test("a merge card whose pull request GitHub reports closed hands nothing to the lane and keeps it open", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: true, state: "CLOSED", draft: false, merged: false };
  const promptsBefore = h.prompts.length;

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.deepEqual(h.githubCalls, [{ prUrl: PR_URL }], "the gateway only reads the pull request");
  assert.equal(answered.action?.ok, true);
  assert.equal(answered.action?.state, "CLOSED");
  assert.equal(answered.lane.status, "running", "nothing was merged, so the lane stays open");
  assert.equal(h.prompts.length, promptsBefore + 1, "the leader is briefed on the answered card");
  const prompt = h.prompts[h.prompts.length - 1]!.text;
  assert.ok(
    prompt.includes("Nothing to perform: GitHub reports the pull request CLOSED, so there is nothing to merge — reopen it or ask the operator through the Leader instead of running anything on it."),
    "a closed pull request is never handed over as a step to perform",
  );
  assert.equal(prompt.includes("perform it yourself"), false, "no instruction to merge a closed pull request");
  const state = await h.store.read();
  const note = state.artifacts.find((each) => each.kind === "note" && each.label === "Approved merging acme/widgets#42 — GitHub reports it closed");
  assert.ok(note, "the lane note says what GitHub reported");
  assert.match(note!.content ?? "", /GitHub reports the pull request CLOSED, so there is nothing to merge/u);
  assert.equal(
    state.artifacts.filter((each) => each.kind === "note" && each.label === "Approved merging acme/widgets#42 — GitHub reports it closed").length,
    1,
    "one note per answer",
  );
});

test("a merged cleanup the dirty guard refuses keeps the lane open on its cleanup card and the note names it", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const worktree = lane.worktree!;
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: true, state: "MERGED", draft: false, merged: true };
  h.worktrees.setInspect({
    path: worktree.path,
    branch: worktree.branch,
    repository: worktree.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const mergedCalls: string[] = [];
  h.shepherdPort.merged = async ({ laneId }) => {
    mergedCalls.push(laneId);
    const result = await onPullRequestMerged({
      laneId,
      store: h.store,
      close: (id, options) => h.engine.closeLane(id, options),
      cleanup: h.worktrees,
      raise: (input) => h.store.raiseDecision(input),
    });
    if (result.kind === "closed") {
      return {
        kind: "closed",
        laneId,
        ...(result.cleanup !== undefined
          ? { cleanup: { removed: result.cleanup.removed, ...(result.cleanup.error !== undefined ? { error: result.cleanup.error } : {}) } }
          : {}),
      };
    }
    if (result.kind === "refused") {
      return {
        kind: "refused",
        laneId,
        reason: result.reason,
        ...(result.decisionId !== undefined ? { decisionId: result.decisionId } : {}),
        ...(result.card !== undefined ? { card: result.card } : {}),
      };
    }
    return { kind: "skipped", laneId, reason: result.reason };
  };
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.deepEqual(mergedCalls, [lane.id]);
  assert.equal(answered.action?.ok, true);
  assert.equal(answered.action?.merged, true);
  assert.notEqual(answered.lane.status, "closed", "the lane stays open when the merged cleanup refuses");
  assert.equal(answered.lane.closedAt, undefined);
  assert.equal(h.removed.length, 0, "nothing was removed");
  assert.equal(h.prompts.length, promptsBefore, "no stage brief is sent for the merged lane");
  assert.equal(answered.delivery?.delivered, false);
  const state = await h.store.read();
  const cleanupCard = state.decisions.find((decision) => decision.laneId === lane.id && decision.impact.headline === "Merged lane worktree has work to lose");
  assert.ok(cleanupCard, "the merged cleanup card is raised");
  assert.equal(cleanupCard!.kind, "escalation");
  assert.ok(cleanupCard!.options.some((option) => option.id === "keep"));
  assert.ok(cleanupCard!.options.some((option) => option.id === "force"));
  assert.equal(answered.lane.waitingDecisionId, cleanupCard!.id);
  assert.match(answered.delivery?.error ?? "", /Merged lane worktree has work to lose/u);
  assert.match(answered.delivery?.error ?? "", /uncommitted change/u);
  assert.ok((answered.delivery?.error ?? "").includes(cleanupCard!.id));
  const notes = state.artifacts.filter((each) => each.kind === "note" && each.label === "Approved merging acme/widgets#42 — GitHub reports it merged");
  assert.equal(notes.length, 1);
  assert.match(notes[0]!.content ?? "", /Merged lane worktree has work to lose/u);
  assert.match(notes[0]!.content ?? "", /uncommitted change/u);
  assert.doesNotMatch(notes[0]!.content ?? "", /shepherd watcher/u);
});

test("answering a mark-ready card hands the lane that step and still briefs the leader", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "mark-ready");
  h.githubResult.value = { ok: true, state: "OPEN", draft: false, merged: false };
  const promptsBefore = h.prompts.length;

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.deepEqual(h.githubCalls, [{ prUrl: PR_URL }], "the gateway reads the pull request and writes nothing");
  assert.equal(answered.action?.ok, true);
  assert.equal(answered.action?.merged, false);
  assert.equal(answered.action?.draft, false);
  assert.equal(answered.delivery?.delivered, true, "the lane resumes as usual");
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!.text;
  assert.ok(prompt.includes("GitHub step: the operator approved marking acme/widgets#42 ready for review."));
  assert.ok(prompt.includes("GitHub reports it OPEN."));
  const note = (await h.store.read()).artifacts.find((each) => each.kind === "note" && each.label === "Approved marking ready for review acme/widgets#42");
  assert.ok(note);
});

test("a pull request GitHub could not be read back is reported and noted, and the lane still has the step", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: false, error: "Could not resolve to a PullRequest with the number of 42." };
  const promptsBefore = h.prompts.length;

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.equal(answered.decision.status, "answered", "the answer stands whatever GitHub said");
  assert.equal(answered.action?.ok, false);
  assert.match(answered.action?.error ?? "", /Could not resolve to a PullRequest/u);
  assert.equal(answered.delivery?.delivered, true, "the lane still receives the instruction");
  assert.equal(h.prompts.length, promptsBefore + 1);
  const note = (await h.store.read()).artifacts.find((each) => each.kind === "note" && each.label === "GitHub step handed to the lane: merge (GitHub could not be read)");
  assert.ok(note);
  assert.match(note!.content ?? "", /Could not resolve to a PullRequest/u);
  assert.match(note!.content ?? "", /the lane's agent performs it with the repository's own procedure/u);
});

test("the brief after a merge card whose pull request could not be read still hands over the step with the error's words", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  const error = "X Could not resolve to a PullRequest with the number of 42.";
  h.githubResult.value = { ok: false, error };
  const promptsBefore = h.prompts.length;

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.equal(answered.action?.ok, false);
  assert.equal(answered.delivery?.delivered, true);
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /## Operator's answer to decision /u);
  assert.match(prompt.text, /Operator's answer: option Approve and merge \(approve-merge\)/u);
  assert.ok(prompt.text.includes("the operator approved merging acme/widgets#42."), "the step is still the lane's");
  assert.ok(prompt.text.includes(`GitHub could not be read back: ${error}.`), "the brief carries GitHub's words verbatim");
});

test("a GitHub port that throws is reported as a failed read, never a failed answer", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = new Error("gh is not installed");

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.action?.ok, false);
  assert.equal(answered.action?.error, "gh is not installed");
  assert.equal(answered.delivery?.delivered, true);
});

test("a merge or mark-ready card answered through structured answers resolves its option and reads the pull request back", async () => {
  for (const action of ["merge", "mark-ready"] as const) {
    const h = await setup();
    const lane = await startLane(h, { worktree: false });
    await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
    const card = await raisePullRequestCard(h, lane, action);
    h.githubResult.value = { ok: true, state: "OPEN", draft: false, merged: false };

    const answered = await h.engine.answerDecision(card.id, {
      answers: [{ header: "Decision", selected: ["Approve and merge"] }],
    });
    assert.deepEqual(h.githubCalls, [{ prUrl: PR_URL }], `a structured answer on a ${action} card reads the pull request, with no action for the gateway to run`);
    assert.equal(answered.decision.answer?.optionId, "approve-merge");
    assert.equal(answered.decision.status, "answered");
    assert.equal(answered.action?.action, action, "the answer reports the step the option stood for");
    assert.equal(answered.action?.ok, true);
  }
});

test("an abort card answered through structured answers closes its lane", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const card = await h.store.escalate({ laneId: lane.id, reason: "The retry budget is spent." });
  const answered = await h.engine.answerDecision(card.id, {
    answers: [{ header: "Decision", selected: ["Close the lane"] }],
  });
  assert.equal(answered.decision.answer?.optionId, "abort");
  assert.equal(answered.lane.status, "closed");
});

test("a resend of the same answer reads the pull request once", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: true, state: "OPEN", draft: false, merged: false };

  await h.engine.answerDecision(card.id, { optionId: "approve-merge", requestId: "r-1" });
  const resent = await h.engine.answerDecision(card.id, { optionId: "approve-merge", requestId: "r-1" });
  assert.equal(h.githubCalls.length, 1, "the store replayed the answer, so nothing ran twice");
  assert.equal(resent.action, undefined);
  assert.equal(resent.decision.status, "answered");
});

test("a card without a GitHub step reads nothing from GitHub, and a lane with no pull request refuses the read with the reason", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const plain = await h.store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: lane.id,
    kind: "escalation",
    impact: { headline: "Use the helper?", detail: "Two shapes are defensible." },
    options: [{ id: "retry", label: "Retry the stage", recommended: true }],
  });
  const promptsBefore = h.prompts.length;
  const answeredPlain = await h.engine.answerDecision(plain.id, { optionId: "retry" });
  assert.equal(h.githubCalls.length, 0, "an option with no action never reaches GitHub");
  assert.equal(answeredPlain.action, undefined);
  assert.equal(h.prompts.length, promptsBefore + 1);
  assert.equal(h.prompts[h.prompts.length - 1]!.text.includes("GitHub step"), false, "no GitHub step line without an action");

  const card = await raisePullRequestCard(h, lane, "merge");
  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.equal(h.githubCalls.length, 0, "a lane with no pull request recorded has nothing to ask GitHub about");
  assert.equal(answered.action?.ok, false);
  assert.match(answered.action?.error ?? "", /no pull request recorded/u);
  const note = (await h.store.read()).artifacts.find((each) => each.kind === "note" && each.label === "GitHub step handed to the lane: merge (GitHub could not be read)");
  assert.ok(note);
  assert.match(note!.content ?? "", /no pull request recorded/u);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.ok(prompt.text.includes("GitHub could not be read back: The lane has no pull request recorded, so GitHub reported nothing about it."));
  assert.ok(prompt.text.includes("the operator approved merging the lane's pull request."), "the step is handed over even with no pull request read");
});

test("a card answered with no GitHub step carries no GitHub step line in the brief", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const card = await h.store.escalate({ laneId: lane.id, reason: "Need a call." });
  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answered.delivery?.delivered, true);
  const prompt = h.prompts[h.prompts.length - 1]!;
  assert.match(prompt.text, /## Operator's answer to decision /u);
  assert.equal(prompt.text.includes("GitHub step"), false);
});

test("a card answered while the lane is paused still records the approval and leaves the lane paused", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  await h.engine.pauseLane(lane.id);
  h.githubResult.value = { ok: true, state: "OPEN", draft: false, merged: false };

  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.equal(h.githubCalls.length, 1, "the operator's answer is read back whether or not the lane is paused");
  assert.equal(answered.action?.ok, true);
  assert.equal(answered.lane.status, "paused");
  const note = (await h.store.read()).artifacts.find((each) => each.kind === "note" && each.label === "Approved merging acme/widgets#42");
  assert.ok(note, "the lane keeps the approval while it is paused");
});

test("factory_escalate carries an option's GitHub action onto the card and refuses one it does not know", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const leader = leaderOf(lane);
  const params = {
    lane: lane.id,
    stage: "plan",
    tier: 3,
    title: "Merge the pull request?",
    question: "The checks are green and the diff is the verified one. Merge it?",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Answer the approving option: the lane performs the merge with this repository's own procedure.",
  };
  const refused = await h.engine.escalate(leader, {
    ...params,
    options: [{ id: "approve-merge", label: "Approve and merge", recommended: true, action: "squash" }],
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_request");
  assert.match(refused.error ?? "", /action must be one of mark-ready, merge/u);

  const raised = await h.engine.escalate(leader, {
    ...params,
    options: [
      { id: "approve-merge", label: "Approve and merge", recommended: true, action: "merge" },
      { id: "keep-waiting", label: "Keep waiting" },
    ],
  });
  assert.equal(raised.ok, true);
  const card = (await h.store.read()).decisions.find((each) => each.id === raised.decisionId);
  assert.ok(card);
  assert.equal(card!.options[0]!.action, "merge");
  assert.equal(card!.options[1]!.action, undefined);
});

const ONE_SLOT_WORKERS = [
  "version: 1",
  "pools:",
  "  - name: default",
  "    workers: [local]",
  "    strategy: pinned",
  "    max_lanes_per_worker: 1",
  "",
].join("\n");

test("a pool at its lane cap queues lanes and starts them oldest first when a slot frees, cutting the checkout then", async () => {
  const h = await setup();
  await h.writeWorkers(ONE_SLOT_WORKERS);
  const first = await startLane(h, { title: "First", worktree: false });
  assert.equal(first.status, "running");
  assert.equal(first.worker, "local");

  const second = await startLane(h, { title: "Second", worktree: true });
  assert.equal(second.status, "queued");
  assert.equal(second.worker, undefined, "a queued lane resolves no worker yet");
  assert.equal(second.worktree, undefined, "a queued lane cuts no checkout yet");
  assert.equal(second.currentStageId, undefined);
  assert.deepEqual(second.stageRuns, []);
  assert.equal(second.launch?.worktree, true);
  assert.equal(h.worktrees.created.length, 0, "no checkout is cut while the lane is queued");
  assert.equal(h.sessions.createLeaderCalls.length, 1, "only the running lane opened a leader");
  const third = await startLane(h, { title: "Third", worktree: false });
  assert.equal(third.status, "queued");
  assert.equal(h.prompts.length, 1);

  // The slot frees: the oldest queued lane starts, gets its worker and cuts its checkout from the newest base
  // (no baseRef named, so the worktrees layer resolves the repository's remote default then), and the third waits.
  await h.engine.closeLane(first.id);
  await h.engine.drainQueue();
  let state = await h.store.read();
  let secondNow = state.lanes.find((lane) => lane.id === second.id)!;
  assert.equal(secondNow.status, "running");
  assert.equal(secondNow.worker, "local");
  assert.ok(secondNow.worktree, "the checkout was cut when the lane started");
  assert.equal(h.worktrees.created.length, 1);
  assert.equal(h.worktrees.created[0]!.repository, h.repoDir);
  assert.equal(h.worktrees.created[0]!.title, "Second");
  assert.equal("baseRef" in h.worktrees.created[0]!, false, "no base was fixed while it queued; the newest base is resolved at start");
  assert.equal(secondNow.cwd, secondNow.worktree!.path);
  assert.equal(secondNow.currentStageId, "plan");
  assert.equal(secondNow.stageRuns.length, 1);
  assert.equal(secondNow.launch, undefined);
  assert.ok(secondNow.leaderSessionId);
  assert.match(h.prompts.at(-1)!.text, /"Second"/u, "the started lane's leader got its first brief");
  assert.equal(state.lanes.find((lane) => lane.id === third.id)!.status, "queued", "the third lane still waits for a slot");
  assert.equal(h.worktrees.created.length, 1);

  // When the second lane frees the slot, the third starts in its turn.
  await h.engine.closeLane(second.id);
  await h.engine.drainQueue();
  state = await h.store.read();
  assert.equal(state.lanes.find((lane) => lane.id === third.id)!.status, "running");
  assert.equal(h.worktrees.created.length, 1, "a lane whose pipeline cuts no worktree cuts none at start");
  assert.match(h.prompts.at(-1)!.text, /"Third"/u);
});

test("a pool with no worker that could ever take a lane still refuses, while a capped pinned worker queues", async () => {
  const h = await setup({ workers: [
    { id: "local", name: "gateway-host", connected: true, cpuPercent: 10 },
    { id: "off", name: "offline box", connected: false },
  ] });
  await h.writeWorkers([
    "version: 1",
    "pools:",
    "  - name: default",
    "    workers: [local]",
    "    strategy: pinned",
    "    max_lanes_per_worker: 1",
    "  - name: ghost",
    "    workers: [nowhere]",
    "    strategy: least-loaded",
    "  - name: offline",
    "    workers: [off]",
    "    strategy: pinned",
    "",
  ].join("\n"));
  const running = await startLane(h, { title: "Holds the worker", worktree: false });
  assert.equal(running.status, "running");

  const ghost = await h.engine.startLane({ title: "Ghost", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false, workerPool: "ghost" })
    .then(() => undefined, (error: unknown) => error);
  assert.ok(ghost instanceof WorkerPoolUnavailableError);
  assert.match(ghost.message, /nowhere \(unknown\)/u);
  const offline = await h.engine.startLane({ title: "Offline", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false, workerPool: "offline" })
    .then(() => undefined, (error: unknown) => error);
  assert.ok(offline instanceof WorkerPoolUnavailableError);
  assert.match(offline.message, /no eligible worker in pool "offline"/u);
  const pinnedOffline = await h.engine.startLane({ title: "Pinned offline", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false, worker: "off" })
    .then(() => undefined, (error: unknown) => error);
  assert.ok(pinnedOffline instanceof WorkerPoolUnavailableError);
  assert.match(pinnedOffline.message, /not connected/u);
  const unknown = await h.engine.startLane({ title: "Unknown worker", prompt: "Fix it.", cwd: h.repoDir, group: "default", worktree: false, worker: "nobody" })
    .then(() => undefined, (error: unknown) => error);
  assert.ok(unknown instanceof WorkerPoolUnavailableError);
  assert.match(unknown.message, /Unknown worker: nobody/u);
  assert.equal((await h.store.read()).lanes.length, 1, "no refused lane was recorded");

  const pinned = await startLane(h, { title: "Pinned queue", worktree: false, worker: "local" });
  assert.equal(pinned.status, "queued");
  assert.equal(pinned.worker, undefined);
  assert.equal(pinned.launch?.worker, "local");
  const auto = await startLane(h, { title: "Auto queue", worktree: false });
  assert.equal(auto.status, "queued");
});

test("a waiting lane's answer and a paused lane's resume start at once even over the cap, while queued lanes wait", async () => {
  const h = await setup();
  await h.writeWorkers(ONE_SLOT_WORKERS);
  const first = await startLane(h, { title: "Holds", worktree: false });
  const second = await startLane(h, { title: "Waits", worktree: false });
  assert.equal(second.status, "queued");

  // The running lane waits on a card: its slot is free and the queued lane starts.
  const card = await h.store.escalate({ laneId: first.id, reason: "Operator needed." });
  await h.engine.drainQueue();
  let state = await h.store.read();
  assert.equal(state.lanes.find((lane) => lane.id === first.id)!.status, "waiting_decision");
  assert.equal(state.lanes.find((lane) => lane.id === second.id)!.status, "running");

  // Answering the card puts the first lane back to work at once, even though the worker is now over its cap.
  await h.engine.answerDecision(card.id, { optionId: "retry" });
  state = await h.store.read();
  assert.equal(state.lanes.find((lane) => lane.id === first.id)!.status, "running");
  assert.equal(state.lanes.filter((lane) => lane.status === "running" && lane.worker === "local").length, 2);

  // A new lane queues, and stays queued while the over-cap pair holds the worker.
  const third = await startLane(h, { title: "Third", worktree: false });
  assert.equal(third.status, "queued");
  await h.engine.drainQueue();
  assert.equal((await h.store.read()).lanes.find((lane) => lane.id === third.id)!.status, "queued");

  // Pausing one still leaves a running lane on the one-slot worker; pausing the second frees the slot.
  await h.engine.pauseLane(second.id);
  await h.engine.drainQueue();
  assert.equal((await h.store.read()).lanes.find((lane) => lane.id === third.id)!.status, "queued");
  await h.engine.pauseLane(first.id);
  await h.engine.drainQueue();
  state = await h.store.read();
  assert.equal(state.lanes.find((lane) => lane.id === third.id)!.status, "running");

  // Resuming a paused lane starts it at once even over the cap, as an answered card does.
  await h.engine.resumeLane(first.id);
  state = await h.store.read();
  assert.equal(state.lanes.find((lane) => lane.id === first.id)!.status, "running");
  assert.equal(state.lanes.filter((lane) => lane.status === "running" && lane.worker === "local").length, 2);
});

test("a drain pass that cannot read the workers file leaves queued lanes waiting, and a kick retries them", async () => {
  const h = await setup();
  await h.writeWorkers(ONE_SLOT_WORKERS);
  const first = await startLane(h, { title: "First", worktree: false });
  const queued = await startLane(h, { title: "Waits", worktree: false });
  assert.equal(queued.status, "queued");
  await h.engine.settleQueue();

  // The pass that freeing the slot triggers cannot read the pools: it fails, and the queued lane stays queued.
  const workersFile = join(h.factoryDir, "workers.yaml");
  await writeFile(workersFile, "version: 1\npools: not-a-list\n", "utf8");
  await h.engine.closeLane(first.id);
  await h.engine.settleQueue();
  assert.equal((await h.store.read()).lanes.find((lane) => lane.id === queued.id)!.status, "queued", "the failed pass left it queued");

  // The file is fixed and the sweep kicks the queue: the lane starts with no new ledger event to trigger it.
  await h.writeWorkers(ONE_SLOT_WORKERS);
  h.engine.kickQueue();
  await h.engine.settleQueue();
  const started = (await h.store.read()).lanes.find((lane) => lane.id === queued.id)!;
  assert.equal(started.status, "running");
  assert.ok(started.leaderSessionId);
});

test("a queued lane whose only worker is offline starts on a sweep kick once the worker reconnects", async () => {
  const workers: FactoryWorkerView[] = [{ id: "box", name: "Build box", connected: true, cpuPercent: 10 }];
  const h = await setup({ workers });
  await h.writeWorkers([
    "version: 1",
    "pools:",
    "  - name: default",
    "    workers: [box]",
    "    strategy: pinned",
    "    max_lanes_per_worker: 1",
    "",
  ].join("\n"));
  const first = await startLane(h, { title: "First", worktree: false });
  assert.equal(first.worker, "box");
  const queued = await startLane(h, { title: "Waits", worktree: false });
  assert.equal(queued.status, "queued");
  await h.engine.settleQueue();

  // The worker drops off while the slot frees: the pass cannot place the queued lane and leaves it queued.
  workers[0]!.connected = false;
  await h.engine.closeLane(first.id);
  await h.engine.settleQueue();
  assert.equal((await h.store.read()).lanes.find((lane) => lane.id === queued.id)!.status, "queued");

  // It comes back: a kick like the guard's sweep starts the lane with no new ledger event.
  workers[0]!.connected = true;
  h.engine.kickQueue();
  await h.engine.settleQueue();
  const started = (await h.store.read()).lanes.find((lane) => lane.id === queued.id)!;
  assert.equal(started.status, "running");
  assert.equal(started.worker, "box");
});

test("recovery starts a queued lane when a slot is free", async () => {
  const h = await setup();
  await h.writeWorkers(ONE_SLOT_WORKERS.replace("max_lanes_per_worker: 1", "max_lanes_per_worker: 2"));
  const running = await startLane(h, { title: "Running", worktree: false });
  const queued = await h.store.createLane({
    title: "Queued before boot",
    prompt: "Fix it.",
    group: "default",
    repoDir: h.repoDir,
    cwd: h.repoDir,
    pipeline: running.pipeline,
    workerPool: "default",
    status: "queued",
    launch: { worktree: false },
  });
  assert.equal(queued.status, "queued");
  await h.engine.recover();
  await h.engine.drainQueue();
  const state = await h.store.read();
  const started = state.lanes.find((lane) => lane.id === queued.id)!;
  assert.equal(started.status, "running");
  assert.equal(started.worker, "local");
  assert.ok(started.leaderSessionId);
  assert.match(h.prompts.at(-1)!.text, /"Queued before boot"/u);
});

test("advancing out of factory-pr requires a GitHub PR URL and auto-records the pr artifact + shepherd watcher", async () => {
  const h = await setup();
  await h.writePipeline("pr-only", [
    "name: pr-only",
    "worktree: false",
    "stages:",
    "  - id: pr",
    "    skill: factory-pr",
    "  - id: shepherd",
    "    skill: factory-shepherd",
    "",
  ].join("\n"));
  const lane = await startLane(h, { worktree: false, pipeline: "pr-only" });
  const leader = leaderOf(lane);

  // Without a recorded PR artifact or PR URL in manifest/reason, advancing out of factory-pr is refused.
  const refused = await h.engine.advanceStage(leader, { lane: lane.id, stage: "pr", reason: "PR opened." });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "missing_evidence");

  // With a GitHub PR URL in the reason (or state.yaml), advance auto-records the pr artifact and arms shepherd.
  const advanced = await h.engine.advanceStage(leader, {
    lane: lane.id,
    stage: "pr",
    reason: "Opened https://github.com/DaniFdz/hui/pull/782 as a draft.",
  });
  assert.equal(advanced.ok, true);
  assert.equal(advanced.nextStage, "shepherd");
  const state = await h.store.read();
  const prArtifact = state.artifacts.find((a) => a.laneId === lane.id && a.kind === "pr");
  assert.ok(prArtifact, "a kind: 'pr' artifact was auto-recorded");
  assert.equal(prArtifact!.href, "https://github.com/DaniFdz/hui/pull/782");
  assert.equal(prArtifact!.label, "DaniFdz/hui#782");
  assert.equal(h.shepherdCalls.length, 1);
  assert.equal(h.shepherdCalls[0]!.prUrl, "https://github.com/DaniFdz/hui/pull/782");
  assert.equal(h.shepherdCalls[0]!.reportInitial, undefined, "advancing out of the pr stage keeps the default baseline command");
});

const PR_ONLY_PIPELINE = [
  "name: pr-only",
  "worktree: false",
  "stages:",
  "  - id: pr",
  "    skill: factory-pr",
  "  - id: shepherd",
  "    skill: factory-shepherd",
  "",
].join("\n");

async function advancePrToShepherd(h: Harness, pipeline = "pr-only"): Promise<{ lane: FactoryLane; leader: string; prUrl: string }> {
  if (pipeline === "pr-only") await h.writePipeline(pipeline, PR_ONLY_PIPELINE);
  const lane = await startLane(h, { worktree: false, pipeline });
  const leader = leaderOf(lane);
  const prUrl = "https://github.com/DaniFdz/hui/pull/782";
  const advanced = await h.engine.advanceStage(leader, { lane: lane.id, stage: "pr", reason: `Opened ${prUrl} as a draft.` });
  assert.equal(advanced.ok, true);
  assert.equal(advanced.nextStage, "shepherd");
  return { lane, leader, prUrl };
}

test("a shepherd-stage brief names the gateway-owned watcher id, state and pull request without arming one", async () => {
  const h = await setup();
  const prUrl = "https://github.com/DaniFdz/hui/pull/782";
  h.shepherdWatcherResult.value = { id: "w-shepherd", state: "running", target: prUrl };
  const { lane, leader } = await advancePrToShepherd(h);
  assert.equal(h.shepherdWatcherCalls.length, 1);
  assert.deepEqual(h.shepherdWatcherCalls[0], { laneId: lane.id, sessionId: leader, prUrl });
  assert.equal(h.shepherdCalls.length, 1, "composing the shepherd brief reads the watcher and never calls ensureWatcher again");
  const prompt = h.prompts.at(-1)!;
  assert.match(prompt.text, /stage "shepherd", attempt 1/u);
  assert.match(prompt.text, /## Shepherd watcher \(gateway-owned\)/u);
  assert.match(prompt.text, /The gateway owns and re-arms this lane's shepherd watcher in the Lane Leader's conversation/u);
  assert.match(prompt.text, new RegExp(`- Watching ${prUrl.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}: watcher w-shepherd, state running\\.`, "u"));
  assert.match(prompt.text, /- Do not list watchers, search HUI config for one, or start, restart, stop or dismiss a watcher from this node; the watcher belongs to the Leader conversation\./u);
  assert.ok(prompt.text.includes(`<!-- hui-factory-lane: ${lane.id} -->`), "the shepherd brief tells the node to mark its GitHub bodies");
  assert.equal(h.prompts[0]!.text.includes("## Shepherd watcher"), false, "the opening non-shepherd brief carries no shepherd section");
});

test("a shepherd-stage brief without a recorded watcher still names gateway ownership and never lists watchers", async () => {
  const h = await setup();
  const prUrl = "https://github.com/DaniFdz/hui/pull/782";
  const { lane, leader } = await advancePrToShepherd(h);
  assert.deepEqual(h.shepherdWatcherCalls, [{ laneId: lane.id, sessionId: leader, prUrl }]);
  const prompt = h.prompts.at(-1)!;
  assert.match(prompt.text, /## Shepherd watcher \(gateway-owned\)/u);
  assert.match(prompt.text, new RegExp(`- No shepherd watcher id\\/state was recorded for ${prUrl.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} yet; the gateway will arm it when it can\\.`, "u"));
  assert.match(prompt.text, /- Do not list watchers, search HUI config for one, or start, restart, stop or dismiss a watcher from this node; the watcher belongs to the Leader conversation\./u);
  assert.equal(prompt.text.includes("- Watching "), false);

  const failing = await setup();
  failing.shepherdWatcherResult.value = new Error("watcher registry offline");
  const failed = await advancePrToShepherd(failing);
  const fallback = failing.prompts.at(-1)!;
  assert.match(fallback.text, /## Shepherd watcher \(gateway-owned\)/u, "a watcher read that fails never fails brief composition");
  assert.match(fallback.text, /- No shepherd watcher id\/state was recorded/u);
  assert.deepEqual(failing.shepherdWatcherCalls, [{ laneId: failed.lane.id, sessionId: failed.leader, prUrl }]);
  assert.equal(failing.shepherdCalls.length, 1, "the failed lookup never arms or re-arms a watcher");
});

test("a shepherd stage with no pull request recorded carries the gateway-owned notice and reads no watcher", async () => {
  const h = await setup();
  await h.writePipeline("shepherd-only", [
    "name: shepherd-only",
    "worktree: false",
    "stages:",
    "  - id: shepherd",
    "    skill: factory-shepherd",
    "",
  ].join("\n"));
  const lane = await startLane(h, { worktree: false, pipeline: "shepherd-only" });
  assert.equal(h.shepherdWatcherCalls.length, 0, "no pull request means nothing to read a watcher for");
  assert.equal(h.shepherdCalls.length, 0, "composing a brief never ensures a watcher");
  const prompt = h.prompts[0]!;
  assert.match(prompt.text, /## Shepherd watcher \(gateway-owned\)/u);
  assert.match(prompt.text, /- No shepherd watcher id\/state was recorded yet; the gateway will arm it when it can\./u);
  assert.match(prompt.text, /Do not list watchers, search HUI config for one, or start, restart, stop or dismiss a watcher from this node/u);
  assert.ok(prompt.text.includes(`<!-- hui-factory-lane: ${lane.id} -->`));
});

test("a shepherd brief after recovery never reads or names the watcher of the lane's gone leader conversation", async () => {
  const h = await setup();
  const prUrl = "https://github.com/DaniFdz/hui/pull/782";
  h.shepherdWatcherResult.value = { id: "w-old", state: "running", target: prUrl };
  const { lane, leader } = await advancePrToShepherd(h);
  assert.deepEqual(h.shepherdWatcherCalls, [{ laneId: lane.id, sessionId: leader, prUrl }]);
  const goneLeader = leaderOf(lane);
  h.sessions.missingIds.add(goneLeader);
  h.shepherdWatcherCalls.length = 0;
  const promptsBefore = h.prompts.length;

  const recovered = await h.engine.recover();
  assert.deepEqual(recovered, [{ laneId: lane.id, action: "re-entered" }]);
  assert.deepEqual(h.shepherdWatcherCalls, [], "the gone leader's watcher is never read while replacing it");
  const recoveredLane = (await h.store.read()).lanes.find((each) => each.id === lane.id)!;
  assert.ok(recoveredLane.leaderSessionId);
  assert.notEqual(recoveredLane.leaderSessionId, goneLeader, "recovery records a new leader conversation");
  assert.equal(h.prompts.length, promptsBefore + 1);
  const prompt = h.prompts.at(-1)!;
  assert.equal(prompt.sessionId, recoveredLane.leaderSessionId, "the brief reaches the new leader conversation");
  assert.match(prompt.text, /- No shepherd watcher id\/state was recorded/u);
  assert.equal(prompt.text.includes("w-old"), false, "the stale watcher is never named in the brief");
});

test("a leader-raised escalation card that happens to offer force is delivered, not treated as the close guard", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const worktree = lane.worktree!;
  h.worktrees.setInspect({
    path: worktree.path,
    branch: worktree.branch,
    repository: worktree.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const card = await h.store.raiseDecision({
    laneId: lane.id,
    stageId: "plan",
    kind: "escalation",
    priority: 10,
    impact: { headline: "Retry budget is spent", detail: "The leader cannot decide how to continue." },
    options: [
      { id: "keep", label: "Keep waiting", recommended: true },
      { id: "force", label: "Force another attempt" },
    ],
    whatChanged: "The leader could not settle its attempt.",
    whyBlocked: "The retry budget is spent.",
    recommendation: "Keep waiting for the operator.",
  });
  const promptsBefore = h.prompts.length;
  const answered = await h.engine.answerDecision(card.id, { optionId: "force" });
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.decision.answer?.optionId, "force");
  assert.equal(answered.lane.status, "running", "the lane stays open");
  assert.equal(answered.lane.closedAt, undefined);
  assert.equal(h.removed.length, 0, "nothing was removed");
  assert.equal(h.prompts.length, promptsBefore + 1, "the answer is delivered to the leader as before");
  assert.match(h.prompts[h.prompts.length - 1]!.text, /option Force another attempt \(force\)/u);
});

test("a refused merged settle dismisses the lane's shepherd watcher and a second settle raises no second card", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const worktree = lane.worktree!;
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: true, state: "MERGED", draft: false, merged: true };
  h.worktrees.setInspect({
    path: worktree.path,
    branch: worktree.branch,
    repository: worktree.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const dismissCalls: string[] = [];
  h.shepherdPort.dismiss = async ({ lane: called, sessionId, prUrl }) => {
    dismissCalls.push(`${called.id}|${sessionId}|${prUrl}`);
    return { ok: true };
  };
  const settle = async () => {
    const result = await onPullRequestMerged({
      laneId: lane.id,
      store: h.store,
      close: (id, options) => h.engine.closeLane(id, options),
      cleanup: h.worktrees,
      raise: (input) => h.store.raiseDecision(input),
    });
    if (result.kind === "closed") return { kind: "closed" as const, laneId: lane.id };
    if (result.kind === "refused") {
      return {
        kind: "refused" as const,
        laneId: lane.id,
        reason: result.reason,
        ...(result.decisionId !== undefined ? { decisionId: result.decisionId } : {}),
        ...(result.card !== undefined ? { card: result.card } : {}),
      };
    }
    return { kind: "skipped" as const, laneId: lane.id, reason: result.reason };
  };
  h.shepherdPort.merged = async () => settle();
  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.notEqual(answered.lane.status, "closed", "the lane stays open on its cleanup card");
  assert.deepEqual(dismissCalls, [`${lane.id}|${leaderOf(lane)}|${PR_URL}`], "the merged settle dismisses the watcher even when the lane stays open");
  const state = await h.store.read();
  const cleanupCards = state.decisions.filter(
    (decision) => decision.laneId === lane.id && decision.status === "open" && decision.impact.headline === "Merged lane worktree has work to lose",
  );
  assert.equal(cleanupCards.length, 1);
  assert.equal(answered.lane.waitingDecisionId, cleanupCards[0]!.id);

  // The watcher exits 0 afterwards and settles the lane a second time: no second card is raised.
  const second = await h.shepherdPort.merged({ laneId: lane.id });
  assert.equal(second.kind, "refused");
  if (second.kind === "refused") assert.equal(second.decisionId, cleanupCards[0]!.id);
  const after = await h.store.read();
  assert.equal(
    after.decisions.filter((decision) => decision.laneId === lane.id && decision.impact.headline === "Merged lane worktree has work to lose").length,
    1,
    "only one merged cleanup card is ever raised for the lane",
  );
  assert.equal(after.lanes.find((each) => each.id === lane.id)!.waitingDecisionId, cleanupCards[0]!.id);
});

test("closing a lane dismisses the shepherd watcher of every pull request URL it recorded", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: false });
  const secondPrUrl = "https://github.com/acme/widgets/pull/43";
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "First", href: PR_URL });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Second", href: secondPrUrl });
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Duplicate", href: PR_URL });
  const calls: string[] = [];
  h.shepherdPort.dismiss = async ({ prUrl }) => { calls.push(prUrl); return { ok: true }; };
  const closed = await h.engine.closeLane(lane.id, {});
  assert.equal(closed.kind, "closed");
  assert.deepEqual(calls, [PR_URL, secondPrUrl], "each distinct pull request URL is dismissed once");
});

test("a merge whose checkout cleanup fails says the checkout was left behind and notes it", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const checkout = lane.worktree!;
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: true, state: "MERGED", draft: false, merged: true };
  h.worktrees.setRemoveError(new Error("Could not delete branch"));
  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.equal(answered.lane.status, "closed");
  assert.match(answered.delivery?.error ?? "", /closed the lane but left its checkout behind/u);
  assert.match(answered.delivery?.error ?? "", /Could not delete branch/u);
  assert.doesNotMatch(answered.delivery?.error ?? "", /removed its checkout/u);
  const state = await h.store.read();
  const cleanupNote = state.artifacts.find((artifact) => artifact.laneId === lane.id && artifact.kind === "note" && artifact.label === "Lane worktree left behind");
  assert.ok(cleanupNote, "the failed cleanup is recorded as a lane note");
  assert.ok((cleanupNote!.content ?? "").includes(checkout.path), "the note names the checkout it left behind");
  assert.match(cleanupNote!.content ?? "", /Could not delete branch/u);
  const actionNote = state.artifacts.find((artifact) => artifact.label === "Approved merging acme/widgets#42 — GitHub reports it merged");
  assert.match(actionNote!.content ?? "", /left its checkout behind/u);
});

test("a merge settled without a merged port names the close guard's card when the dirty checkout refuses it", async () => {
  const h = await setup();
  const lane = await startLane(h, { worktree: undefined });
  const worktree = lane.worktree!;
  await h.store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: PR_URL });
  const card = await raisePullRequestCard(h, lane, "merge");
  h.githubResult.value = { ok: true, state: "MERGED", draft: false, merged: true };
  h.worktrees.setInspect({
    path: worktree.path,
    branch: worktree.branch,
    repository: worktree.repository,
    dirty: true,
    changedFiles: ["src/login.ts"],
    unpushedCommits: 0,
    risks: ["dirty"],
  });
  const answered = await h.engine.answerDecision(card.id, { optionId: "approve-merge" });
  assert.notEqual(answered.lane.status, "closed");
  assert.equal(h.removed.length, 0);
  assert.match(answered.delivery?.error ?? "", /"Lane worktree has work to lose"/u);
  assert.doesNotMatch(answered.delivery?.error ?? "", /Merged lane worktree has work to lose/u);
  const state = await h.store.read();
  const guardCard = state.decisions.find(
    (decision) => decision.laneId === lane.id && decision.status === "open" && decision.impact.headline === "Lane worktree has work to lose",
  );
  assert.ok(guardCard, "the guarded close raised its own card");
  assert.ok((answered.delivery?.error ?? "").includes(guardCard!.id), "the sentence names the card that was actually raised");
  const actionNote = state.artifacts.find((artifact) => artifact.label === "Approved merging acme/widgets#42 — GitHub reports it merged");
  assert.match(actionNote!.content ?? "", /"Lane worktree has work to lose"/u);
});
