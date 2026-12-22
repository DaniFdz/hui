/** General Chief's one conversation: the idempotent `ensure()` that records it in `chief.json`, its shared creation,
 * its OptChat enable, the bounded digest it answers from — and the structural guarantee that nothing in it prompts
 * the conversation or hands it a lane's news. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";

import {
  CHIEF_CONTEXT_DECISIONS,
  CHIEF_CONTEXT_LANES,
  CHIEF_CONTEXT_LIMIT_BYTES,
  CHIEF_CONTEXT_MEMORY_REPOS,
  CHIEF_MEMORY_HEAD_CHARS,
  FACTORY_CHIEF_FILE_NAME,
  createFactoryChief,
} from "./chief.ts";
import type { FactoryChiefDeps, FactoryChiefRecord } from "./chief.ts";
import { appendMemoryNotes } from "./memory.ts";
import { defaultPipeline } from "./pipelines.ts";
import { FACTORY_DECISION_HEADLINE_LIMIT, FACTORY_TITLE_LIMIT, createLane } from "./state-machine.ts";
import type { FactoryLane, FactoryLaneStatus } from "./state-machine.ts";
import { FactoryStore } from "./store.ts";

const directories: string[] = [];

/** A fresh temporary directory that `afterEach` removes. */
async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-chief-"));
  directories.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A deterministic clock and id source: every tick a second later, every id numbered. */
function clock(options: { start?: number; idPrefix?: string } = {}): { now: () => Date; uuid: () => string } {
  let ticks = 0;
  let ids = 0;
  const prefix = options.idPrefix ?? "id";
  return {
    now: () => new Date((options.start ?? Date.UTC(2024, 0, 1)) + (ticks++) * 1_000),
    uuid: () => `${prefix}-${++ids}`,
  };
}

/** The paths one test's factory lives at: `chief.json` sits under a `runs/` directory that does not exist yet. */
async function factoryPaths(): Promise<{ root: string; state: string; chief: string; memory: string }> {
  const root = await workspace();
  return {
    root,
    state: join(root, "factory.json"),
    chief: join(root, "runs", FACTORY_CHIEF_FILE_NAME),
    memory: join(root, "memory"),
  };
}

type ChiefOptions = {
  store: Pick<FactoryStore, "read">;
  file: string;
  memoryDir: string;
  calls: string[];
  /** The ids `createConversation` answers, in order; `session-1`, `session-2`… by default. */
  ids?: string[];
  sessionExists?: (sessionId: string) => Promise<boolean>;
  waitUntilReady?: (sessionId: string) => Promise<void>;
  enableMemory?: (sessionId: string) => Promise<void>;
  now?: () => Date;
  uuid?: () => string;
};

/** The deps a test injects: only the contract's own keys, and every call that reaches the gateway recorded. */
function chiefDeps(options: ChiefOptions): FactoryChiefDeps {
  const { calls } = options;
  const exists = options.sessionExists;
  const ready = options.waitUntilReady;
  const enable = options.enableMemory;
  let creations = 0;
  return {
    store: options.store,
    file: options.file,
    memoryDir: () => options.memoryDir,
    createConversation: async () => {
      const id = options.ids?.[creations] ?? `session-${creations + 1}`;
      creations += 1;
      calls.push(`create:${id}`);
      return { id };
    },
    ...(ready === undefined
      ? {}
      : {
        waitUntilReady: async (sessionId: string) => {
          calls.push(`ready:${sessionId}`);
          await ready(sessionId);
        },
      }),
    sessionExists: async (sessionId: string) => {
      calls.push(`exists:${sessionId}`);
      return exists === undefined ? true : exists(sessionId);
    },
    ...(enable === undefined
      ? {}
      : {
        enableMemory: async (sessionId: string) => {
          calls.push(`memory:${sessionId}`);
          await enable(sessionId);
        },
      }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.uuid === undefined ? {} : { uuid: options.uuid }),
  };
}

const countOf = (calls: readonly string[], prefix: string): number =>
  calls.filter((call) => call.startsWith(prefix)).length;

/** Every dependency `createFactoryChief` is allowed to reach for: the contract's own keys, none of which can prompt. */
const CONTRACT_DEP_KEYS: readonly string[] = [
  "store",
  "file",
  "memoryDir",
  "createConversation",
  "waitUntilReady",
  "sessionExists",
  "enableMemory",
  "now",
  "uuid",
];

/** The record `chief.json` holds, parsed. */
async function storedRecord(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

/** One lane seeded through the state machine, then nudged to the status and time the test wants. */
async function seedLane(store: FactoryStore, options: {
  title?: string;
  group?: string;
  repoDir?: string;
  status?: FactoryLaneStatus;
  updatedAt?: string;
  loopCounts?: Record<string, number>;
  waitingDecisionId?: string;
} = {}): Promise<FactoryLane> {
  return store.update((state, ctx) => {
    const result = createLane(state, {
      title: options.title ?? "A lane",
      prompt: "Do the work",
      group: options.group ?? "default",
      repoDir: options.repoDir ?? "/repos/owner/name",
      cwd: "/tmp/lane",
      pipeline: defaultPipeline(),
    }, ctx);
    const lane = result.value;
    if (options.status !== undefined) lane.status = options.status;
    if (options.updatedAt !== undefined) lane.updatedAt = options.updatedAt;
    if (options.loopCounts !== undefined) lane.loopCounts = options.loopCounts;
    if (options.waitingDecisionId !== undefined) lane.waitingDecisionId = options.waitingDecisionId;
    return result;
  });
}

/** Long text of exactly `length` characters, safe to put in a lane title, a headline or a note. */
const filler = (length: number, seed = "x"): string => seed.repeat(Math.ceil(length / seed.length)).slice(0, length);

/** A repository directory carrying a git config with an origin remote at `url`. */
async function repoWithOrigin(path: string, url: string): Promise<string> {
  await mkdir(join(path, ".git"), { recursive: true });
  await writeFile(
    join(path, ".git", "config"),
    `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
    "utf8",
  );
  return path;
}

test("the first ensure creates the conversation once, records it, and answers the empty-factory digest", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const chief = createFactoryChief(chiefDeps({
    store,
    file: paths.chief,
    memoryDir: paths.memory,
    calls,
    now: () => new Date(Date.UTC(2024, 0, 1)),
    uuid: () => "record-1",
  }));

  const answer = await chief.ensure();

  assert.equal(answer.sessionId, "session-1");
  assert.equal(answer.created, true);
  assert.deepEqual(calls, ["create:session-1"], "nothing but the one creation reached the gateway");
  // Recorded at once: the session id, its timestamps, and no temporary file left behind.
  assert.deepEqual(await storedRecord(paths.chief), {
    sessionId: "session-1",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  });
  assert.deepEqual(await readdir(join(paths.root, "runs")), [FACTORY_CHIEF_FILE_NAME]);
  assert.equal((await stat(paths.chief)).mode & 0o777, 0o600);
  // The digest of a factory that has done nothing yet, and it names the heading the sidebar shows.
  assert.deepEqual(answer.context.lanes, []);
  assert.deepEqual(answer.context.decisions, { open: 0, cards: [] });
  assert.deepEqual(answer.context.memory, []);
  assert.equal(answer.context.revision, 0);
  assert.match(answer.context.text, /^# General Chief/u);
});

test("a second ensure answers the recorded session without creating another", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const chief = createFactoryChief(chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls }));

  const first = await chief.ensure();
  const second = await chief.ensure();

  assert.equal(first.sessionId, "session-1");
  assert.equal(second.sessionId, "session-1");
  assert.equal(second.created, false);
  assert.equal(countOf(calls, "create:"), 1, "the recorded session is reused, not created again");
  assert.deepEqual(calls, ["create:session-1", "exists:session-1"]);
  assert.equal((await storedRecord(paths.chief))["sessionId"], "session-1");
});

test("two concurrent ensures share one creation", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const chief = createFactoryChief(chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls }));

  const starting = chief.ensure();
  const joining = chief.ensure();
  const [first, second] = await Promise.all([starting, joining]);

  assert.equal(countOf(calls, "create:"), 1, "two concurrent opens start one conversation");
  assert.equal(first.sessionId, second.sessionId);
  assert.equal([first.created, second.created].filter(Boolean).length, 1, "exactly one of the two created it");
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(first.context.revision, second.context.revision);
  assert.equal((await storedRecord(paths.chief))["sessionId"], first.sessionId);
});

test("a creation that throws clears the shared promise so a later ensure retries", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  let failures = 1;
  const deps = chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls });
  const create = deps.createConversation;
  const chief = createFactoryChief({
    ...deps,
    createConversation: async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("the session registry is not ready");
      }
      return create();
    },
  });

  await assert.rejects(chief.ensure(), /the session registry is not ready/u);
  const answer = await chief.ensure();

  assert.equal(answer.sessionId, "session-1");
  assert.equal(answer.created, true);
  assert.equal((await storedRecord(paths.chief))["sessionId"], "session-1");
});

test("a ready-wait that rejects leaves the conversation recorded and the next ensure reuses it", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  let readyFailures = 1;
  let memoryAttempts = 0;
  const chief = createFactoryChief(chiefDeps({
    store,
    file: paths.chief,
    memoryDir: paths.memory,
    calls,
    waitUntilReady: async () => {
      if (readyFailures > 0) {
        readyFailures -= 1;
        throw new Error("the session runtime never became ready");
      }
    },
    enableMemory: async () => {
      memoryAttempts += 1;
    },
  }));

  await assert.rejects(chief.ensure(), /never became ready/u);

  assert.deepEqual(calls, ["create:session-1", "ready:session-1"], "the failure happened before OptChat was asked for");
  // Recorded before the wait: the session the gateway created is never forgotten, however the wait ends.
  assert.equal((await storedRecord(paths.chief))["sessionId"], "session-1");
  assert.equal((await storedRecord(paths.chief))["memoryEnabled"], undefined);
  assert.equal(memoryAttempts, 0);

  const again = await chief.ensure();

  assert.equal(again.sessionId, "session-1");
  assert.equal(again.created, false, "the recorded conversation is reused, not created again");
  assert.equal(countOf(calls, "create:"), 1, "no second General Chief conversation was created");
  assert.deepEqual(calls.slice(2), ["exists:session-1", "ready:session-1", "memory:session-1"], "the enable it never reached is retried");
  assert.equal(memoryAttempts, 1);
  assert.equal((await storedRecord(paths.chief))["memoryEnabled"], true);

  const third = await chief.ensure();

  assert.equal(third.sessionId, "session-1");
  assert.equal(third.created, false);
  assert.equal(memoryAttempts, 1, "once recorded, the enable is not asked for again");
  assert.equal(countOf(calls, "create:"), 1);
});

test("a recorded session that no longer exists is replaced and the record rewritten", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const chief = createFactoryChief(chiefDeps({
    store,
    file: paths.chief,
    memoryDir: paths.memory,
    calls,
    ids: ["fresh-session"],
    sessionExists: async (sessionId) => sessionId !== "deleted-session",
  }));
  const collapsed: FactoryChiefRecord = {
    sessionId: "deleted-session",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    memoryEnabled: true,
  };
  await mkdir(join(paths.root, "runs"), { recursive: true });
  await writeFile(paths.chief, JSON.stringify(collapsed), { mode: 0o600 });

  const answer = await chief.ensure();

  assert.equal(answer.sessionId, "fresh-session");
  assert.equal(answer.created, true);
  assert.deepEqual(calls.slice(0, 2), ["exists:deleted-session", "create:fresh-session"]);
  const record = await storedRecord(paths.chief);
  assert.equal(record["sessionId"], "fresh-session");
  assert.equal(record["memoryEnabled"], undefined, "the replacement conversation has not had memory turned on yet");
});

test("OptChat is turned on after the runtime is ready, once, and a failure never costs the conversation", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const chief = createFactoryChief(chiefDeps({
    store,
    file: paths.chief,
    memoryDir: paths.memory,
    calls,
    waitUntilReady: async () => {},
    enableMemory: async () => {},
  }));

  const first = await chief.ensure();
  await chief.ensure();

  assert.equal(first.created, true);
  assert.deepEqual(calls, [
    "create:session-1",
    "ready:session-1",
    "memory:session-1",
    "exists:session-1",
  ], "the runtime is ready before memory is turned on, and the second ensure does not enable it again");
  assert.equal((await storedRecord(paths.chief))["memoryEnabled"], true);

  // A failed enable leaves the conversation recorded and the flag off; the next ensure retries it and records it.
  const retryPaths = await factoryPaths();
  const retryCalls: string[] = [];
  let attempts = 0;
  const retrying = createFactoryChief(chiefDeps({
    store: new FactoryStore({ file: retryPaths.state }),
    file: retryPaths.chief,
    memoryDir: retryPaths.memory,
    calls: retryCalls,
    waitUntilReady: async () => {},
    enableMemory: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("OptChat is not available yet");
    },
  }));

  const failed = await retrying.ensure();

  assert.equal(failed.sessionId, "session-1");
  assert.equal(failed.created, true, "a failed enable never costs the conversation");
  assert.equal((await storedRecord(retryPaths.chief))["sessionId"], "session-1");
  assert.equal((await storedRecord(retryPaths.chief))["memoryEnabled"], undefined);

  const retried = await retrying.ensure();

  assert.equal(retried.sessionId, "session-1");
  assert.equal(retried.created, false);
  assert.equal(attempts, 2, "the next ensure tries the enable again");
  assert.equal((await storedRecord(retryPaths.chief))["memoryEnabled"], true);
  assert.equal(countOf(retryCalls, "create:"), 1);

  const third = await retrying.ensure();

  assert.equal(third.sessionId, "session-1");
  assert.equal(attempts, 2, "once recorded, the enable is not asked for again");
});

test("ensuring and reading context send nothing to the conversation and reach no other dependency", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const declared = chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls });
  // The contract's own dep names carry no way to prompt, message or notify a conversation.
  assert.doesNotMatch(Object.keys(declared).join(" "), /prompt|message|send|notify|ask|broadcast|submit/u);
  // A dependency handed to the module that it reaches for something outside that list throws at once: nothing here
  // subscribes to the store, reads the clock or finds a way to speak to Chief.
  const guard = new Proxy(declared, {
    get(target, property, receiver) {
      const key = typeof property === "string" ? property : "";
      if (!CONTRACT_DEP_KEYS.includes(key) && !key.startsWith("then")) {
        throw new Error(`General Chief reached for an undeclared dependency: ${key}`);
      }
      return Reflect.get(target, property, receiver);
    },
  });
  const chief = createFactoryChief(guard);

  const answer = await chief.ensure();
  await chief.context();
  await chief.context();
  await chief.context();

  assert.equal(answer.sessionId, "session-1");
  assert.deepEqual(calls, ["create:session-1"], "one creation and nothing else, however often the digest is read");
  assert.equal(countOf(calls, "create:"), 1);
});

test("context carries the lane digests, the sorted open cards and each repository's memory", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state, ...clock() });
  const chief = createFactoryChief(chiefDeps({
    store,
    file: paths.chief,
    memoryDir: paths.memory,
    calls: [],
    sessionExists: async () => true,
  }));

  // Three lanes in hand with older stamps, then nine finished ones with newer stamps: the lanes in hand come first.
  await seedLane(store, { title: "Blocked lane", group: "hui", repoDir: "/repos/owner/one", status: "blocked", updatedAt: "2024-01-01T00:00:03.000Z", loopCounts: { "implement->implement": 2, "verify->implement": 1 } });
  await seedLane(store, { title: "Waiting lane", group: "hui", repoDir: "/repos/owner/one", status: "waiting_decision", updatedAt: "2024-01-01T00:00:02.000Z", waitingDecisionId: "card-a" });
  await seedLane(store, { title: "Running lane", group: "hui", repoDir: "/repos/owner/two", status: "running", updatedAt: "2024-01-01T00:00:01.000Z" });
  for (let index = 0; index < 9; index += 1) {
    await seedLane(store, {
      title: `Finished lane ${index}`,
      status: index % 2 === 0 ? "completed" : "closed",
      updatedAt: `2024-01-01T00:00:${String(10 + index).padStart(2, "0")}.000Z`,
    });
  }
  const seededLanes = (await store.read()).lanes;

  // Two open cards of different priority, one answered: the cards come in the queue's priority order and the
  // answered one is not carried.
  const laneId = seededLanes[0]!.id;
  const low = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.", laneId, priority: 10, impact: { headline: "Low card", detail: "detail" }, options: [{ id: "yes", label: "Yes" }] });
  const high = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.", laneId, priority: 90, impact: { headline: filler(400, "h"), detail: "detail" }, options: [{ id: "yes", label: "Yes" }] });
  const answered = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.", laneId, priority: 50, impact: { headline: "Answered card", detail: "detail" }, options: [{ id: "yes", label: "Yes" }] });
  await store.answerDecision({ decisionId: answered.id, optionId: "yes" });

  // Two repositories' distilled memory, one with two notes. The key each file is filed under is the memory module's
  // to decide, so the digest is checked against the keys the writer itself answered.
  const oneMemory = await appendMemoryNotes({ dir: paths.memory, repo: "owner/one", notes: ["verify needs the test flag", "the lockfile is generated"], at: "2024-01-01T00:00:00.000Z", uuid: () => "mem-1" });
  const twoMemory = await appendMemoryNotes({ dir: paths.memory, repo: "owner/two", notes: ["review blocks on flake only"], at: "2024-01-01T00:00:00.000Z", uuid: () => "mem-2" });

  const context = await chief.context();

  assert.equal(context.lanes.length, CHIEF_CONTEXT_LANES, "the digest is capped at the lanes it carries");
  assert.deepEqual(context.lanes.slice(0, 3).map((lane) => lane.status), ["blocked", "waiting_decision", "running"], "the lanes in hand come first");
  assert.ok(context.lanes.slice(3).every((lane) => lane.status === "completed" || lane.status === "closed"), "then the finished ones, newest first");
  assert.equal(context.lanes[0]?.title, "Blocked lane");
  assert.equal(context.lanes[0]?.group, "hui");
  // A directory with no `.git` keys by the base name of its root, the identity the memory module resolves for it.
  assert.equal(context.lanes[0]?.repo, "one");
  assert.equal(context.lanes[0]?.stage, seededLanes[0]!.currentStageId);
  assert.equal(context.lanes[0]?.loop, 3, "the loop total is the sum of the lane's loop counts");
  assert.equal(context.lanes[1]?.waitingDecisionId, "card-a");

  assert.equal(context.decisions.open, 2, "the count is every open card");
  assert.deepEqual(context.decisions.cards.map((card) => card.id), [high.id, low.id], "the cards keep the queue's priority order");
  assert.equal(context.decisions.cards[0]?.priority, 90);
  assert.equal(context.decisions.cards[0]?.headline.length, FACTORY_DECISION_HEADLINE_LIMIT, "a long headline is clipped");
  assert.ok(!context.decisions.cards.some((card) => card.id === answered.id), "an answered card is not carried");

  assert.deepEqual(context.memory.map((entry) => entry.repo).toSorted(), [oneMemory.repo, twoMemory.repo].toSorted());
  const one = context.memory.find((entry) => entry.repo === oneMemory.repo)!;
  assert.ok(one.bytes > 0);
  assert.ok(one.updatedAt !== undefined);
  assert.match(one.head, /verify needs the test flag/u);
  assert.match(one.head, /the lockfile is generated/u);
  assert.match(context.text, new RegExp(`memory/${oneMemory.repo}\\.md`, "u"));
  assert.match(context.text, /verify needs the test flag/u, "a memory head that fits rides in the text");
});

test("a lane's digest repo is its directory name when the directory carries no git, and the text names it", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state, ...clock() });
  const chief = createFactoryChief(chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls: [] }));
  const demo = join(paths.root, "demo");
  await mkdir(demo, { recursive: true });
  await seedLane(store, { title: "Plain directory lane", repoDir: demo, status: "running" });

  const context = await chief.context();

  assert.equal(context.lanes[0]?.repo, "demo", "a path with no origin remote keys by the base name of its directory");
  assert.match(context.text, /- \S+ · Plain directory lane · running · \S+ · demo\n/u, "the rendered digest names that repository");
});

test("a lane's digest repo is the memory key the writer filed its repository under", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state, ...clock() });
  const chief = createFactoryChief(chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls: [] }));
  // The lane's directory is a clone whose origin names `Acme/Widget`: the identity is `Acme/Widget`, the key
  // `acme-widget`, and the memory file the writer creates is `acme-widget.md`.
  const widget = await repoWithOrigin(join(paths.root, "Widget"), "https://github.com/Acme/Widget.git");
  await seedLane(store, { title: "Remote lane", repoDir: widget, status: "running" });
  const memory = await appendMemoryNotes({
    dir: paths.memory,
    repo: widget,
    notes: ["the origin remote names the memory key"],
    at: "2024-01-01T00:00:00.000Z",
    uuid: () => "mem-origin",
  });

  const context = await chief.context();

  assert.equal(memory.repo, "acme-widget", "the writer filed the repository under its origin's slug");
  assert.equal(context.lanes[0]?.repo, "acme-widget", "the digest answers the same key for the lane");
  assert.equal(context.lanes[0]?.repo, memory.repo, "a lane and its memory file are named alike");
  assert.deepEqual(context.memory.map((entry) => entry.repo), [memory.repo], "the memory list carries that one key");
  assert.match(context.text, /memory\/acme-widget\.md/u, "the badge Chief reads names the file");
  assert.match(context.text, /- \S+ · Remote lane · running · \S+ · acme-widget\n/u, "so does the lane line");
  assert.match(context.memory[0]?.head ?? "", /the origin remote names the memory key/u);
});

test("a lane's group is clipped in the digest, so a hand-edited document cannot widen it", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const chief = createFactoryChief(chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls: [] }));
  const longGroup = filler(300, "g");
  await store.update((state, ctx) => {
    const result = createLane(state, {
      title: "A lane",
      prompt: "Do the work",
      group: "default",
      repoDir: "/repos/owner/name",
      cwd: "/tmp/lane",
      pipeline: defaultPipeline(),
    }, ctx);
    // A group a request would have been clipped to, written straight into the document by hand.
    result.value.group = longGroup;
    return result;
  });

  const context = await chief.context();

  assert.equal(context.lanes[0]?.group.length, 120, "a long group is clipped to the digest's own limit");
  assert.equal(context.lanes[0]?.group, longGroup.slice(0, 120));
});

test("the digest stays bounded when the lanes, the cards and the memory files are long", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state, ...clock() });
  const chief = createFactoryChief(chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls: [] }));

  for (let index = 0; index < 12; index += 1) {
    await seedLane(store, {
      title: filler(FACTORY_TITLE_LIMIT, `title-${index}-`),
      repoDir: `/repos/owner/a-rather-long-repository-name-${index}`,
      status: index % 3 === 0 ? "running" : "completed",
      waitingDecisionId: index === 0 ? filler(60, "decision-id-") : undefined,
      loopCounts: { "implement->implement": index },
    });
  }
  const laneId = (await store.read()).lanes[0]!.id;
  for (let index = 0; index < 8; index += 1) {
    await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
      laneId,
      priority: 50 + index,
      impact: { headline: filler(FACTORY_DECISION_HEADLINE_LIMIT, `headline-${index}-`), detail: filler(2000) },
      options: [{ id: "yes", label: "Yes" }],
    });
  }
  // Six repositories, each with many short notes so the file holds complete lines well past the head's cap.
  for (let repo = 0; repo < CHIEF_CONTEXT_MEMORY_REPOS; repo += 1) {
    const notes = Array.from({ length: 120 }, (_, index) => `note ${index} of repository ${repo}`);
    await appendMemoryNotes({
      dir: paths.memory,
      repo: `owner/repository-${repo}`,
      notes,
      at: "2024-01-01T00:00:00.000Z",
      uuid: () => `memory-${repo}`,
    });
  }
  // A memory file whose emoji straddles the head's cap: the head must never carry half of it.
  await writeFile(join(paths.memory, "aaa-emoji.md"), `${filler(CHIEF_MEMORY_HEAD_CHARS - 1, "e")}🙂 trailing\n`, { mode: 0o600 });

  const context = await chief.context();

  assert.ok(Buffer.byteLength(context.text, "utf8") <= CHIEF_CONTEXT_LIMIT_BYTES, "the rendered digest fits its byte cap");
  assert.ok(context.lanes.length <= CHIEF_CONTEXT_LANES);
  assert.ok(context.decisions.cards.length <= CHIEF_CONTEXT_DECISIONS);
  assert.ok(context.memory.length <= CHIEF_CONTEXT_MEMORY_REPOS);
  for (const lane of context.lanes) assert.ok(lane.title.length <= FACTORY_TITLE_LIMIT, "a lane title stays within its cap");
  for (const card of context.decisions.cards) assert.ok(card.headline.length <= FACTORY_DECISION_HEADLINE_LIMIT);
  for (const entry of context.memory) {
    assert.ok(entry.head.length <= CHIEF_MEMORY_HEAD_CHARS, "a memory head stays within its cap");
    // Every head is whole code points: a surrogate pair is never split at the cap.
    assert.match(entry.head, /^(?:[^\uD800-\uDFFF]|[\uD800-\uDBFF][\uDC00-\uDFFF])*$/u);
    assert.match(context.text, new RegExp(`memory/${entry.repo}\\.md`, "u"), "the file badge is named even when its head goes");
  }
});

test("record answers the stored record, reads a corrupt file as no record, and ensure replaces it", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const chief = createFactoryChief(chiefDeps({
    store,
    file: paths.chief,
    memoryDir: paths.memory,
    calls,
    now: () => new Date(Date.UTC(2024, 0, 1)),
    uuid: () => "record-1",
  }));

  assert.equal(await chief.record(), undefined, "a missing file is no record");

  const first = await chief.ensure();
  const record = await chief.record();
  assert.equal(record?.sessionId, first.sessionId);
  assert.equal(record?.createdAt, "2024-01-01T00:00:00.000Z");

  // A file that is not a record is no record at all, and the next ensure creates one and replaces it.
  await writeFile(paths.chief, "{ this is not json");
  assert.equal(await chief.record(), undefined);
  const replaced = await chief.ensure();
  assert.equal(replaced.created, true);
  assert.equal(replaced.sessionId, "session-2");
  assert.equal((await storedRecord(paths.chief))["sessionId"], "session-2");

  // A record with an empty session id is no record either.
  await writeFile(paths.chief, JSON.stringify({ sessionId: "", createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z" }));
  assert.equal(await chief.record(), undefined);
  const again = await chief.ensure();
  assert.equal(again.created, true);
  assert.equal(again.sessionId, "session-3");
});

test("record answers nothing for an unreadable file while ensure hands the read error to its caller", async () => {
  const paths = await factoryPaths();
  const store = new FactoryStore({ file: paths.state });
  const calls: string[] = [];
  const chief = createFactoryChief(chiefDeps({ store, file: paths.chief, memoryDir: paths.memory, calls }));
  // A directory where the record belongs: reading it is an error that is neither a missing file nor a bad record.
  await mkdir(paths.chief, { recursive: true });

  assert.equal(await chief.record(), undefined, "record never throws on an unreadable file");
  await assert.rejects(chief.ensure());
  assert.deepEqual(calls, [], "a failure it cannot read is never papered over by creating a conversation");
});
