/** The Factory's outcome aggregate against a ledger held in memory: the attempts, failures, loops, time and spend it
 * counts per pipeline and per stage; the named rates over what the ledger retained; the Arena outcomes the
 * comparison note artifacts carry; the group filter; and the zeros an empty or unattempted scope answers. */
import assert from "node:assert/strict";
import { test } from "vitest";

import { aggregateOutcomes, type FactoryOutcomesResponse } from "./outcomes.ts";
import { defaultPipeline } from "./pipelines.ts";
import type { FactoryPipeline } from "./pipelines.ts";
import { FACTORY_STATE_VERSION } from "./state-machine.ts";
import type { FactoryArtifact, FactoryDecision, FactoryLane, FactoryStageRun, FactoryState } from "./state-machine.ts";

const NOW = "2026-03-01T12:00:00.000Z";

/** A counter for the run ids, so a ledger this test builds is the same one every time. */
let runCounter = 0;

function run(stageId: string, status: FactoryStageRun["status"], overrides: Partial<FactoryStageRun> = {}): FactoryStageRun {
  runCounter += 1;
  return {
    id: `run-${stageId}-${status}-${runCounter}`,
    laneId: "lane-a",
    stageId,
    skill: `factory-${stageId}`,
    attempt: 1,
    status,
    ...overrides,
  };
}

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

/** A pipeline with the given stage ids, so a test can name a shape the built-in does not have. */
function pipelineOf(name: string, stageIds: readonly string[]): FactoryPipeline {
  return {
    name,
    worktree: false,
    stages: stageIds.map((id) => ({ id, skill: `factory-${id}`, maxRetries: 2 })),
  };
}

function stateWith(input: {
  lanes?: FactoryLane[];
  decisions?: FactoryDecision[];
  artifacts?: FactoryArtifact[];
} = {}): FactoryState {
  return {
    version: FACTORY_STATE_VERSION,
    revision: 1,
    lanes: input.lanes ?? [],
    decisions: input.decisions ?? [],
    artifacts: input.artifacts ?? [],
    followups: [],
    drafts: [],
    groupBindings: {},
  };
}

function decision(id: string, laneId: string, kind: FactoryDecision["kind"]): FactoryDecision {
  return {
    id,
    laneId,
    stageId: "verify",
    loop: 1,
    kind,
    priority: 10,
    header: { project: "hui", lane: `Lane ${laneId}`, stage: "verify", loop: 1 },
    impact: { headline: "Needs a decision", detail: "Something waits" },
    whatChanged: "Changed the store.",
    whyBlocked: "Two checks are red.",
    recommendation: "Fix the checks first.",
    questions: [{ header: "Decision", question: "What now?", multiSelect: false, input: "options", options: [{ label: "Fix" }, { label: "Ship" }] }],
    options: [{ id: "fix", label: "Fix", recommended: true }, { id: "ship", label: "Ship" }],
    status: "open",
    createdAt: NOW,
  };
}

function note(id: string, laneId: string, label: string): FactoryArtifact {
  return { id, laneId, kind: "note", label, createdAt: NOW };
}

test("an empty ledger answers zeros and no rates at all", () => {
  const outcomes: FactoryOutcomesResponse = aggregateOutcomes(stateWith());
  for (const rate of ["loopBacksPerLane", "escalationRate", "verifyRedRate"] as const) {
    assert.equal(rate in outcomes, false, `${rate} rides no key at all while it has no denominator`);
    assert.equal((outcomes as unknown as Record<string, unknown>)[rate], undefined, `${rate} is absent, never zero`);
  }
  assert.deepEqual(outcomes, {
    lanes: 0,
    loopBacks: 0,
    escalations: 0,
    escalatedLanes: 0,
    verifyAttempts: 0,
    verifyFailed: 0,
    shepherdRounds: 0,
    arenaWinners: 0,
    arenaSplits: 0,
    timeMs: 0,
    costUsd: 0,
    pipelines: [],
  });
});

test("the aggregate counts attempts, failures, loops, time and spend per pipeline and per stage", () => {
  const working = laneWith("lane-a", {
    stageRuns: [
      run("plan", "passed", { id: "run-plan", costUsd: 0.04 }),
      run("implement", "passed", { id: "run-impl", costUsd: 0.17 }),
      run("verify", "failed", { id: "run-verify-1", costUsd: 0.1 }),
      run("verify", "waiting_decision", { id: "run-verify-2", costUsd: 0.03 }),
    ],
    loopCounts: { "verify->implement": 2 },
    loopEvents: [
      { id: "loop-1", laneId: "lane-a", fromStageId: "verify", toStageId: "implement", reason: "Checks red", attempt: 2, createdAt: NOW },
      { id: "loop-2", laneId: "lane-a", fromStageId: "verify", toStageId: "implement", reason: "Checks red again", attempt: 2, createdAt: NOW },
    ],
    stageVisits: { plan: 1, implement: 1, verify: 3 },
    stageTimeMs: { plan: 12_000, implement: 60_000, verify: 96_000 },
    costUsd: 0.42,
  });
  const finished = laneWith("lane-b", {
    pipeline: pipelineOf("quick-fix", ["plan", "implement", "verify"]),
    status: "completed",
    stageRuns: [
      run("plan", "passed", { id: "run-b-plan", costUsd: 0.05 }),
      run("verify", "passed", { id: "run-b-verify", costUsd: 0.2 }),
    ],
    loopCounts: { "verify->implement": 1 },
    stageTimeMs: { plan: 4_000, verify: 30_000 },
  });

  const outcomes = aggregateOutcomes(stateWith({ lanes: [working, finished] }));
  assert.equal(outcomes.lanes, 2);
  assert.equal(outcomes.loopBacks, 3);
  assert.equal(outcomes.loopBacksPerLane, 1.5);
  assert.equal(outcomes.verifyAttempts, 2, "one failed and one passed verify attempt settled; the waiting one did not");
  assert.equal(outcomes.verifyFailed, 1);
  assert.equal(outcomes.verifyRedRate, 0.5);
  assert.equal(outcomes.shepherdRounds, 0);
  assert.equal(outcomes.timeMs, 202_000);
  assert.equal(outcomes.costUsd, 0.67, "the stored lane cost wins; a lane that stored none falls back to its runs");

  assert.deepEqual(outcomes.pipelines.map((row) => row.pipeline), ["default-sdlc", "quick-fix"], "the most lanes first");
  const [builtin, quick] = outcomes.pipelines as [typeof outcomes.pipelines[0], typeof outcomes.pipelines[0]];

  assert.equal(builtin.lanes, 1);
  assert.equal(builtin.loopBacks, 2);
  assert.equal(builtin.loopBacksPerLane, 2);
  assert.equal(builtin.verifyAttempts, 1);
  assert.equal(builtin.verifyFailed, 1);
  assert.equal(builtin.verifyRedRate, 1);
  assert.equal(builtin.timeMs, 168_000);
  assert.equal(builtin.costUsd, 0.42);
  assert.deepEqual(builtin.stages.map((stage) => stage.stageId), ["plan", "implement", "verify", "review", "pr", "shepherd"],
    "every stage the stored pipeline defines, in its own order, even the ones that never ran");

  const verify = builtin.stages.find((stage) => stage.stageId === "verify")!;
  assert.deepEqual(verify, {
    stageId: "verify",
    attempts: 2,
    passed: 0,
    failed: 1,
    failedRate: 1,
    loopBacks: 2,
    timeMs: 96_000,
    costUsd: 0.13,
  });
  const plan = builtin.stages.find((stage) => stage.stageId === "plan")!;
  assert.equal(plan.attempts, 1);
  assert.equal(plan.passed, 1);
  assert.equal(plan.failed, 0);
  assert.equal(plan.failedRate, 0, "a stage whose only settled attempt passed is 0% failed, not absent");
  const never = builtin.stages.find((stage) => stage.stageId === "review")!;
  assert.deepEqual(never, { stageId: "review", attempts: 0, passed: 0, failed: 0, loopBacks: 0, timeMs: 0, costUsd: 0 });
  assert.equal("failedRate" in never, false, "a stage that never settled an attempt has no rate to divide by");

  assert.equal(quick.lanes, 1);
  assert.equal(quick.loopBacksPerLane, 1);
  assert.equal(quick.verifyRedRate, 0, "a pipeline whose only verify attempt passed is 0% red, not absent");
  assert.equal(quick.costUsd, 0.25);
  assert.deepEqual(quick.stages.map((stage) => stage.stageId), ["plan", "implement", "verify"]);
});

test("a lane whose stored pipeline no longer names a stage still counts that stage's runs, loops and timing", () => {
  const lane = laneWith("lane-a", {
    pipeline: pipelineOf("quick-fix", ["plan", "implement"]),
    stageRuns: [run("plan", "passed"), run("verify", "failed", { costUsd: 0.2 }), run("shepherd", "passed")],
    loopCounts: { "verify->implement": 1 },
    stageTimeMs: { verify: 45_000 },
  });

  const outcomes = aggregateOutcomes(stateWith({ lanes: [lane] }));
  const row = outcomes.pipelines[0]!;
  assert.deepEqual(row.stages.map((stage) => stage.stageId), ["plan", "implement", "verify", "shepherd"],
    "the pipeline's own stages keep their order and the ledger's extra stages follow");
  assert.equal(row.verifyRedRate, 1);
  assert.equal(row.shepherdRounds, 1, "shepherd rounds count attempts at the shepherd stage");
  assert.equal(row.stages.find((stage) => stage.stageId === "verify")!.timeMs, 45_000);
  assert.equal(row.stages.find((stage) => stage.stageId === "verify")!.loopBacks, 1);
});

test("escalations count the retained escalation cards of the lanes in scope, and the rate is the share of lanes that escalated", () => {
  const first = laneWith("lane-a");
  const second = laneWith("lane-b");
  const outcomes = aggregateOutcomes(stateWith({
    lanes: [first, second],
    decisions: [
      decision("d1", "lane-a", "escalation"),
      decision("d2", "lane-a", "escalation"),
      decision("d3", "lane-b", "question"),
      decision("d4", "lane-gone", "escalation"),
    ],
  }));
  assert.equal(outcomes.escalations, 2);
  assert.equal(outcomes.escalatedLanes, 1, "lane-a raised both cards and lane-b raised none");
  assert.equal(outcomes.escalationRate, 0.5, "one of two lanes escalated, never 200% for a lane's second card");
  assert.equal(outcomes.pipelines[0]!.escalations, 2);
  assert.equal(outcomes.pipelines[0]!.escalatedLanes, 1);
  assert.equal(outcomes.pipelines[0]!.escalationRate, 0.5);
});

test("a lane that escalated twice is still one lane's share, and a card on no lane in scope counts nowhere", () => {
  const lane = laneWith("lane-a");
  const outcomes = aggregateOutcomes(stateWith({
    lanes: [lane],
    decisions: [decision("d1", "lane-a", "escalation"), decision("d2", "lane-a", "escalation"), decision("d3", "lane-gone", "escalation")],
  }));
  assert.equal(outcomes.escalations, 2);
  assert.equal(outcomes.escalatedLanes, 1);
  assert.equal(outcomes.escalationRate, 1, "the only lane escalated, so the share is all of it, not twice it");
});

test("Arena outcomes are counted from the comparison note artifacts only", () => {
  const lane = laneWith("lane-a");
  const outcomes = aggregateOutcomes(stateWith({
    lanes: [lane],
    artifacts: [
      note("art-1", "lane-a", "Tier 2 Arena comparison: winner candidate-2"),
      note("art-2", "lane-a", "Tier 2 Arena comparison: winner candidate-1"),
      note("art-3", "lane-a", "Tier 2 Arena comparison: split"),
      note("art-4", "lane-a", "Tier 2 Arena candidates: two finished"),
      { ...note("art-5", "lane-a", "Tier 2 Arena comparison: split"), kind: "review" },
      note("art-6", "lane-a", "Tier 2 Arena comparison: winner "),
      note("art-7", "lane-gone", "Tier 2 Arena comparison: split"),
    ],
  }));
  assert.equal(outcomes.arenaWinners, 2);
  assert.equal(outcomes.arenaSplits, 1);
  assert.equal(outcomes.pipelines[0]!.arenaWinners, 2);
  assert.equal(outcomes.pipelines[0]!.arenaSplits, 1);
});

test("a group narrows every figure to its own lanes, and an unknown group answers an empty aggregate", () => {
  const alpha = laneWith("lane-a", { group: "alpha", costUsd: 1, stageRuns: [run("verify", "failed")], loopCounts: { "verify->implement": 1 } });
  const ops = laneWith("lane-b", { group: "ops", costUsd: 2, stageRuns: [run("verify", "passed")] });
  const state = stateWith({
    lanes: [alpha, ops],
    decisions: [decision("d1", "lane-b", "escalation")],
    artifacts: [note("art-1", "lane-b", "Tier 2 Arena comparison: split")],
  });

  const onlyOps = aggregateOutcomes(state, { group: "ops" });
  assert.equal(onlyOps.lanes, 1);
  assert.equal(onlyOps.loopBacks, 0);
  assert.equal(onlyOps.verifyAttempts, 1);
  assert.equal(onlyOps.verifyRedRate, 0);
  assert.equal(onlyOps.escalations, 1);
  assert.equal(onlyOps.escalatedLanes, 1);
  assert.equal(onlyOps.escalationRate, 1);
  assert.equal(onlyOps.arenaSplits, 1);
  assert.equal(onlyOps.costUsd, 2);

  const onlyAlpha = aggregateOutcomes(state, { group: "alpha" });
  assert.equal(onlyAlpha.lanes, 1);
  assert.equal(onlyAlpha.loopBacks, 1);
  assert.equal(onlyAlpha.loopBacksPerLane, 1);
  assert.equal(onlyAlpha.escalations, 0);
  assert.equal(onlyAlpha.escalatedLanes, 0);
  assert.equal(onlyAlpha.escalationRate, 0, "a lane that raised no card is 0% escalated, not absent");
  assert.equal(onlyAlpha.arenaSplits, 0);
  assert.equal(onlyAlpha.costUsd, 1);

  const ghost = aggregateOutcomes(state, { group: "ghost" });
  assert.deepEqual(ghost, aggregateOutcomes(stateWith({}), { group: "ghost" }));
});
