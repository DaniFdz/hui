/** The factory's bounded Agent Crew telemetry: which lanes and attempts appear, the timing the rows carry, the caps,
 * the clipped text a long prompt or report can never inflate, the one-shot live-session join with its route model and
 * context bar, the leader session a lane records and its own context bar, and the repository's memory badge. */
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  CREW_LABEL_LIMIT,
  CREW_MAX_LANES,
  CREW_MAX_LIVE_SESSIONS,
  CREW_MAX_SUBAGENTS_PER_LANE,
  CREW_TEXT_LIMIT,
  buildCrew,
  collectCrewSessions,
} from "./crew.ts";
import type { CrewLiveSession, CrewMemoryBadge, CrewPayload } from "./crew.ts";
import type { NodeManifest } from "./manifest.ts";
import { defaultPipeline } from "./pipelines.ts";
import type { FactoryPipeline } from "./pipelines.ts";
import { completeStage, createLane, emptyFactoryState, loopTo } from "./state-machine.ts";
import type { FactoryContext, FactoryLane, FactoryStageRun, FactoryState } from "./state-machine.ts";

/** A fixed instant every fixture hangs off, so no test reads the wall clock. */
const T0 = Date.UTC(2024, 0, 1, 0, 0, 0);
const iso = (offsetMs: number): string => new Date(T0 + offsetMs).toISOString();

/** A context whose clock and ids are deterministic: every call moves the clock a minute on. */
function context(): FactoryContext {
  let clock = 0;
  let id = 0;
  return {
    now: () => new Date(T0 + (clock++) * 60_000),
    uuid: () => `id-${++id}`,
  };
}

function stateWith(lanes: FactoryLane[]): FactoryState {
  const state = emptyFactoryState();
  state.lanes = lanes;
  return state;
}

function stageRun(over: Partial<FactoryStageRun> = {}): FactoryStageRun {
  return {
    id: "run-1",
    laneId: "lane-1",
    stageId: "implement",
    skill: "factory-implement",
    attempt: 1,
    status: "running",
    ...over,
  };
}

function laneFixture(over: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: "lane-1",
    title: "Fix the login form",
    prompt: "Make the login form accept a recovery code.",
    group: "default",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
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
    createdAt: iso(0),
    updatedAt: iso(0),
    ...over,
  };
}

/** A pipeline whose implement stage is pinned to a route and whose verify stage is not. */
const routedPipeline = (): FactoryPipeline => ({
  name: "routed",
  worktree: true,
  stages: [
    { id: "implement", skill: "factory-implement", route: "factory", maxRetries: 3 },
    { id: "verify", skill: "factory-verify", maxRetries: 3 },
  ],
});

function liveSession(over: Partial<CrewLiveSession> = {}): CrewLiveSession {
  return { id: "sess-1", parentId: "parent-1", cwd: "/worktrees/hui", status: "running", ...over };
}

/** Every string a payload carries, so a test can bound all of them at once. */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(stringsIn);
  return [];
}

test("an empty state answers an empty crew", () => {
  const payload = buildCrew({ state: emptyFactoryState(), now: new Date(T0) });
  assert.deepEqual(payload, { lanes: [], counts: { lanes: 0, subagents: 0, running: 0 } });
});

test("a running lane yields one leader row and one row per attempt, timed from the records and now", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const created = createLane(state, {
    title: "Fix the login form",
    prompt: "Make the login form accept a recovery code.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
    worker: "w1",
  }, ctx);
  const laneId = created.value.id;
  // plan starts at T0 and passes a minute later, starting implement's first attempt at T0+60s.
  completeStage(state, { laneId, outcome: "passed", summary: "Plan ready." }, ctx);
  // implement loops back onto itself at T0+120s, so its second attempt is the one in hand.
  loopTo(state, { laneId, targetStageId: "implement", reason: "The tests failed." }, ctx);
  const lane = state.lanes[0]!;
  assert.equal(lane.currentStageId, "implement");
  assert.equal(lane.status, "running");

  const now = new Date(T0 + 150_000);
  const payload = buildCrew({ state, now });
  assert.deepEqual(payload.counts, { lanes: 1, subagents: 3, running: 1 });
  assert.equal(payload.lanes.length, 1);

  const leader = payload.lanes[0]!.leader;
  assert.equal(leader.id, laneId);
  assert.equal(leader.laneId, laneId);
  assert.equal(leader.title, "Fix the login form");
  assert.equal(leader.status, "running");
  assert.equal(leader.group, "default");
  assert.equal(leader.stage, "implement");
  assert.equal(leader.label, "running · implement (attempt 2)");
  assert.equal(leader.visits, 3, "plan once and implement twice");
  assert.equal(leader.timeMs, 120_000, "plan's minute and implement's first minute");
  assert.equal(leader.elapsedMs, 30_000, "30s since the attempt in hand started at T0+120s");
  assert.equal(leader.worker, "w1");
  assert.equal(leader.sessionId, undefined, "no live session was given");

  const rows = payload.lanes[0]!.subagents;
  assert.deepEqual(rows.map((row) => row.id), ["id-6", "id-4", "id-2"], "the running attempt first, then newest settled");
  const [running, settledImplement, settledPlan] = rows as [typeof rows[number], typeof rows[number], typeof rows[number]];
  assert.equal(running.stage, "implement");
  assert.equal(running.role, "factory-implement");
  assert.equal(running.attempt, 2);
  assert.equal(running.status, "running");
  assert.equal(running.visits, 2);
  assert.equal(running.elapsedMs, 30_000, "a running attempt counts from its own start to now");
  assert.equal(running.label, "factory-implement · attempt 2");
  assert.equal(settledImplement.status, "failed");
  assert.equal(settledImplement.elapsedMs, 60_000, "a settled attempt carries its own durationMs");
  assert.equal(settledPlan.stage, "plan");
  assert.equal(settledPlan.status, "passed");
  assert.equal(settledPlan.visits, 1);
  assert.equal(settledPlan.returned, "Plan ready.");
  assert.equal(settledPlan.label, "factory-plan · attempt 1");

  assert.deepEqual(buildCrew({ state, now }), payload, "the same inputs answer the same rows");
});

test("a leader's clock is absent without a stage start and a terminal lane never appears", () => {
  const state = stateWith([
    laneFixture({ id: "done", status: "completed" }),
    laneFixture({ id: "bad", status: "failed" }),
    laneFixture({ id: "shut", status: "closed" }),
    laneFixture({ id: "live", status: "waiting_decision", currentStageId: "implement" }),
    laneFixture({ id: "quiet", status: "queued", currentStageId: undefined, updatedAt: iso(1000) }),
  ]);
  const payload = buildCrew({ state, now: new Date(T0 + 5000) });
  assert.deepEqual(payload.lanes.map((each) => each.id), ["quiet", "live"], "newest updatedAt first, terminals absent");
  assert.deepEqual(payload.counts, { lanes: 2, subagents: 0, running: 0 });
  const quiet = payload.lanes[0]!.leader;
  assert.equal("elapsedMs" in quiet, false, "no currentStageStartedAt, no elapsed time");
  assert.equal("stage" in quiet, false);
  assert.equal(quiet.label, "queued", "a lane with no stage is labelled by its status alone");
});

test("the lane cap and the per-lane subagent cap hold, and the running attempt sorts first", () => {
  const many = Array.from({ length: CREW_MAX_LANES + 6 }, (_, index) =>
    laneFixture({ id: `lane-${index}`, updatedAt: iso(index * 1000) }));
  const capped = buildCrew({ state: stateWith(many), now: new Date(T0 + 100_000) });
  assert.equal(capped.lanes.length, CREW_MAX_LANES);
  assert.equal(capped.lanes[0]!.id, `lane-${CREW_MAX_LANES + 5}`, "the newest lane leads");
  assert.equal(capped.lanes.at(-1)!.id, "lane-6");
  assert.equal(capped.counts.lanes, CREW_MAX_LANES);

  // A lane with a long history: the running attempt started first but is the row the sidebar must show.
  const runs: FactoryStageRun[] = [stageRun({ id: "run-oldest", status: "running", startedAt: iso(0) })];
  for (let index = 1; index <= CREW_MAX_SUBAGENTS_PER_LANE + 2; index += 1) {
    runs.push(stageRun({ id: `run-${index}`, status: "passed", startedAt: iso(index * 1000), durationMs: 500 }));
  }
  const payload = buildCrew({
    state: stateWith([laneFixture({ stageRuns: runs, stageVisits: { implement: runs.length } })]),
    now: new Date(T0 + 60_000),
  });
  const rows = payload.lanes[0]!.subagents;
  assert.equal(rows.length, CREW_MAX_SUBAGENTS_PER_LANE);
  assert.equal(rows[0]!.id, "run-oldest");
  assert.equal(rows[0]!.status, "running");
  assert.equal(rows[1]!.id, `run-${CREW_MAX_SUBAGENTS_PER_LANE + 2}`, "the newest settled attempt follows it");
  assert.deepEqual(payload.counts, { lanes: 1, subagents: CREW_MAX_SUBAGENTS_PER_LANE, running: 1 });
});

test("a lane with a long prompt and a long summary sends only bounded text and never the prompt", () => {
  const prompt = `PROMPT-MARKER-${"p".repeat(5000)}`;
  const summary = `SUMMARY-MARKER-${"s".repeat(5000)}`;
  const manifest: NodeManifest = {
    node: "factory-implement",
    attempt: 1,
    status: "ok",
    summary: `MANIFEST-MARKER-${"m".repeat(1000)}`,
    artifacts: [],
    checks: [],
    findings: [],
    escalations: [],
    followups: [],
    memory_notes: [],
  };
  const state = stateWith([
    laneFixture({
      prompt,
      stageRuns: [
        stageRun({ id: "run-settled", status: "passed", startedAt: iso(0), endedAt: iso(1000), durationMs: 1000, summary, manifest }),
      ],
    }),
  ]);
  const payload = buildCrew({ state, now: new Date(T0 + 1000) });
  const row = payload.lanes[0]!.subagents[0]!;
  assert.equal(row.returned, summary.slice(0, CREW_TEXT_LIMIT));
  assert.equal(row.returned?.length, CREW_TEXT_LIMIT);
  assert.ok(row.returned?.startsWith("SUMMARY-MARKER-"));
  assert.equal("brief" in row, false, "the node's own manifest summary is not the brief the Leader gave it");

  const serialized = JSON.stringify(payload);
  assert.ok(serialized.length < 2000, `the payload stayed under 2000 bytes (was ${serialized.length})`);
  assert.ok(!serialized.includes("PROMPT-MARKER-"), "the lane's prompt never rides the crew");
  assert.ok(!serialized.includes("MANIFEST-MARKER-"), "the manifest's full text never rides the crew");
  assert.ok(!serialized.includes("p".repeat(64)), "no long run of the prompt survived");
  for (const value of stringsIn(payload)) {
    assert.ok(value.length <= CREW_TEXT_LIMIT, `"${value.slice(0, 24)}…" is ${value.length} characters, past the crew's text cap`);
  }
});

test("a label clipped at its cap never splits a surrogate pair", () => {
  const skill = `${"a".repeat(CREW_LABEL_LIMIT - 1)}😀`;
  const payload = buildCrew({
    state: stateWith([laneFixture({ stageRuns: [stageRun({ id: "run-emoji", skill })] })]),
    now: new Date(T0 + 1000),
  });
  const label = payload.lanes[0]!.subagents[0]!.label!;
  assert.equal(label.length, CREW_LABEL_LIMIT - 1, "the pair at the cut moved the cut back one unit");
  assert.doesNotThrow(() => encodeURIComponent(label), "no lone surrogate reached the payload");
  assert.ok(label.startsWith("a".repeat(CREW_LABEL_LIMIT - 1)));
});

test("a route resolves to its model, the live session fills the fallback, the context and the session id", () => {
  const state = stateWith([
    laneFixture({
      id: "lane-a",
      cwd: "/worktrees/a",
      worktree: { path: "/worktrees/a-checkout", branch: "factory/a", repository: "hui" },
      pipeline: routedPipeline(),
      currentStageId: "implement",
      stageRuns: [
        stageRun({ id: "run-implement", laneId: "lane-a", stageId: "implement", skill: "factory-implement", status: "running", startedAt: iso(0) }),
        stageRun({ id: "run-verify", laneId: "lane-a", stageId: "verify", skill: "factory-verify", status: "running", startedAt: iso(1000) }),
      ],
    }),
  ]);
  const payload = buildCrew({
    state,
    now: new Date(T0 + 5000),
    live: [
      liveSession({ id: "sess-implement", cwd: "/worktrees/a-checkout/src", title: "factory-implement · lane-a", model: "openai/gpt-5", context: { used: 1500, window: 200_000 } }),
      liveSession({ id: "sess-verify", cwd: "/worktrees/a", title: "Something else", model: "openai/gpt-5-mini" }),
      liveSession({ id: "sess-elsewhere", cwd: "/worktrees/other", title: "factory-verify", model: "other/model" }),
    ],
    routeModel: (route) => (route === "factory" ? "anthropic/claude-sonnet-4-5" : undefined),
  });
  const rows = payload.lanes[0]!.subagents;
  const verify = rows.find((row) => row.id === "run-verify")!;
  const implement = rows.find((row) => row.id === "run-implement")!;

  assert.equal(implement.route, "factory");
  assert.equal(implement.model, "anthropic/claude-sonnet-4-5", "the route's model wins over the session's");
  assert.equal(implement.sessionId, "sess-implement", "a session inside the worktree joined the row whose skill its title names");
  assert.deepEqual(implement.context, { used: 1500, window: 200_000 });

  assert.equal("route" in verify, false, "a stage with no route carries none");
  assert.equal(verify.model, "openai/gpt-5-mini", "the live session's model is the fallback");
  assert.equal(verify.sessionId, "sess-verify", "a session in the lane's own cwd joins the newest running attempt");
  assert.equal("context" in verify, false, "a session with no usage carries no context bar");

  assert.ok(rows.every((row) => row.sessionId !== "sess-elsewhere"), "a session from another directory never joins");
  assert.equal(payload.lanes[0]!.leader.sessionId, undefined);
});

test("one live session is never joined to two rows and a settled attempt takes none", () => {
  const state = stateWith([
    laneFixture({
      stageRuns: [
        stageRun({ id: "run-settled", status: "passed", startedAt: iso(2000), durationMs: 500 }),
        stageRun({ id: "run-newest", startedAt: iso(1000) }),
        stageRun({ id: "run-oldest", startedAt: iso(0) }),
      ],
    }),
  ]);
  const payload = buildCrew({
    state,
    now: new Date(T0 + 5000),
    live: [liveSession({ id: "sess-only", title: "factory-implement", model: "openai/gpt-5", context: { used: 10, window: 100 } })],
  });
  const rows = payload.lanes[0]!.subagents;
  assert.deepEqual(rows.map((row) => row.id), ["run-newest", "run-oldest", "run-settled"]);
  assert.equal(rows.filter((row) => row.sessionId !== undefined).length, 1, "the session was joined once");
  assert.equal(rows.filter((row) => row.context !== undefined).length, 1);
  assert.equal(rows[0]!.sessionId, "sess-only", "the newest running attempt took it");
  assert.equal(rows[1]!.sessionId, undefined);
  assert.equal(rows[1]!.model, undefined);
  assert.equal(rows[2]!.sessionId, undefined, "a settled attempt takes no live session");
});

test("collectCrewSessions keeps only a subagent's sessions, newest first, capped, with its context", () => {
  const sessions = collectCrewSessions({
    records: [
      { id: "top", cwd: "/worktrees/hui", status: "running", updatedAt: iso(9000) },
      { id: "archived", parentId: "parent", cwd: "/worktrees/hui", status: "complete", updatedAt: iso(8000), archived: true },
      { id: "old", parentId: "parent", cwd: "/worktrees/hui", status: "running", title: "factory-plan", model: "openai/gpt-5", updatedAt: iso(1000) },
      { id: "middle", parentId: "parent", cwd: "/worktrees/hui", status: "waiting_decision", updatedAt: iso(2000) },
      { id: "newest", parentId: "parent", cwd: "/worktrees/hui", status: "running", title: "factory-implement", model: "anthropic/x", updatedAt: iso(3000) },
    ],
    usage: (sessionId) => (sessionId === "newest" ? { contextUsed: 1200, contextWindow: 200_000, contextParts: [] } : undefined),
  });
  assert.deepEqual(sessions.map((each) => each.id), ["newest", "middle", "old"], "no top-level or archived session, newest first");
  assert.deepEqual(sessions[0], {
    id: "newest",
    parentId: "parent",
    cwd: "/worktrees/hui",
    status: "running",
    title: "factory-implement",
    model: "anthropic/x",
    context: { used: 1200, window: 200_000 },
  });
  assert.equal("context" in sessions[1]!, false, "a lookup that answers nothing leaves the context out");
  assert.equal(sessions[1]!.title, undefined);
  assert.equal(sessions[1]!.model, undefined);
});

test("collectCrewSessions caps at CREW_MAX_LIVE_SESSIONS and keeps the newest", () => {
  const total = CREW_MAX_LIVE_SESSIONS + 25;
  const records = Array.from({ length: total }, (_, index) => ({
    id: `sess-${index}`,
    parentId: "parent",
    cwd: "/worktrees/hui",
    status: "running",
    updatedAt: iso(index * 1000),
  }));
  const sessions = collectCrewSessions({ records });
  assert.equal(sessions.length, CREW_MAX_LIVE_SESSIONS);
  assert.equal(sessions[0]!.id, `sess-${total - 1}`);
  assert.equal(sessions.at(-1)!.id, "sess-25");
  assert.equal(collectCrewSessions({ records: [] }).length, 0);
});

test("a lane's memory badge rides on the lane and its leader row, and is absent without one", () => {
  const badge: CrewMemoryBadge = { repo: "hui", bytes: 2048, updatedAt: iso(0) };
  const state = stateWith([
    laneFixture({ id: "lane-1" }),
    laneFixture({ id: "lane-2", repoDir: "/repos/other", updatedAt: iso(1000) }),
  ]);
  const asked: string[] = [];
  const payload = buildCrew({
    state,
    now: new Date(T0),
    memory: (repoDir) => {
      asked.push(repoDir);
      return repoDir === "/repos/hui" ? badge : undefined;
    },
  });
  const badged = payload.lanes.find((each) => each.id === "lane-1")!;
  const bare = payload.lanes.find((each) => each.id === "lane-2")!;
  assert.deepEqual(badged.memory, badge);
  assert.deepEqual(badged.leader.memory, badge);
  assert.equal("memory" in bare, false, "a repository with no memory file carries no badge");
  assert.equal("memory" in bare.leader, false);
  assert.equal(bare.memory, undefined);
  assert.deepEqual(asked.toSorted(), ["/repos/hui", "/repos/other"], "the lookup runs once per lane");

  const none = buildCrew({ state, now: new Date(T0) });
  assert.equal("memory" in none.lanes[0]!, false, "no lookup, no badge");
});

test("the payload's counters add up across lanes", () => {
  const state = stateWith([
    laneFixture({
      id: "lane-a",
      updatedAt: iso(1000),
      stageRuns: [
        stageRun({ id: "a-1", laneId: "lane-a", status: "running" }),
        stageRun({ id: "a-2", laneId: "lane-a", status: "passed", startedAt: iso(0), durationMs: 10 }),
      ],
    }),
    laneFixture({
      id: "lane-b",
      updatedAt: iso(500),
      stageRuns: [
        stageRun({ id: "b-1", laneId: "lane-b", status: "running" }),
        stageRun({ id: "b-2", laneId: "lane-b", status: "waiting_decision", startedAt: iso(0) }),
        stageRun({ id: "b-3", laneId: "lane-b", status: "failed", startedAt: iso(0), durationMs: 5 }),
      ],
    }),
  ]);
  const payload: CrewPayload = buildCrew({ state, now: new Date(T0 + 1000) });
  assert.deepEqual(payload.counts, { lanes: 2, subagents: 5, running: 2 });
  assert.equal(payload.lanes[0]!.subagents[0]!.status, "running");
  assert.equal("elapsedMs" in payload.lanes[1]!.subagents[1]!, false, "an attempt waiting on a decision carries no clock");
});

test("a lane whose leader session is live answers that id and its context bar on the leader row", () => {
  const state = stateWith([
    laneFixture({
      id: "lane-a",
      leaderSessionId: "leader-session",
      stageRuns: [stageRun({ id: "run-1", laneId: "lane-a", status: "running", startedAt: iso(0) })],
    }),
  ]);
  const payload = buildCrew({
    state,
    now: new Date(T0 + 5000),
    live: [liveSession({ id: "leader-session", parentId: undefined, cwd: "/worktrees/elsewhere", status: "running", context: { used: 4200, window: 200_000 } })],
  });
  const leader = payload.lanes[0]!.leader;
  assert.equal(leader.sessionId, "leader-session", "the lane's recorded leader session is the leader row's");
  assert.deepEqual(leader.context, { used: 4200, window: 200_000 }, "the leader's bar comes from its own live session");

  // The same lane with no live session for that id keeps the id and carries no bar.
  const offline = buildCrew({ state, now: new Date(T0 + 5000), live: [] });
  assert.equal(offline.lanes[0]!.leader.sessionId, "leader-session");
  assert.equal("context" in offline.lanes[0]!.leader, false, "no live session, no context bar");
});

test("a leader's live session joins the leader row only, never a subagent row in the same checkout", () => {
  const state = stateWith([
    laneFixture({
      id: "lane-a",
      leaderSessionId: "leader-session",
      cwd: "/worktrees/a",
      currentStageId: "implement",
      stageRuns: [stageRun({ id: "run-implement", laneId: "lane-a", stageId: "implement", skill: "factory-implement", status: "running", startedAt: iso(0) })],
    }),
  ]);
  const payload = buildCrew({
    state,
    now: new Date(T0 + 5000),
    // The leader's session sits in the lane's own checkout and its title names the running stage's skill: it still
    // never joins the stage attempt.
    live: [liveSession({ id: "leader-session", parentId: undefined, cwd: "/worktrees/a", title: "factory-implement · lane-a", context: { used: 900, window: 200_000 } })],
  });
  const lane = payload.lanes[0]!;
  assert.equal(lane.leader.sessionId, "leader-session");
  assert.deepEqual(lane.leader.context, { used: 900, window: 200_000 });
  const row = lane.subagents.find((each) => each.id === "run-implement")!;
  assert.equal(row.sessionId, undefined, "the leader's session never takes a subagent row");
  assert.equal("context" in row, false);
  assert.equal(row.model, undefined);
  assert.equal(payload.counts.running, 1, "the attempt is still counted as running");
});

test("collectCrewSessions keeps a leader session only when leaderIds names it and still drops an unnamed top-level one", () => {
  const records = [
    { id: "leader", cwd: "/worktrees/hui", status: "running", title: "General Chief", updatedAt: iso(4000) },
    { id: "top", cwd: "/worktrees/hui", status: "running", updatedAt: iso(3000) },
    { id: "archived-leader", cwd: "/worktrees/hui", status: "complete", updatedAt: iso(2000), archived: true },
    { id: "subagent", parentId: "parent", cwd: "/worktrees/hui", status: "running", updatedAt: iso(1000) },
  ];
  const withoutLeaders = collectCrewSessions({ records });
  assert.deepEqual(withoutLeaders.map((each) => each.id), ["subagent"], "no leaderIds: only a parented session is kept");

  const withLeaders = collectCrewSessions({
    records,
    leaderIds: ["leader", "archived-leader"],
    usage: (sessionId) => (sessionId === "leader" ? { contextUsed: 700, contextWindow: 200_000, contextParts: [] } : undefined),
  });
  assert.deepEqual(withLeaders.map((each) => each.id), ["leader", "subagent"], "the named leader joins the subagent, newest first");
  assert.equal(withLeaders[0]!.parentId, undefined, "a top-level leader session carries no parent");
  assert.deepEqual(withLeaders[0]!.context, { used: 700, window: 200_000 });
  assert.equal(withLeaders[1]!.parentId, "parent");
});

test("a lane with no leaderSessionId carries neither a leader sessionId nor a context bar", () => {
  const state = stateWith([laneFixture({ id: "lane-a", stageRuns: [stageRun({ id: "run-1", laneId: "lane-a" })] })]);
  const payload = buildCrew({
    state,
    now: new Date(T0 + 5000),
    live: [liveSession({ id: "sess-1", title: "factory-implement" })],
  });
  const leader = payload.lanes[0]!.leader;
  assert.equal("sessionId" in leader, false, "no leaderSessionId, no session id on the leader row");
  assert.equal("context" in leader, false, "and no context bar either");
  assert.equal(payload.lanes[0]!.subagents[0]!.sessionId, "sess-1", "the subagent join is untouched");
});
