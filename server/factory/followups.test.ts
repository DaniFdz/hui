/** The Factory's follow-up collection against a ledger held in memory: what a node's manifest and a lane's
 * `suggest_task` cards become, the idempotent collection, the cross-lane aggregate and its group filter, and the
 * assign helpers including starting a new lane from one follow-up. */
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  SUGGEST_TASK_STAGE,
  aggregateFollowups,
  assign,
  assignToNewLane,
  collectFollowups,
  dismiss,
  followupKey,
  followupSpec,
  laneSessionIds,
  manifestFollowups,
  promote,
  suggestTaskFollowups,
} from "./followups.ts";
import type { FollowupActionStore } from "./followups.ts";
import type { TaskSuggestion } from "../api/task-suggestions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import { defaultPipeline } from "./pipelines.ts";
import {
  FACTORY_STATE_VERSION,
  FactoryConflictError,
  FactoryNotFoundError,
  assignFollowup,
  dismissFollowup,
  promoteFollowup,
  recordFollowup,
} from "./state-machine.ts";
import type { FactoryFollowup, FactoryLane, FactoryState } from "./state-machine.ts";
import type { FactoryStore } from "./store.ts";
import type { FactoryStartLaneInput, FactoryStartLaneResult } from "./engine.ts";
import type { NodeManifestFollowup } from "./manifest.ts";

const NOW = "2026-03-01T12:00:00.000Z";

function laneWith(id: string, overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id,
    title: `Lane ${id}`,
    prompt: "Make the change.",
    group: "alpha",
    repoDir: `/repos/${id}`,
    cwd: `/worktrees/${id}`,
    pipeline: defaultPipeline(),
    status: "running",
    currentStageId: "implement",
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function manifestFollowup(title: string, problem: string, overrides: Partial<NodeManifestFollowup> = {}): NodeManifestFollowup {
  return { title, problem, severity: "nit", files: [], ...overrides };
}

function stateWith(lanes: FactoryLane[], followups: FactoryFollowup[] = []): FactoryState {
  return {
    version: FACTORY_STATE_VERSION,
    revision: 1,
    lanes,
    decisions: [],
    artifacts: [],
    followups,
    drafts: [],
    groupBindings: {},
  };
}

function followupWith(id: string, laneId: string, overrides: Partial<FactoryFollowup> = {}): FactoryFollowup {
  return {
    id,
    laneId,
    group: "alpha",
    title: `Follow-up ${id}`,
    problem: "Something to do later.",
    severity: "nit",
    files: [],
    promoted: false,
    status: "open",
    createdAt: NOW,
    ...overrides,
  };
}

/** A ledger held in memory whose mutations are the state machine's own transitions, with a driven clock. */
type InMemoryLedger = FollowupActionStore & { store: FactoryState; recordFollowup: FactoryStore["recordFollowup"] };

function inMemoryLedger(initial: FactoryState): InMemoryLedger {
  const state = structuredClone(initial);
  let ticks = 0;
  let ids = 0;
  const ctx = () => ({
    now: () => new Date(Date.parse(NOW) + (ticks++) * 1_000),
    uuid: () => `fu-${(ids += 1)}`,
  });
  const store: InMemoryLedger = {
    store: state,
    read: async () => structuredClone(state),
    recordFollowup: async (input) => {
      const result = recordFollowup(state, input, ctx());
      return result.value;
    },
    promoteFollowup: async (input) => promoteFollowup(state, input, ctx()).value,
    dismissFollowup: async (input) => dismissFollowup(state, input).value,
    assignFollowup: async (input) => assignFollowup(state, input, ctx()).value,
  };
  return store;
}

function suggestion(overrides: Partial<TaskSuggestion> = {}): TaskSuggestion {
  return {
    id: "s1",
    title: "Extract the retry helper",
    problem: "The retry loop is written twice.",
    fix: "Move it into lib/retry.ts.",
    cwd: "/worktrees/lane-1",
    createdAt: NOW,
    ...overrides,
  };
}

function sessionRecord(id: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    title: `Session ${id}`,
    group: "alpha",
    cwd: "/worktrees/lane-1",
    tool: "pi",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

test("a lane's manifest follow-ups are read from its recorded stage runs, in run order", () => {
  const lane = laneWith("lane-1", {
    stageRuns: [
      {
        id: "run-1", laneId: "lane-1", stageId: "implement", skill: "factory-implement", attempt: 1, status: "passed",
        manifest: {
          node: "implement", attempt: 1, status: "ok", summary: "", artifacts: [], checks: [], findings: [], escalations: [], 
          followups: [manifestFollowup("Extract the retry helper", "Written twice.", { files: ["src/a.ts", " "], severity: "blocking" })],
          memory_notes: [],
        },
      },
      { id: "run-2", laneId: "lane-1", stageId: "verify", skill: "factory-verify", attempt: 1, status: "failed" },
      {
        id: "run-3", laneId: "lane-1", stageId: "review", skill: "factory-review", attempt: 1, status: "passed",
        manifest: {
          node: "review", attempt: 1, status: "ok", summary: "", artifacts: [], checks: [], findings: [], escalations: [], 
          followups: [
            manifestFollowup("Rename the flag", "The name is stale."),
            manifestFollowup("", "No title, so it cannot be recorded."),
            manifestFollowup("No problem", ""),
          ],
          memory_notes: [],
        },
      },
    ] as FactoryLane["stageRuns"],
  });
  const state = stateWith([lane]);
  const candidates = manifestFollowups(state, "lane-1");
  assert.deepEqual(candidates, [
    { source: "manifest", stage: "implement", title: "Extract the retry helper", problem: "Written twice.", severity: "blocking", files: ["src/a.ts"] },
    { source: "manifest", stage: "review", title: "Rename the flag", problem: "The name is stale.", severity: "nit", files: [] },
  ]);
  assert.deepEqual(manifestFollowups(state, "lane-404"), []);
});

test("the lane's conversations are its leader and every session whose parentId chain reaches it", () => {
  const sessions = [
    sessionRecord("other"),
    sessionRecord("leader-1", { factoryLane: "lane-1" }),
    sessionRecord("child-1", { parentId: "leader-1" }),
    sessionRecord("grandchild-1", { parentId: "child-1" }),
    sessionRecord("child-of-other", { parentId: "other" }),
    sessionRecord("leader-2", { factoryLane: "lane-2" }),
    sessionRecord("loop-a", { parentId: "loop-b" }),
    sessionRecord("loop-b", { parentId: "loop-a" }),
  ];
  assert.deepEqual(laneSessionIds({ laneId: "lane-1", sessions }), ["leader-1", "child-1", "grandchild-1"]);
  assert.deepEqual(
    laneSessionIds({ laneId: "lane-1", leaderSessionId: "leader-1", sessions }),
    ["leader-1", "child-1", "grandchild-1"],
    "the recorded leader session is the root too",
  );
  assert.deepEqual(laneSessionIds({ laneId: "lane-9", sessions }), [], "no session names the lane and none is its leader");
  assert.deepEqual(
    laneSessionIds({ laneId: "lane-1", leaderSessionId: "missing", sessions }),
    ["missing", "leader-1", "child-1", "grandchild-1"],
    "a leader session the registry no longer has still roots the tree, and the registry's own leader adds nothing new",
  );
  // A cycle in a damaged registry ends instead of spinning.
  assert.deepEqual(laneSessionIds({ laneId: "lane-3", leaderSessionId: "loop-a", sessions }), ["loop-a", "loop-b"]);
});

test("suggest_task cards become follow-ups carrying the card's fix, filed under the suggestion stage", () => {
  const bySession: Record<string, TaskSuggestion[]> = {
    "leader-1": [suggestion()],
    "child-1": [
      suggestion({ id: "s2", title: "Add a regression test", problem: "No test covers the retry.", fix: "" }),
      suggestion({ id: "s3", title: "", problem: "No title." }),
    ],
  };
  const listSuggestions = (sessionId: string) => bySession[sessionId] ?? [];
  const candidates = suggestTaskFollowups({
    laneId: "lane-1",
    leaderSessionId: "leader-1",
    listSuggestions,
    sessionIds: ["leader-1", "child-1"],
  });
  assert.deepEqual(candidates, [
    {
      source: "suggest_task",
      stage: SUGGEST_TASK_STAGE,
      title: "Extract the retry helper",
      problem: "The retry loop is written twice.\n\nFix: Move it into lib/retry.ts.",
      fix: "Move it into lib/retry.ts.",
      severity: "suggestion",
      files: [],
    },
    {
      source: "suggest_task",
      stage: SUGGEST_TASK_STAGE,
      title: "Add a regression test",
      problem: "No test covers the retry.",
      severity: "suggestion",
      files: [],
    },
  ]);
  assert.deepEqual(
    suggestTaskFollowups({ laneId: "lane-1", leaderSessionId: "leader-1", listSuggestions }).length,
    1,
    "the leader's conversation is the default scope",
  );
  assert.deepEqual(
    suggestTaskFollowups({ laneId: "lane-1", listSuggestions }),
    [],
    "a lane with no leader session recorded reads no conversations",
  );
});

test("collecting a lane's follow-ups records the manifests' and the cards' work once, and never twice", async () => {
  const lane = laneWith("lane-1", {
    leaderSessionId: "leader-1",
    stageRuns: [
      {
        id: "run-1", laneId: "lane-1", stageId: "review", skill: "factory-review", attempt: 1, status: "passed",
        manifest: {
          node: "review", attempt: 1, status: "ok", summary: "", artifacts: [], checks: [], findings: [], escalations: [], 
          followups: [manifestFollowup("Rename the flag", "The name is stale."), manifestFollowup("Extract the retry helper", "Written twice.")],
          memory_notes: [],
        },
      },
    ] as FactoryLane["stageRuns"],
  });
  const ledger = inMemoryLedger(stateWith([lane]));
  const listSuggestions = (sessionId: string) => (sessionId === "leader-1" ? [suggestion()] : []);
  const deps = { store: ledger, listSuggestions, laneId: "lane-1", sessionIds: ["leader-1"] };

  const first = await collectFollowups(deps);
  assert.equal(first.laneId, "lane-1");
  assert.equal(first.collected.length, 2, "two titles, recorded once each");
  assert.equal(first.skipped, 1, "the suggestion card repeats the manifest's title, so it is skipped");
  assert.deepEqual(
    first.collected.map((each) => ({ stage: each.stage, source: each.source, title: each.followup.title })),
    [
      { stage: "review", source: "manifest", title: "Rename the flag" },
      { stage: "review", source: "manifest", title: "Extract the retry helper" },
    ],
    "the manifest's follow-up is recorded first, so it is the one that carries the stage",
  );
  const titles = first.collected.map((each) => each.followup.title).sort();
  assert.deepEqual(titles, ["Extract the retry helper", "Rename the flag"], "a repeated title is recorded once");
  const recorded = (await ledger.read()).followups;
  assert.equal(recorded.length, 2);
  assert.equal(recorded[0]!.group, "alpha", "a follow-up is filed in its lane's group");
  assert.equal(recorded[1]!.severity, "nit");

  const second = await collectFollowups(deps);
  assert.deepEqual(second.collected, [], "a second collection records nothing");
  assert.equal(second.skipped, 3);
  assert.equal((await ledger.read()).followups.length, 2);

  // A card whose title was dismissed is collected again: dismissal settles the old record, not the work.
  const dismissed = await dismiss(ledger, recorded[0]!.id);
  assert.equal(dismissed.status, "dismissed");
  const third = await collectFollowups(deps);
  assert.equal(third.collected.length, 1);
  assert.equal(third.collected[0]!.followup.title, recorded[0]!.title);
  assert.notEqual(third.collected[0]!.followup.id, recorded[0]!.id);
});

test("a lane whose suggestion card came from a subagent collects it, and a closed lane collects nothing", async () => {
  const lane = laneWith("lane-1", { leaderSessionId: "leader-1" });
  const ledger = inMemoryLedger(stateWith([lane]));
  const listSuggestions = (sessionId: string) => (sessionId === "child-1" ? [suggestion()] : []);
  const collected = await collectFollowups({
    store: ledger,
    listSuggestions,
    laneId: "lane-1",
    readSessions: async () => [sessionRecord("leader-1"), sessionRecord("child-1", { parentId: "leader-1" })],
  });
  assert.equal(collected.collected.length, 1, "the subagent's card is collected through the lane's session tree");
  assert.equal(collected.collected[0]!.source, "suggest_task");

  const closed = inMemoryLedger(stateWith([laneWith("lane-2", { status: "closed" })]));
  const none = await collectFollowups({ store: closed, listSuggestions: () => [suggestion()], laneId: "lane-2" });
  assert.deepEqual(none, { laneId: "lane-2", collected: [], skipped: 0 });
  assert.equal((await closed.read()).followups.length, 0);

  await assert.rejects(
    () => collectFollowups({ store: ledger, listSuggestions, laneId: "lane-404" }),
    FactoryNotFoundError,
  );
  assert.equal(followupKey({ laneId: "lane-1", stage: "review", title: "Rename" }), "lane-1\u0000review\u0000Rename");
});

test("the aggregate draws promoted follow-ups first, then the open ones, filtered by group", () => {
  const alpha = laneWith("lane-1", {
    group: "alpha",
    title: "Alpha lane",
    stageRuns: [
      {
        id: "run-1", laneId: "lane-1", stageId: "review", skill: "factory-review", attempt: 1, status: "passed",
        manifest: {
          node: "review", attempt: 1, status: "ok", summary: "", artifacts: [], checks: [], findings: [], escalations: [], 
          followups: [manifestFollowup("Rename the flag", "The name is stale.")],
          memory_notes: [],
        },
      },
    ] as FactoryLane["stageRuns"],
  });
  const beta = laneWith("lane-2", { group: "beta", title: "Beta lane" });
  const followups: FactoryFollowup[] = [
    followupWith("f1", "lane-1", { title: "Rename the flag", createdAt: "2026-03-01T10:00:00.000Z" }),
    followupWith("f2", "lane-1", { title: "Promoted one", promoted: true, status: "promoted", promotedAt: NOW, promotedTo: "task-9", createdAt: "2026-03-01T09:00:00.000Z" }),
    followupWith("f3", "lane-2", { title: "Beta work", group: "beta", createdAt: "2026-03-01T11:00:00.000Z", assignedTo: "lane-9" }),
    followupWith("f4", "lane-1", { title: "Dismissed one", status: "dismissed", createdAt: "2026-03-01T08:00:00.000Z" }),
    followupWith("f5", "lane-404", { title: "Orphaned one", createdAt: "2026-03-01T12:00:00.000Z" }),
  ];
  const state = stateWith([alpha, beta], followups);
  const all = aggregateFollowups(state);
  assert.deepEqual(all.map((entry) => entry.id), ["f2", "f3", "f1", "f4"], "promoted first, then open newest first, then dismissed; an orphan is dropped");
  const promoted = all[0]!;
  assert.equal(promoted.laneTitle, "Alpha lane");
  assert.equal(promoted.group, "alpha");
  assert.equal(promoted.status, "promoted");
  assert.equal(promoted.promotedTo, "task-9");
  assert.equal(promoted.promotedAt, NOW);
  assert.equal(promoted.stage, undefined, "a follow-up no manifest names derives no stage");
  const renamed = all.find((entry) => entry.id === "f1")!;
  assert.equal(renamed.stage, "review", "the stage comes from the manifest that named it");
  assert.equal(renamed.createdAt, "2026-03-01T10:00:00.000Z");
  const betaEntry = all.find((entry) => entry.id === "f3")!;
  assert.equal(betaEntry.group, "beta");
  assert.equal(betaEntry.assignedTo, "lane-9");
  assert.equal(betaEntry.laneId, "lane-2");
  assert.equal(betaEntry.problem, "Something to do later.");
  assert.deepEqual(betaEntry.files, []);

  assert.deepEqual(aggregateFollowups(state, { group: "beta" }).map((entry) => entry.id), ["f3"]);
  assert.deepEqual(aggregateFollowups(state, { group: "gamma" }), []);
});

test("the action helpers promote, dismiss and hand a follow-up to an existing lane through the store", async () => {
  const ledger = inMemoryLedger(stateWith([laneWith("lane-1"), laneWith("lane-2")], [followupWith("f1", "lane-1"), followupWith("f2", "lane-1")]));
  const promoted = await promote(ledger, "f1", { promotedTo: "task-7", requestId: "req-1" });
  assert.equal(promoted.status, "promoted");
  assert.equal(promoted.promotedTo, "task-7");
  assert.equal((await promote(ledger, "f1", { promotedTo: "task-7", requestId: "req-1" })).promotedTo, "task-7", "a resent promotion changes nothing");

  const dismissed = await dismiss(ledger, "f2");
  assert.equal(dismissed.status, "dismissed");
  assert.equal((await dismiss(ledger, "f2")).status, "dismissed", "a resent dismissal changes nothing");

  await assert.rejects(() => promote(ledger, "nope"), FactoryNotFoundError);

  const assigned = await assign(ledger, "f1", "lane-2");
  assert.equal(assigned.assignedTo, "lane-2");
  assert.equal(assigned.status, "promoted", "assigning never settles a follow-up");
});

test("assigning a follow-up to a new lane starts it from the follow-up's problem and hands the follow-up to it", async () => {
  const origin = laneWith("lane-1", { repoDir: "/repos/alpha" });
  const ledger = inMemoryLedger(stateWith([origin], [followupWith("f1", "lane-1", {
    title: "Extract the retry helper",
    problem: "The retry loop is written twice.\n\nFix: Move it into lib/retry.ts.",
    severity: "suggestion",
    files: ["src/a.ts"],
  })]));
  const started: FactoryStartLaneInput[] = [];
  const engine = {
    startLane: async (input: FactoryStartLaneInput): Promise<FactoryStartLaneResult> => {
      started.push(input);
      const created = laneWith(`lane-new-${String(started.length)}`, { title: input.title, group: input.group, repoDir: input.cwd });
      ledger.store.lanes.push(created);
      return { lane: created, decisions: [], artifacts: [] };
    },
  };
  const result = await assignToNewLane({ store: ledger, engine, id: "f1" });
  assert.equal(started.length, 1);
  const input = started[0]!;
  assert.equal(input.title, "Extract the retry helper");
  assert.equal(input.group, "alpha");
  assert.equal(input.cwd, "/repos/alpha", "the new lane works in the repository the follow-up came from");
  assert.match(input.prompt, /^# Extract the retry helper/u);
  assert.match(input.prompt, /The retry loop is written twice\./u);
  assert.match(input.prompt, /Fix: Move it into lib\/retry\.ts\./u);
  assert.match(input.prompt, /Severity: suggestion/u);
  assert.match(input.prompt, /Files: src\/a\.ts/u);
  assert.match(input.prompt, /Raised by lane lane-1 \("Lane lane-1"\)\./u);
  assert.equal(result.lane.id, "lane-new-1");
  assert.equal(result.followup.assignedTo, "lane-new-1");
  assert.equal(result.followup.promoted, true, "a follow-up that became a lane is promoted with that lane");
  assert.equal(result.followup.promotedTo, "lane-new-1");

  // A request naming its own title, spec, group, pool and directory wins over the follow-up's defaults.
  const explicit = await assignToNewLane({
    store: ledger,
    engine,
    id: "f1",
    request: { title: "Retry helper", spec: "Do the extraction.", group: "beta", pipeline: "quick", workerPool: "gpu", cwd: "/repos/other", worktree: false },
  });
  assert.equal(explicit.lane.id, "lane-new-2");
  const second = started[1]!;
  assert.equal(second.title, "Retry helper");
  assert.equal(second.prompt, "Do the extraction.");
  assert.equal(second.group, "beta");
  assert.equal(second.pipeline, "quick");
  assert.equal(second.workerPool, "gpu");
  assert.equal(second.cwd, "/repos/other");
  assert.equal(second.worktree, false);
});

test("starting a lane for a follow-up starts nothing when the follow-up is unknown or the engine fails", async () => {
  const origin = laneWith("lane-1");
  const ledger = inMemoryLedger(stateWith([origin], [followupWith("f1", "lane-1")]));
  let starts = 0;
  const failing = {
    startLane: async (): Promise<FactoryStartLaneResult> => {
      starts += 1;
      throw new Error("Unknown worker pool: gpu");
    },
  };
  await assert.rejects(() => assignToNewLane({ store: ledger, engine: failing, id: "f1" }), /Unknown worker pool/u);
  assert.equal(starts, 1);
  const untouched = (await ledger.read()).followups.find((each) => each.id === "f1")!;
  assert.equal(untouched.assignedTo, undefined, "a lane that failed to start leaves the follow-up untouched");
  assert.equal(untouched.status, "open");

  const noStarts = { startLane: async (): Promise<FactoryStartLaneResult> => { starts += 1; throw new Error("never called"); } };
  await assert.rejects(() => assignToNewLane({ store: ledger, engine: noStarts, id: "nope" }), FactoryNotFoundError);
  assert.equal(starts, 1);
});

test("a follow-up already promoted somewhere else keeps that record while the lane it started runs", async () => {
  const origin = laneWith("lane-1");
  const ledger = inMemoryLedger(stateWith([origin], [followupWith("f1", "lane-1", {
    promoted: true,
    status: "promoted",
    promotedAt: NOW,
    promotedTo: "other-lane",
  })]));
  const engine = {
    startLane: async (input: FactoryStartLaneInput): Promise<FactoryStartLaneResult> => {
      const created = laneWith("lane-new", { title: input.title });
      ledger.store.lanes.push(created);
      return { lane: created, decisions: [], artifacts: [] };
    },
  };
  const result = await assignToNewLane({ store: ledger, engine, id: "f1" });
  assert.equal(result.lane.id, "lane-new");
  assert.equal(result.followup.promotedTo, "other-lane", "the earlier promotion keeps the record");
  assert.equal(result.followup.assignedTo, "lane-new", "and the new lane is still where the work runs");
  assert.throws(
    () => promoteFollowup(
      stateWith([origin], [followupWith("f2", "lane-1", { promoted: true, status: "promoted", promotedTo: "one" })]),
      { followupId: "f2", promotedTo: "two" },
      { now: () => new Date(NOW), uuid: () => "x" },
    ),
    FactoryConflictError,
  );
});

test("the spec a follow-up becomes is bounded to what a lane accepts", () => {
  const spec = followupSpec({ title: "Rename", problem: "p".repeat(20_000), severity: "nit", files: [], laneId: "lane-1" });
  assert.ok(spec.length <= 16_000, "the spec stays inside the lane prompt limit");
  assert.ok(spec.endsWith("…"));
});
