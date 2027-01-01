/** The Software Factory's routes against a real temp store, a real git repository and a stubbed utility model: the
 * Labs gate, the state snapshot, the lane list and one lane, creating, closing, pausing, resuming, steering and taking
 * over a lane, the decision queue and answering a card, the pipelines the factory resolves, the worker pools file
 * with the selector that picks a worker for a lane, drafting a spec from one session and reading a pending draft, the
 * follow-ups every lane raised with promoting, dismissing and assigning one, General Chief's one conversation and its
 * bounded digest, the Agent Crew's summary rows, and one repository's distilled memory file. */
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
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
  FactoryLaneListResponse,
  FactoryLaneCreateResponse,
  FactoryLaneResponse,
  FactoryLaneSteerResponse,
  FactoryLaneTakeoverResponse,
  FactoryLaneWorkersResponse,
  FactoryOutcomesResponse,
  FactoryPipelineListResponse,
  FactoryProjectMemoryResponse,
  FactoryStateResponse,
  FactoryWorkerPoolListResponse,
  FactoryWorkerSelection,
  FactoryNodeManifest,
} from "../api/factory.ts";
import type { FactoryCounts, FactoryLane, FactoryWorkerPool, FactoryWorkerSelection as WorkerSelection } from "../api/factory.ts";
import { BodyTooLargeError, type JsonResult, type RouteRequest } from "../http/route.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { createFactoryRoutes, type FactoryDraftSpecCompiler } from "./factory.ts";
import { laneTitleFromPrompt } from "./factory.ts";
import type { FactoryRouteDeps } from "./factory.ts";
import { createFactoryChief } from "../factory/chief.ts";
import { appendMemoryNotes, readProjectMemory } from "../factory/memory.ts";
import { createFactoryEngine } from "../factory/engine.ts";
import { FactoryStore } from "../factory/store.ts";
import { DraftSpecError } from "../factory/draft-spec.ts";
import { resolvePipeline } from "../factory/pipelines.ts";
import { FactoryNotFoundError } from "../factory/state-machine.ts";
import { FACTORY_TERMINAL_LANE_LIMIT } from "../factory/state-machine.ts";
import { FACTORY_DECISION_ANSWER_TEXT_LIMIT, FACTORY_DECISION_QUESTION_HEADER_LIMIT, FACTORY_DECISION_QUESTION_OPTION_LABEL_LIMIT, FACTORY_TITLE_LIMIT } from "../factory/state-machine.ts";
import { GROUP_PROJECT_MISSING } from "../sessions/group-session-defaults.ts";
import { SESSION_TITLE_MAX } from "../sessions/sessions.ts";
import type { SessionGroupConfig } from "../sessions/sessions.ts";
import { createLaneWorktree, inspectLaneWorktree, removeLaneWorktree } from "../factory/worktrees.ts";
import type { FactoryWorktreeRisk } from "../factory/worktrees.ts";
import { runGit } from "../git/worktrees.ts";
import { normalizeSettings, type Settings } from "../hui-settings.ts";
import type { FactoryActiveLane, FactoryWorkerView } from "../factory/worker-pools.ts";
import { SessionBusyError } from "../sessions/live-sessions.ts";
import type { FactorySessionDelivery } from "../factory/engine.ts";
import type { FactoryGitHubPort } from "../factory/github-actions.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";

const root = await mkdtemp(join(tmpdir(), "hui-factory-routes-"));
const repo = join(root, "repo");
const origin = join(root, "origin.git");
await mkdir(repo, { recursive: true });
for (const args of [
  ["init", "-q", "-b", "main"],
  ["config", "user.email", "hui@example.invalid"],
  ["config", "user.name", "HUI tests"],
]) assert.equal((await runGit(repo, args)).code, 0, args.join(" "));
await writeFile(join(repo, "README.md"), "factory\n", "utf8");
assert.equal((await runGit(repo, ["add", "."])).code, 0);
assert.equal((await runGit(repo, ["commit", "-q", "-m", "initial"])).code, 0);
// A published main branch, so "unpushed" counts what no remote has rather than every commit in the repository.
assert.equal((await runGit(root, ["init", "-q", "--bare", origin])).code, 0);
assert.equal((await runGit(repo, ["remote", "add", "origin", origin])).code, 0);
assert.equal((await runGit(repo, ["push", "-q", "-u", "origin", "main"])).code, 0);
afterAll(() => rm(root, { recursive: true, force: true }));

const settings = normalizeSettings({ labs: { factory: true }, models: { primary: "p/m", utility: "p/u", routes: [{ name: "fast", model: "p/m" }] } });
const dormant = normalizeSettings({ labs: { factory: false }, models: { primary: "p/m", utility: "p/u", routes: [{ name: "fast", model: "p/m" }] } });

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

/** A second repository whose local `main` sits behind `origin/main` while the remote advertises `main` as its default
 * branch: the shape of the operator's shared checkout, where a lane cut from the wrong base was reported. */
async function staleMainRepository(): Promise<{ repository: string; localMain: string; originMain: string }> {
  const dir = join(root, "stale-main");
  const repository = join(dir, "repo");
  const origin = join(dir, "origin.git");
  await mkdir(repository, { recursive: true });
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "hui@example.invalid"],
    ["config", "user.name", "HUI tests"],
  ]) assert.equal((await runGit(repository, args)).code, 0, args.join(" "));
  await writeFile(join(repository, "README.md"), "stale local main\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "stale local main"])).code, 0);
  assert.equal((await runGit(dir, ["init", "-q", "--bare", origin])).code, 0);
  assert.equal((await runGit(repository, ["remote", "add", "origin", origin])).code, 0);
  assert.equal((await runGit(repository, ["push", "-q", "-u", "origin", "main"])).code, 0);
  // The remote advertises its default branch, then moves ahead of the local `main` without the local branch following.
  assert.equal((await runGit(repository, ["remote", "set-head", "origin", "main"])).code, 0);
  assert.equal((await runGit(repository, ["checkout", "-q", "-b", "published"])).code, 0);
  await writeFile(join(repository, "README.md"), "published later\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "published later"])).code, 0);
  assert.equal((await runGit(repository, ["push", "-q", "origin", "published:main"])).code, 0);
  assert.equal((await runGit(repository, ["fetch", "-q", "origin"])).code, 0);
  assert.equal((await runGit(repository, ["checkout", "-q", "main"])).code, 0);
  const localMain = (await runGit(repository, ["rev-parse", "main"])).stdout.trim();
  const originMain = (await runGit(repository, ["rev-parse", "origin/main"])).stdout.trim();
  assert.notEqual(localMain, originMain, "the fixture's local main is behind origin/main");
  return { repository, localMain, originMain };
}

/** This machine and a connected worker `box`, plus a disconnected worker `off`. */
const DEFAULT_WORKERS: readonly FactoryWorkerView[] = [
  { id: "local", name: "gateway-host", connected: true, cpuPercent: 10, memoryPercent: 20 },
  { id: "box", name: "build box", connected: true, cpuPercent: 5, memoryPercent: 10 },
  { id: "off", name: "sleeping", connected: false },
];

type Stats = { workers: readonly FactoryWorkerView[]; activeLanes?: readonly FactoryActiveLane[] };
type HarnessOptions = {
  stats?: Stats;
  settings?: Settings;
  /** What the selector stub answers; `{"worker":"box"}` when absent. */
  answer?: (prompt: string) => Promise<string>;
  /** The read-only inspection a close runs first, stubbed to stage a race between it and the removal. */
  inspectWorktree?: typeof inspectLaneWorktree;
  /** The removal a close runs after it committed, stubbed to fail or succeed on demand. */
  removeWorktree?: typeof removeLaneWorktree;
  /** The draft-spec compiler the route calls; the default answers a fixed draft for whatever session it is given. */
  draftSpec?: FactoryDraftSpecCompiler;
  /** The session groups the engine reads a lane's project directory and Factory defaults from. */
  groups?: readonly SessionGroupConfig[];
  now?: () => Date;
  /** The session records the Agent Crew joins its live facts from; the gateway reads none in a test that does not
   * give them. */
  readSessions?: FactoryRouteDeps["readSessions"];
  /** Cumulative lane session cost and tokens, as the gateway's cost lookup reports them. */
  sessionCosts?: FactoryRouteDeps["sessionCosts"];
  /** One live session's context bar, as the gateway's own usage lookup reports it. */
  usage?: FactoryRouteDeps["usage"];
  /** A directory this harness shares with another, so a second harness reads the same store like a gateway restart. */
  dir?: string;
  /** One live session's status; absent falls back to the session record's `status`. */
  statusOf?: FactoryRouteDeps["statusOf"];
  /** One live session's last activity in ms; absent falls back to the session record's `updatedAt`. */
  lastActivityAt?: FactoryRouteDeps["lastActivityAt"];
  /** One session's watchers; absent leaves the gateway with no watcher waiting on any lane. */
  watchersOf?: FactoryRouteDeps["watchersOf"];
  /** Whether a recorded General Chief session still exists; by default every conversation this harness created is
   * still there, and one a test forgot is replaced by the next ensure. */
  sessionExists?: (sessionId: string) => Promise<boolean>;
  /** What the lane leader's conversation answers a delivery with: a port that refuses the text, as a conversation with
   * no runtime that can take it does. By default every delivery is accepted as `sent`. */
  deliver?: (sessionId: string, text: string) => Promise<FactorySessionDelivery>;
  /** One session's registry record by id: the parent links the engine walks to recognise a lane's worker session. */
  sessionOf?: (sessionId: string) => Promise<{ parentId?: string; createdAt?: string } | undefined>;
  /** The GitHub port the gateway reads a card's pull request through; absent leaves the gateway with no GitHub port. */
  github?: FactoryGitHubPort;
  /** What resolving the `suggest_task` card a lane started from does; by default it records nothing and succeeds. */
  removeSuggestion?: FactoryRouteDeps["removeSuggestion"];
};

let counter = 0;

function harness(options: HarnessOptions = {}) {
  counter += 1;
  const dir = options.dir ?? join(root, `factory-${counter}`);
  const worktrees = join(root, `worktrees-${counter}`);
  // The memory directory this harness reads and writes: its store's sink appends a stage's accepted `memory_notes`
  // through the real `appendMemoryNotes`, so the routes, Chief's digest and the crew badges read what it wrote.
  const memoryDir = join(dir, "memory");
  const store = new FactoryStore({
    file: join(dir, "state.json"),
    memory: async ({ repoDir, notes }) => {
      await appendMemoryNotes({ dir: memoryDir, repo: repoDir, notes });
    },
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const stats: Stats = options.stats ?? { workers: DEFAULT_WORKERS };
  const prompts: string[] = [];
  const run = (async (call: { prompt: string }) => {
    prompts.push(call.prompt);
    return options.answer ? options.answer(call.prompt) : JSON.stringify({ worker: "box" });
  }) as unknown as typeof runPiUtilityPrompt;
  const createWorktree = (input: Parameters<typeof createLaneWorktree>[0]) => createLaneWorktree({ ...input, root: worktrees });
  // The conversations General Chief's creator made, in order: a test counts them, and a session the gateway created
  // counts as existing until a test says it was deleted.
  const conversations: string[] = [];
  // A real General Chief over this harness's own store, its record and its memory directory kept inside the temp
  // directory: nothing in a test touches the gateway's factory files.
  const chief = createFactoryChief({
    store,
    file: join(dir, "chief.json"),
    memoryDir: () => memoryDir,
    createConversation: async () => {
      const id = `chief-session-${conversations.length + 1}`;
      conversations.push(id);
      return { id };
    },
    sessionExists: options.sessionExists ?? (async (sessionId) => conversations.includes(sessionId)),
  });
  const leaderPrompts: string[] = [];
  // The titles the engine asked for, in order: the session boundary refuses one over `SESSION_TITLE_MAX`.
  const leaderTitles: string[] = [];
  let leaders = 0;
  const engine = createFactoryEngine({
    store,
    settings: async () => options.settings ?? settings,
    sessions: {
      createLeader: async (input) => {
        leaderTitles.push(input.title);
        if (input.title.length > SESSION_TITLE_MAX) throw new Error(`Session name is at most ${SESSION_TITLE_MAX} characters.`);
        leaders += 1;
        return { id: `leader-${leaders}` };
      },
      deliver: options.deliver ?? (async (_sessionId, text) => {
        leaderPrompts.push(text);
        return "sent";
      }),
      live: async () => false,
      exists: async () => true,
      ...(options.sessionOf !== undefined ? { sessionOf: options.sessionOf } : { parentOf: async () => undefined }),
    },
    git: { commitAll: async () => ({}) },
    worktrees: {
      create: createWorktree,
      inspect: options.inspectWorktree ?? inspectLaneWorktree,
      remove: options.removeWorktree ?? removeLaneWorktree,
    },
    workerStats: async () => stats,
    run,
    readSessionGroups: async () => options.groups ?? [],
    ...(options.github !== undefined ? { github: options.github } : {}),
    factoryDir: dir,
    workersFile: join(dir, "workers.yaml"),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const { handle } = createFactoryRoutes({
    store,
    engine,
    settings: async () => options.settings ?? settings,
    workerStats: async () => stats,
    run,
    followups: {
      listSuggestions: () => [],
      store,
      engine,
    },
    draftSpec: options.draftSpec ?? (async ({ sessionId }) => ({
      title: `Draft for ${sessionId}`,
      spec: `# Draft for ${sessionId}\n\nDo the work.`,
      group: "default",
    })),
    factoryDir: () => dir,
    workersFile: () => join(dir, "workers.yaml"),
    ...(options.now !== undefined ? { now: options.now } : {}),
    chief,
    memoryDir: () => memoryDir,
    ...(options.readSessions !== undefined ? { readSessions: options.readSessions } : {}),
    ...(options.sessionCosts !== undefined ? { sessionCosts: options.sessionCosts } : {}),
    ...(options.usage !== undefined ? { usage: options.usage } : {}),
    ...(options.statusOf !== undefined ? { statusOf: options.statusOf } : {}),
    ...(options.lastActivityAt !== undefined ? { lastActivityAt: options.lastActivityAt } : {}),
    ...(options.watchersOf !== undefined ? { watchersOf: options.watchersOf } : {}),
    ...(options.removeSuggestion !== undefined ? { removeSuggestion: options.removeSuggestion } : {}),
  });
  return { handle, store, dir, worktrees, prompts, leaderPrompts, leaderTitles, engine, conversations, memoryDir };
}

function request(
  method: string,
  path: string,
  body?: unknown,
  options: { query?: Record<string, string>; unreadable?: boolean; tooLarge?: boolean } = {},
): RouteRequest {
  return {
    method,
    path,
    query: new URLSearchParams(options.query ?? {}),
    headers: {},
    json: options.unreadable
      ? async () => { throw new SyntaxError("Unexpected end of JSON input"); }
      : options.tooLarge
        ? async () => { throw new BodyTooLargeError(); }
        : async (maxBytes?: number) => {
          if (maxBytes !== undefined && body !== undefined) {
            const encoded = JSON.stringify(body);
            if (encoded !== undefined && Buffer.byteLength(encoded, "utf8") > maxBytes) throw new BodyTooLargeError();
          }
          return body;
        },
    bytes: async () => Buffer.alloc(0),
    stream: async function* () {},
    signal: new AbortController().signal,
  };
}

/** A created lane, checked against its published schema. */
function createdLane(response: JsonResult | undefined): FactoryLane {
  assert.equal(response?.status, 200);
  expectSchema(FactoryLaneResponse, response?.body);
  return (response!.body as FactoryLaneResponse).lane;
}

/** A refused request, checked against the factory's error schema, with its code. */
function refused(response: JsonResult | undefined, status: number, code: string): FactoryError {
  assert.equal(response?.status, status);
  expectSchema(FactoryError, response?.body);
  const body = response!.body as FactoryError;
  assert.equal(body.code, code);
  return body;
}

test("the state snapshot draws lanes as summaries with the decision queue and counts", async () => {
  const { handle, store } = harness();
  const first = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "First lane", prompt: "Do the first thing.", cwd: repo, worktree: false })));
  const second = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Second lane", prompt: "Do the second thing.", cwd: repo, worktree: false, group: "ops" })));
  const low = await store.escalate({ laneId: first.id, reason: "The plan needs a call." });
  const high = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: second.id,
    kind: "question",
    priority: 20,
    impact: { headline: "Which database?", detail: "Both work; the choice is the operator's." },
    options: [{ id: "postgres", label: "Postgres" }, { id: "sqlite", label: "SQLite" }],
  });

  const response = await handle(request("GET", "/__hui/factory/state"));
  assert.equal(response?.status, 200);
  expectSchema(FactoryStateResponse, response?.body);
  const state = response!.body as FactoryStateResponse;
  assert.equal(state.revision, 8, "every committed write bumps the revision: creating, attributing the first brief and recording a leader for each lane, then two cards");
  assert.equal(state.lanes.length, 2);
  const summary = state.lanes.find((lane) => lane.id === first.id)!;
  assert.equal(summary.title, "First lane");
  assert.equal(summary.group, "default");
  assert.equal(summary.repoDir, repo);
  assert.equal(summary.cwd, repo);
  assert.equal(summary.pipelineName, "default-sdlc");
  assert.equal(summary.status, "waiting_decision");
  assert.equal(summary.currentStageId, "plan");
  assert.equal(summary.stageCount, 6);
  assert.equal(summary.loopCount, 0);
  assert.equal(summary.worker, "box");
  assert.equal(summary.workerPool, "default");
  assert.equal(summary.worktree, undefined);
  assert.equal(summary.waitingDecisionId, low.id);
  for (const hidden of ["prompt", "stageRuns", "loopEvents", "pipeline", "artifacts"]) {
    assert.equal(hidden in summary, false, `a summary carries no ${hidden}`);
  }
  assert.equal("artifacts" in state, false, "the state snapshot carries no artifact bodies");
  assert.deepEqual(state.decisions.map((decision) => decision.id), [high.id, low.id], "open cards come highest priority first");
  assert.deepEqual<FactoryCounts>(state.counts, {
    lanes: 2, running: 0, waitingDecision: 2, paused: 0, openDecisions: 2, completed: 0, failed: 0, closed: 0,
  });

  // Settling one card moves it behind the open one and moves its lane back to running.
  const answered = await handle(request("POST", `/__hui/factory/decisions/${high.id}/answer`, { optionId: "postgres" }));
  assert.equal(answered?.status, 200);
  const after = (await handle(request("GET", "/__hui/factory/state"))!)!.body as FactoryStateResponse;
  assert.deepEqual(after.decisions.map((decision) => decision.id), [low.id, high.id]);
  assert.deepEqual(after.counts, {
    lanes: 2, running: 1, waitingDecision: 1, paused: 0, openDecisions: 1, completed: 0, failed: 0, closed: 0,
  });

  assert.equal((await handle(request("POST", "/__hui/factory/state")))?.status, 405);
  assert.equal(await handle(request("GET", "/__hui/something-else")), undefined);
  assert.equal(await handle(request("GET", "/__hui/factory/unknown")), undefined);
});

test("the state snapshot stays bounded however many lanes were closed", async () => {
  const { handle, store } = harness();
  const open = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Still open", prompt: "Keep going.", cwd: repo, worktree: false })));
  for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 5; index += 1) {
    const lane = await store.createLane({ title: `Closed ${index}`, prompt: "Close me.", repoDir: repo, cwd: repo, pipeline: open.pipeline });
    await store.closeLane({ laneId: lane.id });
  }

  const response = await handle(request("GET", "/__hui/factory/state"));
  assert.equal(response?.status, 200);
  expectSchema(FactoryStateResponse, response?.body);
  const state = response!.body as FactoryStateResponse;
  assert.equal(state.lanes.length, FACTORY_TERMINAL_LANE_LIMIT + 1, "only the newest terminal lanes are drawn");
  assert.equal(state.counts.closed, FACTORY_TERMINAL_LANE_LIMIT);
  assert.equal(state.counts.lanes, FACTORY_TERMINAL_LANE_LIMIT + 1);
  assert.ok(state.lanes.some((lane) => lane.id === open.id), "the open lane is still there");
});

test("a lane whose leader is idle and has no active descendant is not working, and its summary carries the same facts", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle, store } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [{
      id: "leader-1",
      cwd: repo,
      status: "idle",
      updatedAt: "2026-03-01T13:00:10.000Z",
    }],
    lastActivityAt: (sessionId) => (sessionId === "leader-1" ? Date.parse("2026-03-01T13:00:20.000Z") : undefined),
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Quiet lane", prompt: "Sit idle.", cwd: repo, worktree: false })));
  assert.equal(lane.leaderSessionId, "leader-1");
  assert.equal(lane.working, false);
  assert.equal(lane.lastActivityAt, "2026-03-01T13:00:20.000Z");

  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  const view = detail!.body as FactoryLaneResponse;
  assert.equal(view.lane.working, false, "an idle leader with no active descendant is not working");
  assert.equal(view.lane.lastActivityAt, "2026-03-01T13:00:20.000Z", "the leader's live activity is the newest stamp");

  const stateResponse = await handle(request("GET", "/__hui/factory/state"));
  assert.equal(stateResponse?.status, 200);
  expectSchema(FactoryStateResponse, stateResponse?.body);
  const state = stateResponse!.body as FactoryStateResponse;
  const summary = state.lanes.find((each) => each.id === lane.id)!;
  assert.equal(summary.working, view.lane.working);
  assert.equal(summary.lastActivityAt, view.lane.lastActivityAt);

  const listResponse = await handle(request("GET", "/__hui/factory/lanes"));
  assert.equal(listResponse?.status, 200);
  expectSchema(FactoryLaneListResponse, listResponse?.body);
  assert.deepEqual((listResponse!.body as FactoryLaneListResponse).lanes, state.lanes,
    "the list carries the same liveness facts as the state snapshot");
  assert.equal((await store.read()).lanes.find((each) => each.id === lane.id)!.leaderSessionId, "leader-1");
});

test("a lane whose leader session is running is working", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [{
      id: "leader-1",
      cwd: repo,
      status: "idle",
      updatedAt: "2026-03-01T13:00:00.000Z",
    }],
    statusOf: (sessionId) => (sessionId === "leader-1" ? "running" : "idle"),
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Working lane", prompt: "Do it now.", cwd: repo, worktree: false })));
  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  const view = detail!.body as FactoryLaneResponse;
  assert.equal(view.lane.working, true, "the live status lookup wins over the record's stale status");
  assert.equal(view.lane.lastActivityAt, "2026-03-01T13:00:00.000Z", "without a live activity lookup the record's updatedAt counts");
});

test("a lane whose leader is idle but a descendant worker is at work is working, and the descendant's latest activity wins", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const statuses = new Map<string, string>([["worker-1", "running"], ["archived-worker", "running"]]);
  const activity = new Map<string, number>([
    ["leader-1", Date.parse("2026-03-01T13:00:05.000Z")],
    ["worker-1", Date.parse("2026-03-01T13:00:30.000Z")],
    ["archived-worker", Date.parse("2026-03-01T13:09:00.000Z")],
  ]);
  const { handle } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [
      { id: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:00.000Z" },
      { id: "worker-1", parentId: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:10.000Z" },
      { id: "nested-1", parentId: "worker-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:20.000Z" },
      { id: "archived-worker", parentId: "leader-1", cwd: repo, status: "running", updatedAt: "2026-03-01T13:08:00.000Z", archived: true },
    ],
    statusOf: (sessionId) => statuses.get(sessionId) ?? "idle",
    lastActivityAt: (sessionId) => activity.get(sessionId),
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Delegating lane", prompt: "Delegate it.", cwd: repo, worktree: false })));
  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  const view = detail!.body as FactoryLaneResponse;
  assert.equal(view.lane.working, true, "a live descendant keeps the lane working while its leader is idle");
  assert.equal(view.lane.lastActivityAt, "2026-03-01T13:00:30.000Z", "the worker's live activity is newest; the archived record stays out");

  const state = ((await handle(request("GET", "/__hui/factory/state")))!.body as FactoryStateResponse);
  const summary = state.lanes.find((each) => each.id === lane.id)!;
  assert.equal(summary.working, true);
  assert.equal(summary.lastActivityAt, view.lane.lastActivityAt);
});

test("a lane with no leader session is not working and dates its last activity from its own ledger", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle, store, dir } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [
      { id: "leader-99", cwd: repo, status: "running", updatedAt: "2026-03-01T13:00:00.000Z" },
      { id: "worker-99", parentId: "leader-99", cwd: repo, status: "running", updatedAt: "2026-03-01T13:00:01.000Z" },
    ],
    statusOf: () => "running",
    lastActivityAt: () => Date.parse("2026-03-01T13:00:02.000Z"),
  });
  const leaderless = await store.createLane({
    title: "Leaderless", prompt: "No leader yet.", group: "default", repoDir: repo, cwd: repo,
    pipeline: await resolvePipeline({ configDir: dir, routeNames: [] }),
  });
  const detail = await handle(request("GET", `/__hui/factory/lanes/${leaderless.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  const view = detail!.body as FactoryLaneResponse;
  assert.equal(view.lane.leaderSessionId, undefined);
  assert.equal(view.lane.working, false, "a lane with no leader session is not working");
  const stored = (await store.read()).lanes.find((each) => each.id === leaderless.id)!;
  assert.equal(view.lane.lastActivityAt, stored.updatedAt, "unrelated live sessions never stamp a leaderless lane");
});

test("a lane with nothing working and a running watcher on its leader waits on that pull request", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [{ id: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:10.000Z" }],
    statusOf: () => "idle",
    lastActivityAt: (sessionId) => (sessionId === "leader-1" ? Date.parse("2026-03-01T13:00:20.000Z") : undefined),
    watchersOf: (sessionId) => (sessionId === "leader-1"
      ? [{ state: "running", target: "https://github.com/acme/repo/pull/12", purpose: "Checks of the pull request" }]
      : []),
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Shepherding lane", prompt: "Wait for the checks.", cwd: repo, worktree: false })));
  assert.equal(lane.leaderSessionId, "leader-1");
  assert.equal(lane.working, false, "the shepherd ended its turn on the watcher: no session is working");
  assert.equal(lane.waitingOn, "pull request #12", "the lane names the pull request its watcher waits on");

  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  const view = detail!.body as FactoryLaneResponse;
  assert.equal(view.lane.working, false);
  assert.equal(view.lane.waitingOn, "pull request #12");

  const stateResponse = await handle(request("GET", "/__hui/factory/state"));
  assert.equal(stateResponse?.status, 200);
  expectSchema(FactoryStateResponse, stateResponse?.body);
  const summary = (stateResponse!.body as FactoryStateResponse).lanes.find((each) => each.id === lane.id)!;
  assert.equal(summary.working, false);
  assert.equal(summary.waitingOn, "pull request #12", "the summary says what the lane waits on too");

  const listResponse = await handle(request("GET", "/__hui/factory/lanes"));
  assert.equal(listResponse?.status, 200);
  expectSchema(FactoryLaneListResponse, listResponse?.body);
  assert.equal((listResponse!.body as FactoryLaneListResponse).lanes.find((each) => each.id === lane.id)?.waitingOn, "pull request #12");
});

test("a running watcher on a descendant worker session holds its lane, and an archived descendant never does", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [
      { id: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:00.000Z" },
      { id: "worker-1", parentId: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:10.000Z" },
      { id: "archived-worker", parentId: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:20.000Z", archived: true },
    ],
    statusOf: () => "idle",
    watchersOf: (sessionId) => {
      if (sessionId === "worker-1") {
        return [{ state: "running", target: "https://github.com/acme/repo/pull/12", purpose: "Checks of the pull request" }];
      }
      if (sessionId === "archived-worker") {
        return [{ state: "running", target: "https://github.com/acme/repo/pull/99", purpose: "An archived worker's watcher" }];
      }
      return [];
    },
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Delegated shepherd", prompt: "Wait on the worker.", cwd: repo, worktree: false })));
  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  const view = detail!.body as FactoryLaneResponse;
  assert.equal(view.lane.working, false, "an idle leader and idle descendant are not working");
  assert.equal(view.lane.waitingOn, "pull request #12", "the descendant's running watcher holds the lane, never the archived one's");

  const stateResponse = await handle(request("GET", "/__hui/factory/state"));
  const summary = (stateResponse!.body as FactoryStateResponse).lanes.find((each) => each.id === lane.id)!;
  assert.equal(summary.working, false);
  assert.equal(summary.waitingOn, "pull request #12");

  // A watcher running on an archived descendant alone holds nothing: the archived session is out of the lane's tree.
  const onlyArchived = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [
      { id: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:00.000Z" },
      { id: "archived-worker", parentId: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:20.000Z", archived: true },
    ],
    statusOf: () => "idle",
    watchersOf: (sessionId) => (sessionId === "archived-worker"
      ? [{ state: "running", target: "https://github.com/acme/repo/pull/99", purpose: "An archived worker's watcher" }]
      : []),
  });
  const archivedLane = createdLane(await onlyArchived.handle(request("POST", "/__hui/factory/lanes", { title: "Archived watcher", prompt: "Nothing waits.", cwd: repo, worktree: false })));
  assert.equal(archivedLane.working, false);
  assert.equal(archivedLane.waitingOn, undefined, "a watcher on an archived descendant waits for nothing");
});

test("a watcher that is done, failed, stopped or dead is not something a lane waits on", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const states = ["done", "failed", "stopped", "dead"] as const;
  const { handle } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => states.map((_state, index) => ({
      id: `leader-${index + 1}`,
      cwd: repo,
      status: "idle",
      updatedAt: "2026-03-01T13:00:00.000Z",
    })),
    statusOf: () => "idle",
    watchersOf: (sessionId) => {
      const index = Number(/^leader-(\d+)$/u.exec(sessionId)?.[1] ?? "0") - 1;
      const state = states[index];
      return state === undefined
        ? []
        : [{ state, target: "https://github.com/acme/repo/pull/12", purpose: "Checks of the pull request" }];
    },
  });
  for (const state of states) {
    const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: `Settled ${state} watcher`, prompt: "Nothing waits.", cwd: repo, worktree: false })));
    assert.equal(lane.working, false, `a lane whose watcher is ${state} is not working`);
    assert.equal(lane.waitingOn, undefined, `a ${state} watcher waits for nothing`);
  }
  const stateResponse = await handle(request("GET", "/__hui/factory/state"));
  const lanes = (stateResponse!.body as FactoryStateResponse).lanes;
  assert.deepEqual(lanes.map((lane) => lane.waitingOn), states.map(() => undefined), "no summary names a settled watcher");
});

test("a watcher without a pull request target is named by its purpose, bounded to one line, and by its target when it has none", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const longPurpose = "Checking the pull request ".repeat(20);
  const watchers = new Map<string, { state: "running"; target: string; purpose: string }>([
    ["leader-1", { state: "running", target: "https://ci.example.test/builds/42", purpose: "Checks of the pull request" }],
    ["leader-2", { state: "running", target: "https://ci.example.test/builds/43", purpose: `  ${longPurpose}\n  second   line ` }],
    ["leader-3", { state: "running", target: "https://ci.example.test/builds/44", purpose: "   " }],
  ]);
  const { handle } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [1, 2, 3].map((index) => ({
      id: `leader-${index}`,
      cwd: repo,
      status: "idle",
      updatedAt: "2026-03-01T13:00:00.000Z",
    })),
    statusOf: () => "idle",
    watchersOf: (sessionId) => {
      const watcher = watchers.get(sessionId);
      return watcher === undefined ? [] : [watcher];
    },
  });
  const byPurpose = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Purpose lane", prompt: "Wait for CI.", cwd: repo, worktree: false })));
  assert.equal(byPurpose.working, false);
  assert.equal(byPurpose.waitingOn, "Checks of the pull request", "a target that is no pull request is named by the watcher's purpose");

  const long = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Long purpose lane", prompt: "Wait for CI.", cwd: repo, worktree: false })));
  assert.equal(long.waitingOn?.length, 120, "a long purpose is cut to one bounded line, ellipsis included");
  assert.match(long.waitingOn ?? "", /…$/u);
  assert.doesNotMatch(long.waitingOn ?? "", /\s{2,}|\n/u, "its whitespace is collapsed to single spaces");

  const byTarget = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Target lane", prompt: "Wait for CI.", cwd: repo, worktree: false })));
  assert.equal(byTarget.waitingOn, "https://ci.example.test/builds/44", "a blank purpose falls back to the watcher's target");
});

test("a lane whose session is working keeps working and names nothing it waits on", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle } = harness({
    now: () => new Date((clock += 1_000)),
    readSessions: async () => [{ id: "leader-1", cwd: repo, status: "idle", updatedAt: "2026-03-01T13:00:00.000Z" }],
    statusOf: (sessionId) => (sessionId === "leader-1" ? "running" : "idle"),
    watchersOf: (sessionId) => (sessionId === "leader-1"
      ? [{ state: "running", target: "https://github.com/acme/repo/pull/12", purpose: "Checks of the pull request" }]
      : []),
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Working lane with a watcher", prompt: "Work while it watches.", cwd: repo, worktree: false })));
  assert.equal(lane.working, true, "a working session decides the lane's liveness, whatever a watcher does");
  assert.equal(lane.waitingOn, undefined, "a lane at work names nothing it waits on");

  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  expectSchema(FactoryLaneResponse, detail?.body);
  assert.equal((detail!.body as FactoryLaneResponse).lane.waitingOn, undefined);
  const summary = ((await handle(request("GET", "/__hui/factory/state")))!.body as FactoryStateResponse).lanes.find((each) => each.id === lane.id)!;
  assert.equal(summary.working, true);
  assert.equal(summary.waitingOn, undefined);
});

test("a lane in full carries its prompt, stage runs, decisions and newest artifacts first", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Read it all", prompt: "The whole brief.", cwd: repo, worktree: false })));
  const decision = await store.escalate({ laneId: lane.id, reason: "Waiting on the operator." });
  const older = await store.recordArtifact({ laneId: lane.id, kind: "plan", label: "Plan", content: "# Plan" });
  const newer = await store.recordArtifact({ laneId: lane.id, kind: "note", label: "Note", content: "Done" });

  const response = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(response?.status, 200);
  expectSchema(FactoryLaneResponse, response?.body);
  const view = response!.body as FactoryLaneResponse;
  assert.equal(view.lane.id, lane.id);
  assert.equal(view.lane.prompt, "The whole brief.");
  assert.equal(view.lane.pipeline.name, "default-sdlc");
  assert.equal(view.lane.stageRuns.length, 1);
  assert.equal(view.lane.stageRuns[0]!.stageId, "plan");
  assert.deepEqual(view.lane.stageRuns[0]!.status, "waiting_decision");
  assert.deepEqual(view.decisions.map((each) => each.id), [decision.id]);
  assert.deepEqual(view.artifacts.map((each) => each.id), [newer.id, older.id], "artifacts come newest first");
  assert.equal(view.artifacts[0]!.content, "Done");

  refused(await handle(request("GET", "/__hui/factory/lanes/missing")), 404, "not-found");
  assert.equal((await handle(request("POST", `/__hui/factory/lanes/${lane.id}`)))?.status, 405);
});

test("creating a lane resolves its pipeline, picks a worker and checks out a factory worktree", async () => {
  const { handle, worktrees, prompts } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Fix the login form",
    prompt: "Fix the form and open a pull request.",
    cwd: repo,
    group: "ui",
  })));
  assert.equal(lane.group, "ui");
  assert.equal(lane.worker, "box", "least-loaded prefers the box's lower CPU when both hold no lanes");
  assert.equal(lane.workerPool, "default");
  assert.equal(lane.pipeline.name, "default-sdlc");
  assert.equal(lane.pipeline.stages.length, 6);
  assert.equal(lane.repoDir, repo);
  assert.ok(lane.worktree, "the default pipeline checks out a worktree");
  assert.ok(lane.worktree!.path.startsWith(worktrees), "the checkout lives under the root the route was given");
  assert.equal(lane.worktree!.repository, repo);
  assert.equal(lane.cwd, lane.worktree!.path);
  assert.match(lane.worktree!.branch, /^factory\/fix-the-login-form/u);
  assert.equal(await exists(lane.worktree!.path), true);
  assert.equal(await exists(join(lane.worktree!.path, "README.md")), true, "the checkout carries the repository's files");
  assert.equal((await runGit(repo, ["branch", "--list", lane.worktree!.branch])).stdout.includes(lane.worktree!.branch), true, "the lane's branch exists");
  assert.deepEqual(prompts, [], "the deterministic least-loaded strategy never calls the model");

  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  assert.equal((detail!.body as FactoryLaneResponse).lane.prompt, "Fix the form and open a pull request.");
  assert.equal((detail!.body as FactoryLaneResponse).lane.worktree?.branch, lane.worktree!.branch);
  assert.deepEqual((detail!.body as FactoryLaneResponse).decisions, []);
  assert.deepEqual((detail!.body as FactoryLaneResponse).artifacts, []);

  // A named branch and a named worker: the worker is checked, not selected, and the branch is the one asked for.
  const pinned = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Second checkout",
    prompt: "Another lane.",
    cwd: repo,
    worker: "local",
    branchName: "lane-two",
  })));
  assert.equal(pinned.worker, "local");
  assert.equal(pinned.worktree?.branch, "factory/lane-two");
  assert.equal(await exists(pinned.worktree!.path), true);
});

test("a lane with no baseRef is cut from origin/main, and a local request baseRef behind its upstream follows the fetched upstream", async () => {
  const { handle } = harness();
  const { repository, localMain, originMain } = await staleMainRepository();

  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Cut from the remote default",
    prompt: "Do the work on the published base.",
    cwd: repository,
  })));
  assert.ok(lane.worktree, "the default pipeline checks out a worktree");
  const head = (await runGit(lane.worktree!.path, ["rev-parse", "HEAD"])).stdout.trim();
  assert.equal(head, originMain, "a lane the request gave no base ref starts at origin/main");
  assert.notEqual(head, localMain, "and not at the stale local main");

  // A request baseRef naming a local branch that tracks origin/main and is behind cuts from the fetched upstream,
  // leaving the local branch itself untouched.
  const pinned = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Pinned to the local branch",
    prompt: "Cut this one from the local main.",
    cwd: repository,
    baseRef: "main",
  })));
  assert.equal(
    (await runGit(pinned.worktree!.path, ["rev-parse", "HEAD"])).stdout.trim(),
    originMain,
    "the request's own tracked local baseRef cuts from the fetched upstream",
  );
  assert.equal(
    (await runGit(repository, ["rev-parse", "refs/heads/main"])).stdout.trim(),
    localMain,
    "the local branch is never moved",
  );
});

test("a lane started from a prompt alone derives its title from the prompt's first line", async () => {
  const { handle, store } = harness();

  const plain = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    prompt: "Fix the flaky test",
    cwd: repo,
    worktree: false,
  })));
  assert.equal(plain.title, "Fix the flaky test", "a prompt alone names the lane");
  assert.equal(plain.prompt, "Fix the flaky test");

  const multiline = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    prompt: "\n  \n\t  Fix \t the   flaky  test  \nAnd then the rest of the brief.",
    cwd: repo,
    worktree: false,
  })));
  assert.equal(multiline.title, "Fix the flaky test", "the first line with content, its whitespace collapsed");
  assert.equal(multiline.prompt, "Fix \t the   flaky  test  \nAnd then the rest of the brief.", "the prompt itself is kept verbatim, trimmed of its edges");

  // A blank title states none at all: the prompt decides, as it does when the field is absent.
  const blank = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "   ",
    prompt: "Derive this one.",
    cwd: repo,
    worktree: false,
  })));
  assert.equal(blank.title, "Derive this one.");

  // An explicit title still wins over the prompt's first line.
  const named = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "The operator's title",
    prompt: "Something else entirely.",
    cwd: repo,
    worktree: false,
  })));
  assert.equal(named.title, "The operator's title");
  assert.equal(named.prompt, "Something else entirely.");
  assert.equal((await store.read()).lanes.length, 4);

  // A draft's own title wins over the one the prompt would give.
  const draft = await store.createDraft({ title: "Draft title", spec: "Draft spec.", group: "default", pipeline: "default-sdlc", pool: "default" });
  const fromDraft = createdLane(await handle(request("POST", "/__hui/factory/lanes", { draftId: draft.id, cwd: repo, worktree: false })));
  assert.equal(fromDraft.title, "Draft title", "a draft's title outranks the prompt's first line");
});

test("a derived title is clipped to the gateway's title bound with no trailing space", async () => {
  const { handle } = harness();
  const long = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    prompt: "p".repeat(FACTORY_TITLE_LIMIT + 50),
    cwd: repo,
    worktree: false,
  })));
  assert.equal(long.title.length, FACTORY_TITLE_LIMIT);

  const clipped = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    prompt: `${"q".repeat(FACTORY_TITLE_LIMIT - 1)} tail`,
    cwd: repo,
    worktree: false,
  })));
  assert.equal(clipped.title, "q".repeat(FACTORY_TITLE_LIMIT - 1), "the clip leaves no trailing space on the title");
});

test("a lane named from a long prompt starts a leader the session registry accepts", async () => {
  const { handle, leaderTitles } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    prompt: "p".repeat(FACTORY_TITLE_LIMIT + 50),
    cwd: repo,
    worktree: false,
  })));
  assert.equal(lane.status, "running", "the lane starts rather than waiting on a card");
  assert.ok(lane.leaderSessionId, "the lane has its leader conversation");
  assert.equal(lane.title.length, FACTORY_TITLE_LIMIT);
  const leaderTitle = leaderTitles.at(-1)!;
  assert.ok(leaderTitle.length <= SESSION_TITLE_MAX, `${leaderTitle.length} characters exceeds the session bound`);
  assert.ok(leaderTitle.startsWith("Factory lane: "), leaderTitle);
});

test("a lane request with no prompt is refused at the prompt, not at the title it would have derived", async () => {
  const { handle, store } = harness();
  const noTitle = refused(await handle(request("POST", "/__hui/factory/lanes", { cwd: repo, worktree: false })), 400, "invalid-request");
  assert.match(noTitle.error, /A lane needs a prompt\./u);
  const blankPrompt = refused(await handle(request("POST", "/__hui/factory/lanes", { prompt: "   ", cwd: repo, worktree: false })), 400, "invalid-request");
  assert.match(blankPrompt.error, /A lane needs a prompt\./u);
  assert.deepEqual((await store.read()).lanes, [], "no refused request created a lane");
});

test("a lane title derived from a prompt reads its first line with content, collapsed and clipped", () => {
  assert.equal(laneTitleFromPrompt("Fix the login form"), "Fix the login form");
  assert.equal(laneTitleFromPrompt("  Fix   the\tlogin\t\tform  "), "Fix the login form");
  assert.equal(laneTitleFromPrompt("\n\n   \n  First with content\nsecond line"), "First with content");
  assert.equal(laneTitleFromPrompt("\r\n  ship  it \r\nmore"), "ship it");
  assert.equal(laneTitleFromPrompt(""), "");
  assert.equal(laneTitleFromPrompt("   \n\t \n"), "", "a prompt with no line of content names no title");
  assert.equal(laneTitleFromPrompt("r".repeat(500)).length, FACTORY_TITLE_LIMIT);
  assert.equal(laneTitleFromPrompt(`${"s".repeat(FACTORY_TITLE_LIMIT - 1)} and more`), "s".repeat(FACTORY_TITLE_LIMIT - 1),
    "clipping drops the space the cut left at the end");
});

test("a lane's pipeline comes from its request, its group's binding or the built-in", async () => {
  const { handle, store, dir } = harness();
  await mkdir(join(dir, "pipelines"), { recursive: true });
  await writeFile(join(dir, "pipelines", "quick-fix.yaml"), [
    "name: quick-fix",
    "worktree: false",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "",
  ].join("\n"), "utf8");
  await store.setGroupBinding("ops", { pipeline: "quick-fix" });

  const bound = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Bound", prompt: "Bound to the group's pipeline.", cwd: repo, group: "ops" })));
  assert.equal(bound.pipeline.name, "quick-fix");
  assert.equal(bound.worktree, undefined, "the bound pipeline says no worktree");
  assert.equal(bound.cwd, repo);
  assert.equal(bound.workerPool, "default");

  const explicit = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Explicit",
    prompt: "The request names its own pipeline.",
    cwd: repo,
    group: "ops",
    pipeline: "default-sdlc",
    worktree: false,
  })));
  assert.equal(explicit.pipeline.name, "default-sdlc", "the lane's own choice outranks the group's binding");
  assert.equal(explicit.worktree, undefined, "worktree: false skips the checkout the pipeline would make");

  const plain = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Plain", prompt: "No worktree at all.", cwd: repo, worktree: false })));
  assert.equal(plain.pipeline.name, "default-sdlc");
  assert.equal(plain.cwd, repo);
});

test("a lane whose pipeline names a missing node skill is refused 400 pipeline-invalid before a lane exists", async () => {
  const { handle, store } = harness();
  const dir = await mkdtemp(join(root, "factory-missing-skill-"));
  const file = join(dir, ".hui", "factory.yaml");
  await mkdir(join(dir, ".hui"), { recursive: true });
  await writeFile(file, [
    "name: default-sdlc",
    "worktree: false",
    "stages:",
    "  - id: a",
    "    skill: factory-typo",
    "",
  ].join("\n"), "utf8");
  try {
    const refusedLaunch = refused(
      await handle(request("POST", "/__hui/factory/lanes", { title: "Missing skill", prompt: "Do the work.", cwd: dir, worktree: false })),
      400,
      "pipeline-invalid",
    );
    assert.ok(refusedLaunch.error.includes(file), `the refusal names the pipeline file: ${refusedLaunch.error}`);
    assert.match(refusedLaunch.error, /stages\[0\]\.skill/u);
    assert.match(refusedLaunch.error, /factory-typo/u);
    assert.match(refusedLaunch.error, /stage "a"/u);
    assert.deepEqual((await store.read()).lanes, [], "no lane was created");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a lane request the factory refuses is a 400 naming the reason", async () => {
  const { handle, store, dir } = harness();
  const plainDirectory = join(root, "plain");
  await mkdir(plainDirectory, { recursive: true });
  await mkdir(join(dir, "pipelines"), { recursive: true });

  const base = { title: "A lane", prompt: "Do it.", cwd: repo };
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, title: "t".repeat(201) })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, prompt: "" })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, prompt: "p".repeat(16001) })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, cwd: "" })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, cwd: 7 })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, prompt: 7 })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, draftId: "d".repeat(201) })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, suggestion: "a card" })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, suggestion: { sessionId: "session-1" } })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, suggestion: { sessionId: "", id: "suggestion-1" } })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, suggestion: { sessionId: "s".repeat(201), id: "suggestion-1" } })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, worktree: "yes" })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", ["not", "an", "object"])), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/lanes", undefined, { unreadable: true })), 400, "invalid-request");
  const unknown = refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, pipeline: "ghost", worktree: false })), 400, "pipeline-invalid");
  assert.match(unknown.error, /Unknown pipeline: ghost/u);

  // A directory that is not a Git repository cannot hold a worktree, and the refusal creates no lane.
  const notGit = refused(await handle(request("POST", "/__hui/factory/lanes", { ...base, cwd: plainDirectory })), 400, "worktree-invalid");
  assert.match(notGit.error, /Git repository/u);
  // A broken pipeline file names the file it came from.
  await writeFile(join(dir, "pipelines", "broken.yaml"), "name: broken\nstages: []\n", "utf8");
  const broken = refused(await handle(request("GET", "/__hui/factory/pipelines", undefined, { query: { cwd: repo } })), 400, "pipeline-invalid");
  assert.match(broken.error, /broken\.yaml/u);
  assert.deepEqual((await store.read()).lanes, [], "nothing was created by any refused request");
});

test("a lane with no cwd takes the group's factory.cwd, then the group's cwd, and refuses GROUP_PROJECT_MISSING when the group has none", async () => {
  const plainDirectory = join(root, "plain-group");
  await mkdir(plainDirectory, { recursive: true });
  const { handle, store } = harness({
    groups: [
      { label: "project", cwd: repo },
      { label: "factory-typed", cwd: plainDirectory, factory: { cwd: repo } },
      { label: "nowhere" },
    ],
  });

  const fromGroup = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "From the group", prompt: "Do it.", group: "project", worktree: false })));
  assert.equal(fromGroup.cwd, repo, "the group's own cwd is the lane's project when the request names none");

  const fromFactory = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "From factory.cwd", prompt: "Do it.", group: "factory-typed", worktree: false })));
  assert.equal(fromFactory.cwd, repo, "the group's factory.cwd beats the group's cwd");

  const own = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Own project", prompt: "Do it.", group: "factory-typed", cwd: repo, worktree: false })));
  assert.equal(own.cwd, repo, "a request that names its own repository wins over the group");

  const before = (await store.read()).lanes.length;
  const missing = refused(await handle(request("POST", "/__hui/factory/lanes", { title: "Nowhere", prompt: "Do it.", group: "nowhere", worktree: false })), 400, "invalid-request");
  assert.equal(missing.error, GROUP_PROJECT_MISSING, "a group with no project directory refuses the same sentence the session routes answer");
  assert.equal((await store.read()).lanes.length, before, "the refusal creates no lane");
  // A request that names its own directory needs no group project.
  const ungrouped = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Ungrouped", prompt: "Do it.", group: "nowhere", cwd: repo, worktree: false })));
  assert.equal(ungrouped.cwd, repo);
});

test("a lane launched from a pending draft is filled from it and claims it", async () => {
  const { handle, store } = harness();
  const draft = await store.createDraft({
    title: "Drafted by a session",
    spec: "# Drafted\n\nMake the change.",
    group: "default",
    pipeline: "default-sdlc",
    pool: "default",
  });

  const response = await handle(request("POST", "/__hui/factory/lanes", { draftId: draft.id, cwd: repo, worktree: false }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryLaneCreateResponse, response?.body);
  const body = response!.body as FactoryLaneCreateResponse;
  assert.equal(body.lane.title, "Drafted by a session");
  assert.equal(body.lane.prompt, "# Drafted\n\nMake the change.");
  assert.equal(body.lane.group, "default");
  assert.equal(body.lane.pipeline.name, "default-sdlc");
  assert.equal(body.lane.workerPool, "default");
  assert.equal(body.draft?.id, draft.id);
  assert.equal(body.draft?.status, "claimed", "the launch claimed the draft it was launched from");
  const claimed = (await store.read()).drafts.find((each) => each.id === draft.id)!;
  assert.equal(claimed.status, "claimed");
  assert.ok(claimed.claimedAt);
  assert.equal((await store.read()).lanes.filter((each) => each.title === "Drafted by a session").length, 1);
});

test("a lane started from a pending suggestion resolves that card once the lane runs", async () => {
  const resolved: { sessionId: string; suggestionId: string }[] = [];
  const { handle, store } = harness({
    removeSuggestion: (sessionId, suggestionId) => { resolved.push({ sessionId, suggestionId }); },
  });

  const response = await handle(request("POST", "/__hui/factory/lanes", {
    title: "From a suggestion",
    prompt: "# From a suggestion\n\n## Problem\n\nThe card stays.",
    cwd: repo,
    worktree: false,
    suggestion: { sessionId: "session-1", id: "suggestion-1" },
  }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryLaneCreateResponse, response?.body);
  assert.deepEqual(resolved, [{ sessionId: "session-1", suggestionId: "suggestion-1" }], "the card is resolved once, for the conversation that raised it");
  assert.equal((await store.read()).lanes.length, 1, "the lane the request started is in the ledger");
});

test("a lane request the gateway refuses, and a card that is already gone, leave the suggestion rules alone", async () => {
  const resolved: { sessionId: string; suggestionId: string }[] = [];
  const { handle, store } = harness({
    removeSuggestion: (sessionId, suggestionId) => {
      resolved.push({ sessionId, suggestionId });
      // The card a concurrent dismissal or start already removed: the store refuses, the lane still runs.
      throw new Error(`No pending suggestion ${suggestionId}`);
    },
  });

  // A refused launch removes nothing: the card stays for the operator to retry with.
  refused(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Refused",
    prompt: "Do it.",
    cwd: repo,
    worktree: false,
    pipeline: "ghost",
    suggestion: { sessionId: "session-1", id: "suggestion-1" },
  })), 400, "pipeline-invalid");
  assert.deepEqual(resolved, [], "a refused launch resolves no suggestion");
  assert.deepEqual((await store.read()).lanes, []);

  // The lane is running when the removal runs: a gone card is never the request's failure.
  const started = await handle(request("POST", "/__hui/factory/lanes", {
    title: "Already resolved",
    prompt: "Do it.",
    cwd: repo,
    worktree: false,
    suggestion: { sessionId: "session-1", id: "suggestion-1" },
  }));
  assert.equal(started?.status, 200);
  expectSchema(FactoryLaneCreateResponse, started?.body);
  assert.equal((started!.body as FactoryLaneCreateResponse).lane.title, "Already resolved");
  assert.equal((await store.read()).lanes.length, 1);
});

test("a lane request's own title and prompt win over the draft it claims", async () => {
  const { handle, store } = harness();
  const draft = await store.createDraft({ title: "Draft title", spec: "Draft spec.", group: "ops", pipeline: "default-sdlc", pool: "default" });
  const response = await handle(request("POST", "/__hui/factory/lanes", {
    draftId: draft.id,
    title: "The operator's title",
    prompt: "The operator's prompt.",
    cwd: repo,
    worktree: false,
  }));
  assert.equal(response?.status, 200);
  const body = response!.body as FactoryLaneCreateResponse;
  assert.equal(body.lane.title, "The operator's title");
  assert.equal(body.lane.prompt, "The operator's prompt.");
  assert.equal(body.lane.group, "ops", "the draft's group fills what the request left out");
  assert.equal(body.draft?.status, "claimed");
});

test("a draft that is unknown, claimed or dismissed refuses the launch before a lane exists", async () => {
  const { handle, store } = harness();
  refused(await handle(request("POST", "/__hui/factory/lanes", { draftId: "missing", cwd: repo, worktree: false })), 404, "not-found");

  const launched = await store.createDraft({ title: "Already launched", spec: "# Once", group: "default" });
  const first = await handle(request("POST", "/__hui/factory/lanes", { draftId: launched.id, cwd: repo, worktree: false }));
  assert.equal(first?.status, 200);
  const before = (await store.read()).lanes.length;
  const again = refused(await handle(request("POST", "/__hui/factory/lanes", { draftId: launched.id, cwd: repo, worktree: false })), 409, "conflict");
  assert.match(again.error, /already claimed/u);

  const dropped = await store.createDraft({ title: "Dropped", spec: "# Dropped", group: "default" });
  await store.dismissDraft({ draftId: dropped.id });
  const dismissed = refused(await handle(request("POST", "/__hui/factory/lanes", { draftId: dropped.id, cwd: repo, worktree: false })), 409, "conflict");
  assert.match(dismissed.error, /was dismissed/u);
  assert.equal((await store.read()).lanes.length, before, "no refused launch created a lane");
});

test("a claim that fails after the lane started still answers the lane with the draft it left unclaimed", async () => {
  const { handle, store } = harness();
  const draft = await store.createDraft({ title: "Claim fails", spec: "# Claim fails", group: "default" });
  // The lane is already committed and running when the claim runs: the store refusing it must not fail the answer.
  store.claimDraft = async () => { throw new Error("the ledger refused the claim"); };

  const response = await handle(request("POST", "/__hui/factory/lanes", { draftId: draft.id, cwd: repo, worktree: false }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryLaneCreateResponse, response?.body);
  const body = response!.body as FactoryLaneCreateResponse;
  assert.equal(body.lane.title, "Claim fails");
  assert.equal(body.draft?.id, draft.id);
  assert.equal(body.draft?.status, "pending", "the answer reports the draft the ledger still holds, unclaimed");
  assert.equal((await store.read()).drafts.find((each) => each.id === draft.id)?.status, "pending");
  assert.equal((await store.read()).lanes.length, 1, "the lane the launch started is in the ledger");
});

test("closing a lane with a dirty or unpushed worktree refuses until forced, then removes the checkout and branch", async () => {
  const { handle } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Fix the login form", prompt: "Fix the form.", cwd: repo })));
  const worktree = lane.worktree!;

  await writeFile(join(worktree.path, "login.txt"), "a change\n", "utf8");
  const dirty = refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {})), 409, "worktree-risk");
  assert.match(dirty.error, /uncommitted or unpushed/u);
  assert.deepEqual(dirty.risks, ["dirty"]);
  assert.equal(dirty.worktree?.dirty, true);
  assert.ok(dirty.worktree?.changedFiles.some((file) => file.endsWith("login.txt")));
  assert.equal(await exists(worktree.path), true, "nothing is removed while the lane stays open");
  const stillOpen = (await handle(request("GET", `/__hui/factory/lanes/${lane.id}`)))!.body as FactoryLaneResponse;
  // The guard refusal raises a tier-3 card, so the lane waits on the operator instead of being nudged by the engine.
  assert.equal(stillOpen.lane.status, "waiting_decision");
  assert.equal(stillOpen.lane.closedAt, undefined);

  // A commit no remote has is the second risk, even with a clean checkout.
  for (const args of [["add", "."], ["commit", "-q", "-m", "lane work"]]) {
    assert.equal((await runGit(worktree.path, args)).code, 0, args.join(" "));
  }
  const unpushed = refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {})), 409, "worktree-risk");
  assert.deepEqual(unpushed.risks, ["unpushed"]);
  assert.equal(unpushed.worktree?.unpushedCommits, 1);
  assert.equal(unpushed.worktree?.dirty, false);

  const closed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, { force: true }));
  assert.equal(closed?.status, 200);
  expectSchema(FactoryCloseLaneResponse, closed?.body);
  const result = closed!.body as FactoryCloseLaneResponse;
  assert.equal(result.lane.status, "closed");
  assert.ok(result.lane.closedAt);
  assert.equal(result.cleanup?.removed, true);
  assert.deepEqual(result.cleanup?.risks, ["unpushed"]);
  assert.equal(await exists(worktree.path), false, "the checkout is gone");
  assert.equal((await runGit(repo, ["branch", "--list", worktree.branch])).stdout.includes(worktree.branch), true, "a lane that opened no pull request keeps its local branch");

  const again = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {}));
  assert.equal(again?.status, 200);
  assert.equal((again!.body as FactoryCloseLaneResponse).lane.status, "closed", "closing a closed lane changes nothing");
  refused(await handle(request("POST", "/__hui/factory/lanes/missing/close")), 404, "not-found");
  assert.equal((await handle(request("GET", `/__hui/factory/lanes/${lane.id}/close`)))?.status, 405);
});

test("a lane whose worktree directory is already gone still closes and keeps its unpull-requested branch", async () => {
  const { handle } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Gone checkout", prompt: "The checkout was deleted.", cwd: repo })));
  const worktree = lane.worktree!;
  await rm(worktree.path, { recursive: true, force: true });

  const closed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {}));
  assert.equal(closed?.status, 200);
  expectSchema(FactoryCloseLaneResponse, closed?.body);
  const result = closed!.body as FactoryCloseLaneResponse;
  assert.equal(result.lane.status, "closed");
  assert.equal(result.cleanup?.removed, true, "a missing checkout with nothing to lose cleans up its stale metadata");
  assert.deepEqual(result.cleanup?.risks, []);
  assert.equal(result.cleanup?.inspection.missing, true);
  assert.equal(result.cleanup?.error, undefined);
  assert.equal((await runGit(repo, ["branch", "--list", worktree.branch])).stdout.includes(worktree.branch), true, "the branch is kept because the lane opened no pull request");
  assert.equal((await runGit(repo, ["worktree", "list", "--porcelain"])).stdout.includes(worktree.path), false);

  // A branch that outlived its checkout still guards its unpushed commit: the close is refused until forced.
  const second = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Work left behind", prompt: "A commit nobody pushed.", cwd: repo })));
  const behind = second.worktree!;
  await writeFile(join(behind.path, "notes.txt"), "committed in the lane\n", "utf8");
  for (const args of [["add", "."], ["commit", "-q", "-m", "lane work"]]) {
    assert.equal((await runGit(behind.path, args)).code, 0, args.join(" "));
  }
  await rm(behind.path, { recursive: true, force: true });

  const risky = refused(await handle(request("POST", `/__hui/factory/lanes/${second.id}/close`, {})), 409, "worktree-risk");
  assert.deepEqual(risky.risks, ["unpushed"]);
  assert.equal(risky.worktree?.missing, true);
  assert.equal(risky.worktree?.unpushedCommits, 1);
  const stillOpen = (await handle(request("GET", `/__hui/factory/lanes/${second.id}`)))!.body as FactoryLaneResponse;
  assert.equal(stillOpen.lane.status, "waiting_decision", "the lane stays open while its branch holds the work, waiting on the guard card");

  const forced = await handle(request("POST", `/__hui/factory/lanes/${second.id}/close`, { force: true }));
  assert.equal(forced?.status, 200);
  const forcedResult = forced!.body as FactoryCloseLaneResponse;
  assert.equal(forcedResult.lane.status, "closed");
  assert.equal(forcedResult.cleanup?.removed, true);
  assert.deepEqual(forcedResult.cleanup?.risks, ["unpushed"]);
  assert.equal((await runGit(repo, ["branch", "--list", behind.branch])).stdout.includes(behind.branch), true, "the branch is kept because the lane opened no pull request");
});

test("a finished lane's dirty checkout refuses the close without a tier-3 card, and the forced close removes it", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Close a finished lane", prompt: "Finish, then close.", cwd: repo })));
  const worktree = lane.worktree!;
  // Drive the lane through its pipeline: the last stage passing completes it, the status the Finished list offers.
  let finished = lane;
  for (let stage = 0; stage < lane.pipeline.stages.length && finished.status !== "completed"; stage += 1) {
    finished = await store.completeStage({ laneId: lane.id, outcome: "passed" });
  }
  assert.equal(finished.status, "completed", "the lane finished its pipeline and awaits a close");
  assert.equal(finished.closedAt, undefined);

  await writeFile(join(worktree.path, "login.txt"), "a change\n", "utf8");
  const refusedClose = refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {})), 409, "worktree-risk");
  assert.match(refusedClose.error, /uncommitted or unpushed/u);
  assert.deepEqual(refusedClose.risks, ["dirty"]);
  assert.equal(refusedClose.worktree?.path, worktree.path);
  assert.equal(refusedClose.worktree?.branch, worktree.branch);
  assert.equal(refusedClose.worktree?.dirty, true);
  assert.ok(refusedClose.worktree?.changedFiles.some((file) => file.endsWith("login.txt")));
  const stillFinished = (await handle(request("GET", `/__hui/factory/lanes/${lane.id}`)))!.body as FactoryLaneResponse;
  assert.equal(stillFinished.lane.status, "completed", "the refusal leaves the lane in the status it finished in");
  assert.equal(stillFinished.lane.closedAt, undefined);
  assert.equal(await exists(worktree.path), true, "nothing is removed while the lane stays open");
  const state = (await handle(request("GET", "/__hui/factory/state")))!.body as FactoryStateResponse;
  assert.equal(
    state.decisions.some((decision) => decision.laneId === lane.id && decision.impact.headline === "Lane worktree has work to lose"),
    false,
    "a finished lane's refusal raises no card: it is the 409 the Close lane dialog holds",
  );

  const closed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, { force: true }));
  assert.equal(closed?.status, 200);
  expectSchema(FactoryCloseLaneResponse, closed?.body);
  const result = closed!.body as FactoryCloseLaneResponse;
  assert.equal(result.lane.status, "closed");
  assert.ok(result.lane.closedAt);
  assert.equal(result.cleanup?.removed, true);
  assert.deepEqual(result.cleanup?.risks, ["dirty"]);
  assert.equal(await exists(worktree.path), false, "the checkout is gone");
});

test("a cleanup that fails after the close committed answers the closed lane with the cleanup, and a forced retry finishes it", async () => {
  // The precheck sees a clean checkout and the removal that follows is refused anyway (a file changed in between, or
  // git itself refused): the lane is closed by then, so the answer carries the closed lane and the failed cleanup
  // instead of a 409 for work the caller can no longer keep.
  const removals: { force?: boolean }[] = [];
  const inspection = (options: Parameters<typeof inspectLaneWorktree>[0], over: { dirty: boolean; risks: FactoryWorktreeRisk[] }) => ({
    path: options.path,
    branch: options.branch,
    repository: options.repository,
    dirty: over.dirty,
    changedFiles: over.dirty ? ["src/views/login.ts"] : [],
    unpushedCommits: 0,
    risks: over.risks,
  });
  let inspects = 0;
  const inspectWorktree = (async (options: Parameters<typeof inspectLaneWorktree>[0]) => {
    inspects += 1;
    return inspection(options, { dirty: false, risks: [] });
  }) as typeof inspectLaneWorktree;
  const removeWorktree = (async (options: Parameters<typeof removeLaneWorktree>[0]) => {
    removals.push({ force: options.force });
    if (options.force !== true) {
      return {
        removed: false,
        risks: ["dirty"],
        inspection: inspection(options, { dirty: true, risks: ["dirty"] }),
        error: "Could not remove the worktree: it changed while it was inspected",
      };
    }
    return { removed: true, risks: ["dirty"], inspection: inspection(options, { dirty: true, risks: ["dirty"] }) };
  }) as typeof removeLaneWorktree;
  const { handle, store } = harness({ inspectWorktree, removeWorktree });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Changed mid-close", prompt: "Fix it.", cwd: repo })));

  const first = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {}));
  assert.equal(first?.status, 200, "a cleanup that failed after the commit is not a 409: the close is already on disk");
  expectSchema(FactoryCloseLaneResponse, first?.body);
  const result = first!.body as FactoryCloseLaneResponse;
  assert.equal(result.lane.status, "closed");
  assert.ok(result.lane.closedAt);
  assert.equal(result.cleanup?.removed, false);
  assert.deepEqual(result.cleanup?.risks, ["dirty"]);
  assert.equal(result.cleanup?.inspection.dirty, true);
  assert.match(result.cleanup?.error ?? "", /changed while it was inspected/u);
  assert.equal(inspects, 1, "the precheck ran before the close committed");
  assert.equal((await store.read()).lanes[0]!.status, "closed", "the lane is closed and says its cleanup is unfinished");
  const closedRevision = (await store.read()).revision;

  // Closing again is the retry: the store's own close is idempotent, and `force` finishes the cleanup.
  const retried = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, { force: true }));
  assert.equal(retried?.status, 200);
  expectSchema(FactoryCloseLaneResponse, retried?.body);
  const retriedResult = retried!.body as FactoryCloseLaneResponse;
  assert.equal(retriedResult.lane.status, "closed");
  assert.equal(retriedResult.cleanup?.removed, true, "a forced retry finishes the cleanup");
  assert.deepEqual(removals, [{ force: false }, { force: true }]);
  assert.equal((await store.read()).revision, closedRevision, "the retry closed nothing twice");
});

test("a cleanup that throws after the close committed answers the closed lane with the error, and a forced retry finishes it", async () => {
  // `removeSessionWorktree` throws rather than returning, for instance when git refuses to delete a branch someone
  // already deleted by hand. The lane is closed by then, so a thrown cleanup answers the closed lane with `cleanup`
  // instead of escaping to a 500 the caller cannot act on.
  const removals: { force?: boolean }[] = [];
  const removeWorktree = (async (options: Parameters<typeof removeLaneWorktree>[0]) => {
    removals.push({ force: options.force });
    if (options.force !== true) throw new Error("Could not delete the branch 'factory/threw': branch not found");
    return await removeLaneWorktree(options);
  }) as typeof removeLaneWorktree;
  const { handle, store } = harness({ removeWorktree });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Threw on close", prompt: "Fix it.", cwd: repo })));
  const worktree = lane.worktree!;

  const first = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {}));
  assert.equal(first?.status, 200, "a cleanup that threw after the commit is not a 500: the close is already on disk");
  expectSchema(FactoryCloseLaneResponse, first?.body);
  const result = first!.body as FactoryCloseLaneResponse;
  assert.equal(result.lane.status, "closed");
  assert.ok(result.lane.closedAt);
  assert.equal(result.cleanup?.removed, false);
  assert.equal(result.cleanup?.error, "Could not delete the branch 'factory/threw': branch not found");
  assert.deepEqual(result.cleanup?.risks, [], "the precheck's risks are kept");
  assert.equal(result.cleanup?.inspection.path, worktree.path, "the precheck's inspection is kept");
  assert.equal(result.cleanup?.inspection.dirty, false);
  assert.equal((await store.read()).lanes[0]!.status, "closed", "the lane is closed and says its cleanup is unfinished");
  assert.equal(await exists(worktree.path), true, "the checkout survives the cleanup that threw");
  const closedRevision = (await store.read()).revision;

  // Closing again with `force` is the retry that finishes the removal.
  const retried = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, { force: true }));
  assert.equal(retried?.status, 200);
  expectSchema(FactoryCloseLaneResponse, retried?.body);
  const retriedResult = retried!.body as FactoryCloseLaneResponse;
  assert.equal(retriedResult.lane.status, "closed");
  assert.equal(retriedResult.cleanup?.removed, true, "a forced retry finishes the cleanup");
  assert.deepEqual(removals, [{ force: false }, { force: true }]);
  assert.equal(await exists(worktree.path), false, "the checkout is gone once the retry finished");
  assert.equal((await runGit(repo, ["branch", "--list", worktree.branch])).stdout.includes(worktree.branch), true, "the branch is kept because the lane opened no pull request");
  assert.equal((await store.read()).revision, closedRevision, "the retry closed nothing twice");
});

test("a store that refuses the close leaves the worktree and branch untouched and removes nothing", async () => {
  let removals = 0;
  const removeWorktree = ((options: Parameters<typeof removeLaneWorktree>[0]) => {
    removals += 1;
    return removeLaneWorktree(options);
  }) as typeof removeLaneWorktree;
  const { handle, store } = harness({ removeWorktree });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Keep the checkout", prompt: "Fix it.", cwd: repo })));
  const worktree = lane.worktree!;

  const close = store.closeLane.bind(store);
  store.closeLane = async () => {
    throw new Error("disk full");
  };
  const failed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, { force: true }));
  assert.equal(failed?.status, 500);
  expectSchema(FactoryError, failed?.body);
  assert.equal((failed!.body as FactoryError).code, "failed");
  assert.match((failed!.body as FactoryError).error, /disk full/u);
  assert.equal(removals, 0, "nothing is removed before the close is committed");
  assert.equal(await exists(worktree.path), true, "the checkout is still there");
  assert.equal(await exists(join(worktree.path, "README.md")), true);
  assert.ok((await runGit(repo, ["branch", "--list", worktree.branch])).stdout.includes(worktree.branch), "the branch is still there");
  const stillOpen = (await handle(request("GET", `/__hui/factory/lanes/${lane.id}`)))!.body as FactoryLaneResponse;
  assert.equal(stillOpen.lane.status, "running", "the lane stays open, so the work is not lost behind a failed write");

  // Once the store answers again, the same close finishes the job.
  store.closeLane = close;
  const closed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, { force: true }));
  assert.equal(closed?.status, 200);
  const result = closed!.body as FactoryCloseLaneResponse;
  assert.equal(result.lane.status, "closed");
  assert.equal(result.cleanup?.removed, true);
  assert.equal(removals, 1);
  assert.equal(await exists(worktree.path), false);
});

test("a named worker still needs its named pool to exist, and a pool's lane cap queues a second lane until a slot frees", async () => {
  const { handle, store, engine, leaderPrompts, leaderTitles } = harness();
  refused(await handle(request("POST", "/__hui/factory/lanes", {
    title: "No such pool",
    prompt: "Run on the local machine through a pool that is not there.",
    cwd: repo,
    worktree: false,
    worker: "local",
    workerPool: "ghost",
  })), 503, "worker-pool-unavailable");
  assert.equal((await store.read()).lanes.length, 0, "the refused lane was never created");

  const saved = await handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local"], strategy: "pinned", maxLanesPerWorker: 1 }],
  }));
  assert.equal(saved?.status, 200);
  const first = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Holds the machine",
    prompt: "Run here.",
    cwd: repo,
    worktree: false,
    worker: "local",
  })));
  assert.equal(first.worker, "local");
  assert.equal(first.status, "running");
  const leadersBefore = leaderTitles.length;
  const promptsBefore = leaderPrompts.length;

  // The cap does not refuse the second lane: it waits in the pool's queue with no worker, checkout or leader yet.
  const queuedResponse = await handle(request("POST", "/__hui/factory/lanes", {
    title: "One too many",
    prompt: "Run here too.",
    cwd: repo,
    worktree: false,
    worker: "local",
  }));
  assert.equal(queuedResponse?.status, 200);
  expectSchema(FactoryLaneResponse, queuedResponse?.body);
  const queued = (queuedResponse!.body as FactoryLaneResponse).lane;
  assert.equal(queued.status, "queued");
  assert.equal(queued.worker, undefined);
  assert.equal(queued.worktree, undefined);
  assert.equal(queued.currentStageId, undefined);
  assert.deepEqual(queued.stageRuns, []);
  assert.equal(queued.launch?.worker, "local");
  assert.equal(queued.launch?.worktree, false);
  assert.equal(leaderTitles.length, leadersBefore, "a queued lane starts no leader conversation yet");
  assert.equal(leaderPrompts.length, promptsBefore);

  // The same cap holds inside the store's serialized transition, where a concurrent creation cannot slip past it.
  await assert.rejects(
    () => store.createLane({
      title: "Straight to the store",
      prompt: "Run here too.",
      repoDir: repo,
      cwd: repo,
      pipeline: first.pipeline,
      worker: "local",
      workerPool: "default",
      maxLanesPerWorker: 1,
    }),
    /at its lane cap \(1\)/u,
  );
  assert.equal((await store.read()).lanes.length, 2, "the queued lane and the lane holding the machine");

  // A lane waiting on the operator holds no slot: escalating the lane that holds the machine starts the queued one
  // as soon as the queue drains, with its launch record cleared and its first stage in hand.
  await store.escalate({ laneId: first.id, reason: "Needs the operator." });
  await engine.drainQueue();
  const started = (await handle(request("GET", `/__hui/factory/lanes/${queued.id}`)))!.body as FactoryLaneResponse;
  assert.equal(started.lane.status, "running", "the queued lane started when the slot freed");
  assert.equal(started.lane.worker, "local");
  assert.equal(started.lane.launch, undefined, "the queued launch record clears once the lane starts");
  assert.equal(started.lane.currentStageId, "plan");
  assert.equal(started.lane.stageRuns.length, 1);
  assert.equal(leaderTitles.length, leadersBefore + 1);
  assert.equal(leaderPrompts.length, promptsBefore + 1, "the started lane's leader got its first brief");
});

test("saving a higher worker cap starts a lane queued behind it", async () => {
  const { handle, store, engine } = harness();
  await handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local"], strategy: "pinned", maxLanesPerWorker: 1 }],
  }));
  const first = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Holds", prompt: "Run.", cwd: repo, worktree: false })));
  const second = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Waits", prompt: "Run too.", cwd: repo, worktree: false })));
  assert.equal(first.status, "running");
  assert.equal(second.status, "queued");
  // Let any pass the lane creations asked for settle first, so only the route's own kick can start the lane.
  await engine.settleQueue();
  assert.equal((await store.read()).lanes.find((lane) => lane.id === second.id)!.status, "queued");

  const saved = await handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local"], strategy: "pinned", maxLanesPerWorker: 2 }],
  }));
  assert.equal(saved?.status, 200);
  await engine.settleQueue();
  const started = (await handle(request("GET", `/__hui/factory/lanes/${second.id}`)))!.body as FactoryLaneResponse;
  assert.equal(started.lane.status, "running", "the saved cap opened a slot the queue used at once");
  assert.equal(started.lane.worker, "local");
});

test("a draft launched or a follow-up started while the pool is full queues the lane and still settles its record", async () => {
  const { handle, store, engine } = harness();
  await handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local"], strategy: "pinned", maxLanesPerWorker: 1 }],
  }));
  const holding = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
    title: "Holds the machine", prompt: "Run here.", cwd: repo, worktree: false,
  })));
  assert.equal(holding.status, "running");

  // A pending draft launched at the cap becomes a queued lane, and the draft is still claimed.
  const draft = await store.createDraft({ title: "Queued draft", spec: "Do the drafted work.", group: "default" });
  const launchedResponse = await handle(request("POST", "/__hui/factory/lanes", { draftId: draft.id, cwd: repo, worktree: false }));
  assert.equal(launchedResponse?.status, 200);
  const launched = launchedResponse!.body as FactoryLaneCreateResponse;
  assert.equal(launched.lane.status, "queued");
  assert.equal(launched.lane.title, "Queued draft");
  assert.equal(launched.draft?.status, "claimed");

  // A follow-up started as a lane at the cap queues too, and is assigned and promoted to it.
  const followup = await store.recordFollowup({ laneId: holding.id, title: "Follow-up at the cap", problem: "Do this next." });
  const assignedResponse = await handle(request("POST", `/__hui/factory/followups/${followup.id}/assign`, {}));
  assert.equal(assignedResponse?.status, 200);
  const assigned = assignedResponse!.body as FactoryFollowupAssignResponse;
  assert.ok(assigned.lane);
  assert.equal(assigned.lane.status, "queued");
  assert.equal(assigned.followup.status, "promoted");
  assert.equal(assigned.followup.assignedTo, assigned.lane.id);
  const followupLaneId = assigned.lane.id;

  // Freeing the slot starts the queued lanes oldest first: the draft lane takes the slot, the follow-up lane waits.
  await store.escalate({ laneId: holding.id, reason: "Needs the operator." });
  await engine.drainQueue();
  const state = await store.read();
  assert.equal(state.lanes.find((lane) => lane.id === launched.lane.id)!.status, "running");
  assert.equal(state.lanes.find((lane) => lane.id === followupLaneId)!.status, "queued", "the second queued lane waits for the slot the first took");
});

test("an optional body that is too large is refused instead of read as empty", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Body guard", prompt: "Do it.", cwd: repo, worktree: false })));
  for (const path of [`/__hui/factory/lanes/${lane.id}/close`, "/__hui/factory/worker-pools/select"]) {
    const tooLarge = refused(await handle(request("POST", path, {}, { tooLarge: true })), 400, "invalid-request");
    assert.match(tooLarge.error, /too large/u);
  }
  assert.equal((await store.read()).lanes[0]!.status, "running", "a refused body closes nothing");

  // An empty body is not JSON at all, and is still read as no fields: the route works as it did with no body.
  const emptySelect = await handle(request("POST", "/__hui/factory/worker-pools/select", undefined, { unreadable: true }));
  assert.equal(emptySelect?.status, 200);
  expectSchema(FactoryWorkerSelection, emptySelect?.body);
  const closed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, undefined, { unreadable: true }));
  assert.equal(closed?.status, 200);
  assert.equal((closed!.body as FactoryCloseLaneResponse).lane.status, "closed");
});

test("a lane request with no eligible worker is a 503", async () => {
  const offline = harness({ stats: { workers: [{ id: "local", connected: true, cpuPercent: 10 }, { id: "off", connected: false }] } });
  const saved = await offline.handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["off"], strategy: "pinned" }],
  }));
  assert.equal(saved?.status, 200);
  expectSchema(FactoryWorkerPoolListResponse, saved?.body);

  const unavailable = refused(await offline.handle(request("POST", "/__hui/factory/lanes", { title: "No machine", prompt: "Nowhere to run.", cwd: repo, worktree: false })), 503, "worker-pool-unavailable");
  assert.match(unavailable.error, /no eligible worker in pool "default"/u);
  assert.deepEqual((await offline.store.read()).lanes, []);

  // A worker the request names itself is held to the same rule: unknown or disconnected is refused.
  const { handle, store } = harness({ stats: { workers: [{ id: "local", connected: true }, { id: "off", connected: false }] } });
  assert.match(refused(await handle(request("POST", "/__hui/factory/lanes", { title: "Off", prompt: "Run on the sleeping box.", cwd: repo, worktree: false, worker: "off" })), 503, "worker-pool-unavailable").error, /not connected/u);
  refused(await handle(request("POST", "/__hui/factory/lanes", { title: "Ghost", prompt: "Run on nobody.", cwd: repo, worktree: false, worker: "ghost" })), 503, "worker-pool-unavailable");
  assert.deepEqual((await store.read()).lanes, []);
});

test("answering a decision card puts its lane back to work, idempotently and with a conflict on a different answer", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Needs a call", prompt: "Escalate.", cwd: repo, worktree: false })));
  const decision = await store.escalate({ laneId: lane.id, reason: "The retry budget is spent." });
  assert.equal((await store.read()).lanes[0]!.status, "waiting_decision");

  const response = await handle(request("POST", `/__hui/factory/decisions/${decision.id}/answer`, { optionId: "retry", requestId: "r1" }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, response?.body);
  const answered = response!.body as FactoryAnswerDecisionResponse;
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.decision.answer?.optionId, "retry");
  assert.equal(answered.decision.answer?.requestId, "r1");
  assert.ok(answered.decision.answeredAt);
  assert.equal(answered.lane.status, "running");
  assert.equal(answered.lane.waitingDecisionId, undefined);
  assert.deepEqual(answered.delivery, { delivered: true, sessionId: lane.leaderSessionId }, "the answer reports the re-entry's brief");

  // A resend of the same request id, or the same choice, is answered with the recorded answer.
  const resent = await handle(request("POST", `/__hui/factory/decisions/${decision.id}/answer`, { optionId: "abort", requestId: "r1" }));
  assert.equal(resent?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, resent?.body);
  assert.equal((resent!.body as FactoryAnswerDecisionResponse).decision.answer?.optionId, "retry", "the first answer stands");
  const same = await handle(request("POST", `/__hui/factory/decisions/${decision.id}/answer`, { optionId: "retry" }));
  assert.equal(same?.status, 200);

  const conflict = refused(await handle(request("POST", `/__hui/factory/decisions/${decision.id}/answer`, { optionId: "abort", requestId: "r2" })), 409, "conflict");
  assert.match(conflict.error, /different answer/u);

  // A card that takes typed words is answered with them.
  const other = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Question lane", prompt: "Ask something.", cwd: repo, worktree: false })));
  const question = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: other.id,
    kind: "question",
    freeText: true,
    impact: { headline: "Which name?", detail: "Pick one." },
    options: [{ id: "alpha", label: "Alpha" }],
  });
  const freeform = await handle(request("POST", `/__hui/factory/decisions/${question.id}/answer`, { text: "  use beta  " }));
  assert.equal(freeform?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, freeform?.body);
  assert.equal((freeform!.body as FactoryAnswerDecisionResponse).decision.answer?.text, "use beta");
  assert.equal((freeform!.body as FactoryAnswerDecisionResponse).lane.status, "running");
  assert.deepEqual((freeform!.body as FactoryAnswerDecisionResponse).delivery, { delivered: true, sessionId: other.leaderSessionId }, "a card the lane did not wait on reports its message's delivery");

  // Refusals: nothing to answer with, an unknown option, an unknown card and a dismissed card.
  refused(await handle(request("POST", `/__hui/factory/decisions/${decision.id}/answer`, {})), 400, "invalid-request");
  refused(await handle(request("POST", `/__hui/factory/decisions/${question.id}/answer`, { text: "   " })), 400, "invalid-request");
  refused(await handle(request("POST", `/__hui/factory/decisions/${question.id}/answer`, { optionId: "ghost" })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/decisions/missing/answer", { optionId: "retry" })), 404, "not-found");
  const closing = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Closed with a card", prompt: "Escalate then close.", cwd: repo, worktree: false })));
  const dismissed = await store.escalate({ laneId: closing.id, reason: "Wait for the operator." });
  assert.equal((await store.closeLane({ laneId: closing.id })).status, "closed");
  refused(await handle(request("POST", `/__hui/factory/decisions/${dismissed.id}/answer`, { optionId: "retry" })), 409, "conflict");
  assert.equal((await handle(request("GET", `/__hui/factory/decisions/${dismissed.id}/answer`)))?.status, 405);
});

test("answering a card with structured questions stores the answers and maps a single-question label onto its option id", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Structured answers", prompt: "Pick one.", cwd: repo, worktree: false })));
  const card = await store.raiseDecision({
    laneId: lane.id,
    kind: "escalation",
    priority: 10,
    header: { project: "hui", lane: lane.title, stage: "plan" },
    impact: { headline: "Which candidate?", detail: "Pick one." },
    whatChanged: "Built both candidates.",
    whyBlocked: "Both pass; the operator picks which ships.",
    recommendation: "Take Candidate B.",
    questions: [{
      header: "Candidate", question: "Which candidate?", multiSelect: false, input: "options",
      options: [{ label: "Candidate B", description: "Keeps both readers" }, { label: "Candidate A" }],
    }],
    options: [{ id: "b", label: "Candidate B", recommended: true }, { id: "a", label: "Candidate A" }],
  });
  const response = await handle(request("POST", `/__hui/factory/decisions/${card.id}/answer`, {
    answers: [{ header: "Candidate", selected: ["Candidate B"], custom: "Ship carefully." }],
    requestId: "structured-1",
  }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, response?.body);
  const answered = response!.body as FactoryAnswerDecisionResponse;
  assert.deepEqual(answered.decision.answer?.answers, [{ header: "Candidate", selected: ["Candidate B"], custom: "Ship carefully." }]);
  assert.equal(answered.decision.answer?.optionId, "b", "a single-question options label resolves its option id");
  assert.equal(answered.decision.answer?.requestId, "structured-1");
  const resent = await handle(request("POST", `/__hui/factory/decisions/${card.id}/answer`, {
    answers: [{ header: "Candidate", selected: ["Candidate B"], custom: "Ship carefully." }],
    requestId: "structured-1",
  }));
  assert.equal(resent?.status, 200);
  const replayed = resent!.body as FactoryAnswerDecisionResponse;
  assert.equal(replayed.decision.answer?.optionId, "b", "the resend replays the same answer");
  assert.deepEqual(replayed.decision.answer?.answers, answered.decision.answer?.answers);
  refused(await handle(request("POST", `/__hui/factory/decisions/${card.id}/answer`, { answers: [] })), 400, "invalid-request");
});

test("answering a card with a near-max 8-question structured answer fits the answer route's body cap and is recorded", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Long structured answers", prompt: "Pick all.", cwd: repo, worktree: false })));
  const header = (index: number): string => {
    const prefix = `q${index}-`;
    return `${prefix}${"h".repeat(FACTORY_DECISION_QUESTION_HEADER_LIMIT - prefix.length)}`;
  };
  const optionLabel = (question: number, option: number): string => {
    const prefix = `q${question}o${option}-`;
    return `${prefix}${"l".repeat(FACTORY_DECISION_QUESTION_OPTION_LABEL_LIMIT - prefix.length)}`;
  };
  const questions = Array.from({ length: 8 }, (_, questionIndex) => ({
    header: header(questionIndex),
    question: `Question ${questionIndex}?`,
    multiSelect: true,
    input: "options" as const,
    options: Array.from({ length: 8 }, (_, optionIndex) => ({ label: optionLabel(questionIndex, optionIndex) })),
  }));
  const card = await store.raiseDecision({
    laneId: lane.id,
    kind: "escalation",
    priority: 10,
    header: { project: "hui", lane: lane.title, stage: "plan" },
    impact: { headline: "All the answers", detail: "Eight maximum-shape questions." },
    whatChanged: "Built the long questionnaire.",
    whyBlocked: "Every question needs an answer.",
    recommendation: "Take every option.",
    questions,
    options: [{ id: "go", label: "Go", recommended: true }],
  });
  const answers = questions.map((question) => ({
    header: question.header,
    selected: question.options.map((option) => option.label),
    custom: "c".repeat(FACTORY_DECISION_ANSWER_TEXT_LIMIT),
  }));
  const body = { answers, requestId: "long-structured-1" };
  const bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
  assert.ok(bytes > 16_000 && bytes < 64_000, `the valid payload (${bytes} bytes) crosses the old 16 KB cap and fits the route's 64 KB cap`);
  const response = await handle(request("POST", `/__hui/factory/decisions/${card.id}/answer`, body));
  assert.equal(response?.status, 200, "a valid multi-question structured answer is not refused as too large");
  expectSchema(FactoryAnswerDecisionResponse, response?.body);
  const answered = response!.body as FactoryAnswerDecisionResponse;
  assert.equal(answered.decision.status, "answered");
  assert.equal(answered.decision.answer?.answers?.length, 8);
  assert.equal(answered.decision.answer?.answers?.[0]?.selected.length, 8);
  assert.equal(answered.decision.answer?.answers?.[7]?.custom?.length, FACTORY_DECISION_ANSWER_TEXT_LIMIT);
  const saved = (await store.read()).decisions.find((decision) => decision.id === card.id);
  assert.equal(saved?.status, "answered", "the answer is recorded in the ledger");
  assert.equal(saved?.answer?.answers?.length, 8);
});

test("answering an escalation card with abort refuses a risky worktree with the close route's 409 and writes nothing", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Abort with work to lose", prompt: "Escalate, then abort.", cwd: repo })));
  const worktree = lane.worktree!;
  await writeFile(join(worktree.path, "notes.txt"), "committed in the lane\n", "utf8");
  for (const args of [["add", "."], ["commit", "-q", "-m", "lane work"]]) {
    assert.equal((await runGit(worktree.path, args)).code, 0, args.join(" "));
  }
  const card = await store.escalate({ laneId: lane.id, reason: "The retry budget is spent." });
  const before = await store.read();

  const risky = refused(await handle(request("POST", `/__hui/factory/decisions/${card.id}/answer`, { optionId: "abort" })), 409, "worktree-risk");
  assert.match(risky.error, /uncommitted or unpushed/u);
  assert.deepEqual(risky.risks, ["unpushed"]);
  assert.equal(risky.worktree?.unpushedCommits, 1);
  assert.equal(risky.worktree?.dirty, false);
  assert.equal(await exists(worktree.path), true, "nothing is removed while the lane stays open");

  const after = await store.read();
  assert.equal(after.revision, before.revision + 1, "the guard wrote only its own tier-3 card");
  const stillOpen = after.lanes.find((each) => each.id === lane.id)!;
  assert.equal(stillOpen.status, "waiting_decision");
  assert.equal(stillOpen.closedAt, undefined, "the lane is not closed");
  assert.equal(after.decisions.find((each) => each.id === card.id)!.status, "open", "the abort card is unanswered");
  assert.equal(after.decisions.find((each) => each.id === card.id)!.answer, undefined);
  const guardCards = after.decisions.filter((each) => each.impact.headline === "Lane worktree has work to lose");
  assert.equal(guardCards.length, 1, "the guard raised its tier-3 card");
  assert.equal(guardCards[0]!.kind, "escalation");
});

test("a safe abort closes the lane, removes its checkout keeping the branch, and carries no cleanup", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Abort with nothing to lose", prompt: "Escalate, then abort.", cwd: repo })));
  const worktree = lane.worktree!;
  await store.recordArtifact({ laneId: lane.id, stageId: "plan", kind: "pr", label: "Draft PR", href: "https://example.invalid/pr/2" });
  const card = await store.escalate({ laneId: lane.id, reason: "The retry budget is spent." });
  const other = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: lane.id,
    kind: "question",
    impact: { headline: "Another card", detail: "Left open by the close." },
    options: [{ id: "later", label: "Later" }],
  });

  const closed = await handle(request("POST", `/__hui/factory/decisions/${card.id}/answer`, { optionId: "abort" }));
  assert.equal(closed?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, closed?.body);
  assert.deepEqual(Object.keys(closed!.body as Record<string, unknown>).sort(), ["decision", "lane"], "the answer carries no cleanup");
  const answered = closed!.body as FactoryAnswerDecisionResponse;
  assert.equal(answered.decision.status, "answered");
  assert.deepEqual(answered.decision.answer?.optionId, "abort");
  assert.equal(answered.lane.status, "closed");
  assert.ok(answered.lane.closedAt);
  assert.equal(await exists(worktree.path), false, "the guarded cleanup removed the checkout");
  assert.notEqual((await runGit(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${worktree.branch}`])).code, 0, "a lane that opened a pull request deletes its branch");
  const after = await store.read();
  assert.equal(after.decisions.find((each) => each.id === other.id)!.status, "dismissed", "the cards the close left open are dismissed");
  const note = after.artifacts.find((artifact) => artifact.kind === "note" && artifact.label === "Lane closed");
  assert.match(note?.content ?? "", /Dismissed 1 open decision card/u);
});

test("the pipelines route lists the built-in, the user files and the repository file", async () => {
  const { handle, dir, store } = harness();
  await mkdir(join(dir, "pipelines"), { recursive: true });
  await writeFile(join(dir, "pipelines", "01-quick-fix.yaml"), [
    "name: quick-fix",
    "description: The operator's fast lane",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 2",
    "",
  ].join("\n"), "utf8");
  await mkdir(join(repo, ".hui"), { recursive: true });
  const repoFile = join(repo, ".hui", "factory.yaml");
  await writeFile(repoFile, [
    "name: repo-flow",
    "worker_pool: builders",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "",
  ].join("\n"), "utf8");
  try {
    const response = await handle(request("GET", "/__hui/factory/pipelines", undefined, { query: { cwd: repo } }));
    assert.equal(response?.status, 200);
    expectSchema(FactoryPipelineListResponse, response?.body);
    const listed = response!.body as FactoryPipelineListResponse;
    assert.deepEqual(listed.pipelines.map((pipeline) => [pipeline.name, pipeline.source]), [
      ["default-sdlc", "builtin"],
      ["quick-fix", "user"],
      ["repo-flow", "repo"],
    ]);
    const quick = listed.pipelines.find((pipeline) => pipeline.name === "quick-fix")!;
    assert.equal(quick.description, "The operator's fast lane");
    assert.equal(quick.worktree, true);
    assert.equal(quick.stages[1]!.loopTo, "implement");
    assert.equal(quick.stages[1]!.maxRetries, 2);
    const repository = listed.pipelines.find((pipeline) => pipeline.name === "repo-flow")!;
    assert.equal(repository.workerPool, "builders");

    // Without a cwd the repository file is not read at all.
    const bare = (await handle(request("GET", "/__hui/factory/pipelines")))!.body as FactoryPipelineListResponse;
    assert.deepEqual(bare.pipelines.map((pipeline) => pipeline.name), ["default-sdlc", "quick-fix"]);

    // A group binding that still resolves lists what the group can pick; one naming a deleted pipeline is refused.
    await store.setGroupBinding("ops", { pipeline: "quick-fix" });
    const bound = await handle(request("GET", "/__hui/factory/pipelines", undefined, { query: { group: "ops", cwd: repo } }));
    assert.equal(bound?.status, 200);
    await store.setGroupBinding("ops", { pipeline: "deleted-pipeline" });
    const missing = refused(await handle(request("GET", "/__hui/factory/pipelines", undefined, { query: { group: "ops", cwd: repo } })), 400, "pipeline-invalid");
    assert.match(missing.error, /Unknown pipeline bound to the group: deleted-pipeline/u);
    assert.equal((await handle(request("POST", "/__hui/factory/pipelines")))?.status, 405);
  } finally {
    await rm(join(repo, ".hui"), { recursive: true, force: true });
  }
});

test("the worker pools route reads the implicit default, saves pools and refuses an invalid file", async () => {
  const { handle, dir } = harness();
  const implicit = await handle(request("GET", "/__hui/factory/worker-pools"));
  assert.equal(implicit?.status, 200);
  expectSchema(FactoryWorkerPoolListResponse, implicit?.body);
  assert.deepEqual((implicit!.body as FactoryWorkerPoolListResponse).pools, [{
    name: "default", workers: ["local", "box"], strategy: "least-loaded", maxLanesPerWorker: 3,
  }], "a missing file lists this machine and the connected box, never the disconnected worker");

  const pools: FactoryWorkerPool[] = [
    { name: "default", workers: ["local", "box"], strategy: "least-loaded", maxLanesPerWorker: 5, fallback: "backup" },
    { name: "backup", workers: ["local"], strategy: "pinned" },
  ];
  const saved = await handle(request("PUT", "/__hui/factory/worker-pools", { pools }));
  assert.equal(saved?.status, 200);
  expectSchema(FactoryWorkerPoolListResponse, saved?.body);
  const written = (saved!.body as FactoryWorkerPoolListResponse).pools;
  assert.deepEqual(written, [
    { name: "default", workers: ["local", "box"], strategy: "least-loaded", maxLanesPerWorker: 5, fallback: "backup" },
    { name: "backup", workers: ["local"], strategy: "pinned", maxLanesPerWorker: 3 },
  ]);
  assert.deepEqual((await handle(request("GET", "/__hui/factory/worker-pools")))!.body as FactoryWorkerPoolListResponse, { pools: written });
  const file = await readFile(join(dir, "workers.yaml"), "utf8");
  assert.match(file, /max_lanes_per_worker: 5/u, "the file is snake_case");
  assert.match(file, /fallback: backup/u);

  // A fallback naming a pool that is not in the file, a duplicate name and a missing list are refused.
  const unknownFallback = refused(await handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local"], strategy: "pinned", fallback: "ghost" }],
  })), 400, "worker-pool-invalid");
  assert.match(unknownFallback.error, /falls back to unknown pool "ghost"/u);
  refused(await handle(request("PUT", "/__hui/factory/worker-pools", { pools: "not a list" })), 400, "worker-pool-invalid");
  refused(await handle(request("PUT", "/__hui/factory/worker-pools", ["not", "an", "object"])), 400, "worker-pool-invalid");
  refused(await handle(request("PUT", "/__hui/factory/worker-pools", { pools: [{ name: "default", workers: ["local"], strategy: "" }] })), 400, "worker-pool-invalid");

  // The saved file is still what the last accepted write put there.
  assert.deepEqual((await handle(request("GET", "/__hui/factory/worker-pools")))!.body as FactoryWorkerPoolListResponse, { pools: written });
  assert.equal((await handle(request("POST", "/__hui/factory/worker-pools")))?.status, 405);
});

test("the selector picks deterministically, asks the utility model only for free text, falls back and refuses when nobody is eligible", async () => {
  const first = harness();
  const selected = await first.handle(request("POST", "/__hui/factory/worker-pools/select", {}));
  assert.equal(selected?.status, 200);
  expectSchema(FactoryWorkerSelection, selected?.body);
  const selection = selected!.body as WorkerSelection;
  assert.equal(selection.pool, "default");
  assert.equal(selection.worker.id, "box");
  assert.equal(selection.worker.name, "build box");
  assert.equal(selection.strategy, "least-loaded");
  assert.match(selection.reason, /least-loaded/u);
  assert.deepEqual(selection.candidates, ["local", "box"]);
  assert.equal(selection.fallbackUsed, false);
  assert.deepEqual(first.prompts, []);

  // A lane the store already holds on the box counts against the box.
  await first.handle(request("POST", "/__hui/factory/lanes", { title: "Occupies the box", prompt: "Runs on whichever worker is free.", cwd: repo, worktree: false, worker: "box" }));
  const next = ((await first.handle(request("POST", "/__hui/factory/worker-pools/select", {})))!.body as WorkerSelection);
  assert.equal(next.worker.id, "local", "the box now holds one lane and this machine none");

  // Free text asks the utility model with the eligible workers in the prompt.
  await first.handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local", "box"], strategy: "prefer the faster machine unless it is busy" }],
  }));
  const freeText = await first.handle(request("POST", "/__hui/factory/worker-pools/select", {}));
  assert.equal(freeText?.status, 200);
  expectSchema(FactoryWorkerSelection, freeText?.body);
  const chosen = freeText!.body as WorkerSelection;
  assert.equal(chosen.worker.id, "box");
  assert.equal(chosen.strategy, "prefer the faster machine unless it is busy");
  assert.equal(first.prompts.length, 1);
  assert.match(first.prompts[0]!, /Eligible workers:/u);
  assert.match(first.prompts[0]!, /- id: local/u);
  assert.match(first.prompts[0]!, /- id: box/u);
  assert.match(first.prompts[0]!, /prefer the faster machine unless it is busy/u);

  // A selector call that fails or names an ineligible worker falls back to least-loaded, and says why.
  const broken = harness({
    stats: { workers: [{ id: "local", name: "gateway-host", connected: true, cpuPercent: 10 }, { id: "box", name: "build box", connected: true, cpuPercent: 90 }] },
    answer: async () => { throw new Error("The provider refused the call."); },
  });
  await broken.handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local", "box"], strategy: "pick the box I like" }],
  }));
  const failed = ((await broken.handle(request("POST", "/__hui/factory/worker-pools/select", {})))!.body as WorkerSelection);
  assert.equal(failed.worker.id, "local", "least-loaded chooses the lower-CPU machine when the model cannot be asked");
  assert.match(failed.reason, /selector model failed/u);
  assert.match(failed.reason, /least-loaded/u);
  assert.equal(broken.prompts.length, 1);

  const ineligible = harness({
    stats: { workers: [{ id: "local", name: "gateway-host", connected: true, cpuPercent: 10 }, { id: "box", name: "build box", connected: true, cpuPercent: 90 }] },
    answer: async () => JSON.stringify({ worker: "ghost" }),
  });
  await ineligible.handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["local", "box"], strategy: "pick the ghost" }],
  }));
  const ignored = ((await ineligible.handle(request("POST", "/__hui/factory/worker-pools/select", {})))!.body as WorkerSelection);
  assert.equal(ignored.worker.id, "local");
  assert.match(ignored.reason, /not eligible/u);

  // When the pool has no eligible worker its fallback answers, and when nothing can take the lane it is a 503.
  const falling = harness();
  await falling.handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [
      { name: "default", workers: ["off"], strategy: "pinned", fallback: "backup" },
      { name: "backup", workers: ["box", "local"], strategy: "pinned" },
    ],
  }));
  const fallback = ((await falling.handle(request("POST", "/__hui/factory/worker-pools/select", {})))!.body as WorkerSelection);
  assert.equal(fallback.pool, "backup");
  assert.equal(fallback.worker.id, "box");
  assert.equal(fallback.fallbackUsed, true);
  assert.match(fallback.reason, /fallback pool "backup" answered/u);

  const stuck = harness();
  await stuck.handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [{ name: "default", workers: ["off"], strategy: "pinned" }],
  }));
  const none = refused(await stuck.handle(request("POST", "/__hui/factory/worker-pools/select", {})), 503, "worker-pool-unavailable");
  assert.match(none.error, /no eligible worker in pool "default"/u);
  refused(await stuck.handle(request("POST", "/__hui/factory/worker-pools/select", { pool: "ghost" })), 503, "worker-pool-unavailable");
  assert.equal((await stuck.handle(request("GET", "/__hui/factory/worker-pools/select")))?.status, 405);
});

test("the selector takes the pool from the request, the group's binding or the pipeline", async () => {
  const { handle, dir, store } = harness();
  await mkdir(join(dir, "pipelines"), { recursive: true });
  await writeFile(join(dir, "pipelines", "pooled.yaml"), [
    "name: pooled",
    "worker_pool: builders",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "",
  ].join("\n"), "utf8");
  await handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [
      { name: "default", workers: ["local"], strategy: "pinned" },
      { name: "builders", workers: ["box"], strategy: "pinned" },
    ],
  }));
  await store.setGroupBinding("ops", { workerPool: "builders" });

  const fromGroup = ((await handle(request("POST", "/__hui/factory/worker-pools/select", { group: "ops" })))!.body as WorkerSelection);
  assert.equal(fromGroup.pool, "builders");
  assert.equal(fromGroup.worker.id, "box");

  const fromPipeline = ((await handle(request("POST", "/__hui/factory/worker-pools/select", { pipeline: "pooled" })))!.body as WorkerSelection);
  assert.equal(fromPipeline.pool, "builders");
  assert.equal(fromPipeline.worker.id, "box");

  const fromRequest = ((await handle(request("POST", "/__hui/factory/worker-pools/select", { group: "ops", pool: "default" })))!.body as WorkerSelection);
  assert.equal(fromRequest.pool, "default", "the request's own pool outranks the group's binding");
  assert.equal(fromRequest.worker.id, "local");

  // A group named like an object's prototype machinery lends nothing: it is not a binding, and reading it must not
  // reach the prototype either.
  for (const group of ["__proto__", "constructor", "prototype"]) {
    const unreserved = ((await handle(request("POST", "/__hui/factory/worker-pools/select", { group })))!.body as WorkerSelection);
    assert.equal(unreserved.pool, "default", group);
  }

  refused(await handle(request("POST", "/__hui/factory/worker-pools/select", { pipeline: "ghost" })), 400, "pipeline-invalid");
  refused(await handle(request("POST", "/__hui/factory/worker-pools/select", 7)), 400, "invalid-request");
});

/** Run `body` with the home folder pointed at `home`, as the logged-in operator's is. */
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

test("a folder the picker displays as `~/…/` is resolved by the lane, pipeline and selector routes", async () => {
  const { handle } = harness();
  const home = join(root, "picker-home");
  const homeRepo = join(home, "Projects", "HUI");
  // The Folder picker suggests `~/Projects/HUI/`: a `~` for the home folder and the directory's trailing slash.
  const picked = "~/Projects/HUI/";
  await mkdir(join(homeRepo, ".hui"), { recursive: true });
  await writeFile(join(homeRepo, ".hui", "factory.yaml"), [
    "name: repo-flow",
    "worker_pool: builders",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "",
  ].join("\n"), "utf8");
  await handle(request("PUT", "/__hui/factory/worker-pools", {
    pools: [
      { name: "default", workers: ["local"], strategy: "pinned" },
      { name: "builders", workers: ["box"], strategy: "pinned" },
    ],
  }));
  try {
    await withHome(home, async () => {
      // The repository's own pipeline file is read from the directory the `~` names.
      const listed = (await handle(request("GET", "/__hui/factory/pipelines", undefined, { query: { cwd: picked } })))!.body as FactoryPipelineListResponse;
      assert.deepEqual(listed.pipelines.filter((pipeline) => pipeline.source === "repo").map((pipeline) => pipeline.name), ["repo-flow"]);

      const selection = (await handle(request("POST", "/__hui/factory/worker-pools/select", { pipeline: "repo-flow", cwd: picked })))!.body as WorkerSelection;
      assert.equal(selection.pool, "builders", "the named pipeline is read from the repository file at the resolved directory");
      assert.equal(selection.worker.id, "box");

      const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", {
        title: "Picked folder",
        prompt: "Work in the folder the picker offered.",
        cwd: picked,
        pipeline: "repo-flow",
        worktree: false,
      })));
      assert.equal(lane.repoDir, homeRepo, "the lane records the directory the `~` stands for, never the display path");
      assert.equal(lane.cwd, homeRepo);
      assert.equal(lane.workerPool, "builders", "the lane's pipeline is the repository file read at the resolved directory");

      // A folder that is not there is the request's own 400, naming the directory it resolved to.
      const missing = refused(await handle(request("POST", "/__hui/factory/lanes", {
        title: "Wrong folder",
        prompt: "Nothing to work in.",
        cwd: "~/Projects/Missing/",
        worktree: false,
      })), 400, "invalid-request");
      assert.equal(missing.error, `No such directory: ${join(home, "Projects", "Missing")}`);
    });
  } finally {
    await rm(join(root, "picker-home"), { recursive: true, force: true });
  }
});

test("the factory routes answer only their own paths and refuse a wrong method", async () => {
  const { handle } = harness();
  for (const [method, path] of [
    ["POST", "/__hui/factory/state"],
    ["PUT", "/__hui/factory/lanes"],
    ["POST", "/__hui/factory/lanes/missing"],
    ["GET", "/__hui/factory/lanes/missing/close"],
    ["GET", "/__hui/factory/lanes/missing/pause"],
    ["GET", "/__hui/factory/lanes/missing/resume"],
    ["GET", "/__hui/factory/lanes/missing/steer"],
    ["GET", "/__hui/factory/lanes/missing/takeover"],
    ["POST", "/__hui/factory/lanes/missing/workers"],
    ["POST", "/__hui/factory/decisions"],
    ["GET", "/__hui/factory/decisions/missing/answer"],
    ["GET", "/__hui/factory/draft-spec"],
    ["POST", "/__hui/factory/drafts/missing"],
    ["GET", "/__hui/factory/drafts/missing/dismiss"],
    ["POST", "/__hui/factory/followups"],
    ["POST", "/__hui/factory/outcomes"],
    ["GET", "/__hui/factory/followups/missing/promote"],
    ["GET", "/__hui/factory/followups/missing/dismiss"],
    ["GET", "/__hui/factory/followups/missing/assign"],
    ["POST", "/__hui/factory/pipelines"],
    ["POST", "/__hui/factory/worker-pools"],
    ["GET", "/__hui/factory/worker-pools/select"],
  ] as const) {
    const response = await handle(request(method, path));
    assert.equal(response?.status, 405, `${method} ${path}`);
    expectSchema(FactoryError, response?.body);
    assert.equal((response!.body as FactoryError).code, "method-not-allowed");
  }
  assert.equal(await handle(request("GET", "/__hui/sessions")), undefined);
  assert.equal(await handle(request("GET", "/__hui/factory")), undefined);
  assert.equal(await handle(request("GET", "/__hui/factory/lanes/missing/unknown")), undefined);
});

test("every factory route answers 409 naming labs.factory while the Labs key is off, before method or path is read", async () => {
  const { handle, store, dir } = harness({ settings: dormant });
  const lane = await store.createLane({
    title: "Dormant",
    prompt: "Wait for the Labs key.",
    group: "default",
    repoDir: repo,
    cwd: repo,
    pipeline: await resolvePipeline({ configDir: dir, routeNames: [] }),
  });
  for (const [method, path] of [
    ["GET", "/__hui/factory/state"],
    ["GET", "/__hui/factory/lanes"],
    ["POST", "/__hui/factory/lanes"],
    ["GET", `/__hui/factory/lanes/${lane.id}`],
    ["POST", `/__hui/factory/lanes/${lane.id}/close`],
    ["POST", `/__hui/factory/lanes/${lane.id}/pause`],
    ["POST", `/__hui/factory/lanes/${lane.id}/resume`],
    ["POST", `/__hui/factory/lanes/${lane.id}/steer`],
    ["POST", `/__hui/factory/lanes/${lane.id}/takeover`],
    ["GET", `/__hui/factory/lanes/${lane.id}/workers`],
    ["GET", "/__hui/factory/decisions"],
    ["POST", "/__hui/factory/decisions/missing/answer"],
    ["POST", "/__hui/factory/draft-spec"],
    ["GET", "/__hui/factory/drafts/missing"],
    ["POST", "/__hui/factory/drafts/missing/dismiss"],
    ["GET", "/__hui/factory/followups"],
    ["GET", "/__hui/factory/outcomes"],
    ["POST", "/__hui/factory/followups/missing/promote"],
    ["POST", "/__hui/factory/followups/missing/dismiss"],
    ["POST", "/__hui/factory/followups/missing/assign"],
    ["GET", "/__hui/factory/pipelines"],
    ["GET", "/__hui/factory/worker-pools"],
    ["PUT", "/__hui/factory/worker-pools"],
    ["POST", "/__hui/factory/worker-pools/select"],
    ["POST", "/__hui/factory/chief"],
    ["GET", "/__hui/factory/crew"],
    ["GET", "/__hui/factory/memory/owner-repo"],
    ["POST", "/__hui/factory/state"],
    ["GET", "/__hui/factory/unknown"],
  ] as const) {
    const body = refused(await handle(request(method, path, {})), 409, "factory-disabled");
    assert.match(body.error, /labs\.factory/u, `${method} ${path} names the setting`);
  }
  // Off means dormant: nothing started, moved or was removed.
  const state = await store.read();
  assert.equal(state.lanes.length, 1);
  assert.equal(state.lanes[0]!.status, "running");
});

test("the state snapshot carries follow-ups open first, and one lane's detail carries its manifest, verdicts and timing", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Follow me", prompt: "Do it.", cwd: repo, worktree: false })));
  const promoted = await store.recordFollowup({ laneId: lane.id, title: "Promoted later", problem: "Filed elsewhere." });
  await store.promoteFollowup({ followupId: promoted.id, promotedTo: "task-1" });
  const open = await store.recordFollowup({
    laneId: lane.id,
    title: "Still open",
    problem: "Nobody settled it.",
    severity: "nit",
    files: ["src/views/login.ts"],
  });
  await store.recordVerdict({ laneId: lane.id, decision: "advance", reason: "The plan is right." });
  await store.completeStage({
    laneId: lane.id,
    outcome: "passed",
    summary: "plan done",
    manifest: { node: "plan", attempt: 1, status: "ok", summary: "planned the change", artifacts: [], checks: [{ cmd: "npm run typecheck", exit: 0 }] },
  });

  const response = await handle(request("GET", "/__hui/factory/state"));
  assert.equal(response?.status, 200);
  expectSchema(FactoryStateResponse, response?.body);
  const state = response!.body as FactoryStateResponse;
  assert.deepEqual(state.followups.map((followup) => followup.id), [open.id, promoted.id], "open follow-ups draw first");
  assert.equal(state.followups[0]!.group, "default", "a follow-up is filed in its lane's group");
  assert.equal(state.followups[1]!.promotedTo, "task-1");
  const summary = state.lanes.find((each) => each.id === lane.id)!;
  assert.deepEqual(summary.stageVisits, { plan: 1, implement: 1 });
  assert.ok((summary.stageTimeMs.plan ?? 0) >= 0);
  assert.deepEqual(summary.transitions.map((transition) => [transition.from, transition.to, transition.label, transition.count]), [
    ["plan", "implement", "advance", 1],
  ]);
  assert.ok(summary.currentStageStartedAt, "the attempt in hand says when it started");

  const detail = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detail?.status, 200);
  expectSchema(FactoryLaneResponse, detail?.body);
  const view = detail!.body as FactoryLaneResponse;
  const run = view.lane.stageRuns[0]!;
  assert.equal(run.manifest?.summary, "planned the change", "the node's own report is on its run");
  assert.deepEqual(run.manifest?.checks, [{ cmd: "npm run typecheck", exit: 0 }], "an omitted ref is simply absent");
  assert.ok(run.durationMs !== undefined && run.durationMs >= 0);
  assert.deepEqual(view.lane.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["plan", "advance"]]);
  assert.deepEqual(view.lane.stageVisits, { plan: 1, implement: 1 });
  expectSchema(FactoryNodeManifest, run.manifest);
});

test("the lane list and the decision queue answer what the state snapshot draws", async () => {
  const { handle, store } = harness();
  const first = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "First", prompt: "First thing.", cwd: repo, worktree: false })));
  const second = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Second", prompt: "Second thing.", cwd: repo, worktree: false, group: "ops" })));
  const low = await store.escalate({ laneId: first.id, reason: "Needs a call." });
  const high = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: second.id,
    kind: "question",
    priority: 20,
    impact: { headline: "Which database?", detail: "Pick one." },
    options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
  });

  const response = await handle(request("GET", "/__hui/factory/lanes"));
  assert.equal(response?.status, 200);
  expectSchema(FactoryLaneListResponse, response?.body);
  const lanes = (response!.body as FactoryLaneListResponse).lanes;
  assert.deepEqual(lanes.map((lane) => lane.id), [first.id, second.id], "the ledger's own order");
  const snapshot = (await handle(request("GET", "/__hui/factory/state")))!.body as FactoryStateResponse;
  assert.deepEqual(lanes, snapshot.lanes, "the same summaries the state snapshot carries");
  assert.equal(lanes[0]!.waitingDecisionId, low.id);
  assert.equal(lanes[0]!.leaderSessionId, first.leaderSessionId);
  assert.equal("prompt" in lanes[0]!, false);

  const decisionsResponse = await handle(request("GET", "/__hui/factory/decisions"));
  assert.equal(decisionsResponse?.status, 200);
  expectSchema(FactoryDecisionListResponse, decisionsResponse?.body);
  assert.deepEqual((decisionsResponse!.body as FactoryDecisionListResponse).decisions.map((decision) => decision.id), [high.id, low.id], "priority sorted");
});

test("pausing, resuming, steering and taking over a lane answer its ledger and its leader", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle, store, leaderPrompts, dir } = harness({ now: () => new Date((clock += 1_000)) });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Operator controls", prompt: "Do the work.", cwd: repo, worktree: false })));
  assert.equal(lane.status, "running");
  const leader = lane.leaderSessionId;
  assert.ok(leader);

  const paused = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/pause`, {}));
  assert.equal(paused?.status, 200);
  expectSchema(FactoryLaneResponse, paused?.body);
  const pausedView = paused!.body as FactoryLaneResponse;
  assert.equal(pausedView.lane.status, "paused");
  assert.ok(pausedView.lane.pausedAt, "the pause is recorded on the lane");

  // A paused lane does not prompt its leader again on a second pause: that conflicts.
  refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/pause`, {})), 409, "conflict");

  const resumed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/resume`, {}));
  assert.equal(resumed?.status, 200);
  expectSchema(FactoryLaneResponse, resumed?.body);
  assert.equal((resumed!.body as FactoryLaneResponse).lane.status, "running");
  assert.equal((resumed!.body as FactoryLaneResponse).lane.pausedAt, undefined);
  assert.ok(leaderPrompts.length > 0, "resuming re-enters the leader from the ledger");
  refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/resume`, {})), 409, "conflict");

  // Steering is one prompt into the leader's conversation and is not lane state.
  const before = (await handle(request("GET", `/__hui/factory/lanes/${lane.id}`)))!.body as FactoryLaneResponse;
  const steered = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/steer`, { text: "  Focus on the tests.  " }));
  assert.equal(steered?.status, 200);
  expectSchema(FactoryLaneSteerResponse, steered?.body);
  assert.equal(leaderPrompts.at(-1), "Focus on the tests.");
  assert.deepEqual((steered!.body as FactoryLaneSteerResponse).lane, before.lane, "steering leaves the ledger lane as it was");
  assert.equal((steered!.body as FactoryLaneSteerResponse).queued, false, "an idle leader took the steer itself");

  // Takeover pauses the lane and names the conversation an operator opens.
  const taken = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/takeover`, {}));
  assert.equal(taken?.status, 200);
  expectSchema(FactoryLaneTakeoverResponse, taken?.body);
  const takeover = taken!.body as FactoryLaneTakeoverResponse;
  assert.equal(takeover.lane.status, "paused");
  assert.equal(takeover.sessionId, leader);
  assert.deepEqual(takeover.target, { kind: "session", id: leader });

  // Unknown lanes are 404 on every control; a lane without a leader cannot be taken over.
  for (const action of ["pause", "resume", "takeover"] as const) {
    refused(await handle(request("POST", `/__hui/factory/lanes/missing/${action}`, {})), 404, "not-found");
  }
  refused(await handle(request("POST", "/__hui/factory/lanes/missing/steer", { text: "go" })), 404, "not-found");
  const leaderless = await store.createLane({
    title: "Leaderless",
    prompt: "No leader yet.",
    group: "default",
    repoDir: repo,
    cwd: repo,
    pipeline: await resolvePipeline({ configDir: dir, routeNames: [] }),
  });
  refused(await handle(request("POST", `/__hui/factory/lanes/${leaderless.id}/takeover`, {})), 409, "conflict");

  // Steer bodies: missing, blank and non-text are 400; a finished lane conflicts.
  refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/steer`, {})), 400, "invalid-request");
  refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/steer`, { text: "   " })), 400, "invalid-request");
  refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/steer`, { text: 7 })), 400, "invalid-request");
  const finished = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Finished", prompt: "Close soon.", cwd: repo, worktree: false })));
  assert.equal((await handle(request("POST", `/__hui/factory/lanes/${finished.id}/close`, {})))?.status, 200);
  refused(await handle(request("POST", `/__hui/factory/lanes/${finished.id}/steer`, { text: "still there?" })), 409, "conflict");
  refused(await handle(request("POST", `/__hui/factory/lanes/${finished.id}/pause`, {})), 409, "conflict");
});

test("steering a lane whose leader conversation is mid-turn answers that the text was queued", async () => {
  const STEER = "Check the failing login test first.";
  // The leader's run is in flight: the delivery queues behind it, and the answer says the text waited for it.
  const { handle } = harness({ deliver: async () => "queued" });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Busy leader", prompt: "Do the work.", cwd: repo, worktree: false })));
  const steered = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/steer`, { text: STEER }));
  assert.equal(steered?.status, 200);
  expectSchema(FactoryLaneSteerResponse, steered?.body);
  assert.equal((steered!.body as FactoryLaneSteerResponse).queued, true, "the operator is told the steer waits for the end of the turn");
});

test("steering a lane whose leader conversation cannot take the message is a conflict, never a 500", async () => {
  const { handle } = harness({
    // The leader conversation is disconnected: there is no runtime to take a message. `deliver` throws what a busy
    // session throws, and the route answers it as a conflict the operator can retry.
    deliver: async () => {
      throw new SessionBusyError("HUI is disconnected from the machine this session runs on. Reconnect it to continue.");
    },
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Unreachable leader", prompt: "Do the work.", cwd: repo, worktree: false })));
  assert.equal(lane.status, "running", "the lane itself is recorded even though its first brief could not be delivered");
  const conflict = refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/steer`, { text: "Go on." })), 409, "conflict");
  assert.match(conflict.error, /HUI is disconnected/u);
});

test("a lane names the worker sessions it has at work and takes over one of them by id", async () => {
  const records: Record<string, { parentId?: string; createdAt?: string }> = {};
  const longTitle = `Implement ${'the long work '.repeat(20)}`;
  const { handle, store, dir } = harness({
    sessionOf: async (id) => records[id],
    readSessions: async () => [
      { id: "worker-1", parentId: "leader-1", cwd: repo, status: "running", title: "Implement the cache split", updatedAt: "2026-12-15T10:05:00.000Z" },
      { id: "worker-long", parentId: "leader-1", cwd: repo, status: "waiting", title: longTitle, updatedAt: "2026-12-15T10:06:00.000Z" },
      { id: "nested-1", parentId: "worker-1", cwd: repo, status: "starting", title: "A nested worker", updatedAt: "2026-12-15T10:07:00.000Z" },
      { id: "worker-done", parentId: "leader-1", cwd: repo, status: "idle", title: "Settled attempt", updatedAt: "2026-12-15T10:08:00.000Z" },
      { id: "other-lane", parentId: "leader-9", cwd: repo, status: "running", title: "Another lane's worker", updatedAt: "2026-12-15T10:09:00.000Z" },
    ],
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Take over workers", prompt: "Do the work.", cwd: repo, worktree: false })));
  const leader = (await store.read()).lanes.find((each) => each.id === lane.id)!.leaderSessionId!;
  assert.equal(leader, "leader-1");
  records["worker-1"] = { parentId: leader, createdAt: "2026-12-15T10:04:00.000Z" };
  records["worker-long"] = { parentId: leader, createdAt: "2026-12-15T10:04:00.000Z" };
  records["nested-1"] = { parentId: "worker-1", createdAt: "2026-12-15T10:04:00.000Z" };
  records["worker-done"] = { parentId: leader, createdAt: "2026-12-15T10:04:00.000Z" };
  records["other-lane"] = { parentId: "leader-9" };

  const listed = await handle(request("GET", `/__hui/factory/lanes/${lane.id}/workers`));
  assert.equal(listed?.status, 200);
  expectSchema(FactoryLaneWorkersResponse, listed?.body);
  const workers = (listed!.body as FactoryLaneWorkersResponse).workers;
  assert.deepEqual(workers.map((worker) => worker.id), ["nested-1", "worker-long", "worker-1"],
    "the lane's live workers, a nested one included, newest first; a settled attempt and another lane's worker stay out");
  assert.deepEqual(workers.map((worker) => worker.status), ["starting", "waiting", "running"]);
  assert(workers.every((worker) => worker.title.length <= 120), "a worker row's title is clipped");
  assert(workers.some((worker) => worker.title.startsWith("Implement the long work")), "a clipped title keeps its head");

  // Taking a worker over pauses the lane and names that worker's own conversation.
  const taken = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/takeover`, { sessionId: "worker-1" }));
  assert.equal(taken?.status, 200);
  expectSchema(FactoryLaneTakeoverResponse, taken?.body);
  const takeover = taken!.body as FactoryLaneTakeoverResponse;
  assert.equal(takeover.lane.status, "paused");
  assert.equal(takeover.sessionId, "worker-1");
  assert.deepEqual(takeover.target, { kind: "session", id: "worker-1" });

  // A session the lane never held — another lane's worker, an unknown id — is refused.
  refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/takeover`, { sessionId: "other-lane" })), 409, "conflict");
  refused(await handle(request("POST", `/__hui/factory/lanes/${lane.id}/takeover`, { sessionId: "nobody" })), 409, "conflict");
  refused(await handle(request("GET", "/__hui/factory/lanes/missing/workers")), 404, "not-found");

  // A lane with no leader has no worker sessions to name.
  const leaderless = await store.createLane({
    title: "Leaderless", prompt: "No leader yet.", group: "default", repoDir: repo, cwd: repo,
    pipeline: await resolvePipeline({ configDir: dir, routeNames: [] }),
  });
  const none = await handle(request("GET", `/__hui/factory/lanes/${leaderless.id}/workers`));
  assert.equal(none?.status, 200);
  assert.deepEqual((none!.body as FactoryLaneWorkersResponse).workers, [], "a lane with no leader names no workers");
  refused(await handle(request("POST", `/__hui/factory/lanes/${leaderless.id}/takeover`, { sessionId: "worker-1" })), 409, "conflict");
});

test("draft-spec compiles a session through the injected compiler and drafts read back unclaimed", async () => {
  const calls: Array<{ sessionId: string }> = [];
  const { handle, store } = harness({
    draftSpec: async (input) => {
      calls.push(input);
      return { title: "Draft the login fix", spec: "# Draft the login fix\n\nDo it.", group: "ops" };
    },
  });
  const response = await handle(request("POST", "/__hui/factory/draft-spec", { sessionId: "sess-1" }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryDraftSpecResponse, response?.body);
  assert.deepEqual(response!.body, { title: "Draft the login fix", spec: "# Draft the login fix\n\nDo it.", group: "ops" });
  assert.deepEqual(calls, [{ sessionId: "sess-1" }]);
  assert.equal((await store.read()).lanes.length, 0, "drafting starts no lane");

  refused(await handle(request("POST", "/__hui/factory/draft-spec", {})), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/draft-spec", { sessionId: "   " })), 400, "invalid-request");
  refused(await handle(request("POST", "/__hui/factory/draft-spec", { sessionId: 7 })), 400, "invalid-request");

  const draft = await store.createDraft({ title: "Recorded draft", spec: "# Recorded", group: "default", sourceSessionId: "sess-1", pipeline: "default-sdlc", pool: "default" });
  const read = await handle(request("GET", `/__hui/factory/drafts/${draft.id}`));
  assert.equal(read?.status, 200);
  expectSchema(FactoryDraftResponse, read?.body);
  assert.deepEqual((read!.body as FactoryDraftResponse).draft, draft);
  const after = (await store.read()).drafts.find((each) => each.id === draft.id)!;
  assert.equal(after.status, "pending", "reading a draft neither claims nor dismisses it");
  assert.equal(after.claimedAt, undefined);
  refused(await handle(request("GET", "/__hui/factory/drafts/missing")), 404, "not-found");
});

test("the state snapshot lists pending drafts newest first without their full spec, and dismissing one settles it", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle, store } = harness({ now: () => new Date((clock += 1_000)) });

  const older = await store.createDraft({
    title: "Older draft",
    spec: "  First line\n\n\tSecond   line  ",
    group: "default",
    sourceSessionId: "sess-old",
  });
  const claimed = await store.createDraft({
    title: "Claimed draft",
    spec: "# Claimed\n\nAlready launched.",
    group: "default",
  });
  const launched = await handle(request("POST", "/__hui/factory/lanes", {
    draftId: claimed.id,
    cwd: repo,
    worktree: false,
  }));
  assert.equal(launched?.status, 200);

  const dismissedSeed = await store.createDraft({
    title: "Already dismissed",
    spec: "Dropped before snapshot.",
    group: "ops",
  });
  await store.dismissDraft({ draftId: dismissedSeed.id });

  const newer = await store.createDraft({
    title: "Newer draft",
    spec: `${"word ".repeat(80)}tail`,
    group: "ops",
    pipeline: "default-sdlc",
    pool: "default",
    sourceSessionId: "sess-new",
  });

  const snapshot = await handle(request("GET", "/__hui/factory/state"));
  assert.equal(snapshot?.status, 200);
  expectSchema(FactoryStateResponse, snapshot?.body);
  const state = snapshot!.body as FactoryStateResponse;
  assert.deepEqual(state.drafts.map((each) => each.id), [newer.id, older.id], "pending drafts arrive newest first, without claimed or dismissed ones");

  const [first, second] = state.drafts;
  assert.equal(first!.title, "Newer draft");
  assert.equal(first!.group, "ops");
  assert.equal(first!.pipeline, "default-sdlc");
  assert.equal(first!.pool, "default");
  assert.equal(first!.sourceSessionId, "sess-new");
  assert.equal(first!.createdAt, newer.createdAt);
  assert.ok(first!.preview.endsWith("…"), "a long spec is clipped with an ellipsis");
  assert.ok(first!.preview.length <= 241);
  assert.equal("spec" in first!, false, "the state snapshot never carries a draft's full spec");

  assert.equal(second!.title, "Older draft");
  assert.equal(second!.preview, "First line Second line");
  assert.equal(second!.group, "default");
  assert.equal(second!.sourceSessionId, "sess-old");
  assert.equal("pipeline" in second!, false);
  assert.equal("pool" in second!, false);
  assert.equal("spec" in second!, false);

  // Dismissing a pending draft settles it, removes it from the snapshot, and is idempotent on repeat.
  const firstDismiss = await handle(request("POST", `/__hui/factory/drafts/${older.id}/dismiss`, {}));
  assert.equal(firstDismiss?.status, 200);
  expectSchema(FactoryDraftResponse, firstDismiss?.body);
  const settled = (firstDismiss!.body as FactoryDraftResponse).draft;
  assert.equal(settled.id, older.id);
  assert.equal(settled.status, "dismissed");
  assert.ok(settled.dismissedAt);

  const afterDismiss = (await handle(request("GET", "/__hui/factory/state")))!.body as FactoryStateResponse;
  assert.deepEqual(afterDismiss.drafts.map((each) => each.id), [newer.id], "a dismissed draft disappears from the state snapshot");

  const secondDismiss = await handle(request("POST", `/__hui/factory/drafts/${older.id}/dismiss`, {}));
  assert.equal(secondDismiss?.status, 200);
  expectSchema(FactoryDraftResponse, secondDismiss?.body);
  assert.equal((secondDismiss!.body as FactoryDraftResponse).draft.dismissedAt, settled.dismissedAt, "dismissing twice keeps the original dismissedAt");

  // Unknown -> 404, claimed -> 409, wrong method -> 405.
  refused(await handle(request("POST", "/__hui/factory/drafts/missing/dismiss", {})), 404, "not-found");
  refused(await handle(request("POST", `/__hui/factory/drafts/${claimed.id}/dismiss`, {})), 409, "conflict");
  refused(await handle(request("GET", `/__hui/factory/drafts/${newer.id}/dismiss`)), 405, "method-not-allowed");
});

test("draft-spec maps an unknown session to 404 and a compiler failure to a 400 draft-failed", async () => {
  const unknown = harness({
    draftSpec: async ({ sessionId }) => { throw new FactoryNotFoundError(`Unknown session: ${sessionId}`); },
  });
  refused(await unknown.handle(request("POST", "/__hui/factory/draft-spec", { sessionId: "missing" })), 404, "not-found");
  const failing = harness({
    draftSpec: async () => { throw new DraftSpecError("no_utility_model", "no utility model is configured (Settings → Models → Utility)"); },
  });
  const body = refused(await failing.handle(request("POST", "/__hui/factory/draft-spec", { sessionId: "sess-1" })), 400, "draft-failed");
  assert.equal(body.error, "Could not draft: no utility model is configured (Settings → Models → Utility)");
});

test("the follow-ups route aggregates every lane's follow-ups, promoted first, narrowed by group", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle, store } = harness({ now: () => new Date((clock += 1_000)) });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Fix login", prompt: "Fix it.", cwd: repo, worktree: false })));
  const other = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Ops lane", prompt: "Ops.", cwd: repo, worktree: false, group: "ops" })));
  const promoted = await store.recordFollowup({ laneId: lane.id, title: "Promoted later", problem: "Filed elsewhere." });
  await store.promoteFollowup({ followupId: promoted.id, promotedTo: "task-1" });
  const open = await store.recordFollowup({ laneId: lane.id, title: "Still open", problem: "Nobody settled it.", severity: "nit", files: ["src/views/login.ts"] });
  const ops = await store.recordFollowup({ laneId: other.id, title: "Ops follow-up", problem: "Rotate the token." });

  const all = await handle(request("GET", "/__hui/factory/followups"));
  assert.equal(all?.status, 200);
  expectSchema(FactoryFollowupListResponse, all?.body);
  const list = (all!.body as FactoryFollowupListResponse).followups;
  assert.deepEqual(list.map((entry) => entry.id), [promoted.id, ops.id, open.id], "the promoted one first, then open ones newest first");
  assert.equal(list[0]!.laneTitle, "Fix login");
  assert.equal(list[0]!.promoted, true);
  assert.equal(list[0]!.promotedTo, "task-1");
  assert.deepEqual(list[2]!.files, ["src/views/login.ts"]);
  assert.equal(list[1]!.group, "ops");

  const narrowed = await handle(request("GET", "/__hui/factory/followups", undefined, { query: { group: "ops" } }));
  assert.equal(narrowed?.status, 200);
  expectSchema(FactoryFollowupListResponse, narrowed?.body);
  assert.deepEqual((narrowed!.body as FactoryFollowupListResponse).followups.map((entry) => entry.id), [ops.id]);

  const unknownGroup = await handle(request("GET", "/__hui/factory/followups", undefined, { query: { group: "ghost" } }));
  assert.equal(unknownGroup?.status, 200, "an unknown group is not an error");
  assert.deepEqual((unknownGroup!.body as FactoryFollowupListResponse).followups, []);
});

test("the outcomes route aggregates the ledger's lanes per pipeline and stage, narrowed by group", async () => {
  const { handle, store } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Looping lane", prompt: "Do the work.", cwd: repo, worktree: false })));
  // Plan and implement pass, then verify goes red and loops back to implement one time.
  await store.completeStage({ laneId: lane.id, outcome: "passed", summary: "planned" });
  await store.completeStage({ laneId: lane.id, outcome: "passed", summary: "implemented" });
  await store.completeStage({ laneId: lane.id, outcome: "failed", summary: "two checks red", failure: "npm test exited 1" });
  await store.recordArtifact({ laneId: lane.id, kind: "note", label: "Tier 2 Arena comparison: split", content: "Two candidates split." });
  const escalated = await store.escalate({ laneId: lane.id, reason: "Needs the operator." });
  const other = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Ops lane", prompt: "Ops.", cwd: repo, worktree: false, group: "ops" })));

  const all = await handle(request("GET", "/__hui/factory/outcomes"));
  assert.equal(all?.status, 200);
  expectSchema(FactoryOutcomesResponse, all?.body);
  const outcomes = all!.body as FactoryOutcomesResponse;
  assert.equal(outcomes.lanes, 2);
  assert.equal(outcomes.loopBacks, 1);
  assert.equal(outcomes.loopBacksPerLane, 0.5);
  assert.equal(outcomes.escalations, 1);
  assert.equal(outcomes.escalatedLanes, 1);
  assert.equal(outcomes.escalationRate, 0.5, "one of the two lanes raised the card");
  assert.equal(outcomes.verifyAttempts, 1);
  assert.equal(outcomes.verifyFailed, 1);
  assert.equal(outcomes.verifyRedRate, 1);
  assert.equal(outcomes.arenaSplits, 1);
  assert.equal(outcomes.arenaWinners, 0);
  assert.equal(outcomes.pipelines.length, 1, "both lanes run the built-in pipeline");
  const row = outcomes.pipelines[0]!;
  assert.equal(row.pipeline, "default-sdlc");
  assert.equal(row.lanes, 2);
  assert.equal(row.escalatedLanes, 1);
  assert.equal(row.escalationRate, 0.5);
  assert.equal(row.stages.find((stage) => stage.stageId === "verify")!.failed, 1);
  assert.equal(row.stages.find((stage) => stage.stageId === "implement")!.attempts, 2, "the loop-back began a second implement attempt");

  const narrowed = await handle(request("GET", "/__hui/factory/outcomes", undefined, { query: { group: "ops" } }));
  assert.equal(narrowed?.status, 200);
  expectSchema(FactoryOutcomesResponse, narrowed?.body);
  const ops = narrowed!.body as FactoryOutcomesResponse;
  assert.equal(ops.lanes, 1);
  assert.equal(ops.loopBacks, 0);
  assert.equal(ops.loopBacksPerLane, 0);
  assert.equal(ops.escalations, 0);
  assert.equal(ops.escalatedLanes, 0);
  assert.equal(ops.escalationRate, 0, "the ops lane raised no card: 0% escalated, not absent");
  assert.equal(ops.arenaSplits, 0);
  assert.equal(ops.verifyAttempts, 0);
  assert.equal(ops.verifyRedRate, undefined, "a lane that never ran verify has no verify red rate at all");
  assert.equal(ops.pipelines[0]!.stages.find((stage) => stage.stageId === "plan")!.attempts, 1, "the ops lane is still planning");
  assert.equal((await store.read()).lanes.find((each) => each.id === other.id)!.status, "running", "reading outcomes moves nothing");

  const unknown = await handle(request("GET", "/__hui/factory/outcomes", undefined, { query: { group: "ghost" } }));
  assert.equal(unknown?.status, 200, "an unknown group is not an error");
  assert.equal((unknown!.body as FactoryOutcomesResponse).lanes, 0);
  assert.deepEqual((unknown!.body as FactoryOutcomesResponse).pipelines, []);
  assert.equal((unknown!.body as FactoryOutcomesResponse).verifyRedRate, undefined);
  assert.equal(escalated.kind, "escalation");
});

test("promoting, dismissing and assigning a follow-up answer the follow-up and its lane", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle, store } = harness({ now: () => new Date((clock += 1_000)) });
  const origin = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Origin", prompt: "Do the work.", cwd: repo, worktree: false })));
  const target = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Target", prompt: "Take more work.", cwd: repo, worktree: false })));
  const promoteMe = await store.recordFollowup({ laneId: origin.id, title: "Promote me", problem: "Belongs elsewhere." });
  const dismissMe = await store.recordFollowup({ laneId: origin.id, title: "Dismiss me", problem: "Not now." });
  const assignMe = await store.recordFollowup({ laneId: origin.id, title: "Assign me", problem: "Hand the work over." });

  const promotedResponse = await handle(request("POST", `/__hui/factory/followups/${promoteMe.id}/promote`, {}));
  assert.equal(promotedResponse?.status, 200);
  expectSchema(FactoryFollowupResponse, promotedResponse?.body);
  assert.equal((promotedResponse!.body as FactoryFollowupResponse).followup.status, "promoted");
  const promotedAgain = await handle(request("POST", `/__hui/factory/followups/${promoteMe.id}/promote`, {}));
  assert.equal(promotedAgain?.status, 200, "a resend of the promotion is idempotent");
  assert.equal((promotedAgain!.body as FactoryFollowupResponse).followup.status, "promoted");

  const dismissedResponse = await handle(request("POST", `/__hui/factory/followups/${dismissMe.id}/dismiss`, {}));
  assert.equal(dismissedResponse?.status, 200);
  expectSchema(FactoryFollowupResponse, dismissedResponse?.body);
  assert.equal((dismissedResponse!.body as FactoryFollowupResponse).followup.status, "dismissed");
  refused(await handle(request("POST", `/__hui/factory/followups/${promoteMe.id}/dismiss`, {})), 409, "conflict");

  const assignedResponse = await handle(request("POST", `/__hui/factory/followups/${assignMe.id}/assign`, { lane: target.id }));
  assert.equal(assignedResponse?.status, 200);
  expectSchema(FactoryFollowupAssignResponse, assignedResponse?.body);
  const assigned = assignedResponse!.body as FactoryFollowupAssignResponse;
  assert.equal(assigned.followup.assignedTo, target.id);
  assert.equal(assigned.lane?.id, target.id);
  assert.equal(assigned.followup.status, "open", "assigning hands the work over without settling the follow-up");

  refused(await handle(request("POST", "/__hui/factory/followups/missing/promote", {})), 404, "not-found");
  refused(await handle(request("POST", "/__hui/factory/followups/missing/dismiss", {})), 404, "not-found");
  refused(await handle(request("POST", "/__hui/factory/followups/missing/assign", { lane: target.id })), 404, "not-found");
  refused(await handle(request("POST", `/__hui/factory/followups/${assignMe.id}/assign`, { lane: "missing" })), 404, "not-found");

  const closable = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Closing", prompt: "Close soon.", cwd: repo, worktree: false })));
  assert.equal((await handle(request("POST", `/__hui/factory/lanes/${closable.id}/close`, {})))?.status, 200);
  refused(await handle(request("POST", `/__hui/factory/followups/${assignMe.id}/assign`, { lane: closable.id })), 409, "conflict");
});

test("assigning a follow-up to a running lane steers its leader now, and an unsteerable lane still takes the assignment", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const deliveries: Array<{ sessionId: string; text: string }> = [];
  const { handle, store } = harness({
    now: () => new Date((clock += 1_000)),
    deliver: async (sessionId, text) => {
      deliveries.push({ sessionId, text });
      return "sent";
    },
  });
  const origin = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Origin", prompt: "Do the work.", cwd: repo, worktree: false })));
  const target = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Target", prompt: "Take more work.", cwd: repo, worktree: false })));
  const followup = await store.recordFollowup({ laneId: origin.id, title: "Cover the retry path", problem: "The retry path has no test." });
  const before = deliveries.length;

  const response = await handle(request("POST", `/__hui/factory/followups/${followup.id}/assign`, { lane: target.id }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryFollowupAssignResponse, response?.body);
  const assigned = response!.body as FactoryFollowupAssignResponse;
  assert.equal(assigned.followup.assignedTo, target.id);
  assert.equal(deliveries.length, before + 1, "the lane's leader hears about the assignment now, not only in its next brief");
  const steer = deliveries.at(-1)!;
  assert.equal(steer.sessionId, target.leaderSessionId, "the steer goes into the lane's own leader conversation");
  assert.match(steer.text, /operator/u);
  assert.ok(steer.text.includes(target.id), `the steer names the lane: ${steer.text}`);
  assert.ok(steer.text.includes(followup.id), `the steer names the follow-up: ${steer.text}`);
  assert.ok(steer.text.includes("Cover the retry path"), `the steer names the follow-up's title: ${steer.text}`);
  assert.ok(steer.text.includes("The retry path has no test."), `the steer names the follow-up's problem: ${steer.text}`);

  // A lane with no leader conversation cannot be steered: the assignment is still recorded and the route answers it.
  const leaderless = await store.createLane({ title: "Leaderless", prompt: "No leader yet.", repoDir: repo, cwd: repo, pipeline: target.pipeline });
  const forLeaderless = await store.recordFollowup({ laneId: origin.id, title: "Hand it to the leaderless lane", problem: "Nobody is listening." });
  const unsteerable = await handle(request("POST", `/__hui/factory/followups/${forLeaderless.id}/assign`, { lane: leaderless.id }));
  assert.equal(unsteerable?.status, 200, "a steer that cannot reach a leader never fails the assignment");
  expectSchema(FactoryFollowupAssignResponse, unsteerable?.body);
  assert.equal((unsteerable!.body as FactoryFollowupAssignResponse).followup.assignedTo, leaderless.id);
  assert.equal(deliveries.length, before + 1, "nothing was delivered for the leaderless lane");
  assert.equal((await store.read()).followups.find((each) => each.id === forLeaderless.id)?.assignedTo, leaderless.id);

  // A paused lane is not steered: the leader only hears about the assignment in the lane's next brief.
  const pausable = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Paused target", prompt: "Pause me.", cwd: repo, worktree: false })));
  assert.equal((await handle(request("POST", `/__hui/factory/lanes/${pausable.id}/pause`, {})))?.status, 200);
  const forPaused = await store.recordFollowup({ laneId: origin.id, title: "Wait for the next brief", problem: "The lane is paused." });
  const beforePaused = deliveries.length;
  const pausedAssign = await handle(request("POST", `/__hui/factory/followups/${forPaused.id}/assign`, { lane: pausable.id }));
  assert.equal(pausedAssign?.status, 200, "a paused lane still takes the assignment");
  expectSchema(FactoryFollowupAssignResponse, pausedAssign?.body);
  assert.equal((pausedAssign!.body as FactoryFollowupAssignResponse).followup.assignedTo, pausable.id);
  assert.equal(deliveries.length, beforePaused, "a paused lane's leader is not woken by the assignment");
  assert.equal((await store.read()).followups.find((each) => each.id === forPaused.id)?.assignedTo, pausable.id, "the assignment is recorded on the paused lane");

  // A leader conversation that refuses the steer leaves the assignment as recorded too.
  const refusing = harness({
    now: () => new Date((clock += 1_000)),
    deliver: async () => { throw new SessionBusyError("the leader conversation is gone"); },
  });
  const refusingOrigin = createdLane(await refusing.handle(request("POST", "/__hui/factory/lanes", { title: "Refusing origin", prompt: "Do the work.", cwd: repo, worktree: false })));
  const refusingTarget = createdLane(await refusing.handle(request("POST", "/__hui/factory/lanes", { title: "Refusing target", prompt: "Take more work.", cwd: repo, worktree: false })));
  const refusedFollowup = await refusing.store.recordFollowup({ laneId: refusingOrigin.id, title: "Still recorded", problem: "The steer will fail." });
  const refusedSteer = await refusing.handle(request("POST", `/__hui/factory/followups/${refusedFollowup.id}/assign`, { lane: refusingTarget.id }));
  assert.equal(refusedSteer?.status, 200, "a refused steer is swallowed rather than failing the assignment");
  expectSchema(FactoryFollowupAssignResponse, refusedSteer?.body);
  assert.equal((refusedSteer!.body as FactoryFollowupAssignResponse).followup.assignedTo, refusingTarget.id);
});

test("assigning a follow-up without a lane starts one from it and hands the follow-up to it", async () => {
  let clock = Date.parse("2026-03-01T12:00:00.000Z");
  const { handle, store } = harness({ now: () => new Date((clock += 1_000)) });
  const origin = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Origin", prompt: "Do the work.", cwd: repo, worktree: false, group: "ops" })));
  const followup = await store.recordFollowup({ laneId: origin.id, title: "Extract the parser", problem: "The parser is too large.", severity: "nit", files: ["src/parse.ts"] });

  const response = await handle(request("POST", `/__hui/factory/followups/${followup.id}/assign`, {}));
  assert.equal(response?.status, 200);
  expectSchema(FactoryFollowupAssignResponse, response?.body);
  const assigned = response!.body as FactoryFollowupAssignResponse;
  assert.ok(assigned.lane, "the new lane is answered");
  assert.notEqual(assigned.lane!.id, origin.id);
  assert.equal(assigned.lane!.title, "Extract the parser");
  assert.equal(assigned.lane!.group, "ops");
  assert.equal(assigned.lane!.repoDir, repo);
  assert.match(assigned.lane!.prompt, /The parser is too large\./u);
  assert.match(assigned.lane!.prompt, /src\/parse\.ts/u);
  assert.equal(assigned.followup.assignedTo, assigned.lane!.id);
  assert.equal(assigned.followup.promoted, true);
  assert.equal(assigned.followup.promotedTo, assigned.lane!.id);
  assert.equal(assigned.followup.status, "promoted");

  // A pipeline the factory cannot resolve maps like the lanes route and leaves the follow-up untouched.
  const other = await store.recordFollowup({ laneId: origin.id, title: "Needs a pipeline", problem: "Ship it." });
  refused(await handle(request("POST", `/__hui/factory/followups/${other.id}/assign`, { pipeline: "ghost" })), 400, "pipeline-invalid");
  const after = (await store.read()).followups.find((each) => each.id === other.id)!;
  assert.equal(after.assignedTo, undefined);
  assert.equal(after.status, "open");
  refused(await handle(request("POST", "/__hui/factory/followups/missing/assign", {})), 404, "not-found");
});

test("General Chief's route ensures one conversation, answers its bounded digest and is idempotent", async () => {
  const { handle, store, conversations } = harness();
  const created = await handle(request("POST", "/__hui/factory/chief"));
  assert.equal(created?.status, 200);
  expectSchema(FactoryChiefResponse, created?.body);
  const first = created!.body as FactoryChiefResponse;
  assert.equal(first.created, true, "the call that made the conversation says so");
  assert.deepEqual(conversations, [first.sessionId], "the conversation was made through the ordinary session path");
  assert.equal(first.context.revision, (await store.read()).revision, "the digest reads the store as it stands");
  assert.match(first.context.text, /^# General Chief/u, "the digest opens with Chief's own heading");
  assert.deepEqual(first.context.lanes, []);
  assert.deepEqual(first.context.decisions, { open: 0, cards: [] });
  assert.deepEqual(first.context.memory, []);

  // A second call answers the same conversation and creates nothing: a reopen, a restart or a second POST share it.
  const again = await handle(request("POST", "/__hui/factory/chief", { ignored: "a body changes nothing" }));
  assert.equal(again?.status, 200);
  expectSchema(FactoryChiefResponse, again?.body);
  const second = again!.body as FactoryChiefResponse;
  assert.equal(second.created, false);
  assert.equal(second.sessionId, first.sessionId);
  assert.deepEqual(conversations, [first.sessionId], "the conversation creator ran once");

  // A record whose session was deleted is replaced: the gateway creates a new conversation and records that one.
  const replaced = harness({ sessionExists: async () => false });
  const firstAgain = (await replaced.handle(request("POST", "/__hui/factory/chief")))!.body as FactoryChiefResponse;
  const remade = (await replaced.handle(request("POST", "/__hui/factory/chief")))!.body as FactoryChiefResponse;
  assert.equal(remade.created, true, "a record whose session is gone is replaced rather than answered");
  assert.notEqual(remade.sessionId, firstAgain.sessionId);
  assert.equal(replaced.conversations.length, 2);

  // Nothing here prompts the conversation, and the route reads no body: only its own method answers.
  refused(await handle(request("GET", "/__hui/factory/chief")), 405, "method-not-allowed");
});

test("the Agent Crew route answers the lanes in hand, their attempts and the live session joined to one", async () => {
  const { handle, memoryDir } = harness({
    readSessions: async () => [{
      id: "sub-1",
      parentId: "parent-1",
      cwd: repo,
      status: "running",
      title: "factory-plan · attempt 1",
      updatedAt: "2026-01-02T00:00:00.000Z",
    }],
    usage: (sessionId) => (sessionId === "sub-1" ? { contextUsed: 1200, contextWindow: 200_000, contextParts: [] } : undefined),
  });

  const empty = await handle(request("GET", "/__hui/factory/crew"));
  assert.equal(empty?.status, 200);
  expectSchema(FactoryCrewResponse, empty?.body);
  assert.deepEqual(empty!.body as FactoryCrewResponse, { lanes: [], counts: { lanes: 0, subagents: 0, running: 0 } });

  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Live lane", prompt: "Run it.", cwd: repo, worktree: false })));
  const response = await handle(request("GET", "/__hui/factory/crew"));
  assert.equal(response?.status, 200);
  expectSchema(FactoryCrewResponse, response?.body);
  const crew = response!.body as FactoryCrewResponse;
  assert.deepEqual(crew.counts, { lanes: 1, subagents: 1, running: 1 });
  assert.equal(crew.lanes.length, 1);
  const drawn = crew.lanes[0]!;
  assert.equal(drawn.id, lane.id);
  assert.equal(drawn.title, "Live lane");
  assert.equal(drawn.status, "running");
  assert.equal(drawn.group, "default");
  assert.equal(drawn.leader.id, lane.id);
  assert.equal(drawn.leader.laneId, lane.id);
  assert.equal(drawn.leader.status, "running");
  assert.equal(drawn.leader.stage, "plan");
  assert.equal(drawn.leader.worker, "box");
  assert.equal(drawn.leader.visits, 1);
  assert.equal(drawn.memory, undefined, "a repository with no memory file carries no badge");
  assert.equal(drawn.leader.memory, undefined);

  const row = drawn.subagents[0]!;
  assert.equal(row.laneId, lane.id);
  assert.equal(row.stage, "plan");
  assert.equal(row.role, "factory-plan");
  assert.equal(row.attempt, 1);
  assert.equal(row.status, "running");
  assert.equal(row.sessionId, "sub-1", "the live subagent session is joined to its attempt");
  assert.deepEqual(row.context, { used: 1200, window: 200_000 });
  assert.equal(row.label, "factory-plan · attempt 1");
  for (const hidden of ["prompt", "transcript", "report"]) assert.equal(hidden in row, false, `a crew row carries no ${hidden}`);

  // Once the repository has a memory file, its badge rides on the lane and on its leader row.
  await appendMemoryNotes({ dir: memoryDir, repo, notes: ["The verify node proved npm run typecheck is enough."] });
  const badged = ((await handle(request("GET", "/__hui/factory/crew")))!.body as FactoryCrewResponse).lanes[0]!;
  const key = (await readProjectMemory({ dir: memoryDir, repo })).repo;
  assert.equal(badged.memory?.repo, key, "the badge names the key the repository's memory file is filed under");
  assert.equal(badged.memory?.bytes, Buffer.byteLength(await readFile(join(memoryDir, `${key}.md`), "utf8"), "utf8"));
  assert.ok(badged.memory?.updatedAt);
  assert.deepEqual(badged.leader.memory, badged.memory, "the badge is the same on the lane and on its leader row");

  refused(await handle(request("POST", "/__hui/factory/crew")), 405, "method-not-allowed");
});

test("a lane's response projects its running attempt's live context, and projects nothing when its session reported none", async () => {
  const records = [{
    id: "worker-1",
    parentId: "parent-1",
    cwd: repo,
    status: "running",
    title: "factory-plan · attempt 1",
    updatedAt: "2026-01-02T00:00:00.000Z",
  }];
  const reported = {
    contextUsed: 43_000,
    contextWindow: 200_000,
    contextParts: [
      { id: "system", label: "System prompt", tokens: 4_000 },
      { id: "conversation", label: "Conversation", tokens: 18_000 },
    ],
  };
  const { handle, store } = harness({
    readSessions: async () => records,
    usage: (sessionId) => (sessionId === "worker-1" ? reported : undefined),
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Live context", prompt: "Do it.", cwd: repo, worktree: false })));

  const detail = ((await handle(request("GET", `/__hui/factory/lanes/${lane.id}`)))!.body as FactoryLaneResponse).lane;
  const running = detail.stageRuns.find((each) => each.status === "running")!;
  assert.equal(running.contextUsed, 43_000, "the running attempt reports what its own session measured");
  assert.equal(running.contextWindow, 200_000);
  assert.deepEqual(running.contextParts, reported.contextParts);

  // Projected, never written: the ledger keeps no report for an attempt whose session has not reported done.
  const stored = (await store.read()).lanes.find((each) => each.id === lane.id)!;
  const storedRun = stored.stageRuns.find((each) => each.status === "running")!;
  assert.equal(storedRun.contextUsed, undefined);
  assert.equal(storedRun.contextWindow, undefined);
  assert.equal(storedRun.contextParts, undefined);

  // A session that reported no context projects none: the run keeps no report rather than a derived one.
  const silent = harness({
    readSessions: async () => records,
    usage: () => undefined,
  });
  const silentLane = createdLane(await silent.handle(request("POST", "/__hui/factory/lanes", { title: "No context", prompt: "Do it.", cwd: repo, worktree: false })));
  const silentDetail = ((await silent.handle(request("GET", `/__hui/factory/lanes/${silentLane.id}`)))!.body as FactoryLaneResponse).lane;
  const silentRun = silentDetail.stageRuns.find((each) => each.status === "running")!;
  assert.equal(silentRun.contextUsed, undefined);
  assert.equal(silentRun.contextWindow, undefined);
  assert.equal(silentRun.contextParts, undefined);
});

test("a project memory file is written by the store's sink from accepted notes and answered by the memory route", async () => {
  const { handle, store, memoryDir } = harness();
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Learns something", prompt: "Do it.", cwd: repo, worktree: false })));
  const note = "The login form re-renders on every keystroke; the fix belongs in the controller.";
  await store.completeStage({
    laneId: lane.id,
    outcome: "passed",
    summary: "plan done",
    manifest: { node: "plan", attempt: 1, status: "ok", summary: "planned it", artifacts: [], memory_notes: [note] },
  });

  // The repository's memory, asked for by its encoded directory path, answers the repository that has memory.
  const response = await handle(request("GET", `/__hui/factory/memory/${encodeURIComponent(repo)}`));
  assert.equal(response?.status, 200);
  expectSchema(FactoryProjectMemoryResponse, response?.body);
  const memory = response!.body as FactoryProjectMemoryResponse;
  assert.match(memory.text, /^<!-- repo: /u, "the file opens with the repository it belongs to");
  assert.ok(memory.text.includes(note), "the note the node was credited with is in the file");
  assert.equal(memory.bytes, Buffer.byteLength(memory.text, "utf8"));
  assert.ok(memory.updatedAt);
  assert.equal(memory.repo, (await readProjectMemory({ dir: memoryDir, repo })).repo, "the answer names the key the memory module files the repository under");
  assert.equal(await exists(join(memoryDir, `${memory.repo}.md`)), true, "the store's sink wrote the file the answer names");

  // A directory path whose slashes arrive literally reads the same repository's memory.
  const literal = await handle(request("GET", `/__hui/factory/memory/${repo}`));
  assert.equal(literal?.status, 200);
  assert.equal((literal!.body as FactoryProjectMemoryResponse).text, memory.text);

  // The key the answer hands out is the file's own key, so reading by it answers the same memory.
  const byKey = await handle(request("GET", `/__hui/factory/memory/${encodeURIComponent(memory.repo)}`));
  assert.equal(byKey?.status, 200, "a lookup by the key the answer hands out finds its own file");
  expectSchema(FactoryProjectMemoryResponse, byKey?.body);
  const keyed = byKey!.body as FactoryProjectMemoryResponse;
  assert.equal(keyed.repo, memory.repo);
  assert.equal(keyed.text, memory.text);
  assert.equal(keyed.bytes, memory.bytes);
  assert.equal(keyed.updatedAt, memory.updatedAt);

  // An `owner/name` answers the key its own file is filed under, and that key reads the same memory back.
  await appendMemoryNotes({ dir: memoryDir, repo: "owner/name", notes: ["Two groups in one repository share one file."] });
  const byName = await handle(request("GET", `/__hui/factory/memory/${encodeURIComponent("owner/name")}`));
  assert.equal(byName?.status, 200);
  expectSchema(FactoryProjectMemoryResponse, byName?.body);
  const named = byName!.body as FactoryProjectMemoryResponse;
  assert.match(named.text, /Two groups in one repository share one file\./u);
  assert.equal(named.repo, (await readProjectMemory({ dir: memoryDir, repo: "owner/name" })).repo);
  const namedByKey = await handle(request("GET", `/__hui/factory/memory/${encodeURIComponent(named.repo)}`));
  assert.equal(namedByKey?.status, 200);
  assert.equal((namedByKey!.body as FactoryProjectMemoryResponse).text, named.text);

  // A repository that never had a file, and a slug that never had one, are both a 404.
  const unknown = refused(await handle(request("GET", `/__hui/factory/memory/${encodeURIComponent(join(root, "never-memorised"))}`)), 404, "not-found");
  assert.match(unknown.error, /No project memory/u);
  refused(await handle(request("GET", "/__hui/factory/memory/owner-repo")), 404, "not-found");

  // A literal two-segment path reaches the memory handler instead of falling through to the generic 404, and a
  // repository that has no memory is refused with the factory's own code and message — never mistaken for the
  // one-segment file another repository's name keys.
  const twoSegments = refused(await handle(request("GET", "/__hui/factory/memory/owner/repo")), 404, "not-found");
  assert.match(twoSegments.error, /No project memory/u);

  const wrongMethod = await handle(request("PUT", "/__hui/factory/memory/owner-repo"));
  assert.equal(wrongMethod?.status, 405);
  expectSchema(FactoryError, wrongMethod?.body);
  assert.equal((wrongMethod!.body as FactoryError).code, "method-not-allowed");
});

test("General Chief, the crew and the memory file answer their own status with Labs on and 409 naming labs.factory with it off", async () => {
  const on = harness();
  assert.equal((await on.handle(request("POST", "/__hui/factory/chief")))?.status, 200);
  assert.equal((await on.handle(request("GET", "/__hui/factory/crew")))?.status, 200);
  // A repository with no memory file is a 404 with the factory's own code, never the disabled gate.
  const missing = refused(await on.handle(request("GET", "/__hui/factory/memory/owner-repo")), 404, "not-found");
  assert.match(missing.error, /No project memory/u);
  assert.equal(missing.code === "factory-disabled", false, "the enabled gate never answers factory-disabled");

  const off = harness({ settings: dormant });
  for (const [method, path] of [
    ["POST", "/__hui/factory/chief"],
    ["GET", "/__hui/factory/crew"],
    ["GET", "/__hui/factory/memory/owner-repo"],
  ] as const) {
    const body = refused(await off.handle(request(method, path, {})), 409, "factory-disabled");
    assert.match(body.error, /labs\.factory/u, `${method} ${path} names the setting`);
  }
  assert.deepEqual(off.conversations, [], "the gate answers before the path is read, so Chief opens no conversation");
});

test("answering a card whose option names a GitHub step reads the pull request back and hands the lane the instruction", async () => {
  const calls: Array<{ prUrl: string }> = [];
  let result: { ok: true; state: string; draft: boolean; merged: boolean } | { ok: false; error: string } = {
    ok: true, state: "OPEN", draft: true, merged: false,
  };
  const { handle, store, leaderPrompts } = harness({ github: { observe: async (input) => { calls.push({ ...input }); return result; } } });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Merge the PR", prompt: "Ship it.", cwd: repo, worktree: false })));
  const prUrl = "https://github.com/acme/widgets/pull/42";
  await store.recordArtifact({ laneId: lane.id, kind: "pr", label: "Pull request", href: prUrl });
  const card = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: lane.id,
    kind: "escalation",
    impact: { headline: "Merge the pull request?", detail: "Green and approved." },
    options: [
      { id: "approve-merge", label: "Approve and merge", recommended: true, action: "merge" },
      { id: "keep-waiting", label: "Keep waiting" },
    ],
  });
  const promptsBefore = leaderPrompts.length;

  const response = await handle(request("POST", `/__hui/factory/decisions/${card.id}/answer`, { optionId: "approve-merge" }));
  assert.equal(response?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, response?.body);
  const body = response!.body as FactoryAnswerDecisionResponse;
  assert.deepEqual(calls, [{ prUrl }], "the gateway only reads the lane\x27s pull request");
  assert.deepEqual(body.action, {
    action: "merge", ok: true, prUrl, pullRequest: "acme/widgets#42", state: "OPEN", draft: true, merged: false,
  });
  assert.equal(body.lane.status, "running", "the lane decides how to merge with this repository\x27s own procedure");
  assert.equal(body.delivery?.delivered, true, "the answer reaches the lane\x27s leader as a stage brief");
  assert.equal(leaderPrompts.length, promptsBefore + 1);
  assert.ok(
    leaderPrompts[leaderPrompts.length - 1]!.includes("GitHub step: the operator approved merging acme/widgets#42."),
    "the brief carries the instruction the lane performs",
  );
  assert.ok(leaderPrompts[leaderPrompts.length - 1]!.includes("GitHub reports it OPEN (still a draft)."));

  // A pull request GitHub already reports merged settles the lane at once, with no stage brief.
  const second = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Merge the PR too", prompt: "Ship it too.", cwd: repo, worktree: false })));
  await store.recordArtifact({ laneId: second.id, kind: "pr", label: "Pull request", href: prUrl });
  const mergedCard = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: second.id,
    kind: "escalation",
    impact: { headline: "Merge it?", detail: "Green." },
    options: [{ id: "approve-merge", label: "Approve and merge", recommended: true, action: "merge" }],
  });
  result = { ok: true, state: "MERGED", draft: false, merged: true };
  const mergedBody = await handle(request("POST", `/__hui/factory/decisions/${mergedCard.id}/answer`, { optionId: "approve-merge" }));
  assert.equal(mergedBody?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, mergedBody?.body);
  const mergedAnswer = mergedBody!.body as FactoryAnswerDecisionResponse;
  assert.equal(mergedAnswer.action?.merged, true);
  assert.equal(mergedAnswer.lane.status, "closed", "a pull request GitHub already reports merged settles the lane at once");
  assert.equal(mergedAnswer.delivery?.delivered, false, "a merged pull request sends no stage brief");
  assert.match(mergedAnswer.delivery?.error ?? "", /closed the lane/u, "the answer says what the gateway did with the merge");

  // A read that failed is reported in the same shape, and the instruction still goes out.
  const third = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Refused read", prompt: "Ship it now.", cwd: repo, worktree: false })));
  await store.recordArtifact({ laneId: third.id, kind: "pr", label: "Pull request", href: prUrl });
  const unreadableCard = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: third.id,
    kind: "escalation",
    impact: { headline: "Merge it?", detail: "Green." },
    options: [{ id: "approve-merge", label: "Approve and merge", recommended: true, action: "merge" }],
  });
  result = { ok: false, error: "Could not resolve to a PullRequest with the number of 42." };
  const unreadableBody = await handle(request("POST", `/__hui/factory/decisions/${unreadableCard.id}/answer`, { optionId: "approve-merge" }));
  assert.equal(unreadableBody?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, unreadableBody?.body);
  const unreadableAnswer = unreadableBody!.body as FactoryAnswerDecisionResponse;
  assert.equal(unreadableAnswer.decision.status, "answered");
  assert.equal(unreadableAnswer.action?.ok, false);
  assert.match(unreadableAnswer.action?.error ?? "", /Could not resolve to a PullRequest/u);
  assert.equal(unreadableAnswer.delivery?.delivered, true, "an unreadable pull request leaves the lane resuming as usual");

  // A structured answers payload resolves the same option by its selected label and reads the pull request too.
  const fourth = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Ready the PR", prompt: "Ship it please.", cwd: repo, worktree: false })));
  await store.recordArtifact({ laneId: fourth.id, kind: "pr", label: "Pull request", href: prUrl });
  const structuredCard = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: fourth.id,
    kind: "escalation",
    impact: { headline: "Mark the pull request ready?", detail: "Green and approved." },
    options: [
      { id: "approve-merge", label: "Approve and merge", recommended: true, action: "mark-ready" },
      { id: "keep-waiting", label: "Keep waiting" },
    ],
  });
  result = { ok: true, state: "OPEN", draft: false, merged: false };
  const callsBeforeStructured = calls.length;
  const structuredResponse = await handle(request("POST", `/__hui/factory/decisions/${structuredCard.id}/answer`, {
    answers: [{ header: "Decision", selected: ["Approve and merge"] }],
  }));
  assert.equal(structuredResponse?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, structuredResponse?.body);
  const structuredBody = structuredResponse!.body as FactoryAnswerDecisionResponse;
  assert.deepEqual(calls.slice(callsBeforeStructured), [{ prUrl }]);
  assert.equal(structuredBody.decision.answer?.optionId, "approve-merge");
  assert.equal(structuredBody.action?.action, "mark-ready");
  assert.equal(structuredBody.action?.ok, true);
  assert.equal(structuredBody.action?.merged, false);
});

test("a lane's cost counts its whole session tree and is attributed to the stage runs that were running", async () => {
  const T0 = Date.parse("2026-07-01T10:00:00.000Z");
  const MINUTE = 60_000;
  const T1 = T0 + 60 * MINUTE;
  const T1b = T0 + 90 * MINUTE;
  const T2 = T0 + 120 * MINUTE;
  const T2b = T0 + 150 * MINUTE;
  let clock = T0;
  const iso = (time: number) => new Date(time).toISOString();
  type SessionFixture = { id: string; parentId?: string; cwd: string; status: string; title?: string; createdAt?: string; archived?: boolean };
  let records: SessionFixture[] = [];
  const costs = new Map<string, {
    costUsd?: number; tokens?: number; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number;
  }>();
  const costRequests: string[][] = [];
  const { handle, store } = harness({
    now: () => new Date(clock),
    readSessions: async () => records,
    sessionCosts: async (sessions) => {
      costRequests.push(sessions.map((session) => session.id));
      return costs;
    },
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Cost the tree", prompt: "Do the work.", cwd: repo, worktree: false })));
  const leaderId = (await store.read()).lanes.find((each) => each.id === lane.id)!.leaderSessionId!;
  clock = T1;
  await store.completeStage({ laneId: lane.id, outcome: "passed", summary: "plan done" });
  clock = T1b;
  await store.completeStage({ laneId: lane.id, outcome: "passed", summary: "implement done" });
  clock = T2;
  await store.loopTo({ laneId: lane.id, reason: "verify failed" });
  clock = T2b;
  await store.completeStage({ laneId: lane.id, outcome: "passed", summary: "implement retried" });
  const stored = (await store.read()).lanes.find((each) => each.id === lane.id)!;
  assert.deepEqual(stored.stageRuns.map((run) => `${run.stageId}#${run.attempt}`), ["plan#1", "implement#1", "verify#1", "implement#2", "verify#2"]);
  const runId = (stageId: string, attempt: number) => stored.stageRuns.find((run) => run.stageId === stageId && run.attempt === attempt)!.id;

  records = [
    { id: leaderId, cwd: repo, status: "idle", title: "Lane leader", createdAt: iso(T0 - MINUTE) },
    { id: "worker-plan", parentId: leaderId, cwd: repo, status: "idle", title: "Released plan worker", createdAt: iso(T0 + 5 * MINUTE) },
    { id: "worker-impl-1", parentId: leaderId, cwd: repo, status: "idle", title: "First implement worker", createdAt: iso(T1 + 5 * MINUTE) },
    { id: "worker-verify-1", parentId: leaderId, cwd: repo, status: "idle", title: "First verify worker", createdAt: iso(T1b + 5 * MINUTE) },
    { id: "worker-impl-2", parentId: leaderId, cwd: repo, status: "idle", title: "Second implement worker", createdAt: iso(T2 + 5 * MINUTE) },
    { id: "nested-impl-2", parentId: "worker-impl-2", cwd: repo, status: "idle", title: "Nested implement subagent", createdAt: iso(T2 + 6 * MINUTE) },
    { id: "arena-candidate", parentId: leaderId, cwd: repo, status: "idle", title: "Arena candidate", createdAt: iso(T2b + 5 * MINUTE) },
    { id: "unrelated-root", cwd: repo, status: "idle", title: "Unrelated conversation", createdAt: iso(T0 - MINUTE) },
    { id: "unrelated-child", parentId: "unrelated-root", cwd: repo, status: "idle", title: "Unrelated crew subagent", createdAt: iso(T0 + 5 * MINUTE) },
  ];
  costs.set(leaderId, { costUsd: 1.5, tokens: 400, inputTokens: 100, outputTokens: 50, cacheReadTokens: 225, cacheWriteTokens: 25 });
  costs.set("worker-plan", { costUsd: 0.25, tokens: 100, inputTokens: 20, outputTokens: 10, cacheReadTokens: 60, cacheWriteTokens: 10 });
  costs.set("worker-impl-1", { costUsd: 0.5, tokens: 200, inputTokens: 40, outputTokens: 20, cacheReadTokens: 120, cacheWriteTokens: 20 });
  costs.set("worker-verify-1", { costUsd: 0.125, tokens: 50, inputTokens: 10, outputTokens: 5, cacheReadTokens: 30, cacheWriteTokens: 5 });
  costs.set("worker-impl-2", { costUsd: 0.25, tokens: 80, inputTokens: 16, outputTokens: 8, cacheReadTokens: 48, cacheWriteTokens: 8 });
  costs.set("nested-impl-2", { costUsd: 0.0625, tokens: 20, inputTokens: 4, outputTokens: 2, cacheReadTokens: 12, cacheWriteTokens: 2 });
  costs.set("arena-candidate", { costUsd: 0.0625, tokens: 25, inputTokens: 5, outputTokens: 3, cacheReadTokens: 15, cacheWriteTokens: 2 });
  costs.set("unrelated-root", { costUsd: 5, tokens: 5000 });
  costs.set("unrelated-child", { costUsd: 9, tokens: 9000 });

  const stateResponse = await handle(request("GET", "/__hui/factory/state"));
  assert.equal(stateResponse?.status, 200);
  expectSchema(FactoryStateResponse, stateResponse?.body);
  const summary = (stateResponse!.body as FactoryStateResponse).lanes.find((each) => each.id === lane.id)!;
  assert.equal(summary.costUsd, 2.75);
  assert.equal(summary.leaderCostUsd, 1.5);
  assert.equal(summary.subagentCostUsd, 1.25);
  assert.equal(summary.totalTokens, 875);
  assert.equal(summary.totalInputTokens, 195, "the summary carries the lane's fresh input");
  assert.equal(summary.totalOutputTokens, 98);
  assert.equal(summary.totalCacheReadTokens, 510);
  assert.equal(summary.totalCacheWriteTokens, 72);

  const listResponse = await handle(request("GET", "/__hui/factory/lanes"));
  assert.equal(listResponse?.status, 200);
  expectSchema(FactoryLaneListResponse, listResponse?.body);
  const listed = (listResponse!.body as FactoryLaneListResponse).lanes.find((each) => each.id === lane.id)!;
  assert.deepEqual(listed, summary, "the lane list and the state snapshot report the same cost");

  const detailResponse = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
  assert.equal(detailResponse?.status, 200);
  expectSchema(FactoryLaneResponse, detailResponse?.body);
  const detail = (detailResponse!.body as FactoryLaneResponse).lane;
  assert.equal(detail.costUsd, 2.75);
  assert.equal(detail.leaderCostUsd, 1.5);
  assert.equal(detail.subagentCostUsd, 1.25);
  assert.equal(detail.totalTokens, 875);
  assert.equal(detail.totalInputTokens, 195);
  assert.equal(detail.totalOutputTokens, 98);
  assert.equal(detail.totalCacheReadTokens, 510);
  assert.equal(detail.totalCacheWriteTokens, 72);
  const byRun = new Map(detail.stageRuns.map((run) => [run.id, run]));
  const runCost = (stageId: string, attempt: number) => {
    const run = byRun.get(runId(stageId, attempt));
    return { costUsd: run?.costUsd, tokens: run?.tokens };
  };
  assert.deepEqual(runCost("plan", 1), { costUsd: 0.25, tokens: 100 });
  assert.deepEqual(runCost("implement", 1), { costUsd: 0.5, tokens: 200 }, "the first implement worker lands on attempt 1");
  assert.deepEqual(runCost("verify", 1), { costUsd: 0.125, tokens: 50 });
  assert.deepEqual(runCost("implement", 2), { costUsd: 0.3125, tokens: 100 }, "the retry worker and its nested child land on attempt 2, not attempt 1");
  assert.deepEqual(runCost("verify", 2), { costUsd: 0.0625, tokens: 25 });
  const planRun = byRun.get(runId("plan", 1));
  assert.deepEqual(
    { input: planRun?.inputTokens, output: planRun?.outputTokens, cacheRead: planRun?.cacheReadTokens, cacheWrite: planRun?.cacheWriteTokens },
    { input: 20, output: 10, cacheRead: 60, cacheWrite: 10 },
    "each stage run carries the split its attributed sessions processed",
  );
  assert.equal(detail.stageRuns.reduce((sum, run) => sum + (run.costUsd ?? 0), 0), 1.25, "stage costs add up to the workers' share, never the leader's");
  assert.equal(detail.stageRuns.reduce((sum, run) => sum + (run.tokens ?? 0), 0), 475);
  assert.equal(detail.stageRuns[0]!.startedAt, iso(T0));
  assert.equal(detail.stageRuns[1]!.startedAt, iso(T1));

  const laneTreeIds = new Set(records.filter((record) => !record.id.startsWith("unrelated-")).map((record) => record.id));
  assert.ok(costRequests.length >= 3, "state, list and detail each read the lane cost");
  for (const requested of costRequests) {
    assert.equal(requested.includes("unrelated-child"), false, "a crew-only parented session never reaches the cost reader");
    assert.equal(requested.includes("unrelated-root"), false);
    for (const id of requested) assert.equal(laneTreeIds.has(id), true, `${id} is not in the lane tree`);
  }
  assert.equal(costRequests[0]!.includes(leaderId), true);
  assert.equal(summary.costUsd, 2.75, "the unrelated records' spend never joins the lane cost");
});

test("a closed lane and a restarted gateway keep the lane's full cost and stage attribution", async () => {
  const T0 = Date.parse("2026-07-02T10:00:00.000Z");
  const MINUTE = 60_000;
  const T1 = T0 + 60 * MINUTE;
  let clock = T0;
  const iso = (time: number) => new Date(time).toISOString();
  type SessionFixture = { id: string; parentId?: string; cwd: string; status: string; title?: string; createdAt?: string; archived?: boolean };
  let records: SessionFixture[] = [];
  const costs = new Map<string, { costUsd?: number; tokens?: number }>();
  const options = {
    now: () => new Date(clock),
    readSessions: async () => records,
    sessionCosts: async () => costs,
  };
  const first = harness(options);
  const lane = createdLane(await first.handle(request("POST", "/__hui/factory/lanes", { title: "Keep the cost", prompt: "Do the work.", cwd: repo, worktree: false })));
  const leaderId = (await first.store.read()).lanes.find((each) => each.id === lane.id)!.leaderSessionId!;
  clock = T1;
  await first.store.completeStage({ laneId: lane.id, outcome: "passed", summary: "plan done" });
  records = [
    { id: leaderId, cwd: repo, status: "idle", title: "Lane leader", createdAt: iso(T0 - MINUTE) },
    { id: "released-plan-worker", parentId: leaderId, cwd: repo, status: "idle", title: "Released plan worker", createdAt: iso(T0 + 5 * MINUTE) },
    { id: "released-implement-worker", parentId: leaderId, cwd: repo, status: "idle", title: "Released implement worker", createdAt: iso(T1 + 5 * MINUTE) },
  ];
  costs.set(leaderId, { costUsd: 1.5, tokens: 400 });
  costs.set("released-plan-worker", { costUsd: 0.5, tokens: 120 });
  costs.set("released-implement-worker", { costUsd: 0.25, tokens: 80 });

  const closeResponse = await first.handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {}));
  assert.equal(closeResponse?.status, 200);
  expectSchema(FactoryCloseLaneResponse, closeResponse?.body);
  assert.equal((closeResponse!.body as FactoryCloseLaneResponse).lane.status, "closed");
  records = records.map((record) => ({ ...record, archived: true }));

  const expectFullCost = async (handle: typeof first.handle, why: string) => {
    const stateResponse = await handle(request("GET", "/__hui/factory/state"));
    assert.equal(stateResponse?.status, 200);
    expectSchema(FactoryStateResponse, stateResponse?.body);
    const summary = (stateResponse!.body as FactoryStateResponse).lanes.find((each) => each.id === lane.id)!;
    assert.equal(summary.status, "closed", `${why}: the lane is closed`);
    assert.equal(summary.costUsd, 2.25, `${why}: total cost`);
    assert.equal(summary.leaderCostUsd, 1.5, `${why}: leader cost`);
    assert.equal(summary.subagentCostUsd, 0.75, `${why}: subagent cost`);
    assert.equal(summary.totalTokens, 600, `${why}: total tokens`);
    const detailResponse = await handle(request("GET", `/__hui/factory/lanes/${lane.id}`));
    assert.equal(detailResponse?.status, 200);
    expectSchema(FactoryLaneResponse, detailResponse?.body);
    const detail = (detailResponse!.body as FactoryLaneResponse).lane;
    assert.equal(detail.costUsd, 2.25, `${why}: detail cost`);
    const byStage = new Map(detail.stageRuns.map((run) => [run.stageId, run]));
    assert.deepEqual({ costUsd: byStage.get("plan")?.costUsd, tokens: byStage.get("plan")?.tokens }, { costUsd: 0.5, tokens: 120 }, `${why}: plan stage`);
    assert.deepEqual({ costUsd: byStage.get("implement")?.costUsd, tokens: byStage.get("implement")?.tokens }, { costUsd: 0.25, tokens: 80 }, `${why}: implement stage`);
  };

  await expectFullCost(first.handle, "after close, with the archived records still in the tree");
  const restarted = harness({ ...options, dir: first.dir });
  await expectFullCost(restarted.handle, "after a restart reading the same store and session tree");
});

test("every lane response carries the projected cost, not just the stored lane", async () => {
  const T0 = Date.parse("2026-07-03T10:00:00.000Z");
  const MINUTE = 60_000;
  const iso = (time: number) => new Date(time).toISOString();
  type SessionFixture = { id: string; parentId?: string; cwd: string; status: string; title?: string; createdAt?: string; archived?: boolean };
  let records: SessionFixture[] = [];
  const costs = new Map<string, { costUsd?: number; tokens?: number }>();
  const { handle, store } = harness({
    readSessions: async () => records,
    sessionCosts: async () => costs,
  });
  const lane = createdLane(await handle(request("POST", "/__hui/factory/lanes", { title: "Cost every answer", prompt: "Do the work.", cwd: repo, worktree: false })));
  const stored = (await store.read()).lanes.find((each) => each.id === lane.id)!;
  const leaderId = stored.leaderSessionId!;
  const runId = stored.stageRuns[0]!.id;
  records = [
    { id: leaderId, cwd: repo, status: "idle", title: "Lane leader", createdAt: iso(T0 - MINUTE) },
    { id: "plan-worker", parentId: leaderId, cwd: repo, status: "idle", title: "Plan worker", createdAt: iso(T0 + 5 * MINUTE) },
  ];
  costs.set(leaderId, { costUsd: 1.25, tokens: 300 });
  costs.set("plan-worker", { costUsd: 0.5, tokens: 120 });
  const expectCost = (returned: FactoryLane, why: string) => {
    assert.equal(returned.costUsd, 1.75, `${why}: total cost`);
    assert.equal(returned.leaderCostUsd, 1.25, `${why}: leader cost`);
    assert.equal(returned.subagentCostUsd, 0.5, `${why}: subagent cost`);
    assert.equal(returned.totalTokens, 420, `${why}: total tokens`);
    const run = returned.stageRuns.find((each) => each.id === runId);
    assert.deepEqual({ costUsd: run?.costUsd, tokens: run?.tokens }, { costUsd: 0.5, tokens: 120 }, `${why}: attributed stage run`);
  };

  const steered = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/steer`, { text: "Focus on the tests." }));
  assert.equal(steered?.status, 200);
  expectSchema(FactoryLaneSteerResponse, steered?.body);
  expectCost((steered!.body as FactoryLaneSteerResponse).lane, "after a steer");

  const decision = await store.escalate({ laneId: lane.id, reason: "The retry budget is spent." });
  const answered = await handle(request("POST", `/__hui/factory/decisions/${decision.id}/answer`, { optionId: "retry" }));
  assert.equal(answered?.status, 200);
  expectSchema(FactoryAnswerDecisionResponse, answered?.body);
  expectCost((answered!.body as FactoryAnswerDecisionResponse).lane, "after answering a card");

  const taken = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/takeover`, {}));
  assert.equal(taken?.status, 200);
  expectSchema(FactoryLaneTakeoverResponse, taken?.body);
  expectCost((taken!.body as FactoryLaneTakeoverResponse).lane, "after a takeover");

  const closed = await handle(request("POST", `/__hui/factory/lanes/${lane.id}/close`, {}));
  assert.equal(closed?.status, 200);
  expectSchema(FactoryCloseLaneResponse, closed?.body);
  expectCost((closed!.body as FactoryCloseLaneResponse).lane, "after a close");
});
