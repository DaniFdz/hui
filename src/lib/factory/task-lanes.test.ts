/** Tests for the Control Room's Agent Lanes pure model: rolling 30m window inclusion (all open/idle + 30m-recent
 * completed lanes), role blocks (Worker → Reviewer → Worker) with hand-off connectors, and row badge ordering. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDecision, FactoryLaneSummary } from "../../api/schema/factory.ts";
import { TASK_LANES_SPAN_MS, buildTaskLanes, isVisibleTaskLane } from "./task-lanes.ts";

const NOW = Date.UTC(2026, 11, 17, 10, 30, 0);
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function laneSummary(overrides: Partial<FactoryLaneSummary> = {}): FactoryLaneSummary {
  return {
    id: "lane-1",
    title: "Refactor checkout",
    group: "shop",
    repoDir: "/repo",
    cwd: "/repo",
    pipelineName: "default-sdlc",
    status: "running",
    currentStageId: "implement",
    stageCount: 6,
    loopCount: 1,
    stageVisits: { implement: 2, review: 1 },
    stageTimeMs: {},
    transitions: [],
    timeline: [
      { id: "b1", stageId: "implement", role: "Worker", attempt: 1, status: "passed", startedAt: ago(24), endedAt: ago(16), durationMs: 8 * 60_000 },
      { id: "b2", stageId: "review", role: "Reviewer", attempt: 1, status: "failed", startedAt: ago(15), endedAt: ago(10), durationMs: 5 * 60_000 },
      { id: "b3", stageId: "implement", role: "Worker", attempt: 2, status: "running", startedAt: ago(9) },
    ],
    createdAt: ago(25),
    updatedAt: ago(1),
    ...overrides,
  };
}

test("isVisibleTaskLane keeps all open/idle lanes plus terminal lanes active within the last 30 minutes", () => {
  assert.equal(isVisibleTaskLane(laneSummary({ status: "paused", updatedAt: ago(120), timeline: [] }), NOW), true);
  assert.equal(isVisibleTaskLane(laneSummary({ status: "completed", updatedAt: ago(10), timeline: [] }), NOW), true);
  assert.equal(isVisibleTaskLane(laneSummary({ status: "completed", updatedAt: ago(45), timeline: [] }), NOW), false);
  assert.equal(isVisibleTaskLane(laneSummary({ status: "closed", updatedAt: ago(90), timeline: [] }), NOW), false);
});

test("buildTaskLanes produces Worker -> Reviewer -> Worker blocks with hand-offs and orders Needs you ahead of Running and Idle", () => {
  const waitingDecision: FactoryDecision = {
    id: "d-wait",
    laneId: "lane-wait",
    stageId: "verify",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "shop", lane: "Rotate keys", stage: "verify", loop: 1 },
    impact: { headline: "Approve key rotation", detail: "Rotates production Stripe key." },
    evidence: [],
    options: [{ id: "approve", label: "Approve", recommended: true }, { id: "reject", label: "Reject" }],
    status: "open",
    createdAt: ago(5),
  };

  const model = buildTaskLanes([
    laneSummary({ id: "lane-idle", title: "Paused cleanup", status: "paused", timeline: [], updatedAt: ago(60) }),
    laneSummary({ id: "lane-run", title: "Refactor checkout", status: "running" }),
    laneSummary({
      id: "lane-wait",
      title: "Rotate keys",
      status: "waiting_decision",
      waitingDecisionId: "d-wait",
      timeline: [{ id: "bw", stageId: "verify", role: "Verifier", attempt: 1, status: "waiting_decision", startedAt: ago(6), decisionId: "d-wait" }],
    }),
  ], [waitingDecision], NOW, TASK_LANES_SPAN_MS);

  assert.deepEqual(model.rows.map((row) => row.laneId), ["lane-wait", "lane-run", "lane-idle"]);
  assert.equal(model.waitingCount, 1);
  assert.equal(model.runningCount, 1);
  assert.equal(model.idleCount, 1);

  const runRow = model.rows.find((row) => row.laneId === "lane-run")!;
  assert.deepEqual(runRow.blocks.map((block) => block.role), ["Worker", "Reviewer", "Worker"]);
  assert.equal(runRow.blocks[0]?.handoffFromEndPct, undefined);
  assert.ok(runRow.blocks[1]?.handoffFromEndPct !== undefined, "Reviewer block links back to preceding Worker block");
  assert.equal(runRow.blocks[2]?.live, true);
});
