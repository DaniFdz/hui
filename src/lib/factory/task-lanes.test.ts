/** Tests for the Control Room's Agent Lanes pure model: the lanes in hand it draws and the terminal ones it leaves to
 * the Finished list, role blocks (Worker → Reviewer → Worker) with hand-off connectors, row badge ordering, and the row
 * a lane whose ledger still reads `running` with nothing working in it is drawn as — waiting on a running watcher it
 * names, or quiet with nothing running behind it. */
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

test("isVisibleTaskLane draws the lanes in hand and never a terminal one, however recently it finished", () => {
  for (const status of ["queued", "running", "waiting_decision", "blocked", "paused"] as const) {
    assert.equal(isVisibleTaskLane(laneSummary({ status, updatedAt: ago(120), timeline: [] })), true, `${status} is in hand`);
  }
  assert.equal(isVisibleTaskLane(laneSummary({ status: "completed", updatedAt: ago(10), timeline: [] })), false,
    "a finished lane leaves Agent Lanes for the Finished list, even minutes after it ended");
  assert.equal(isVisibleTaskLane(laneSummary({ status: "failed", updatedAt: ago(2), timeline: [] })), false);
  assert.equal(isVisibleTaskLane(laneSummary({ status: "closed", updatedAt: ago(90), timeline: [] })), false);

  const model = buildTaskLanes([
    laneSummary({ id: "lane-run", status: "running" }),
    laneSummary({ id: "lane-done", status: "completed", updatedAt: ago(5), timeline: [] }),
    laneSummary({ id: "lane-closed", status: "closed", updatedAt: ago(5), timeline: [] }),
  ], [], NOW, TASK_LANES_SPAN_MS);
  assert.deepEqual(model.rows.map((row) => row.laneId), ["lane-run"], "only the lanes in hand reach the timeline");
});

test("a lane whose ledger reads running with nothing working says so instead of drawing as alive", () => {
  const dead = laneSummary({
    id: "lane-dead",
    status: "running",
    working: false,
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
    updatedAt: ago(5),
    timeline: [
      { id: "b-dead", stageId: "shepherd", role: "Shepherd", attempt: 1, status: "running", startedAt: ago(1) },
    ],
  });
  const model = buildTaskLanes([dead], [], NOW, TASK_LANES_SPAN_MS);
  const row = model.rows[0]!;
  assert.equal(row.quiet, true, "the row is drawn quiet");
  assert.equal(row.quietLabel, "Nothing is running · last activity 48s ago");
  assert.equal(model.runningCount, 0, "a lane nothing is working in is not counted as running");
  assert.equal(model.quietCount, 1);

  // The row's own clock keeps the relative time live: twelve seconds later it reads a minute.
  const later = buildTaskLanes([dead], [], NOW + 12_000, TASK_LANES_SPAN_MS).rows[0]!;
  assert.equal(later.quietLabel, "Nothing is running · last activity 1m 00s ago");
  assert.equal(later.quiet, true, "still nothing running a minute on");

  // A lane the gateway answers as working, or answers without `working` at all, keeps the live row.
  for (const working of [true, undefined]) {
    const live = buildTaskLanes([laneSummary({ id: "lane-live", working, lastActivityAt: ago(0.1) })], [], NOW, TASK_LANES_SPAN_MS);
    assert.equal(live.rows[0]!.quiet, false, `a lane whose working reads ${String(working)} is drawn alive`);
    assert.equal(live.rows[0]!.quietLabel, undefined);
    assert.equal(live.runningCount, 1);
    assert.equal(live.quietCount, 0);
  }

  // Only a lane the ledger calls `running`: one waiting on the operator is not being lied about.
  const waiting = buildTaskLanes([laneSummary({ id: "lane-waiting", status: "waiting_decision", working: false })], [], NOW, TASK_LANES_SPAN_MS);
  assert.equal(waiting.rows[0]!.quiet, false);
});

test("a lane a running watcher holds is at rest but stays a running lane that says what it waits on", () => {
  const held = laneSummary({
    id: "lane-held",
    status: "running",
    working: false,
    waitingOn: "pull request #12",
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
    updatedAt: ago(5),
    timeline: [
      { id: "b-held", stageId: "shepherd", role: "Shepherd", attempt: 1, status: "running", startedAt: ago(1) },
    ],
  });
  const model = buildTaskLanes([held], [], NOW, TASK_LANES_SPAN_MS);
  const row = model.rows[0]!;
  assert.equal(row.atRest, true, "the row draws no motion: no session is working");
  assert.equal(row.quiet, false, "a running watcher holds it, so it is not the dead row");
  assert.equal(row.waitingOn, "pull request #12");
  assert.equal(row.waitingLabel, "Waiting on pull request #12 · last activity 48s ago");
  assert.equal(row.quietLabel, undefined, "it never says nothing is running");
  assert.equal(row.badge, "running", "it keeps the running badge and avatar tone");
  assert.equal(model.runningCount, 1, "a lane waiting on its watcher counts as running");
  assert.equal(model.quietCount, 0, "and never as not running");

  // The row's own clock keeps the relative time live, and a blank wait falls back to the dead row.
  assert.equal(buildTaskLanes([held], [], NOW + 12_000, TASK_LANES_SPAN_MS).rows[0]!.waitingLabel,
    "Waiting on pull request #12 · last activity 1m 00s ago");
  const blank = buildTaskLanes([laneSummary({
    id: "lane-blank",
    status: "running",
    working: false,
    waitingOn: "   ",
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
  })], [], NOW, TASK_LANES_SPAN_MS);
  assert.equal(blank.rows[0]!.quiet, true, "a blank wait names nothing and is drawn quiet");
  assert.equal(blank.rows[0]!.quietLabel, "Nothing is running · last activity 48s ago");
  // A lane whose session tree is working keeps the live row even if it reports a watcher.
  const alive = buildTaskLanes([laneSummary({ id: "lane-alive", working: true, waitingOn: "pull request #12" })], [], NOW, TASK_LANES_SPAN_MS);
  assert.equal(alive.rows[0]!.atRest, false);
  assert.equal(alive.rows[0]!.waitingLabel, undefined);
  assert.equal(alive.rows[0]!.quietLabel, undefined);
});

test("a queued lane draws a Queued badge and its own count, with no blocks yet", () => {
  const model = buildTaskLanes([
    laneSummary({ id: "lane-queued", title: "Waits for a slot", status: "queued", currentStageId: undefined, timeline: [], updatedAt: ago(2) }),
    laneSummary({ id: "lane-paused", title: "Paused cleanup", status: "paused", timeline: [], updatedAt: ago(3) }),
  ], [], NOW, TASK_LANES_SPAN_MS);
  assert.equal(model.queuedCount, 1);
  assert.equal(model.idleCount, 1, "a paused lane is idle, never queued");
  const row = model.rows.find((each) => each.laneId === "lane-queued")!;
  assert.equal(row.badge, "queued");
  assert.equal(row.badgeLabel, "Queued");
  assert.deepEqual(row.blocks, []);
  assert.equal(row.currentStageLabel, undefined);
});

test("a queued lane with no working sessions reads queued, never as nothing running", () => {
  const queued = laneSummary({
    id: "lane-queued-quiet",
    title: "Waits for a slot",
    status: "queued",
    working: false,
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
    currentStageId: undefined,
    timeline: [],
    updatedAt: ago(5),
  });
  const model = buildTaskLanes([queued], [], NOW, TASK_LANES_SPAN_MS);
  const row = model.rows[0]!;
  assert.equal(row.badge, "queued");
  assert.equal(row.badgeLabel, "Queued");
  assert.equal(row.quiet, false, "a queued lane is not the dead running row");
  assert.equal(row.quietLabel, undefined);
  assert.equal(row.atRest, false);
  assert.equal(model.quietCount, 0);
  assert.equal(model.runningCount, 0);
  assert.equal(model.queuedCount, 1);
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
    whatChanged: "Rotated the keys.", whyBlocked: "Needs the operator's go-ahead.", recommendation: "Approve it.",
    questions: [{ header: "Decision", question: "Approve key rotation?", multiSelect: false, input: "options", options: [{ label: "Approve" }, { label: "Reject" }] }],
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

test("a spent loop budget keeps its settled pass on the needs-you row and draws the retry as the next block", () => {
  const card: FactoryDecision = {
    id: "d-budget",
    laneId: "lane-budget",
    stageId: "verify",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "shop", lane: "Budget probe 2", stage: "verify", loop: 1 },
    impact: { headline: 'Stage "verify" needs a decision', detail: 'Stage "verify" used all 0 loop(s) back to "implement".' },
    whatChanged: "The verify stage spent its loop budget.", whyBlocked: "The retry budget is spent.", recommendation: "Retry the stage.",
    questions: [{ header: "Decision", question: "Retry the stage?", multiSelect: false, input: "options", options: [{ label: "Retry the stage" }, { label: "Close the lane" }] }],
    options: [{ id: "retry", label: "Retry the stage", recommended: true }, { id: "abort", label: "Close the lane" }],
    status: "open",
    createdAt: ago(4),
  };
  const waiting = laneSummary({
    id: "lane-budget",
    title: "Budget probe 2",
    status: "waiting_decision",
    currentStageId: "verify",
    waitingDecisionId: "d-budget",
    stageVisits: { plan: 1, implement: 1, verify: 1 },
    stageTimeMs: { plan: 60_000, implement: 605_000, verify: 283_000 },
    timeline: [
      { id: "b-plan", stageId: "plan", role: "Planner", attempt: 1, status: "passed", startedAt: ago(15), endedAt: ago(14), durationMs: 60_000 },
      { id: "b-impl", stageId: "implement", role: "Worker", attempt: 1, status: "passed", startedAt: ago(14), endedAt: ago(4), durationMs: 605_000 },
      { id: "b-verify-1", stageId: "verify", role: "Verifier", attempt: 1, status: "failed", startedAt: ago(4), endedAt: ago(0.28), durationMs: 283_000, summary: "verify failed at contract.test.ts" },
    ],
  });
  const waitingModel = buildTaskLanes([waiting], [card], NOW, TASK_LANES_SPAN_MS);
  const waitingRow = waitingModel.rows[0]!;
  assert.equal(waitingRow.badge, "needs_you", "the open spent-budget card still needs the operator");
  assert.equal(waitingRow.waitingDecisionId, "d-budget");
  assert.equal(waitingModel.waitingCount, 1);
  assert.equal(waitingRow.blocks.at(-1)!.status, "failed", "the settled pass is drawn with its own end");
  assert.equal(waitingRow.blocks.at(-1)!.durationMs, 283_000, "the settled pass carries the time it took, never 0ms");

  const retriedModel = buildTaskLanes([{
    ...waiting,
    status: "running",
    waitingDecisionId: undefined,
    stageVisits: { plan: 1, implement: 1, verify: 2 },
    timeline: [
      ...waiting.timeline!,
      { id: "b-verify-2", stageId: "verify", role: "Verifier", attempt: 2, status: "running", startedAt: ago(1) },
    ],
  }], [{ ...card, status: "answered" }], NOW, TASK_LANES_SPAN_MS);
  const retryRow = retriedModel.rows[0]!;
  assert.equal(retryRow.badge, "running");
  assert.deepEqual(
    retryRow.blocks.slice(-2).map((block) => [block.stageId, block.attempt, block.status, block.live]),
    [["verify", 1, "failed", false], ["verify", 2, "running", true]],
    "the retry draws as the next attempt after the settled pass",
  );
});
