/**
 * Tests for `lib/factory/state-machine-model.ts`: the diagram's states (one card per pipeline stage plus control and
 * terminal states, never per attempt), ledger-versus-run counting, the counted forward/loop-back/self-retry edges
 * and their dedupe, finite in-bounds geometry for every edge shape including a single-card model, the bounded
 * selected-state detail and its Approve/Reject derivation, and the duration wording.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryLane,
  FactoryStage,
  FactoryStageRun,
  FactoryTransition,
} from "../../api/schema/factory.ts";
import {
  FACTORY_STATE_DETAIL_LIMITS,
  activeStateId,
  buildStateMachine,
  edgeBadgePercent,
  edgeBadgePosition,
  edgePath,
  formatFactoryDuration,
  selectedStateDetail,
  stageTimeMs,
  stageVisits,
  stateCardPercent,
  stateCardRect,
  type FactoryStateEdge,
  type FactoryStateMachineModel,
} from "./state-machine-model.ts";

function stage(id: string, extra: Partial<FactoryStage> = {}): FactoryStage {
  return { id, skill: `factory-${id}`, maxRetries: 2, ...extra };
}

function run(stageId: string, attempt: number, status: FactoryStageRun["status"] = "passed", durationMs: number | undefined = 1200): FactoryStageRun {
  return {
    id: `run-${stageId}-${attempt}`,
    laneId: "lane-1",
    stageId,
    skill: `factory-${stageId}`,
    attempt,
    status,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(status === "running" || status === "waiting_decision" ? {} : { startedAt: "2026-10-02T10:00:00.000Z", endedAt: "2026-10-02T10:00:01.000Z" }),
  };
}

function transition(from: string, to: string, label: string, count: number, lastDetail?: string): FactoryTransition {
  return { id: `tr-${from}-${to}-${label}`, from, to, label, count, ...(lastDetail === undefined ? {} : { lastDetail }) };
}

function lane(overrides: Partial<FactoryLane> = {}): FactoryLane {
  return {
    id: "lane-1",
    title: "Ship the factory",
    prompt: "Ship it",
    group: "HUI",
    repoDir: "/repo",
    cwd: "/repo",
    pipeline: { name: "default", worktree: true, stages: [stage("plan"), stage("implement"), stage("verify")] },
    status: "running",
    currentStageId: "implement",
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-02T10:00:00.000Z",
    ...overrides,
  };
}

function artifact(id: string, stageId: string | undefined, createdAt: string): FactoryArtifact {
  return { id, laneId: "lane-1", ...(stageId === undefined ? {} : { stageId }), kind: "note", label: `Artifact ${id}`, createdAt };
}

function decision(id: string, options: FactoryDecision["options"], overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id,
    laneId: "lane-1",
    stageId: "implement",
    loop: 1,
    kind: "approval",
    priority: 1,
    header: { project: "HUI", lane: "Ship the factory", stage: "implement", loop: 1 },
    impact: { headline: "Advance implement?", detail: "Implementation passed its checks." },
    evidence: [],
    options,
    status: "open",
    createdAt: "2026-10-02T10:00:00.000Z",
    ...overrides,
  };
}

function numbersIn(path: string): number[] {
  return (path.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
}

function assertGeometry(model: FactoryStateMachineModel): void {
  assert.equal(model.columns, 2, "two columns so a 390px phone never scrolls");
  for (const state of model.states) {
    assert.ok(state.col === 0 || state.col === 1, `${state.id} sits in one of the two columns`);
    assert.ok(state.row >= 0 && state.row < model.rows, `${state.id} sits in a drawn row`);
    const rect = stateCardRect(model, state);
    assert.ok([rect.x, rect.y, rect.width, rect.height].every(Number.isFinite));
    assert.ok(rect.x >= 0 && rect.y >= 0, `${state.id} starts inside the diagram`);
    assert.ok(rect.x + rect.width <= model.width, `${state.id} ends inside the width`);
    assert.ok(rect.y + rect.height <= model.height, `${state.id} ends inside the height`);
    const box = stateCardPercent(model, state);
    assert.ok([box.left, box.top, box.width, box.height].every(Number.isFinite));
    assert.ok(box.left >= 0 && box.top >= 0 && box.width > 0 && box.height > 0);
    assert.ok(box.left + box.width <= 100 && box.top + box.height <= 100, `${state.id} stays inside the percentage box`);
  }
  for (const edge of model.edges) {
    const path = edgePath(model, edge);
    assert.match(path, /^M [-\d.]+ [-\d.]+ C [-\d.]+ [-\d.]+, [-\d.]+ [-\d.]+, [-\d.]+ [-\d.]+$/u, `${edge.id} draws a cubic path`);
    const numbers = numbersIn(path);
    assert.equal(numbers.length, 8);
    assert.ok(numbers.every((value) => Number.isFinite(value) && !Number.isNaN(value)), `${edge.id} has no NaN`);
    for (const x of [numbers[0]!, numbers[2]!, numbers[4]!, numbers[6]!]) {
      assert.ok(x >= 0 && x <= model.width, `${edge.id} stays inside the width`);
    }
    for (const y of [numbers[1]!, numbers[3]!, numbers[5]!, numbers[7]!]) {
      assert.ok(y >= 0 && y <= model.height, `${edge.id} stays inside the height`);
    }
    const point = edgeBadgePosition(model, edge);
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
    assert.ok(point.x >= 0 && point.x <= model.width && point.y >= 0 && point.y <= model.height, `${edge.id} badge sits inside`);
    const percent = edgeBadgePercent(model, edge);
    assert.ok(percent.left >= 0 && percent.left <= 100 && percent.top >= 0 && percent.top <= 100);
  }
}

test("a duration reads as ms under a second, one decimal of seconds, then minutes and hours", () => {
  const cases: [number, string][] = [
    [0, "0ms"],
    [-50, "0ms"],
    [Number.NaN, "0ms"],
    [Number.POSITIVE_INFINITY, "0ms"],
    [1, "1ms"],
    [850, "850ms"],
    [999, "999ms"],
    [1000, "1.0s"],
    [1200, "1.2s"],
    [59_949, "59.9s"],
    [60_000, "1m 00s"],
    [125_000, "2m 05s"],
    [3_600_000, "1h 00m"],
    [3_661_000, "1h 01m"],
    [3_720_000, "1h 02m"],
  ];
  for (const [ms, expected] of cases) assert.equal(formatFactoryDuration(ms), expected, `${ms}ms reads ${expected}`);
});

test("one card per stage carries its visits, time and deduped tools, and the waiting stage is amber", () => {
  const model = buildStateMachine(lane({
    pipeline: {
      name: "default",
      worktree: true,
      stages: [
        stage("plan", { skill: "factory-plan", route: "cheap" }),
        stage("implement", { skill: "s1", routes: ["r2", "r2", "  ", "r3"] }),
        stage("verify", { skill: "factory-verify" }),
      ],
    },
    status: "waiting_decision",
    currentStageId: "verify",
    waitingDecisionId: "decision-1",
    stageVisits: { plan: 3, implement: 2 },
    stageTimeMs: { plan: 1200, implement: 850 },
  }));
  assert.deepEqual(model.states.map((state) => state.id), ["plan", "implement", "verify"]);
  assert.deepEqual(model.states.map((state) => state.label), ["Plan", "Implement", "Verify"]);
  assert.deepEqual(model.states.map((state) => state.kind), ["normal", "normal", "waiting"]);
  assert.deepEqual(model.states[0]!.tools, ["factory-plan", "cheap"]);
  assert.deepEqual(model.states[1]!.tools, ["s1", "r2", "r3"], "routes dedupe and blanks drop");
  const plan = model.states[0]!;
  assert.equal(plan.visits, 3);
  assert.equal(plan.timeMs, 1200);
  assert.equal(model.columns, 2);
  assert.equal(model.rows, 2);
  assert.equal(model.width, 544);
  assert.equal(model.height, 232);
  assertGeometry(model);
});

test("without a waiting decision the waiting-status stage stays normal", () => {
  const model = buildStateMachine(lane({ status: "waiting_decision", currentStageId: "verify", waitingDecisionId: undefined }));
  assert.deepEqual(model.states.map((state) => state.kind), ["normal", "normal", "normal"]);
});

test("the ledger counts first and stage runs are the fallback, with 500 attempts still drawing three cards", () => {
  const runs: FactoryStageRun[] = [];
  for (let attempt = 1; attempt <= 480; attempt += 1) runs.push(run("implement", attempt, "passed", 10));
  for (let attempt = 481; attempt <= 500; attempt += 1) runs.push(run("implement", attempt, "running", 100));
  const fallback = lane({ stageRuns: runs, stageVisits: {}, stageTimeMs: {} });
  assert.equal(stageVisits(fallback, "implement"), 500);
  assert.equal(stageTimeMs(fallback, "implement"), 4800, "only settled runs count, at 10ms each");
  const model = buildStateMachine(fallback);
  assert.equal(model.states.length, 3, "never a card per attempt");
  const implement = model.states.find((state) => state.id === "implement")!;
  assert.equal(implement.visits, 500);
  assert.equal(implement.timeMs, 4800);
  assert.equal(model.edges.length, 2, "edges are structural, independent of attempts");
  assertGeometry(model);

  const counted = lane({ stageRuns: runs, stageVisits: { implement: 7 }, stageTimeMs: { implement: 42 } });
  assert.equal(stageVisits(counted, "implement"), 7);
  assert.equal(stageTimeMs(counted, "implement"), 42);
  const countedModel = buildStateMachine(counted);
  assert.equal(countedModel.states.find((state) => state.id === "implement")!.visits, 7);
  assert.equal(countedModel.states.find((state) => state.id === "implement")!.timeMs, 42);
});

test("failed stages and the terminal states carry their kinds and labels", () => {
  const failed = buildStateMachine(lane({
    status: "failed",
    currentStageId: "implement",
    failure: "verify ran out of retries",
    stageRuns: [run("plan", 1), { ...run("verify", 1, "failed", 900), failure: "tests failed twice" }],
  }));
  assert.deepEqual(failed.states.map((state) => `${state.id}:${state.kind}`), ["plan:normal", "implement:error", "verify:error", "terminal:error"]);
  const terminal = failed.states.find((state) => state.id === "terminal")!;
  assert.equal(terminal.label, "Failed");
  assert.equal(terminal.description, "verify ran out of retries");
  assert.equal(failed.states.find((state) => state.id === "verify")!.description, "tests failed twice");

  const completed = buildStateMachine(lane({ status: "completed", currentStageId: "verify", stageRuns: [] }));
  assert.equal(completed.states.at(-1)!.id, "terminal");
  assert.equal(completed.states.at(-1)!.label, "Complete");
  assert.equal(completed.states.at(-1)!.kind, "final");

  const closed = buildStateMachine(lane({ status: "closed", currentStageId: "verify" }));
  assert.equal(closed.states.at(-1)!.label, "Closed");
  assert.equal(closed.states.at(-1)!.kind, "final");

  const blocked = buildStateMachine(lane({ status: "blocked", currentStageId: "implement" }));
  assert.equal(blocked.states.at(-1)!.id, "blocked");
  assert.equal(blocked.states.at(-1)!.kind, "error");
  assert.equal(blocked.states.at(-1)!.label, "Blocked");

  const paused = buildStateMachine(lane({ status: "paused", currentStageId: "implement", pausedAt: "2026-10-02T10:05:00.000Z" }));
  assert.equal(paused.states.at(-1)!.id, "paused");
  assert.equal(paused.states.at(-1)!.kind, "waiting");
  assert.equal(paused.states.at(-1)!.label, "Paused");

  const pausedAt = buildStateMachine(lane({ status: "running", pausedAt: "2026-10-02T10:05:00.000Z" }));
  assert.equal(pausedAt.states.at(-1)!.id, "paused", "a pausedAt stamp pauses the diagram as well");
  assertGeometry(completed);
  assertGeometry(paused);
});

test("the active state is the paused or terminal state when settled, else the current stage", () => {
  const base = lane();
  assert.equal(activeStateId(buildStateMachine(base), base), "implement");
  const waiting = lane({ status: "waiting_decision", currentStageId: "verify", waitingDecisionId: "d1" });
  assert.equal(activeStateId(buildStateMachine(waiting), waiting), "verify");
  const paused = lane({ status: "paused", pausedAt: "2026-10-02T10:05:00.000Z" });
  assert.equal(activeStateId(buildStateMachine(paused), paused), "paused");
  const blocked = lane({ status: "blocked" });
  assert.equal(activeStateId(buildStateMachine(blocked), blocked), "blocked");
  for (const status of ["failed", "completed", "closed"] as const) {
    const settled = lane({ status });
    assert.equal(activeStateId(buildStateMachine(settled), settled), "terminal", status);
  }
  const unknownCurrent = lane({ currentStageId: "gone" });
  assert.equal(activeStateId(buildStateMachine(unknownCurrent), unknownCurrent), "plan");
  assert.equal(activeStateId(buildStateMachine(base), undefined), undefined);
});

test("counted transitions draw structural forward edges plus loop-back and self-retry edges, deduped", () => {
  const model = buildStateMachine(lane({
    transitions: [
      transition("plan", "implement", "advance", 2, "plan done"),
      transition("plan", "implement", "", 1),
      transition("implement", "plan", "loop-back", 1, "tests fail"),
      transition("verify", "verify", "retry", 3, "flaky test"),
      transition("implement", "verify", "advance", 1),
      transition("plan", "verify", "advance", 1, "skip"),
      transition("ghost", "plan", "advance", 1),
    ],
  }));
  const byId = new Map(model.edges.map((edge) => [edge.id, edge]));
  const forward = byId.get("forward:plan:implement")!;
  assert.equal(forward.label, "advance");
  assert.equal(forward.kind, "forward");
  assert.equal(forward.count, 3, "the advance and the unlabelled transition both count into the structural edge");
  assert.equal(forward.detail, "plan done");
  assert.equal(byId.get("forward:implement:verify")!.count, 1);
  assert.equal(model.edges.filter((edge) => edge.from === "plan" && edge.to === "implement").length, 1, "no duplicate structural edge");

  const loop = byId.get("transition:implement:plan:loop-back")!;
  assert.equal(loop.kind, "loop-back");
  assert.equal(loop.count, 1);
  assert.equal(loop.detail, "tests fail");
  const retry = byId.get("transition:verify:verify:retry")!;
  assert.equal(retry.kind, "self-retry");
  assert.equal(retry.count, 3);
  assert.equal(byId.get("transition:plan:verify:advance")!.kind, "forward", "a non-consecutive advance is kept as its own edge");
  assert.equal(model.edges.some((edge) => edge.from === "ghost" || edge.to === "ghost"), false, "an unknown endpoint draws nothing");
  assert.equal(model.edges.some((edge) => edge.label === "" || edge.label === undefined), false, "empty labels fall back to advance");
  assert.equal(model.edges.filter((edge) => edge.from === "implement" && edge.to === "verify" && edge.label === "advance").length, 1);
  assert.equal(new Set(model.edges.map((edge) => `${edge.from}|${edge.to}|${edge.label.toLowerCase()}`)).size, model.edges.length, "deduped by from/to/label");
  assertGeometry(model);
});

test("a lane without transitions still draws its structural forward edges, uncounted", () => {
  const model = buildStateMachine(lane({ transitions: [] }));
  assert.deepEqual(model.edges.map((edge) => [edge.id, edge.kind, edge.count]), [
    ["forward:plan:implement", "forward", 0],
    ["forward:implement:verify", "forward", 0],
  ]);
});

test("terminal and wait transitions land on the cards the diagram draws", () => {
  const failed = buildStateMachine(lane({
    status: "failed",
    currentStageId: "implement",
    transitions: [transition("implement", "error", "fail", 1, "boom")],
  }));
  const failureEdge = failed.edges.find((edge) => edge.label === "fail")!;
  assert.deepEqual([failureEdge.from, failureEdge.to, failureEdge.kind], ["implement", "terminal", "forward"]);
  assert.equal(failureEdge.count, 1);

  const completed = buildStateMachine(lane({
    status: "completed",
    currentStageId: "verify",
    transitions: [transition("verify", "done", "complete", 1)],
  }));
  const completeEdge = completed.edges.find((edge) => edge.label === "complete")!;
  assert.deepEqual([completeEdge.from, completeEdge.to], ["verify", "terminal"]);

  const closed = buildStateMachine(lane({
    status: "closed",
    currentStageId: "verify",
    transitions: [transition("verify", "closed", "close", 1)],
  }));
  assert.equal(closed.edges.find((edge) => edge.label === "close")!.to, "terminal");

  const waiting = buildStateMachine(lane({
    status: "waiting_decision",
    currentStageId: "verify",
    waitingDecisionId: "d1",
    transitions: [transition("waiting", "verify", "resume", 1)],
  }));
  assert.equal(waiting.edges.some((edge) => edge.label === "resume"), false, "waiting on and resuming the same node adds no self edge");
  assertGeometry(failed);
  assertGeometry(completed);
});

/** The six-stage pipeline and the ledger a lane waiting for a decision at shepherd after an earlier wait on plan
 * carried: the wait pair names the synthetic `waiting` node, never the stage that waited. */
function bugPipeline() {
  return {
    name: "default-sdlc",
    worktree: true,
    stages: ["plan", "implement", "verify", "review", "pr", "shepherd"].map((id) => stage(id)),
  };
}

function bugTransitions(): FactoryTransition[] {
  return [
    transition("waiting", "plan", "resume", 1),
    transition("plan", "implement", "advance", 1),
    transition("implement", "verify", "advance", 3),
    transition("verify", "review", "advance", 2),
    transition("review", "implement", "loop-back", 1),
    transition("verify", "implement", "loop-back", 1),
    transition("review", "pr", "advance", 1),
    transition("pr", "shepherd", "advance", 1),
  ];
}

test("a resume recorded from the synthetic waiting name never arcs out of the stage that is waiting now", () => {
  const loopCounts = { "review->implement": 1, "verify->implement": 1 };
  const model = buildStateMachine(lane({
    pipeline: bugPipeline(),
    status: "waiting_decision",
    currentStageId: "shepherd",
    waitingDecisionId: "decision-1",
    stageVisits: { plan: 1, implement: 3, verify: 3, review: 2, pr: 1, shepherd: 1 },
    loopCounts: { ...loopCounts },
    transitions: bugTransitions(),
  }));
  assert.equal(model.states.find((state) => state.id === "shepherd")!.kind, "waiting", "shepherd is the waiting card");
  assert.deepEqual(model.edges.map((edge) => edge.id), [
    "forward:plan:implement",
    "forward:implement:verify",
    "forward:verify:review",
    "forward:review:pr",
    "forward:pr:shepherd",
    "transition:review:implement:loop-back",
    "transition:verify:implement:loop-back",
  ]);
  assert.equal(model.edges.some((edge) => edge.label === "resume"), false, "a wait-and-resume draws no arc between two stages");
  assert.equal(model.edges.some((edge) => edge.from === "shepherd"), false, "nothing arcs out of the stage waiting now");
  assert.deepEqual(
    model.edges.filter((edge) => edge.kind === "loop-back").map((edge) => [edge.from, edge.to, edge.count]),
    [["review", "implement", 1], ["verify", "implement", 1]],
    "the two real loop-backs keep their kind and count",
  );
  assert.deepEqual(loopCounts, { "review->implement": 1, "verify->implement": 1 }, "building the model leaves the ledger alone");
  assertGeometry(model);
});

test("the same ledger draws the same edges whether a stage waits or the lane runs", () => {
  const waiting = buildStateMachine(lane({
    pipeline: bugPipeline(),
    status: "waiting_decision",
    currentStageId: "shepherd",
    waitingDecisionId: "decision-1",
    transitions: bugTransitions(),
  }));
  const running = buildStateMachine(lane({
    pipeline: bugPipeline(),
    status: "running",
    currentStageId: "implement",
    transitions: bugTransitions(),
  }));
  assert.equal(running.states.some((state) => state.kind === "waiting"), false, "no stage card waits while the lane runs");
  assert.deepEqual(running.edges.map((edge) => edge.id), waiting.edges.map((edge) => edge.id));
});

test("an escalate onto the synthetic waiting name draws no arc from the stage that raised it", () => {
  for (const current of ["shepherd", "plan"] as const) {
    const model = buildStateMachine(lane({
      pipeline: bugPipeline(),
      status: "waiting_decision",
      currentStageId: current,
      waitingDecisionId: "decision-1",
      transitions: [transition("plan", "waiting", "escalate", 1, "needs a human")],
    }));
    assert.equal(model.edges.some((edge) => edge.label === "escalate"), false, `no escalate arc while ${current} waits`);
    assert.equal(model.edges.some((edge) => edge.from === "plan" && edge.to !== "implement"), false, `no plan arc onto ${current}`);
  }
});

test("a loop-back and a self-retry beside a wait pair keep their kinds and counts", () => {
  const model = buildStateMachine(lane({
    pipeline: bugPipeline(),
    status: "waiting_decision",
    currentStageId: "shepherd",
    waitingDecisionId: "decision-1",
    transitions: [
      transition("waiting", "plan", "resume", 1),
      transition("verify", "implement", "loop-back", 2),
      transition("shepherd", "shepherd", "retry", 1),
    ],
  }));
  const loop = model.edges.find((edge) => edge.from === "verify" && edge.to === "implement")!;
  assert.deepEqual([loop.kind, loop.label, loop.count], ["loop-back", "loop-back", 2]);
  assert.equal(`Verify to Implement: ${loop.label}, ${loop.count}`, "Verify to Implement: loop-back, 2");
  const retry = model.edges.find((edge) => edge.from === "shepherd" && edge.to === "shepherd")!;
  assert.deepEqual([retry.kind, retry.label, retry.count], ["self-retry", "retry", 1]);
  assert.equal(model.edges.some((edge) => edge.label === "resume"), false);
});

test("a stage really named waiting keeps its own card and its own arcs", () => {
  const model = buildStateMachine(lane({
    pipeline: { name: "waiting-stage", worktree: true, stages: [stage("plan"), stage("waiting"), stage("verify")] },
    status: "running",
    currentStageId: "verify",
    transitions: [
      transition("waiting", "plan", "loop-back", 1),
      transition("plan", "waiting", "loop-back", 2),
      transition("verify", "waiting", "escalate", 1),
    ],
  }));
  assert.deepEqual(
    model.edges.filter((edge) => edge.id.startsWith("transition:")).map((edge) => [edge.id, edge.kind, edge.count]),
    [
      ["transition:waiting:plan:loop-back", "loop-back", 1],
      ["transition:plan:waiting:loop-back", "loop-back", 2],
      // verify arcs back to the stage named waiting, so its kind is a loop-back too.
      ["transition:verify:waiting:escalate", "loop-back", 1],
    ],
    "the synthetic name never swallows a stage really named waiting",
  );
  assertGeometry(model);
});

test("a paused lane keeps its own arcs for the wait pair the ledger recorded", () => {
  const paused = buildStateMachine(lane({
    status: "paused",
    pausedAt: "2026-10-02T10:05:00.000Z",
    currentStageId: "plan",
    waitingDecisionId: "decision-1",
    transitions: [transition("plan", "waiting", "escalate", 1), transition("waiting", "plan", "resume", 1)],
  }));
  const escalate = paused.edges.find((edge) => edge.id === "transition:plan:paused:escalate")!;
  assert.deepEqual([escalate.kind, escalate.count], ["forward", 1], "the paused card keeps the escalate out of plan");
  const resume = paused.edges.find((edge) => edge.id === "transition:paused:plan:resume")!;
  assert.deepEqual([resume.kind, resume.count], ["forward", 1], "the paused card keeps the resume back to plan");
  assertGeometry(paused);

  // The same pair on a lane waiting for a decision at shepherd re-anchors both ends onto plan, so neither draws.
  const waiting = buildStateMachine(lane({
    pipeline: bugPipeline(),
    status: "waiting_decision",
    currentStageId: "shepherd",
    waitingDecisionId: "decision-1",
    transitions: [transition("plan", "waiting", "escalate", 1), transition("waiting", "plan", "resume", 1)],
  }));
  assert.equal(
    waiting.edges.some((edge) => edge.label === "resume" || edge.label === "escalate"),
    false,
    "a wait-and-resume between stages still draws no arc",
  );
});

test("a single-card model draws its self-retry without leaving the box or producing NaN", () => {
  const model = buildStateMachine(lane({
    pipeline: { name: "solo", worktree: true, stages: [stage("plan")] },
    currentStageId: "plan",
    status: "running",
    transitions: [transition("plan", "plan", "retry", 4)],
  }));
  assert.equal(model.states.length, 1);
  assert.equal(model.rows, 1);
  assert.equal(model.height, 108);
  assert.equal(model.edges.length, 1);
  assert.equal(model.edges[0]!.kind, "self-retry");
  assertGeometry(model);
  const orphan: FactoryStateEdge = { id: "x", from: "missing", to: "plan", label: "advance", count: 1, kind: "forward" };
  assert.equal(edgePath(model, orphan), "", "an edge to an unknown card draws no path");
  assert.deepEqual(edgeBadgePosition(model, orphan), { x: model.width / 2, y: model.height / 2 });
  assert.ok(Number.isFinite(edgeBadgePercent(model, orphan).left));
});

test("the selected state's detail caps attempts and artifacts and derives the decision's Approve and Reject", () => {
  const runs: FactoryStageRun[] = [];
  for (let attempt = 1; attempt <= 5; attempt += 1) runs.push(run("implement", attempt, "passed", attempt * 100));
  runs.push(run("plan", 1));
  const artifacts: FactoryArtifact[] = [];
  for (let index = 1; index <= 8; index += 1) artifacts.push(artifact(`a${index}`, "implement", `2026-10-02T10:0${index}:00.000Z`));
  artifacts.push(artifact("other", "plan", "2026-10-02T11:00:00.000Z"), artifact("loose", undefined, "2026-10-02T12:00:00.000Z"));
  const model = buildStateMachine(lane({ stageRuns: runs }));
  const decisions = [
    decision("retry-card", [
      { id: "retry", label: "Retry the stage" },
      { id: "abort", label: "Close the lane" },
    ], { stageId: "implement" }),
    decision("settled", [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], { status: "answered", stageId: "implement" }),
    decision("another-lane", [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], { laneId: "lane-2" }),
  ];
  const detail = selectedStateDetail(model, "implement", lane({ stageRuns: runs, waitingDecisionId: "retry-card" }), decisions, artifacts)!;
  assert.equal(detail.state.id, "implement");
  assert.deepEqual(detail.attempts.map((attempt) => attempt.attempt), [5, 4, 3], "three newest attempts");
  assert.equal(detail.attempts.length, FACTORY_STATE_DETAIL_LIMITS.attempts);
  assert.deepEqual(detail.artifacts.map((artifact) => artifact.id), ["a8", "a7", "a6", "a5", "a4", "a3"], "six newest artifacts of this stage");
  assert.equal(detail.artifacts.length, FACTORY_STATE_DETAIL_LIMITS.artifacts);
  assert.equal(detail.decision?.id, "retry-card");
  assert.equal(detail.approveOptionId, "retry");
  assert.equal(detail.rejectOptionId, "abort");
  assert.equal(selectedStateDetail(model, "ghost", lane({ stageRuns: runs }), decisions, artifacts), undefined);
  const withoutDecision = selectedStateDetail(model, "plan", lane({ stageRuns: runs }), decisions, artifacts)!;
  assert.equal(withoutDecision.decision, undefined);
  assert.equal(withoutDecision.attempts.length, 1);
});

test("Approve and Reject are derived from labels first, then the first two options, and never the same option", () => {
  const model = buildStateMachine(lane({ currentStageId: "implement", waitingDecisionId: "d" }));
  const choose = (options: FactoryDecision["options"]) => {
    const detail = selectedStateDetail(model, "implement", lane({ waitingDecisionId: "d" }), [decision("d", options, { stageId: "implement" })], [])!;
    return [detail.approveOptionId, detail.rejectOptionId] as const;
  };
  assert.deepEqual(choose([{ id: "go", label: "Ship it" }, { id: "halt", label: "Hold" }]), ["go", "halt"]);
  assert.deepEqual(choose([{ id: "a", label: "Approve the plan" }, { id: "b", label: "Reject and rework" }]), ["a", "b"]);
  assert.deepEqual(choose([{ id: "retry", label: "Retry the stage" }, { id: "abort", label: "Close the lane" }]), ["retry", "abort"]);
  assert.deepEqual(choose([{ id: "yes", label: "Yes" }, { id: "no", label: "No" }]), ["yes", "no"]);
  assert.deepEqual(choose([{ id: "ack", label: "Acknowledge" }]), ["ack", undefined]);
  assert.deepEqual(choose([{ id: "abort", label: "Abort" }]), [undefined, "abort"], "one option never answers both");
  assert.deepEqual(choose([]), [undefined, undefined]);
  const all = choose([{ id: "reject", label: "Approve" }, { id: "x", label: "Reject" }]);
  assert.notEqual(all[0], all[1], "a label and id disagreement never picks the same option twice");
});

test("a decision on the state's own stage is found even without a waiting decision id", () => {
  const model = buildStateMachine(lane({ status: "waiting_decision", currentStageId: "implement", waitingDecisionId: undefined }));
  const detail = selectedStateDetail(
    model,
    "implement",
    lane({ waitingDecisionId: undefined }),
    [decision("by-stage", [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], { stageId: "implement" })],
    [],
  )!;
  assert.equal(detail.decision?.id, "by-stage");
  assert.equal(detail.approveOptionId, "yes");
  assert.equal(detail.rejectOptionId, "no");
});
