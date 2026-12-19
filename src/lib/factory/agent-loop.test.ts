/** Tests for the Task View's Agent Loop pure model: step ordering, loop-back arcs and iteration counting,
 * short token/duration formatting, and step-linked artifact tiles. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryArtifact, FactoryDecision, FactoryLane } from "../../api/schema/factory.ts";
import { buildAgentLoop, formatLoopDuration, formatShortTokens } from "./agent-loop.ts";

const NOW = Date.UTC(2026, 11, 17, 10, 30, 0);
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function makeLane(): FactoryLane {
  return {
    id: "lane-1",
    title: "Add coupon checkout",
    prompt: "Add coupon checkout",
    group: "shop",
    repoDir: "/shop",
    cwd: "/shop",
    pipeline: {
      name: "dev-loop",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", route: "planner", maxRetries: 1 },
        { id: "implement", skill: "factory-implement", route: "worker", maxRetries: 3 },
        { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3 },
        { id: "review", skill: "factory-review", route: "reviewer", loopTo: "implement", maxRetries: 2 },
      ],
    },
    status: "running",
    currentStageId: "review",
    stageRuns: [
      { id: "r1", laneId: "lane-1", stageId: "plan", skill: "factory-plan", role: "Planner", attempt: 1, status: "passed", startedAt: ago(20), endedAt: ago(19), durationMs: 60_000, tokens: 15_400, summary: "Split into 4 changes" },
      { id: "r2", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 1, status: "passed", startedAt: ago(19), endedAt: ago(12), durationMs: 420_000, tokens: 130_000, summary: "Implemented coupon logic" },
      { id: "r3", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", attempt: 1, status: "passed", startedAt: ago(12), endedAt: ago(6), durationMs: 360_000, tokens: 68_000, summary: "6 of 6 checks passed" },
      { id: "r4", laneId: "lane-1", stageId: "review", skill: "factory-review", role: "Reviewer", attempt: 1, status: "running", startedAt: ago(3), tokens: 24_000 },
    ],
    loopEvents: [
      { id: "e1", laneId: "lane-1", fromStageId: "verify", toStageId: "implement", reason: "Pay button overlaps footer at 375px", attempt: 2, createdAt: ago(11) },
      { id: "e2", laneId: "lane-1", fromStageId: "verify", toStageId: "implement", reason: "Total off by one cent", attempt: 3, createdAt: ago(9) },
    ],
    loopCounts: { "verify->implement": 2 },
    verdicts: [],
    stageVisits: { plan: 1, implement: 3, verify: 3, review: 1 },
    stageTimeMs: { plan: 60_000, implement: 420_000, verify: 360_000 },
    transitions: [
      { id: "t1", from: "plan", to: "implement", label: "advance", count: 1 },
      { id: "t2", from: "verify", to: "implement", label: "loop-back", count: 2, lastDetail: "Total off by one cent" },
    ],
    worktree: { path: "/wt", branch: "feat/coupons", repository: "/shop" },
    createdAt: ago(20),
    updatedAt: ago(1),
  };
}

test("buildAgentLoop computes steps, counted loop-back arcs with reasons, iteration, tokens and step-linked artifacts", () => {
  const artifacts: FactoryArtifact[] = [
    { id: "a1", laneId: "lane-1", stageId: "verify", kind: "screenshot", label: "Checkout · 375px", href: "/__hui/media/m1/shot.png", createdAt: ago(8) },
    { id: "a2", laneId: "lane-1", stageId: "implement", kind: "test-report", label: "Build passed", content: "✓ built in 3.8s", createdAt: ago(12) },
  ];
  const model = buildAgentLoop(makeLane(), [], artifacts, NOW);

  assert.equal(model.iteration, 3, "1 base + 2 loop-backs = iteration 3");
  assert.equal(model.statusLabel, "Running · Review");
  assert.equal(model.totalTokens, 237_400);
  assert.deepEqual(model.steps.map((s) => s.status), ["done", "done", "done", "running"]);
  assert.equal(model.loops.length, 1);
  assert.equal(model.loops[0]?.count, 2);
  assert.equal(model.loops[0]?.reasons.length, 2);
  assert.equal(model.artifacts.length, 2);
  assert.equal(model.artifacts[1]?.status, "pass");
});

test("formatShortTokens and formatLoopDuration produce compact AffectUI labels", () => {
  assert.equal(formatShortTokens(4_800), "4.8K");
  assert.equal(formatShortTokens(130_000), "130K");
  assert.equal(formatShortTokens(1_250_000), "1.3M");
  assert.equal(formatLoopDuration(12_000), "12s");
  assert.equal(formatLoopDuration(125_000), "2m 05s");
});

test("a spent loop budget keeps the settled pass's time and draws the retry as the next attempt, with no loop arc", () => {
  const card: FactoryDecision = {
    id: "d-budget",
    laneId: "lane-1",
    stageId: "verify",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "shop", lane: "Add coupon checkout", stage: "verify", loop: 1 },
    impact: { headline: 'Stage "verify" needs a decision', detail: 'Stage "verify" used all 0 loop(s) back to "implement".' },
    evidence: [],
    options: [{ id: "retry", label: "Retry the stage", recommended: true }, { id: "abort", label: "Close the lane" }],
    status: "open",
    createdAt: ago(4),
  };
  const waitingLane: FactoryLane = {
    ...makeLane(),
    status: "waiting_decision",
    currentStageId: "verify",
    waitingDecisionId: "d-budget",
    stageRuns: [
      { id: "r1", laneId: "lane-1", stageId: "plan", skill: "factory-plan", role: "Planner", attempt: 1, status: "passed", startedAt: ago(20), endedAt: ago(19), durationMs: 60_000 },
      { id: "r2", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 1, status: "passed", startedAt: ago(19), endedAt: ago(9), durationMs: 605_000 },
      { id: "r3", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", attempt: 1, status: "failed", startedAt: ago(9), endedAt: ago(4.28), durationMs: 283_000, failure: "verify failed at contract.test.ts" },
    ],
    loopEvents: [],
    loopCounts: {},
    stageVisits: { plan: 1, implement: 1, verify: 1 },
    stageTimeMs: { plan: 60_000, implement: 605_000, verify: 283_000 },
    transitions: [
      { id: "t1", from: "plan", to: "implement", label: "advance", count: 1 },
      { id: "t2", from: "implement", to: "verify", label: "advance", count: 1 },
      { id: "t3", from: "waiting", to: "verify", label: "resume", count: 1, lastDetail: "retry" },
    ],
  };

  const waiting = buildAgentLoop(waitingLane, [card], [], NOW);
  const waitingStep = waiting.steps.find((step) => step.id === "verify")!;
  assert.equal(waitingStep.status, "waiting", "the lane waits on the card at verify");
  assert.equal(waitingStep.visits, 1);
  assert.equal(waitingStep.timeMs, 283_000, "the settled pass's time counts and is never 0ms");
  assert.equal(waitingStep.attempts.length, 1);
  assert.equal(waitingStep.summary, card.impact.headline);
  assert.deepEqual(waiting.loops, [], "a refused loop draws no loop-back arc");

  const retried: FactoryLane = {
    ...waitingLane,
    status: "running",
    waitingDecisionId: undefined,
    stageRuns: [
      ...waitingLane.stageRuns,
      { id: "r4", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", attempt: 2, status: "running", startedAt: ago(2) },
    ],
    stageVisits: { plan: 1, implement: 1, verify: 2 },
  };
  const running = buildAgentLoop(retried, [card], [], NOW);
  const retryStep = running.steps.find((step) => step.id === "verify")!;
  assert.equal(retryStep.status, "running");
  assert.equal(retryStep.visits, 2, "the retry is the stage's second attempt");
  assert.equal(retryStep.timeMs, 283_000 + 120_000, "the settled pass's time is kept and the new attempt adds its own");
  assert.deepEqual(retryStep.attempts.map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  assert.deepEqual(running.loops, [], "answering the card starts the stage again, not a loop arc");
});
