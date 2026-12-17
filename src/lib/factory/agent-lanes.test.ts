/**
 * The Agent Lanes timeline model: one lane per agent (the Lane Leader and each stage that ran), one timed block per
 * stage attempt from its real start and end, blocks growing to "now" while running or waiting, hand-offs to the next
 * stage (or the loop-back target), the waiting block's decision with its derived Approve/Reject, the widened window
 * and the bounded block count.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDecision, FactoryLane, FactoryStageRun } from "../../api/schema/factory.ts";
import {
  agentStatusLabel,
  buildAgentLanes,
  formatSpan,
  handoffGeometry,
  laneWindowTicks,
  taskBlockBox,
  taskStatusLabel,
  taskTimeLabel,
} from "./agent-lanes.ts";

const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function run(id: string, stageId: string, attempt: number, patch: Partial<FactoryStageRun> = {}): FactoryStageRun {
  return {
    id,
    laneId: "lane-1",
    stageId,
    skill: `factory-${stageId}`,
    attempt,
    status: "passed",
    startedAt: ago(20),
    endedAt: ago(18),
    durationMs: 120_000,
    summary: `Attempt ${attempt} passed`,
    ...patch,
  };
}

function lane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: "lane-1",
    title: "Ship the inbox",
    prompt: "Ship the inbox",
    group: "factory",
    repoDir: "/repo",
    cwd: "/repo",
    pipeline: {
      name: "default-sdlc",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", route: "planner", maxRetries: 0 },
        { id: "implement", skill: "factory-implement", routes: ["worker", "fast"], maxRetries: 0 },
        { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3 },
        { id: "review", skill: "factory-review", route: "reviewer", maxRetries: 2 },
      ],
    },
    status: "waiting_decision",
    currentStageId: "verify",
    stageRuns: [
      run("r-plan", "plan", 1),
      run("r-impl", "implement", 1),
      run("r-verify", "verify", 2, { status: "waiting_decision", startedAt: ago(6), endedAt: undefined, durationMs: undefined, summary: undefined, decisionId: "d-1" }),
    ],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    waitingDecisionId: "d-1",
    worker: "local",
    workerPool: "default",
    createdAt: ago(30),
    updatedAt: ago(1),
    ...overrides,
  };
}

function decision(overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id: "d-1",
    laneId: "lane-1",
    stageId: "verify",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "factory", lane: "Ship the inbox", stage: "verify", loop: 1 },
    impact: { headline: "Both candidates pass.", detail: "Pick one to merge." },
    evidence: [],
    options: [
      { id: "b", label: "Candidate B", recommended: true },
      { id: "a", label: "Abort", description: "Close the lane" },
    ],
    status: "open",
    createdAt: ago(5),
    ...overrides,
  };
}

test("one lane per agent that ran, the Lane Leader first, and the agent's status says Needs you once a block waits", () => {
  const model = buildAgentLanes(lane(), [decision()], NOW);
  assert.deepEqual(model.agents.map((agent) => agent.name), ["Lane Leader", "Plan", "Implement", "Verify"]);
  assert.deepEqual(model.agents.map((agent) => agent.id), ["leader", "stage:plan", "stage:implement", "stage:verify"]);
  assert.equal(model.agents[0]!.status, "idle", "the leader has no block of its own and waits for an answer elsewhere");
  assert.equal(model.agents.find((agent) => agent.id === "stage:verify")!.status, "waiting");
  assert.equal(model.agents.find((agent) => agent.id === "stage:plan")!.status, "idle");
  assert.equal(model.agents.find((agent) => agent.id === "stage:implement")!.model, "worker", "the first route the stage names");
  assert.equal(model.agents.find((agent) => agent.id === "stage:verify")!.model, "verifier");
  assert.equal(model.agents.find((agent) => agent.id === "stage:plan")!.initials, "PL");
  assert.equal(model.needsYou, 1);
});

test("a block is placed by its real start and end, and a running or waiting attempt reaches now", () => {
  const model = buildAgentLanes(lane(), [decision()], NOW);
  const plan = model.tasks.find((task) => task.id === "r-plan")!;
  assert.equal(plan.status, "done");
  assert.equal(plan.start, NOW - 20 * 60_000);
  assert.equal(plan.end, NOW - 18 * 60_000);
  assert.equal(plan.title, "Plan · attempt 1");
  assert.equal(plan.summary, "Attempt 1 passed");
  assert.deepEqual(plan.tools, ["factory-plan", "planner"]);
  const waiting = model.tasks.find((task) => task.id === "r-verify")!;
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.end, undefined, "a waiting attempt has not ended: its block grows to now");
  assert.equal(waiting.decision?.id, "d-1");
  assert.equal(waiting.approveOptionId, "b", "the recommended candidate is the Approve choice");
  assert.equal(waiting.rejectOptionId, "a", "Abort is the Reject choice");
});

test("a settled attempt with no endedAt is placed by startedAt + durationMs, and an attempt that never started is not drawn", () => {
  const model = buildAgentLanes(lane({ stageRuns: [
    run("r-plan", "plan", 1, { endedAt: undefined, durationMs: 60_000, startedAt: ago(10) }),
    run("r-pending", "implement", 1, { status: "pending", startedAt: undefined, endedAt: undefined, durationMs: undefined }),
    run("r-ghost", "review", 1, { startedAt: "not a date" }),
  ] }), [], NOW);
  assert.deepEqual(model.tasks.map((task) => task.id), ["r-plan"]);
  assert.equal(model.tasks[0]!.end, NOW - 9 * 60_000);
  assert.deepEqual(model.agents.map((agent) => agent.id), ["leader", "stage:plan"], "a stage that never started draws no lane");
});

test("a passed attempt hands off to the next stage, a failed one to the stage it loops back to, else the leader", () => {
  const model = buildAgentLanes(lane({ stageRuns: [
    run("r-plan", "plan", 1),
    run("r-verify-fail", "verify", 1, { status: "failed", failure: "Two checks red", summary: undefined }),
    run("r-review", "review", 1, { startedAt: ago(16), endedAt: ago(15) }),
  ], status: "running", waitingDecisionId: undefined }), [], NOW);
  const byId = new Map(model.tasks.map((task) => [task.id, task]));
  assert.equal(byId.get("r-plan")!.handoffTo, "stage:implement");
  assert.equal(byId.get("r-verify-fail")!.handoffTo, "stage:implement", "verify loops back to implement");
  assert.equal(byId.get("r-verify-fail")!.summary, "Two checks red", "a failure's sentence is the summary it shows");
  assert.equal(byId.get("r-review")!.handoffTo, "leader", "the last stage hands back to the leader");
});

test("a window of thirty minutes widens to fit an old attempt and never grows past a day", () => {
  const recent = buildAgentLanes(lane(), [], NOW);
  assert.equal(recent.span, 30 * 60_000);
  assert.equal(recent.windowStart, NOW - 30 * 60_000);
  assert.equal(recent.windowEnd, NOW);
  const old = buildAgentLanes(lane({ stageRuns: [run("r-old", "plan", 1, { startedAt: ago(240), endedAt: ago(230) })] }), [], NOW);
  assert.equal(old.span, 240 * 60_000, "four hours of history fits the window");
  const ancient = buildAgentLanes(lane({ stageRuns: [run("r-ancient", "plan", 1, { startedAt: ago(60 * 72), endedAt: ago(60 * 71) })] }), [], NOW);
  assert.equal(ancient.span, 24 * 60 * 60_000, "a lane from days ago draws the last day, not all of it");
});

test("blocks sit where their times are, never narrower than a pressable sliver, and ticks label the window", () => {
  const model = buildAgentLanes(lane(), [], NOW);
  const plan = model.tasks.find((task) => task.id === "r-plan")!;
  // 30-minute window: a block from 20m ago to 18m ago sits at ~33% and is ~6.7% wide.
  const box = taskBlockBox(model, plan, NOW);
  assert.ok(Math.abs(box.left - 33.33) < 0.5, `left ${box.left}`);
  assert.ok(Math.abs(box.width - 6.67) < 0.5, `width ${box.width}`);
  const waiting = model.tasks.find((task) => task.id === "r-verify")!;
  const open = taskBlockBox(model, waiting, NOW);
  assert.ok(Math.abs(open.left + open.width - 100) < 0.01, "a block that has not ended reaches the right edge, now");
  assert.ok(open.width >= 20, "the wait from 6m ago is a wide block");
  const sliver = taskBlockBox(model, { start: NOW - 1000, end: NOW - 500 }, NOW);
  assert.ok(sliver.width >= 1.5, "a one-second attempt keeps a sliver wide enough to press");
  const outside = taskBlockBox(model, { start: NOW - 90 * 60_000, end: NOW - 80 * 60_000 }, NOW);
  assert.equal(outside.left, 0);
  assert.deepEqual(laneWindowTicks({ span: 30 * 60_000, windowStart: NOW - 30 * 60_000 }, 3).map((tick) => tick.label), ["30m", "20m", "10m", "now"]);
  assert.equal(formatSpan(45_000), "45s");
  assert.equal(formatSpan(3_600_000), "1h");
  assert.equal(formatSpan(48 * 3_600_000), "2d");
});

test("a hand-off curve leaves the settled block's right edge for the target agent's next block", () => {
  const model = buildAgentLanes(lane({ stageRuns: [
    run("r-plan", "plan", 1, { startedAt: ago(20), endedAt: ago(18) }),
    run("r-impl", "implement", 1, { startedAt: ago(18), endedAt: ago(16) }),
  ] }), [], NOW);
  const plan = model.tasks.find((task) => task.id === "r-plan")!;
  const geometry = handoffGeometry(model, plan, NOW);
  assert.ok(geometry, "a settled block with a hand-off target draws a curve");
  assert.ok(geometry.to.x >= geometry.from.x, "the curve never runs backwards in time");
  assert.equal(geometry.from.y, 1.5, "Plan is the second row: its centre is at y 1.5");
  assert.equal(geometry.to.y, 2.5, "Implement is the third row");
  assert.match(geometry.path, /^M [\d.]+ [\d.]+ C /u);
  assert.equal(handoffGeometry(model, { ...plan, handoffTo: undefined }, NOW), undefined);
  assert.equal(handoffGeometry(model, { ...plan, handoffTo: "nobody" }, NOW), undefined, "an unknown target draws nothing");
});

test("at most forty attempts are drawn, the newest ones, so a long lane draws what a short one does", () => {
  const runs = Array.from({ length: 500 }, (_, index) => run(`r-${index}`, index % 2 === 0 ? "implement" : "verify", index + 1, {
    startedAt: new Date(NOW - (500 - index) * 60_000).toISOString(),
    endedAt: new Date(NOW - (500 - index) * 60_000 + 30_000).toISOString(),
    durationMs: 30_000,
  }));
  const model = buildAgentLanes(lane({ stageRuns: runs, status: "running", waitingDecisionId: undefined }), [], NOW);
  assert.equal(model.tasks.length, 40);
  assert.equal(model.tasks[0]!.id, "r-499", "the newest attempt comes first");
  assert.equal(model.agents.length, 3, "leader plus the two stages that ran");
});

test("the status words read as a reader expects", () => {
  assert.equal(agentStatusLabel("waiting"), "Needs you");
  assert.equal(agentStatusLabel("running"), "Running");
  assert.equal(agentStatusLabel("idle"), "Idle");
  assert.deepEqual(["done", "running", "waiting", "failed"].map((status) => taskStatusLabel(status as never)), ["Done", "Running", "Waiting for you", "Failed"]);
  assert.equal(taskTimeLabel({ start: NOW - 120_000, end: NOW - 30_000, status: "done" }, NOW), "1m 30s · ended 30s ago");
  assert.equal(taskTimeLabel({ start: NOW - 90_000, end: undefined, status: "running" }, NOW), "running for 1m 30s");
  assert.equal(taskTimeLabel({ start: NOW - 60_000, end: undefined, status: "waiting" }, NOW), "waiting for 1m 00s");
});
