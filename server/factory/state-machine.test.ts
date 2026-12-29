/** The factory's lane state machine: a stage passing, failing, looping within its budget, escalating when the budget
 * is spent, the operator's decision queue, answers that put a lane back to work, artifacts, closing a lane, the leader
 * session a lane records, pausing and resuming it, drafts of a spec and assigning a follow-up to a lane. */
import assert from "node:assert/strict";
import { test } from "vitest";

import { defaultPipeline } from "./pipelines.ts";
import { validateNodeManifest } from "./manifest.ts";
import {
  FACTORY_ACTIVE_LANE_STATUSES,
  FACTORY_CONTEXT_LABEL_LIMIT,
  FACTORY_CONTEXT_PART_LIMIT,
  FACTORY_SLOT_LANE_STATUSES,
  FACTORY_ARTIFACT_CONTENT_LIMIT,
  FACTORY_ARTIFACT_LIMIT,
  FACTORY_TERMINAL_LANE_LIMIT,
  FACTORY_DECISION_OPTION_ARTIFACT_LIMIT,
  FACTORY_DECISION_OPTION_DIFF_SIZE_LIMIT,
  FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT,
  FACTORY_DECISION_OPTION_OPEN_RISK_LIMIT,
  FACTORY_DECISION_OPTION_PREVIEW_LIMIT,
  FACTORY_DRAFT_LIMIT,
  FACTORY_DRAFT_PREVIEW_LIMIT,
  FACTORY_DRAFT_SPEC_LIMIT,
  FACTORY_DRAFT_TITLE_LIMIT,
  FACTORY_FOLLOWUP_FILES_LIMIT,
  FACTORY_FOLLOWUP_PROBLEM_LIMIT,
  FACTORY_FOLLOWUP_SEVERITY_LIMIT,
  FACTORY_FOLLOWUP_TITLE_LIMIT,
  FACTORY_LANE_ARTIFACT_LIMIT,
  FACTORY_LANE_VERDICT_LIMIT,
  FACTORY_LEADER_SESSION_ID_LIMIT,
  FACTORY_SETTLED_DRAFT_LIMIT,
  FACTORY_SETTLED_FOLLOWUP_LIMIT,
  FACTORY_SUMMARY_LIMIT,
  FactoryConflictError,
  FactoryNotFoundError,
  FactoryValidationError,
  answerDecision,
  assignFollowup,
  capDecisions,
  capLanes,
  checkAdvanceGate,
  claimDraft,
  closeLane,
  completeStage,
  createDraft,
  createLane,
  dismissDraft,
  dismissFollowup,
  draftPreview,
  emptyFactoryState,
  escalate,
  failQueuedLane,
  loopTo,
  pauseLane,
  promoteFollowup,
  raiseDecision,
  recordArtifact,
  resolveDecisionOptionId,
  recordFollowup,
  recordVerdict,
  resumeLane,
  setLeaderSession,
  sortDecisionQueue,
  sortFollowups,
  startQueuedLane,
  supersedePullRequestCards,
  updateLanePipeline,
  updateLaneWorktree,
  updateStageRunAttribution,
} from "./state-machine.ts";
import type { CreateLaneInput, FactoryContext, FactoryDecision, FactoryDecisionQuestion, FactoryEvent, FactoryLane, FactoryState } from "./state-machine.ts";
import type { FactoryPipeline } from "./pipelines.ts";

/** A context whose clock and ids are deterministic: every call moves the clock a minute on. */
function context(): FactoryContext {
  let clock = 0;
  let id = 0;
  return {
    now: () => new Date(Date.UTC(2024, 0, 1, 0, 0, 0) + (clock++) * 60_000),
    uuid: () => `id-${++id}`,
  };
}

type Harness = {
  state: FactoryState;
  ctx: FactoryContext;
  lane: FactoryLane;
  events: FactoryEvent[];
  create: (over?: { title?: string; repoDir?: string; pipeline?: ReturnType<typeof defaultPipeline> }) => FactoryLane;
  pass: (summary?: string) => FactoryLane;
  fail: (failure?: string) => FactoryLane;
  currentRun: () => FactoryLane["stageRuns"][number] | undefined;
};

function harness(): Harness {
  const state = emptyFactoryState();
  const ctx = context();
  const lane = createLane(state, {
    title: "Fix the login form",
    prompt: "Make the login form accept a recovery code.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
    worker: "w1",
    workerPool: "default",
  }, ctx);
  const h: Harness = {
    state,
    ctx,
    lane: lane.value,
    events: [...lane.events],
    create: (over = {}) => {
      const created = createLane(state, {
        title: over.title ?? "Another lane",
        prompt: "Do the thing.",
        repoDir: over.repoDir ?? "/repos/hui",
        cwd: "/worktrees/hui",
        pipeline: over.pipeline ?? defaultPipeline(),
      }, ctx);
      return created.value;
    },
    pass: (summary) => {
      const result = completeStage(state, { laneId: h.lane.id, outcome: "passed", ...(summary !== undefined ? { summary } : {}) }, ctx);
      h.events.push(...result.events);
      return result.value;
    },
    fail: (failure) => {
      const result = completeStage(state, { laneId: h.lane.id, outcome: "failed", ...(failure !== undefined ? { failure } : {}) }, ctx);
      h.events.push(...result.events);
      return result.value;
    },
    currentRun: () => h.lane.stageRuns.findLast((run) => run.stageId === h.lane.currentStageId && (run.status === "running" || run.status === "waiting_decision")),
  };
  return h;
}

test("a lane walks its stages in order and completes after the last one", () => {
  const h = harness();
  assert.equal(h.lane.status, "running");
  assert.equal(h.lane.currentStageId, "plan");
  assert.equal(h.lane.worker, "w1");
  const firstRun = h.lane.stageRuns[0]!;
  assert.equal(firstRun.stageId, "plan");
  assert.equal(firstRun.skill, "factory-plan");
  assert.equal(firstRun.attempt, 1);
  assert.equal(firstRun.status, "running");
  assert.equal(firstRun.worker, "w1");

  const started = h.events.map((event) => event.type);
  assert.deepEqual(started, ["lane.created", "stage.started"]);

  for (const stage of ["plan", "implement", "verify", "review", "pr"]) {
    assert.equal(h.lane.currentStageId, stage);
    assert.equal(h.pass(`${stage} done`).status, "running");
  }
  assert.equal(h.lane.currentStageId, "shepherd");
  const completed = h.pass("checks are green");
  assert.equal(completed.status, "completed");
  assert.equal(completed.currentStageId, "shepherd", "the last stage stays named once the lane completes");
  assert.equal(completed.stageRuns.at(-1)!.status, "passed");
  assert.equal(completed.stageRuns.at(-1)!.summary, "checks are green");
  assert.deepEqual(h.events.filter((event) => event.type === "lane.completed").length, 1);

  const finished = h.events.filter((event) => event.type === "stage.finished");
  assert.equal(finished.length, 6);
  assert.ok(finished.every((event) => event.outcome === "passed"));
  assert.equal(h.events.filter((event) => event.type === "stage.started").length, 6);
});

test("a stage that is not the lane's current one, or a lane that is not running, conflicts", () => {
  const h = harness();
  assert.throws(
    () => completeStage(h.state, { laneId: h.lane.id, stageId: "verify", outcome: "passed" }, h.ctx),
    FactoryConflictError,
  );
  assert.throws(
    () => completeStage(h.state, { laneId: "ghost", outcome: "passed" }, h.ctx),
    FactoryNotFoundError,
  );
  assert.throws(
    () => completeStage(h.state, { laneId: h.lane.id, outcome: "maybe" as unknown as "passed" }, h.ctx),
    FactoryValidationError,
  );
  h.pass();
  h.pass();
  h.lane.status = "completed";
  assert.throws(() => completeStage(h.state, { laneId: h.lane.id, outcome: "passed" }, h.ctx), FactoryConflictError);
  assert.throws(
    () => recordArtifact(h.state, { laneId: h.lane.id, stageId: "nowhere", kind: "note", label: "x" }, h.ctx),
    FactoryValidationError,
  );
  assert.throws(
    () => recordArtifact(h.state, { laneId: h.lane.id, kind: "receipt" as unknown as "note", label: "x" }, h.ctx),
    FactoryValidationError,
  );
});

test("a failed stage loops back to its loop_to and spends one retry of its budget", () => {
  const h = harness();
  h.pass();
  h.pass();
  assert.equal(h.lane.currentStageId, "verify");

  const looped = h.fail("the login test fails");
  assert.equal(looped.status, "running");
  assert.equal(looped.currentStageId, "implement", "verify loops back to implement");
  assert.equal(looped.loopCounts["verify->implement"], 1);
  assert.equal(looped.loopEvents.length, 1);
  const loopEvent = looped.loopEvents[0]!;
  assert.equal(loopEvent.fromStageId, "verify");
  assert.equal(loopEvent.toStageId, "implement");
  assert.equal(loopEvent.reason, "the login test fails");
  assert.equal(loopEvent.attempt, 2, "the loop starts implement's second attempt");

  const failedRun = looped.stageRuns.find((run) => run.stageId === "verify")!;
  assert.equal(failedRun.status, "failed");
  assert.equal(failedRun.failure, "the login test fails");
  const resumed = looped.stageRuns.at(-1)!;
  assert.equal(resumed.stageId, "implement");
  assert.equal(resumed.attempt, 2);
  assert.equal(resumed.status, "running");

  const types = h.events.slice(-3).map((event) => event.type);
  assert.deepEqual(types, ["stage.finished", "lane.looped", "stage.started"], "the failure is recorded, then the loop, then the new attempt");

  // Two more loops are inside verify's budget of three.
  h.pass();
  h.fail("still failing");
  assert.equal(looped.loopCounts["verify->implement"], 2);
  h.pass();
  h.fail("failing again");
  assert.equal(looped.loopCounts["verify->implement"], 3);
  assert.equal(looped.status, "running");

  // The fourth failure finds the budget spent: the lane escalates instead of looping.
  h.pass();
  const escalated = h.fail("no budget left");
  assert.equal(escalated.loopCounts["verify->implement"], 3, "the budget does not move past its limit");
  assert.equal(escalated.status, "waiting_decision");
  assert.ok(escalated.waitingDecisionId);
  const decision = h.state.decisions.find((each) => each.id === escalated.waitingDecisionId)!;
  assert.equal(decision.kind, "escalation");
  assert.equal(decision.status, "open");
  assert.equal(decision.priority, 10);
  assert.equal(decision.stageId, "verify");
  assert.equal(decision.header.project, "hui");
  assert.equal(decision.header.lane, "Fix the login form");
  assert.equal(decision.header.stage, "verify");
  assert.equal(decision.header.loop, 4, "the header counts the loops already taken plus this one");
  assert.deepEqual(decision.options.map((option) => option.id), ["retry", "abort"]);
  assert.equal(decision.options[0]!.recommended, true);
  assert.match(decision.impact.headline, /Stage "verify" needs a decision/u);
  assert.match(decision.impact.detail, /used all 3 loop\(s\) back to "implement"/u);
  assert.deepEqual(h.events.slice(-2).map((event) => event.type), ["lane.escalated", "decision.raised"]);

  // A lane waiting on a decision cannot finish the stage; it has to be answered first.
  assert.throws(() => completeStage(h.state, { laneId: h.lane.id, outcome: "failed" }, h.ctx), FactoryConflictError);
  assert.equal(h.lane.stageRuns.filter((run) => run.stageId === "verify").at(-1)!.status, "failed", "the stage that spent its budget stays failed");
  // Answering the escalation resumes the lane at that stage, on a fresh attempt.
  const retried = answerDecision(h.state, { decisionId: decision.id, optionId: "retry" }, h.ctx);
  assert.equal(retried.value.lane.status, "running");
  assert.equal(retried.value.lane.currentStageId, "verify");
  assert.equal(h.currentRun()!.status, "running");
  assert.equal(h.currentRun()!.attempt, 5, "counting the four attempts verify already made");
});

test("a stage that declares no loop_to fails the lane", () => {
  const h = harness();
  h.lane.pipeline = { ...h.lane.pipeline, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 3 }] };
  const failed = h.fail("the planner gave up");
  assert.equal(failed.status, "failed");
  assert.equal(failed.failure, "the planner gave up");
  assert.equal(failed.loopEvents.length, 0);
  assert.equal(h.events.at(-1)!.type, "lane.failed");
});

test("the built-in plan, implement and pr stages loop inside their budgets", () => {
  const h = harness();
  const planLoop = h.fail("the plan missed the migration");
  assert.equal(planLoop.status, "running");
  assert.equal(planLoop.currentStageId, "plan");
  assert.equal(planLoop.loopCounts["plan->plan"], 1);
  assert.deepEqual(
    planLoop.stageRuns.filter((run) => run.stageId === "plan").map((run) => [run.attempt, run.status]),
    [[1, "failed"], [2, "running"]],
  );
  assert.equal(planLoop.loopEvents.at(-1)!.reason, "the plan missed the migration");

  h.pass("plan ok");
  const implementLoop = h.fail("implementation checks failed");
  assert.equal(implementLoop.status, "running");
  assert.equal(implementLoop.currentStageId, "implement");
  assert.equal(implementLoop.loopCounts["implement->implement"], 1);
  assert.deepEqual(
    implementLoop.stageRuns.filter((run) => run.stageId === "implement").map((run) => [run.attempt, run.status]),
    [[1, "failed"], [2, "running"]],
  );
  assert.equal(implementLoop.loopEvents.at(-1)!.reason, "implementation checks failed");

  h.pass("implement ok");
  h.pass("verify ok");
  h.pass("review ok");
  assert.equal(h.lane.currentStageId, "pr");
  const prLoop = h.fail("the base moved while the pull request was open");
  assert.equal(prLoop.status, "running");
  assert.equal(prLoop.currentStageId, "implement");
  assert.equal(prLoop.loopCounts["pr->implement"], 1);
  assert.equal(prLoop.loopEvents.at(-1)!.reason, "the base moved while the pull request was open");
  assert.equal(prLoop.stageRuns.find((run) => run.stageId === "pr")!.status, "failed");
  const resumed = prLoop.stageRuns.at(-1)!;
  assert.equal(resumed.stageId, "implement");
  assert.equal(resumed.attempt, 3, "a fresh implement attempt after two earlier implement attempts");
  assert.equal(resumed.status, "running");
});

test("an explicit loop goes back within the stage, refuses a forward target, and escalates when spent", () => {
  const h = harness();
  h.lane.pipeline.stages[0]!.loopTo = undefined;
  // plan declares no loop_to, so it has nothing to loop to.
  assert.throws(() => loopTo(h.state, { laneId: h.lane.id }, h.ctx), (error: unknown) =>
    error instanceof FactoryConflictError && /declares no loop_to target/u.test(error.message));
  assert.throws(() => loopTo(h.state, { laneId: h.lane.id, targetStageId: "implement" }, h.ctx), (error: unknown) =>
    error instanceof FactoryConflictError && /cannot loop forward/u.test(error.message));

  h.pass();
  h.pass();
  assert.equal(h.lane.currentStageId, "verify");
  // verify declares loop_to implement, so another earlier stage is not its target.
  assert.throws(() => loopTo(h.state, { laneId: h.lane.id, targetStageId: "plan" }, h.ctx), (error: unknown) =>
    error instanceof FactoryConflictError && /loops only to "implement"/u.test(error.message));
  assert.throws(() => loopTo(h.state, { laneId: h.lane.id, targetStageId: "pr" }, h.ctx), (error: unknown) =>
    error instanceof FactoryConflictError && /loops only to "implement"/u.test(error.message));
  assert.throws(() => loopTo(h.state, { laneId: h.lane.id, targetStageId: "nowhere" }, h.ctx), FactoryValidationError);

  const looped = loopTo(h.state, { laneId: h.lane.id, reason: "the operator asked for another pass" }, h.ctx);
  assert.equal(looped.value.currentStageId, "implement");
  assert.equal(looped.value.loopCounts["verify->implement"], 1);
  assert.equal(looped.value.loopEvents.at(-1)!.fromStageId, "verify", "the stage being left is the one the lane was on");
  assert.equal(looped.value.stageRuns.find((run) => run.stageId === "verify")!.status, "failed");
  assert.deepEqual(looped.events.map((event) => event.type), ["lane.looped", "stage.started"]);

  // Spend the rest of the budget: the next explicit loop escalates rather than looping.
  h.pass();
  loopTo(h.state, { laneId: h.lane.id }, h.ctx);
  h.pass();
  loopTo(h.state, { laneId: h.lane.id }, h.ctx);
  h.pass();
  const spent = loopTo(h.state, { laneId: h.lane.id, reason: "one more time" }, h.ctx);
  assert.equal(spent.value.status, "waiting_decision");
  assert.equal(spent.value.loopCounts["verify->implement"], 3);
  assert.deepEqual(spent.events.map((event) => event.type), ["lane.escalated", "decision.raised"]);
});

/** A pipeline whose `verify` loops back to `implement` with no retry budget: its first loop is already spent. */
function spentLoopPipeline(): FactoryPipeline {
  const pipeline = defaultPipeline();
  const verify = pipeline.stages.find((stage) => stage.id === "verify")!;
  verify.loopTo = "implement";
  verify.maxRetries = 0;
  return pipeline;
}

test("a spent loop budget settles the pass and the card's retry starts the next attempt", () => {
  const h = harness();
  h.lane.pipeline = spentLoopPipeline();
  h.pass();
  h.pass();
  assert.equal(h.lane.currentStageId, "verify");
  const verifyRuns = () => h.lane.stageRuns.filter((run) => run.stageId === "verify");

  const reason = "verify failed at contract.test.ts";
  const spent = loopTo(h.state, { laneId: h.lane.id, reason }, h.ctx);
  assert.equal(spent.value.status, "waiting_decision");
  assert.deepEqual(spent.value.loopCounts, {}, "a refused arc counts no loop");
  assert.deepEqual(spent.events.map((event) => event.type), ["lane.escalated", "decision.raised"]);
  const first = verifyRuns()[0]!;
  assert.equal(first.attempt, 1);
  assert.equal(first.status, "failed", "the pass that spent its budget is settled, not left open");
  assert.ok(first.endedAt, "the settled pass records when it ended");
  assert.match(first.failure ?? "", /verify failed at contract\.test\.ts/u);
  assert.ok(first.durationMs! > 0, "the settled pass carries the time it took");
  assert.equal(h.lane.stageTimeMs.verify, first.durationMs, "its time counts toward the stage's total");
  assert.equal(h.lane.stageVisits.verify, 1);
  const firstCard = h.lane.waitingDecisionId!;
  assert.ok(firstCard);
  assert.equal(h.state.decisions.find((each) => each.id === firstCard)!.status, "open");

  // The card's retry enters the stage again as its next attempt rather than re-arming the settled pass.
  const retried = answerDecision(h.state, { decisionId: firstCard, optionId: "retry" }, h.ctx);
  assert.equal(retried.value.lane.status, "running");
  assert.deepEqual(verifyRuns().map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  assert.equal(h.lane.stageVisits.verify, 2, "the retry is the stage's second attempt, not a re-armed first one");
  assert.equal(h.lane.stageTimeMs.verify, first.durationMs, "answering the card accrues no time by itself");
  const second = verifyRuns()[1]!;
  assert.equal(h.lane.currentStageStartedAt, second.startedAt);
  const resume = h.lane.transitions.find((each) => each.from === "waiting" && each.to === "verify")!;
  assert.equal(resume.label, "resume");
  assert.equal(resume.count, 1);
  assert.equal(resume.lastDetail, "retry");

  // Still spent: the next explicit loop settles this pass too and adds its time to the same stage total.
  const spentAgain = loopTo(h.state, { laneId: h.lane.id, reason: "still failing" }, h.ctx);
  assert.equal(spentAgain.value.status, "waiting_decision");
  assert.equal(second.status, "failed");
  assert.ok(second.endedAt);
  assert.ok(second.durationMs! > 0, "the second pass is timed on its own");
  assert.equal(h.lane.stageTimeMs.verify, first.durationMs! + second.durationMs!, "passes add up and never reset");
  assert.equal(h.lane.stageVisits.verify, 2);
  const secondCard = h.lane.waitingDecisionId!;
  assert.ok(secondCard);
  assert.notEqual(secondCard, firstCard, "the second pass raises its own card");
  assert.equal(h.state.decisions.find((each) => each.id === secondCard)!.status, "open");

  answerDecision(h.state, { decisionId: secondCard, optionId: "retry" }, h.ctx);
  const third = verifyRuns().at(-1)!;
  assert.equal(third.attempt, 3);
  assert.equal(third.status, "running");
  assert.equal(h.lane.stageVisits.verify, 3);
  assert.equal(h.lane.stageTimeMs.verify, first.durationMs! + second.durationMs!, "the settled passes stay the only time counted");
});

test("a spent-budget card's abort closes the lane instead of starting another attempt", () => {
  const h = harness();
  h.lane.pipeline = spentLoopPipeline();
  h.pass();
  h.pass();
  const spent = loopTo(h.state, { laneId: h.lane.id, reason: "no budget left" }, h.ctx);
  const card = spent.value.waitingDecisionId!;
  assert.ok(card);
  const settledRun = h.lane.stageRuns.filter((run) => run.stageId === "verify").at(-1)!;
  assert.equal(settledRun.status, "failed");
  assert.ok(settledRun.durationMs! > 0, "the pass that spent the budget is timed when it settles");
  assert.equal(h.lane.stageTimeMs.verify, settledRun.durationMs, "its time counts toward the stage's total");

  const aborted = answerDecision(h.state, { decisionId: card, optionId: "abort" }, h.ctx);
  assert.equal(aborted.value.lane.status, "closed");
  assert.equal(h.lane.stageVisits.verify, 1, "close the lane, run no further attempt");
  const verifyRuns = h.lane.stageRuns.filter((run) => run.stageId === "verify");
  assert.equal(verifyRuns.length, 1);
  assert.equal(verifyRuns[0]!.status, "failed", "the settled pass is the attempt the lane ended on");
  assert.equal(h.lane.stageTimeMs.verify, settledRun.durationMs, "closing the lane never re-times the settled pass");
});

test("answering a spent-budget card while paused resumes into the next attempt", () => {
  const h = harness();
  h.lane.pipeline = spentLoopPipeline();
  h.pass();
  h.pass();
  const spent = loopTo(h.state, { laneId: h.lane.id, reason: "no budget left" }, h.ctx);
  const card = spent.value.waitingDecisionId!;
  assert.ok(card);
  pauseLane(h.state, { laneId: h.lane.id }, h.ctx);

  const answered = answerDecision(h.state, { decisionId: card, optionId: "retry" }, h.ctx);
  assert.equal(answered.value.lane.status, "paused", "an answer never silently resumes a paused lane");
  assert.equal(h.lane.waitingDecisionId, undefined);
  assert.equal(h.lane.stageVisits.verify, 1, "nothing starts while the lane is paused");

  const resumed = resumeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(resumed.value.status, "running");
  assert.deepEqual(resumed.events.map((event) => event.type), ["lane.resumed"], "a resumed lane reports only its resume");
  const verifyRuns = h.lane.stageRuns.filter((run) => run.stageId === "verify");
  assert.deepEqual(verifyRuns.map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  assert.equal(h.lane.stageVisits.verify, 2, "the resume starts the next attempt the paused answer did not");
  assert.equal(h.lane.currentStageStartedAt, verifyRuns.at(-1)!.startedAt);
});

test("a stage may loop to itself", () => {
  const pipeline = defaultPipeline();
  pipeline.stages[1]!.loopTo = "implement";
  const h = harness();
  h.lane.pipeline = pipeline;
  h.pass();
  assert.equal(h.lane.currentStageId, "implement");
  const looped = h.fail("try the same stage again");
  assert.equal(looped.currentStageId, "implement");
  assert.equal(looped.loopCounts["implement->implement"], 1);
  const runs = looped.stageRuns.filter((run) => run.stageId === "implement");
  assert.equal(runs.length, 2);
  assert.equal(runs[0]!.status, "failed");
  assert.equal(runs[1]!.status, "running");
  assert.equal(runs[1]!.attempt, 2);
});

test("a summary and failure are clipped to the cap", () => {
  const h = harness();
  const long = "x".repeat(FACTORY_SUMMARY_LIMIT + 50);
  h.pass(long);
  assert.equal(h.lane.stageRuns[0]!.summary!.length, FACTORY_SUMMARY_LIMIT);
  h.pass();
  h.fail(long);
  assert.equal(h.lane.stageRuns.find((run) => run.stageId === "verify")!.failure!.length, FACTORY_SUMMARY_LIMIT);
  const finished = h.events.find((event): event is Extract<FactoryEvent, { type: "stage.finished" }> =>
    event.type === "stage.finished" && event.outcome === "failed");
  assert.ok(finished && finished.failure!.length === FACTORY_SUMMARY_LIMIT);
});

test("raising a decision makes its lane wait, and answering puts the lane and its stage run back to work", () => {
  const h = harness();
  const raised = raiseDecision(h.state, {
    whatChanged: "What the plan changes.",
    whyBlocked: "The plan changes the login form and two tests.",
    recommendation: "Approve it: the change is small and reversible.",
    laneId: h.lane.id,
    kind: "approval",
    impact: { headline: "Approve the plan", detail: "The plan changes the login form and two tests." },
    preview: { preview: "**The plan** touches three files." },
    questions: [
      { header: "Plan", question: "Approve the plan?", multiSelect: false, input: "options", options: [{ label: "Approve", description: "Start implementing." }, { label: "Ask for changes" }] },
      { header: "Note", question: "Anything to add?", multiSelect: false, input: "text", options: [] },
    ],
    options: [
      { id: "approve", label: "Approve", recommended: true, description: "Start implementing." },
      { id: "revise", label: "Ask for changes", consequence: "The lane waits for a new plan." },
    ],
    freeText: true,
  }, h.ctx);
  const decision = raised.value;
  assert.equal(decision.status, "open");
  assert.equal(decision.kind, "approval");
  assert.equal(decision.priority, 5);
  assert.equal(decision.header.project, "hui");
  assert.equal(decision.header.stage, "plan");
  assert.equal(decision.header.loop, 1);
  assert.equal(decision.freeText, true);
  assert.equal(decision.whatChanged, "What the plan changes.");
  assert.equal(decision.whyBlocked, "The plan changes the login form and two tests.");
  assert.equal(decision.recommendation, "Approve it: the change is small and reversible.");
  assert.equal(decision.preview, "**The plan** touches three files.");
  assert.equal(decision.questions.length, 2);
  assert.deepEqual(decision.questions[0]!.options.map((option) => option.label), ["Approve", "Ask for changes"]);
  assert.deepEqual(raised.events.map((event) => event.type), ["decision.raised"]);

  assert.equal(h.lane.status, "waiting_decision");
  assert.equal(h.lane.waitingDecisionId, decision.id);
  const waiting = h.currentRun()!;
  assert.equal(waiting.status, "waiting_decision");
  assert.equal(waiting.decisionId, decision.id);

  const answered = answerDecision(h.state, { decisionId: decision.id, optionId: "approve", requestId: "req-1" }, h.ctx);
  assert.equal(answered.value.decision.status, "answered");
  assert.equal(answered.value.decision.answer?.optionId, "approve");
  assert.equal(answered.value.decision.answer?.requestId, "req-1");
  assert.ok(answered.value.decision.answeredAt);
  assert.equal(answered.value.lane.status, "running");
  assert.equal(answered.value.lane.waitingDecisionId, undefined);
  assert.equal(waiting.status, "running", "the same stage run resumes");
  assert.equal(waiting.decisionId, undefined);
  assert.deepEqual(answered.events.map((event) => event.type), ["decision.answered"]);

  // The lane can finish the stage it was waiting on.
  assert.equal(h.pass("plan approved").currentStageId, "implement");
});

test("superseding pulls stale GitHub-action cards only, makes the waiting lane run again and emits one event per card", () => {
  const h = harness();
  const other = harness();
  const actionCard = (laneId: string, id: string, action: "merge" | "mark-ready") => ({
    laneId,
    kind: "approval" as const,
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Merge it.",
    impact: { headline: "Merge the pull request", detail: "The pull request is ready." },
    options: [{ id, label: action === "merge" ? "Merge" : "Mark ready", action }],
  });
  const question = raiseDecision(h.state, {
    laneId: h.lane.id,
    kind: "question",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Pick one.",
    impact: { headline: "Name the release", detail: "A question the operator must answer." },
    options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
  }, h.ctx).value;
  const merge = raiseDecision(h.state, actionCard(h.lane.id, "merge", "merge"), h.ctx).value;
  const markReady = raiseDecision(h.state, actionCard(h.lane.id, "ready", "mark-ready"), h.ctx).value;
  const otherCard = raiseDecision(other.state, actionCard(other.lane.id, "merge", "merge"), other.ctx).value;
  assert.equal(h.lane.status, "waiting_decision");
  const waiting = h.currentRun()!;
  assert.equal(waiting.status, "waiting_decision");
  assert.equal(h.lane.waitingDecisionId, markReady.id);
  const before = h.lane.updatedAt;

  const result = supersedePullRequestCards(h.state, { laneId: h.lane.id, reason: "Pull request changed: red check" }, h.ctx);
  assert.deepEqual(result.value.dismissed.map((decision) => decision.id), [merge.id, markReady.id]);
  assert.equal(result.value.lane.status, "running");
  assert.equal(result.value.lane.waitingDecisionId, undefined);
  assert.equal(result.value.lane.updatedAt, result.events[0]!.at);
  assert.notEqual(result.value.lane.updatedAt, before);
  assert.equal(question.status, "open", "a non-GitHub-action card is left open");
  assert.equal(merge.status, "dismissed");
  assert.equal(markReady.status, "dismissed");
  assert.equal(otherCard.status, "open", "another lane's card is untouched");
  assert.equal(waiting.status, "running", "the stage run waiting on the dismissed card resumes");
  assert.equal(waiting.decisionId, undefined);
  assert.deepEqual(result.events.map((event) => event.type), ["decision.dismissed", "decision.dismissed"]);
  assert.deepEqual(result.events.map((event) => (event as Extract<FactoryEvent, { type: "decision.dismissed" }>).decisionId), [merge.id, markReady.id]);
  assert.ok(result.events.every((event) => event.type === "decision.dismissed" && event.reason === "Pull request changed: red check"));

  const again = supersedePullRequestCards(h.state, { laneId: h.lane.id }, h.ctx);
  assert.deepEqual(again.events, []);
  assert.deepEqual(again.value.dismissed, [], "a second withdraw changes nothing and emits nothing");
  assert.equal(again.value.lane.updatedAt, result.value.lane.updatedAt);
});

test("superseding keeps another waited-on card and pauses a paused lane without resuming it", () => {
  const h = harness();
  const action = raiseDecision(h.state, {
    laneId: h.lane.id,
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Merge it.",
    impact: { headline: "Merge", detail: "Ready." },
    options: [{ id: "merge", label: "Merge", action: "merge" }],
  }, h.ctx).value;
  const waited = raiseDecision(h.state, {
    laneId: h.lane.id,
    kind: "question",
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Pick one.",
    impact: { headline: "Question", detail: "Still waiting." },
    options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
  }, h.ctx).value;
  const waitingRun = h.currentRun()!;
  const kept = supersedePullRequestCards(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(action.status, "dismissed");
  assert.equal(waited.status, "open");
  assert.equal(h.lane.status, "waiting_decision", "the lane still waits on the other card");
  assert.equal(h.lane.waitingDecisionId, waited.id);
  assert.equal(waitingRun.status, "waiting_decision");
  assert.equal(waitingRun.decisionId, waited.id);
  assert.deepEqual(kept.value.dismissed.map((decision) => decision.id), [action.id]);

  const paused = harness();
  const card = raiseDecision(paused.state, {
    laneId: paused.lane.id,
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Merge it.",
    impact: { headline: "Merge", detail: "Ready." },
    options: [{ id: "merge", label: "Merge", action: "merge" }],
  }, paused.ctx).value;
  pauseLane(paused.state, { laneId: paused.lane.id }, paused.ctx);
  const pausedRun = paused.currentRun()!;
  const withdrew = supersedePullRequestCards(paused.state, { laneId: paused.lane.id }, paused.ctx);
  assert.equal(card.status, "dismissed");
  assert.equal(paused.lane.status, "paused", "a paused lane stays paused");
  assert.ok(paused.lane.pausedAt);
  assert.equal(paused.lane.waitingDecisionId, undefined);
  assert.equal(pausedRun.status, "running", "its waiting run is re-armed for resume");
  assert.equal(pausedRun.decisionId, undefined);
  assert.equal(withdrew.events.length, 1);
});

test("superseding a waited-on card starts a running attempt when the waiting run is gone", () => {
  const h = harness();
  const card = raiseDecision(h.state, {
    laneId: h.lane.id,
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Merge it.",
    impact: { headline: "Merge", detail: "Ready." },
    options: [{ id: "merge", label: "Merge", action: "merge" }],
  }, h.ctx).value;
  const waiting = h.currentRun()!;
  waiting.status = "passed";
  const result = supersedePullRequestCards(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(card.status, "dismissed");
  assert.equal(h.lane.status, "running");
  const live = h.currentRun();
  assert.ok(live, "a running lane has an attempt in hand");
  assert.equal(live!.status, "running");
  assert.equal(live!.attempt, waiting.attempt + 1);
  assert.deepEqual(result.events.map((event) => event.type), ["decision.dismissed"]);
});

test("the same answer twice is idempotent; a different one conflicts; a dismissed card cannot be answered", () => {
  const h = harness();
  const decision = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    impact: { headline: "Pick a route", detail: "Two routes could run this stage." },
    options: [{ id: "fast", label: "Fast" }, { id: "cheap", label: "Cheap" }],
  }, h.ctx).value;

  const first = answerDecision(h.state, { decisionId: decision.id, optionId: "fast", requestId: "req-1" }, h.ctx);
  assert.equal(first.events.length, 1);
  const again = answerDecision(h.state, { decisionId: decision.id, optionId: "fast", requestId: "req-1" }, h.ctx);
  assert.deepEqual(again.events, [], "a resend of the same request changes nothing");
  assert.equal(again.value.decision.answer?.optionId, "fast");
  const sameChoice = answerDecision(h.state, { decisionId: decision.id, optionId: "fast" }, h.ctx);
  assert.deepEqual(sameChoice.events, [], "the same choice again is the same answer");
  assert.throws(
    () => answerDecision(h.state, { decisionId: decision.id, optionId: "cheap" }, h.ctx),
    FactoryConflictError,
  );
  assert.throws(
    () => answerDecision(h.state, { decisionId: "ghost", optionId: "fast" }, h.ctx),
    FactoryNotFoundError,
  );
  assert.throws(
    () => answerDecision(h.state, { decisionId: decision.id, text: "another one" }, h.ctx),
    FactoryConflictError,
  );

  const second = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    kind: "question",
    impact: { headline: "Which branch?", detail: "The lane needs a base branch." },
    options: [{ id: "main", label: "main" }],
  }, h.ctx).value;
  assert.throws(() => answerDecision(h.state, { decisionId: second.id, optionId: "trunk" }, h.ctx), FactoryValidationError);
  assert.throws(() => answerDecision(h.state, { decisionId: second.id }, h.ctx), FactoryValidationError);
  const closed = closeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(closed.value.status, "closed");
  assert.equal(second.status, "dismissed", "closing a lane dismisses the decisions it left open");
  assert.equal(second.answeredAt, undefined);
  assert.throws(() => answerDecision(h.state, { decisionId: second.id, optionId: "main" }, h.ctx), FactoryConflictError);
});

test("a decision refuses bad options, question counts and an action card with more than one question", () => {
  const h = harness();
  const options = [{ id: "go", label: "Go" }];
  const base = { laneId: h.lane.id, whatChanged: "Changed.", whyBlocked: "Blocked.", recommendation: "Go." };
  assert.throws(() => raiseDecision(h.state, {
    ...base,
    impact: { headline: "No options", detail: "A decision needs one." },
    options: [],
  }, h.ctx), FactoryValidationError);
  assert.throws(() => raiseDecision(h.state, {
    ...base,
    impact: { headline: "Too many options", detail: "Nine of them." },
    options: Array.from({ length: 9 }, (_, index) => ({ id: `o${index}`, label: `Option ${index}` })),
  }, h.ctx), FactoryValidationError);
  assert.throws(() => raiseDecision(h.state, {
    ...base,
    impact: { headline: "Duplicate", detail: "The same option twice." },
    options: [{ id: "go", label: "Go" }, { id: "go", label: "Go again" }],
  }, h.ctx), FactoryValidationError);
  assert.throws(() => raiseDecision(h.state, {
    ...base,
    impact: { headline: "Duplicate labels", detail: "The same label twice." },
    options: [{ id: "first", label: "Go" }, { id: "second", label: "Go" }],
  }, h.ctx), FactoryValidationError, "two options may not share a label");
  assert.throws(() => raiseDecision(h.state, {
    ...base,
    impact: { headline: "No questions", detail: "Questions are required." },
    options,
    questions: [],
  }, h.ctx), FactoryValidationError);
  const eightQuestions = Array.from({ length: 8 }, (_, index) => ({
    header: `Q${index}`, question: `Question ${index}?`, multiSelect: false, input: "text" as const, options: [],
  }));
  const eight = raiseDecision(h.state, {
    ...base,
    impact: { headline: "Eight questions", detail: "The ceiling is allowed." },
    options,
    questions: eightQuestions,
  }, h.ctx).value;
  assert.equal(eight.questions.length, 8, "a decision accepts up to eight questions");
  answerDecision(h.state, { decisionId: eight.id, answers: [{ header: "Q0", selected: [], custom: "Yes" }] }, h.ctx);
  closeLane(h.state, { laneId: h.lane.id }, h.ctx);
  const h2 = harness();
  const base2 = { ...base, laneId: h2.lane.id };
  const nineQuestions = Array.from({ length: 9 }, (_, index) => ({
    header: `Q${index}`, question: `Question ${index}?`, multiSelect: false, input: "text" as const, options: [],
  }));
  assert.throws(() => raiseDecision(h2.state, {
    ...base2,
    impact: { headline: "Too many questions", detail: "Nine questions." },
    options,
    questions: nineQuestions,
  }, h2.ctx), FactoryValidationError);
  const twoQuestions = [
    { header: "First", question: "First?", multiSelect: false, input: "options" as const, options: [{ label: "Go" }, { label: "Stop" }] },
    { header: "Second", question: "Second?", multiSelect: false, input: "text" as const, options: [] },
  ];
  for (const actionOption of [{ id: "go", label: "Go", action: "merge" as const }, { id: "abort", label: "Close the lane" }]) {
    assert.throws(() => raiseDecision(h2.state, {
      ...base2,
      impact: { headline: "Action card", detail: "An action card takes one question." },
      options: [actionOption, { id: "keep", label: "Keep" }],
      questions: twoQuestions,
    }, h2.ctx), FactoryValidationError, "an action or abort card refuses more than one question");
  }
  assert.throws(() => raiseDecision(h2.state, {
    ...base2,
    laneId: "ghost",
    impact: { headline: "Nowhere", detail: "No lane." },
    options,
  }, h2.ctx), FactoryNotFoundError);
  assert.throws(() => escalate(h2.state, { laneId: h2.lane.id, reason: "  " }, h2.ctx), FactoryValidationError);
});

test("structured answers are persisted and a resend of the same answers is idempotent", () => {
  const h = harness();
  const decision = raiseDecision(h.state, {
    laneId: h.lane.id,
    whatChanged: "Changed.",
    whyBlocked: "Blocked.",
    recommendation: "Go.",
    impact: { headline: "Pick", detail: "Pick one." },
    questions: [
      { header: "Scope", question: "Which scope?", multiSelect: true, input: "options", options: [{ label: "Api" }, { label: "Ui" }] },
      { header: "Hours", question: "How many hours?", multiSelect: false, input: "slider", options: [], min: 0, max: 10, step: 1, unit: "h" },
      { header: "Steer", question: "Anything else?", multiSelect: false, input: "text", options: [] },
    ],
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;
  const answers = [
    { header: "Scope", selected: ["Api", "Ui"] },
    { header: "Hours", selected: [], custom: "4" },
    { header: "Steer", selected: [], custom: "  Prefer the flag  " },
  ];
  const answered = answerDecision(h.state, { decisionId: decision.id, answers }, h.ctx).value;
  assert.deepEqual(answered.decision.answer?.answers, [
    { header: "Scope", selected: ["Api", "Ui"] },
    { header: "Hours", selected: [], custom: "4" },
    { header: "Steer", selected: [], custom: "Prefer the flag" },
  ]);
  assert.equal(answered.decision.answer?.optionId, undefined);
  const resend = answerDecision(h.state, { decisionId: decision.id, answers }, h.ctx);
  assert.deepEqual(resend.events, [], "the same structured answers are idempotent");
  assert.throws(
    () => answerDecision(h.state, { decisionId: decision.id, answers: [{ header: "Scope", selected: ["Api"] }] }, h.ctx),
    FactoryConflictError,
  );
});

test("option label resolution is ambiguous with duplicate labels and only runs on a single-question card", () => {
  const h = harness();
  const decision = raiseDecision(h.state, {
    laneId: h.lane.id,
    whatChanged: "Changed.",
    whyBlocked: "Blocked.",
    recommendation: "Go.",
    impact: { headline: "Pick", detail: "Pick one." },
    questions: [
      { header: "First", question: "First?", multiSelect: false, input: "options", options: [{ label: "Go" }] },
      { header: "Second", question: "Second?", multiSelect: false, input: "text", options: [] },
    ],
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;
  const answered = answerDecision(h.state, {
    decisionId: decision.id,
    answers: [{ header: "First", selected: ["Go"] }],
  }, h.ctx).value;
  assert.equal(answered.decision.answer?.optionId, undefined, "a multi-question card never resolves an option id from its first label");
  assert.equal(
    resolveDecisionOptionId({
      questions: [{ header: "Q", question: "?", multiSelect: false, input: "options", options: [{ label: "Go" }, { label: "Go" }] }],
      options: [{ id: "first", label: "Go" }, { id: "second", label: "Go" }],
    }, { answers: [{ header: "Q", selected: ["Go"] }] }),
    undefined,
    "two options with the same label resolve no id",
  );
});

test("long decision text is clipped to its cap while the three brief fields carry no hard cap", () => {
  const h = harness();
  const decision = raiseDecision(h.state, {
    whatChanged: "w".repeat(6000),
    whyBlocked: "b".repeat(6000),
    recommendation: "r".repeat(4000),
    laneId: h.lane.id,
    impact: { headline: "h".repeat(400), detail: "d".repeat(4000) },
    options: [{ id: "go", label: "l".repeat(400), description: "x".repeat(4000) }],
  }, h.ctx).value;
  assert.equal(decision.impact.headline.length, 200);
  assert.equal(decision.impact.detail.length, 2000);
  assert.equal(decision.whatChanged.length, 6000, "the brief fields are not clipped");
  assert.equal(decision.whyBlocked.length, 6000);
  assert.equal(decision.recommendation.length, 4000);
  assert.equal(decision.options[0]!.label.length, 200);
  assert.equal(decision.options[0]!.description!.length, 2000);
});

test("the decision queue shows open cards first by priority and age, then the settled ones newest first", () => {
  const h = harness();
  const raise = (kind: "approval" | "review" | "escalation" | "question", priority: number | undefined) => raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    kind,
    ...(priority !== undefined ? { priority } : {}),
    impact: { headline: `${kind} card`, detail: "Something needs deciding." },
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;

  const low = raise("review", 1);
  const high = raise("escalation", undefined);
  const firstHigh = raise("approval", 20);
  const secondHigh = raise("approval", 20);
  const answered = raise("question", 30);
  answerDecision(h.state, { decisionId: answered.id, optionId: "go" }, h.ctx);
  // A decision dismissed by closing its own lane, so the open cards of the first lane stay open.
  const other = h.create();
  const dismissed = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: other.id,
    kind: "question",
    priority: 99,
    impact: { headline: "question card", detail: "Something needs deciding." },
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;
  closeLane(h.state, { laneId: other.id }, h.ctx);

  const queue = sortDecisionQueue(h.state.decisions);
  assert.deepEqual(queue.map((decision) => decision.id), [firstHigh.id, secondHigh.id, high.id, low.id, dismissed.id, answered.id]);
  assert.deepEqual(queue.slice(0, 4).map((decision) => decision.priority), [20, 20, 10, 1]);
  assert.ok(queue[0]!.createdAt <= queue[1]!.createdAt, "equal priorities keep the oldest first");
  assert.equal(queue[4]!.status, "dismissed");
  assert.equal(queue[5]!.status, "answered");
  assert.equal(sortDecisionQueue([]).length, 0);
  assert.equal(sortDecisionQueue(h.state.decisions).length, 6, "sorting does not drop a card");
});

test("artifacts are clipped to their caps and only the newest are kept per lane and overall", () => {
  const h = harness();
  const big = recordArtifact(h.state, {
    laneId: h.lane.id,
    kind: "plan",
    label: "l".repeat(600),
    path: `/tmp/${"p".repeat(600)}`,
    content: "c".repeat(FACTORY_ARTIFACT_CONTENT_LIMIT + 100),
  }, h.ctx);
  assert.equal(big.value.label.length, 500);
  assert.equal(big.value.path!.length, 500);
  assert.equal(big.value.content!.length, FACTORY_ARTIFACT_CONTENT_LIMIT);
  assert.equal(big.value.stageId, "plan", "an artifact belongs to the lane's current stage unless it says otherwise");
  assert.deepEqual(big.events.map((event) => event.type), ["artifact.recorded"]);

  for (let index = 0; index < FACTORY_LANE_ARTIFACT_LIMIT + 10; index += 1) {
    recordArtifact(h.state, { laneId: h.lane.id, kind: "note", label: `note ${index}` }, h.ctx);
  }
  const mine = h.state.artifacts.filter((artifact) => artifact.laneId === h.lane.id);
  assert.equal(mine.length, FACTORY_LANE_ARTIFACT_LIMIT);
  assert.equal(mine.at(-1)!.label, `note ${FACTORY_LANE_ARTIFACT_LIMIT + 9}`, "the newest survives");
  assert.ok(mine.every((artifact) => artifact.label !== "l".repeat(500)), "the oldest was dropped");

  const others = Array.from({ length: 6 }, () => h.create());
  for (const other of others) {
    for (let index = 0; index < FACTORY_LANE_ARTIFACT_LIMIT; index += 1) {
      recordArtifact(h.state, { laneId: other.id, kind: "note", label: `${other.id} ${index}` }, h.ctx);
    }
  }
  assert.equal(h.state.artifacts.length, FACTORY_ARTIFACT_LIMIT, "the whole document keeps at most 500 artifacts");
  assert.equal(h.state.artifacts.at(-1)!.label, `${others.at(-1)!.id} ${FACTORY_LANE_ARTIFACT_LIMIT - 1}`);
});

test("closing a lane is final and idempotent, and a worktree can be attached to it", () => {
  const h = harness();
  const attached = updateLaneWorktree(h.state, {
    laneId: h.lane.id,
    worktree: { path: "/tmp/lane", branch: "factory/fix-login", repository: "/repos/hui" },
  }, h.ctx);
  assert.deepEqual(attached.value.worktree, { path: "/tmp/lane", branch: "factory/fix-login", repository: "/repos/hui" });
  assert.deepEqual(attached.events, []);

  raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    impact: { headline: "Still waiting", detail: "A card nobody answered." },
    options: [{ id: "go", label: "Go" }],
  }, h.ctx);
  const closed = closeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(closed.value.status, "closed");
  assert.ok(closed.value.closedAt);
  assert.equal(closed.value.waitingDecisionId, undefined);
  assert.equal(closed.value.stageRuns.at(-1)!.status, "failed", "a run waiting on a decision ends when its lane closes");
  assert.deepEqual(closed.events.map((event) => event.type), ["lane.closed"]);
  const again = closeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.deepEqual(again.events, [], "closing a closed lane emits nothing");
  assert.throws(() => updateLaneWorktree(h.state, {
    laneId: h.lane.id,
    worktree: { path: "/tmp/other", branch: "factory/other", repository: "/repos/hui" },
  }, h.ctx), FactoryConflictError);
  assert.throws(() => closeLane(h.state, { laneId: "ghost" }, h.ctx), FactoryNotFoundError);
});

test("a lane's pipeline can be replaced, and setting the pipeline it already carries moves nothing", () => {
  const h = harness();
  const custom: FactoryPipeline = {
    name: "one",
    worktree: false,
    stages: [{ id: "plan", skill: "factory-plan", maxRetries: 1 }],
  };
  const replaced = updateLanePipeline(h.state, { laneId: h.lane.id, pipeline: custom }, h.ctx);
  assert.deepEqual(replaced.value.pipeline, custom, "the lane carries the validated pipeline it was given");
  assert.deepEqual(replaced.events, [], "the lane row carries the pipeline, so no event is emitted");
  const stampedAt = replaced.value.updatedAt;

  const same = updateLanePipeline(h.state, { laneId: h.lane.id, pipeline: custom }, h.ctx);
  assert.deepEqual(same.value.pipeline, custom);
  assert.equal(same.value.updatedAt, stampedAt, "setting the pipeline the lane already carries bumps no timestamp");
  assert.deepEqual(same.events, []);

  // The start-time upgrade replaces an older built-in copy with the current one, shepherd loop-back included.
  const upgraded = updateLanePipeline(h.state, { laneId: h.lane.id, pipeline: defaultPipeline() }, h.ctx);
  assert.deepEqual(upgraded.value.pipeline, defaultPipeline());
  assert.equal(upgraded.value.pipeline.stages[5]!.loopTo, "implement");
  assert.equal(upgraded.value.pipeline.stages[5]!.maxRetries, 3);
  assert.deepEqual(upgraded.events, []);

  assert.throws(
    () => updateLanePipeline(h.state, { laneId: h.lane.id, pipeline: { name: "Bad Name", worktree: true, stages: [] } }, h.ctx),
    (error: unknown) => error instanceof Error && error.name === "PipelineValidationError",
    "an unusable pipeline is refused rather than stored",
  );
  assert.throws(() => updateLanePipeline(h.state, { laneId: "ghost", pipeline: defaultPipeline() }, h.ctx), FactoryNotFoundError);

  closeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.throws(() => updateLanePipeline(h.state, { laneId: h.lane.id, pipeline: defaultPipeline() }, h.ctx), FactoryConflictError);
});

test("closing many lanes keeps every lane in hand and only the newest terminal ones, pruning what referenced the rest", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const open = createLane(state, {
    title: "Still open",
    prompt: "Keep working.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
  }, ctx).value;
  const closedIds: string[] = [];
  for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 5; index += 1) {
    const lane = createLane(state, {
      title: `Closed ${index}`,
      prompt: "Close me.",
      repoDir: "/repos/hui",
      cwd: "/worktrees/hui",
      pipeline: defaultPipeline(),
    }, ctx).value;
    recordArtifact(state, { laneId: lane.id, kind: "note", label: `note ${index}` }, ctx);
    const card = raiseDecision(state, {
      whatChanged: "What changed.",
      whyBlocked: "Why blocked.",
      recommendation: "Recommended.",
      laneId: lane.id,
      impact: { headline: "Sign off", detail: "One card to settle." },
      options: [{ id: "go", label: "Go" }],
    }, ctx).value;
    answerDecision(state, { decisionId: card.id, optionId: "go" }, ctx);
    recordArtifact(state, { laneId: lane.id, kind: "note", label: `late ${index}` }, ctx);
    closeLane(state, { laneId: lane.id }, ctx);
    closedIds.push(lane.id);
  }

  const closed = state.lanes.filter((lane) => lane.status === "closed");
  assert.equal(closed.length, FACTORY_TERMINAL_LANE_LIMIT, "only the newest closed lanes stay");
  assert.deepEqual(closed.map((lane) => lane.id), closedIds.slice(-FACTORY_TERMINAL_LANE_LIMIT));
  assert.ok(state.lanes.some((lane) => lane.id === open.id), "an open lane is kept however old it is");
  const keptIds = new Set(state.lanes.map((lane) => lane.id));
  assert.equal(state.artifacts.length, FACTORY_TERMINAL_LANE_LIMIT * 2, "a pruned lane's artifacts go with it");
  assert.ok(state.artifacts.every((artifact) => keptIds.has(artifact.laneId)));
  assert.equal(state.decisions.length, FACTORY_TERMINAL_LANE_LIMIT, "a pruned lane's settled decisions go with it");
  assert.ok(state.decisions.every((decision) => keptIds.has(decision.laneId)));
});

test("closing a lane never prunes the lane it hands back, even when its timestamp ties fifty newer ones", () => {
  const state = emptyFactoryState();
  // One instant for every transition, so the newest-first order falls back to the id and the oldest id sorts last.
  const at = new Date(Date.UTC(2024, 0, 1, 0, 0, 0));
  let ids = 0;
  const ctx: FactoryContext = { now: () => at, uuid: () => `id-${String(++ids).padStart(3, "0")}` };
  const create = (title: string) => createLane(state, {
    title,
    prompt: "Do it.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
  }, ctx).value;
  const oldest = create("Closes last");
  for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT; index += 1) closeLane(state, { laneId: create(`Closed ${index}`).id }, ctx);

  const closed = closeLane(state, { laneId: oldest.id }, ctx).value;
  assert.equal(closed.status, "closed");
  assert.equal(state.lanes.filter((lane) => lane.status === "closed").length, FACTORY_TERMINAL_LANE_LIMIT, "the cap still holds");
  assert.ok(state.lanes.some((lane) => lane.id === oldest.id), "the lane the close returned is still in the document");
});

test("completed and failed lanes are pruned like closed ones, while every lane still in hand stays", () => {
  const state = emptyFactoryState();
  const ctx = context();
  // One stage, so a lane settles the moment it passes or fails it.
  const pipeline: FactoryPipeline = { name: "one-stage", worktree: false, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 0 }] };
  const create = (title: string) => createLane(state, {
    title,
    prompt: "Do it.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: structuredClone(pipeline),
  }, ctx).value;
  // The lanes still in hand are the oldest: nothing but being terminal may decide what is pruned.
  const inHand = (["running", "queued", "waiting_decision", "blocked"] as const).map((status) => {
    const lane = create(`In hand ${status}`);
    lane.status = status;
    return lane;
  });
  const finished: string[] = [];
  for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 6; index += 1) {
    const lane = create(`Finished ${index}`);
    const outcome = index % 2 === 0 ? "passed" : "failed";
    recordArtifact(state, { laneId: lane.id, kind: "note", label: `note ${index}` }, ctx);
    completeStage(state, { laneId: lane.id, outcome, ...(outcome === "failed" ? { failure: "the plan gave up" } : {}) }, ctx);
    finished.push(lane.id);
  }

  const terminal = state.lanes.filter((lane) => lane.status === "completed" || lane.status === "failed");
  assert.equal(terminal.length, FACTORY_TERMINAL_LANE_LIMIT, "only the newest terminal lanes stay");
  assert.deepEqual(terminal.map((lane) => lane.id), finished.slice(-FACTORY_TERMINAL_LANE_LIMIT));
  assert.deepEqual([...new Set(terminal.map((lane) => lane.status))].sort(), ["completed", "failed"], "both kinds are capped");
  for (const lane of inHand) {
    assert.ok(state.lanes.some((each) => each.id === lane.id), `a ${lane.status} lane is work in hand and is never pruned`);
  }
  const kept = new Set(state.lanes.map((lane) => lane.id));
  assert.equal(state.artifacts.length, FACTORY_TERMINAL_LANE_LIMIT, "a pruned lane's artifacts go with it");
  assert.ok(state.artifacts.every((artifact) => kept.has(artifact.laneId)));
});

test("answering an escalation with abort closes its lane, while retry puts it back to running", () => {
  const h = harness();
  const escalation = escalate(h.state, { laneId: h.lane.id, reason: "The retry budget is spent." }, h.ctx).value;
  const other = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    kind: "question",
    impact: { headline: "Name it", detail: "A second card on the same lane." },
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;
  const answered = answerDecision(h.state, { decisionId: escalation.id, optionId: "abort" }, h.ctx);
  const lane = answered.value.lane;
  assert.equal(answered.value.decision.status, "answered");
  assert.equal(answered.value.decision.answer?.optionId, "abort");
  assert.equal(lane.status, "closed");
  assert.ok(lane.closedAt);
  assert.equal(lane.waitingDecisionId, undefined);
  const waiting = lane.stageRuns.at(-1)!;
  assert.equal(waiting.status, "failed", "the stage run waiting on the card ends when the lane closes");
  assert.ok(waiting.endedAt);
  assert.equal(other.status, "dismissed", "the cards the closed lane left open are dismissed");
  assert.deepEqual(answered.events.map((event) => event.type), ["decision.answered", "lane.closed"]);
  assert.throws(() => completeStage(h.state, { laneId: h.lane.id, outcome: "passed" }, h.ctx), FactoryConflictError);

  // The ordinary answer is still a resume: retry puts the lane and its stage run back to work.
  const resumed = harness();
  const card = escalate(resumed.state, { laneId: resumed.lane.id, reason: "The retry budget is spent." }, resumed.ctx).value;
  const retried = answerDecision(resumed.state, { decisionId: card.id, optionId: "retry" }, resumed.ctx);
  assert.equal(retried.value.lane.status, "running");
  assert.equal(retried.value.lane.closedAt, undefined);
  assert.equal(resumed.currentRun()!.status, "running");
  assert.deepEqual(retried.events.map((event) => event.type), ["decision.answered"]);
});

test("a lane created at its worker's cap is refused inside the transition", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const pipeline = defaultPipeline();
  pipeline.stages[0]!.loopTo = undefined;
  const input = (title: string, worker: string) => ({
    title,
    prompt: "Run here.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline,
    worker,
    workerPool: "default",
    maxLanesPerWorker: 1,
  });
  const first = createLane(state, input("Holds the worker", "w1"), ctx).value;
  assert.equal(first.worker, "w1");
  assert.throws(
    () => createLane(state, input("One too many", "w1"), ctx),
    (error: unknown) => error instanceof FactoryConflictError && error.message === "Worker w1 is at its lane cap (1).",
  );
  assert.equal(state.lanes.length, 1, "the refused lane was never added");

  // Another worker is free, and the capped one frees up once its lane is no longer active.
  assert.equal(createLane(state, input("Another worker", "w2"), ctx).value.worker, "w2");
  completeStage(state, { laneId: first.id, outcome: "failed", failure: "no loop to take" }, ctx);
  assert.equal(createLane(state, input("Room again", "w1"), ctx).value.worker, "w1");
});

test("only running lanes occupy a worker slot; waiting, blocked, paused and queued lanes do not", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const input = (title: string, extra: Partial<CreateLaneInput> = {}): CreateLaneInput => ({
    title,
    prompt: "Run here.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
    worker: "w1",
    workerPool: "default",
    maxLanesPerWorker: 1,
    ...extra,
  });
  assert.deepEqual(FACTORY_SLOT_LANE_STATUSES, ["running"]);
  assert.ok(FACTORY_ACTIVE_LANE_STATUSES.includes("waiting_decision"), "a waiting lane is still in hand");
  assert.ok(FACTORY_ACTIVE_LANE_STATUSES.includes("paused"), "a paused lane is still in hand");
  const running = createLane(state, input("Running"), ctx).value;
  assert.throws(() => createLane(state, input("Over the cap"), ctx), FactoryConflictError);

  // A queued lane holds no slot and has no worker, stage or stage run yet.
  const queued = createLane(state, input("Queued", { status: "queued", worker: undefined, launch: { worktree: false } }), ctx).value;
  assert.equal(queued.status, "queued");
  assert.equal(queued.worker, undefined);
  assert.equal(queued.currentStageId, undefined);
  assert.deepEqual(queued.stageRuns, []);
  assert.deepEqual(queued.launch, { worktree: false });

  // Moving the running lane to wait on a card frees its slot, so another lane starts on the same worker.
  const card = raiseDecision(state, {
    laneId: running.id,
    kind: "approval",
    impact: { headline: "Approve?", detail: "Waiting." },
    whatChanged: "Changed.",
    whyBlocked: "Blocked.",
    recommendation: "Approve.",
    options: [{ id: "go", label: "Go", recommended: true }],
  }, ctx).value;
  assert.equal(running.status, "waiting_decision");
  const next = createLane(state, input("While it waits"), ctx).value;
  assert.equal(next.status, "running");

  // Answering the card puts the waiting lane back to work at once, even though that exceeds the cap.
  answerDecision(state, { decisionId: card.id, optionId: "go" }, ctx);
  assert.equal(running.status, "running");
  assert.equal(state.lanes.filter((lane) => lane.worker === "w1" && lane.status === "running").length, 2);

  assert.equal(queued.status, "queued", "a queued lane stays queued until it is started");

  // A paused lane holds no slot either: pausing frees the worker for a new lane, and resuming may exceed the cap.
  const pausedState = emptyFactoryState();
  const pausedCtx = context();
  const holding = createLane(pausedState, input("Holding"), pausedCtx).value;
  pauseLane(pausedState, { laneId: holding.id }, pausedCtx);
  assert.equal(holding.status, "paused");
  const whilePaused = createLane(pausedState, input("While paused"), pausedCtx).value;
  assert.equal(whilePaused.status, "running");
  resumeLane(pausedState, { laneId: holding.id }, pausedCtx);
  assert.equal(holding.status, "running");
  assert.equal(pausedState.lanes.filter((lane) => lane.worker === "w1" && lane.status === "running").length, 2);
});

test("a queued lane starts with its worker, checkout and first stage under the cap, and fails cleanly if it cannot", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const queued = createLane(state, {
    title: "Wait for a slot",
    prompt: "Do it.",
    repoDir: "/repos/hui",
    cwd: "/repos/hui",
    pipeline: defaultPipeline(),
    workerPool: "default",
    status: "queued",
    launch: { worker: "w1", worktree: true, baseRef: "origin/main", branchName: "factory/wait" },
  }, ctx).value;
  const blocker = createLane(state, {
    title: "Holds the worker",
    prompt: "Do it.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
    worker: "w1",
    workerPool: "default",
    maxLanesPerWorker: 1,
  }, ctx).value;

  // The cap is checked inside the start: a slot taken meanwhile refuses, and the lane stays queued.
  assert.throws(
    () => startQueuedLane(state, {
      laneId: queued.id,
      worker: "w1",
      workerPool: "default",
      maxLanesPerWorker: 1,
      cwd: "/worktrees/hui",
      worktree: { path: "/worktrees/hui", branch: "factory/wait", repository: "/repos/hui" },
    }, ctx),
    (error: unknown) => error instanceof FactoryConflictError && error.message === "Worker w1 is at its lane cap (1).",
  );
  assert.equal(queued.status, "queued");
  closeLane(state, { laneId: blocker.id }, ctx);

  const started = startQueuedLane(state, {
    laneId: queued.id,
    worker: "w1",
    workerPool: "default",
    maxLanesPerWorker: 1,
    cwd: "/worktrees/hui",
    worktree: { path: "/worktrees/hui", branch: "factory/wait", repository: "/repos/hui" },
  }, ctx);
  const lane = started.value;
  assert.equal(lane.status, "running");
  assert.equal(lane.worker, "w1");
  assert.equal(lane.cwd, "/worktrees/hui");
  assert.equal(lane.worktree?.branch, "factory/wait");
  assert.equal(lane.currentStageId, "plan");
  assert.equal(lane.stageRuns.length, 1);
  assert.equal(lane.stageRuns[0]?.attempt, 1);
  assert.equal(lane.stageRuns[0]?.status, "running");
  assert.equal(lane.launch, undefined, "the queued launch record clears once the lane starts");
  assert.deepEqual(started.events.map((event) => event.type), ["stage.started"]);
  assert.throws(() => startQueuedLane(state, { laneId: queued.id, worker: "w1", cwd: "/worktrees/hui" }, ctx), /only a queued lane can start/u);

  // A queued lane closed before it starts never starts; one whose start cannot happen fails with the reason.
  const closing = createLane(state, {
    title: "Close before start", prompt: "Do it.", repoDir: "/repos/hui", cwd: "/repos/hui",
    pipeline: defaultPipeline(), workerPool: "default", status: "queued", launch: { worktree: false },
  }, ctx).value;
  closeLane(state, { laneId: closing.id }, ctx);
  assert.equal(closing.status, "closed");
  assert.throws(() => startQueuedLane(state, { laneId: closing.id, worker: "w2", cwd: "/repos/hui" }, ctx), /only a queued lane can start/u);

  const failing = createLane(state, {
    title: "No checkout", prompt: "Do it.", repoDir: "/repos/hui", cwd: "/repos/hui",
    pipeline: defaultPipeline(), workerPool: "default", status: "queued", launch: { worktree: true },
  }, ctx).value;
  const failed = failQueuedLane(state, { laneId: failing.id, failure: "Create in workspace requires a Git repository." }, ctx).value;
  assert.equal(failed.status, "failed");
  assert.equal(failed.failure, "Create in workspace requires a Git repository.");
  assert.equal(failed.launch, undefined);
  assert.throws(() => startQueuedLane(state, { laneId: failing.id, worker: "w2", cwd: "/repos/hui" }, ctx), /only a queued lane can start/u);
});

test("every transition reports the event types a consumer listens for", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const events: FactoryEvent[] = [];
  const collect = (result: { events: FactoryEvent[]; value: unknown }) => {
    events.push(...result.events);
    return result.value;
  };
  const make = (title: string) => collect(createLane(state, {
    title,
    prompt: "Do the thing.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
  }, ctx)) as FactoryLane;

  // One lane through every stage, a decision raised and answered, an artifact and a close.
  const complete = make("Completes");
  for (let index = 0; index < 6; index += 1) {
    collect(completeStage(state, { laneId: complete.id, outcome: "passed" }, ctx));
  }
  const raised = collect(raiseDecision(state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: complete.id,
    impact: { headline: "Heads up", detail: "The review wants a look." },
    options: [{ id: "go", label: "Go" }],
  }, ctx)) as FactoryDecision;
  collect(answerDecision(state, { decisionId: raised.id, optionId: "go" }, ctx));
  collect(recordArtifact(state, { laneId: complete.id, kind: "note", label: "a note" }, ctx));
  collect(closeLane(state, { laneId: complete.id }, ctx));

  // One lane that loops and then escalates, and one that fails on a stage with no loop at all.
  const looping = make("Loops and escalates");
  collect(completeStage(state, { laneId: looping.id, outcome: "passed" }, ctx));
  for (let index = 0; index < 4; index += 1) {
    collect(completeStage(state, { laneId: looping.id, outcome: "passed" }, ctx));
    const failed = collect(completeStage(state, { laneId: looping.id, outcome: "failed", failure: "verify failed" }, ctx)) as FactoryLane;
    if (failed.status === "waiting_decision") break;
    collect(completeStage(state, { laneId: looping.id, outcome: "passed" }, ctx));
  }
  const failing = make("Fails");
  failing.pipeline.stages[0]!.loopTo = undefined;
  collect(completeStage(state, { laneId: failing.id, outcome: "failed", failure: "no loop to take" }, ctx));

  const types = [...new Set(events.map((event) => event.type))].sort();
  assert.deepEqual(types, [
    "artifact.recorded",
    "decision.answered",
    "decision.raised",
    "lane.closed",
    "lane.completed",
    "lane.created",
    "lane.escalated",
    "lane.failed",
    "lane.looped",
    "stage.finished",
    "stage.started",
  ]);
  for (const event of events) assert.ok(typeof event.at === "string" && event.at.includes("T"), "every event carries its time");
});

test("the advance gate reads the graph and the manifest's shape, never whether an artifact is there", () => {
  const h = harness();
  // A legal advance whose manifest lists no artifact at all still passes: evidence is the Leader's judgment.
  const empty = { node: "plan", attempt: 1, status: "ok" as const, summary: "Nothing to hand over yet" };
  assert.deepEqual(checkAdvanceGate(h.state, { laneId: h.lane.id, manifest: empty }), { ok: true });
  const advanced = completeStage(h.state, { laneId: h.lane.id, outcome: "passed", summary: "plan done", manifest: empty }, h.ctx);
  assert.equal(advanced.value.currentStageId, "implement");
  assert.deepEqual(advanced.value.stageRuns[0]!.manifest, validateNodeManifest(empty), "the node's own report is on its run");

  // An out-of-graph stage and a lane that is not running are refused without throwing.
  assert.deepEqual(checkAdvanceGate(h.state, { laneId: "ghost" }), { ok: false, reason: "Unknown lane: ghost" });
  assert.equal(checkAdvanceGate(h.state, { laneId: h.lane.id, stageId: "plan" }).ok, false, "plan is no longer the stage in hand");
  assert.equal(checkAdvanceGate(h.state, { laneId: h.lane.id, stageId: "nowhere" }).ok, false);
  const blocked = checkAdvanceGate(h.state, { laneId: h.lane.id, manifest: { ...empty, status: "done" } as unknown as typeof empty });
  assert.equal(blocked.ok, false);
  assert.match(blocked.ok === false ? blocked.reason : "", /status must be one of/u);

  // A malformed manifest refuses the transition and leaves the lane where it was.
  const malformed = { node: "implement", attempt: 1, status: "ok", summary: "x", checks: [{ cmd: "npm test" }] };
  assert.throws(
    () => completeStage(h.state, { laneId: h.lane.id, outcome: "passed", manifest: malformed as unknown as ReturnType<typeof validateNodeManifest> }, h.ctx),
    FactoryValidationError,
  );
  assert.equal(h.lane.currentStageId, "implement", "the refused advance moved nothing");
  assert.equal(h.lane.stageRuns.at(-1)!.manifest, undefined);

  // A wrong stage on the transition itself is the conflict the complete-stage rule always was.
  assert.throws(
    () => completeStage(h.state, { laneId: h.lane.id, stageId: "verify", outcome: "passed", manifest: empty }, h.ctx),
    FactoryConflictError,
  );
});

test("the Leader's verdict is recorded in the lane ledger and never in the node's manifest", () => {
  const h = harness();
  const verdict = recordVerdict(h.state, { laneId: h.lane.id, decision: "loop_back", reason: "The plan misses the migration." }, h.ctx);
  assert.equal(verdict.value.stageId, "plan");
  assert.equal(verdict.value.decision, "loop_back");
  assert.equal(verdict.value.reason, "The plan misses the migration.");
  assert.deepEqual(h.lane.verdicts.map((each) => each.decision), ["loop_back"]);
  assert.deepEqual(verdict.events.map((event) => event.type), ["verdict.recorded"]);
  const event = verdict.events[0]!;
  assert.ok(event.type === "verdict.recorded" && event.stageId === "plan" && event.decision === "loop_back");

  for (let index = 0; index < FACTORY_LANE_VERDICT_LIMIT + 5; index += 1) {
    recordVerdict(h.state, { laneId: h.lane.id, decision: "advance", reason: `pass ${index}` }, h.ctx);
  }
  assert.equal(h.lane.verdicts.length, FACTORY_LANE_VERDICT_LIMIT, "the ledger is capped");
  assert.equal(h.lane.verdicts.at(-1)!.reason, `pass ${FACTORY_LANE_VERDICT_LIMIT + 4}`, "the newest verdicts survive");

  assert.throws(() => recordVerdict(h.state, { laneId: h.lane.id, decision: "maybe" as never, reason: "x" }, h.ctx), FactoryValidationError);
  assert.throws(() => recordVerdict(h.state, { laneId: h.lane.id, decision: "advance", reason: "  " }, h.ctx), FactoryValidationError);
  assert.throws(() => recordVerdict(h.state, { laneId: "ghost", decision: "advance", reason: "x" }, h.ctx), FactoryNotFoundError);
});

test("a follow-up is recorded once per lane and title, filed in the lane's group", () => {
  const h = harness();
  const first = recordFollowup(h.state, {
    laneId: h.lane.id,
    title: "Extract the login field",
    problem: "The view is getting long.",
    severity: "nit",
    files: ["src/views/login.ts"],
  }, h.ctx);
  assert.equal(first.value.group, "default", "the group is inherited from the lane");
  assert.equal(first.value.status, "open");
  assert.equal(first.value.promoted, false);
  assert.deepEqual(first.events.map((event) => event.type), ["followup.recorded"]);

  // A retried report of the same follow-up is the same follow-up: no new row, no event.
  const again = recordFollowup(h.state, { laneId: h.lane.id, title: "Extract the login field", problem: "Same again." }, h.ctx);
  assert.equal(again.value.id, first.value.id);
  assert.deepEqual(again.events, []);
  assert.equal(h.state.followups.length, 1);

  const long = recordFollowup(h.state, {
    laneId: h.lane.id,
    title: "t".repeat(FACTORY_FOLLOWUP_TITLE_LIMIT + 20),
    problem: "p".repeat(FACTORY_FOLLOWUP_PROBLEM_LIMIT + 20),
    severity: "s".repeat(FACTORY_FOLLOWUP_SEVERITY_LIMIT + 20),
    files: Array.from({ length: 3 }, (_, index) => `f-${index}`),
  }, h.ctx).value;
  assert.equal(long.title.length, FACTORY_FOLLOWUP_TITLE_LIMIT, "a long follow-up is clipped, not refused");
  assert.equal(long.problem.length, FACTORY_FOLLOWUP_PROBLEM_LIMIT);
  assert.equal(long.severity.length, FACTORY_FOLLOWUP_SEVERITY_LIMIT);
  const defaulted = recordFollowup(h.state, { laneId: h.lane.id, title: "No severity given", problem: "Later." }, h.ctx).value;
  assert.equal(defaulted.severity, "nit", "the default severity is a nit");

  assert.throws(() => recordFollowup(h.state, { laneId: h.lane.id, title: "  ", problem: "x" }, h.ctx), FactoryValidationError);
  assert.throws(
    () => recordFollowup(h.state, { laneId: h.lane.id, title: "many files", problem: "x", files: Array.from({ length: FACTORY_FOLLOWUP_FILES_LIMIT + 1 }, () => "f") }, h.ctx),
    FactoryValidationError,
  );
  assert.throws(() => recordFollowup(h.state, { laneId: "ghost", title: "x", problem: "y" }, h.ctx), FactoryNotFoundError);
});

test("promoting and dismissing a follow-up is idempotent, and neither crosses the other", () => {
  const h = harness();
  const followup = recordFollowup(h.state, { laneId: h.lane.id, title: "Extract the field", problem: "Long view." }, h.ctx).value;
  const promoted = promoteFollowup(h.state, { followupId: followup.id, promotedTo: "task-7", requestId: "r1" }, h.ctx);
  assert.equal(promoted.value.promoted, true);
  assert.equal(promoted.value.status, "promoted");
  assert.equal(promoted.value.promotedTo, "task-7");
  assert.equal(promoted.value.promoteRequestId, "r1", "the request that promoted it is kept on the follow-up");
  assert.ok(promoted.value.promotedAt);
  assert.deepEqual(promoted.events.map((event) => event.type), ["followup.promoted"]);
  const again = promoteFollowup(h.state, { followupId: followup.id, promotedTo: "task-7", requestId: "r1" }, h.ctx);
  assert.deepEqual(again.events, [], "a resend of the same promotion changes nothing");
  assert.equal(again.value.status, "promoted");
  // A caller that lost the answer may re-derive where the follow-up went: the same request id still settles it, so
  // the resend never rewrites what the promotion became.
  const rederived = promoteFollowup(h.state, { followupId: followup.id, promotedTo: "task-9", requestId: "r1" }, h.ctx);
  assert.deepEqual(rederived.events, [], "the same request id is the same promotion, whatever place it names");
  assert.equal(rederived.value.promotedTo, "task-7");
  assert.throws(() => promoteFollowup(h.state, { followupId: followup.id, promotedTo: "task-8" }, h.ctx), FactoryConflictError);
  assert.throws(
    () => promoteFollowup(h.state, { followupId: followup.id, promotedTo: "task-8", requestId: "r2" }, h.ctx),
    FactoryConflictError,
    "another request naming another place is a conflict",
  );
  assert.throws(() => dismissFollowup(h.state, { followupId: followup.id }), FactoryConflictError);

  const other = recordFollowup(h.state, { laneId: h.lane.id, title: "Another one", problem: "Later." }, h.ctx).value;
  const dismissed = dismissFollowup(h.state, { followupId: other.id });
  assert.equal(dismissed.value.status, "dismissed");
  assert.equal(dismissed.value.promoted, false);
  assert.deepEqual(dismissed.events, []);
  assert.deepEqual(dismissFollowup(h.state, { followupId: other.id }).events, [], "dismissing twice changes nothing");
  assert.throws(() => promoteFollowup(h.state, { followupId: other.id }, h.ctx), FactoryConflictError);
  assert.throws(() => promoteFollowup(h.state, { followupId: "ghost" }, h.ctx), FactoryNotFoundError);

  // A dismissed follow-up does not block the same title being recorded again.
  const raised = recordFollowup(h.state, { laneId: h.lane.id, title: "Another one", problem: "Later, again." }, h.ctx);
  assert.notEqual(raised.value.id, other.id);
  assert.equal(raised.value.status, "open");
});

test("settled follow-ups are capped, while every open one stays", () => {
  const h = harness();
  for (let index = 0; index < FACTORY_SETTLED_FOLLOWUP_LIMIT + 5; index += 1) {
    const followup = recordFollowup(h.state, { laneId: h.lane.id, title: `later ${index}`, problem: "Later." }, h.ctx).value;
    promoteFollowup(h.state, { followupId: followup.id, promotedTo: `task-${index}` }, h.ctx);
  }
  const settled = h.state.followups.filter((followup) => followup.status !== "open");
  assert.equal(settled.length, FACTORY_SETTLED_FOLLOWUP_LIMIT, "only the newest settled follow-ups stay");
  assert.equal(h.state.followups.at(-1)!.title, `later ${FACTORY_SETTLED_FOLLOWUP_LIMIT + 4}`);

  const open = recordFollowup(h.state, { laneId: h.lane.id, title: "still open", problem: "Nobody settled it." }, h.ctx).value;
  assert.equal(h.state.followups.filter((followup) => followup.status === "open").length, 1, "an open follow-up is never capped away");
  assert.ok(h.state.followups.some((followup) => followup.id === open.id));
  assert.equal(sortFollowups(h.state.followups)[0]!.id, open.id, "the open ones draw first");
});

test("closing many lanes drops the unpromoted follow-ups of pruned lanes and keeps the promoted ones", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const recorded: { id: string; laneId: string; promoted: boolean }[] = [];
  for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 5; index += 1) {
    const lane = createLane(state, {
      title: `Lane ${index}`,
      prompt: "Do it.",
      repoDir: "/repos/hui",
      cwd: "/worktrees/hui",
      pipeline: defaultPipeline(),
    }, ctx).value;
    const followup = recordFollowup(state, { laneId: lane.id, title: `later ${index}`, problem: "Later." }, ctx).value;
    const promoted = index % 2 === 0;
    if (promoted) promoteFollowup(state, { followupId: followup.id, promotedTo: `task-${index}` }, ctx);
    recorded.push({ id: followup.id, laneId: lane.id, promoted });
    closeLane(state, { laneId: lane.id }, ctx);
  }

  const kept = new Set(state.lanes.map((lane) => lane.id));
  const pruned = recorded.filter((each) => !kept.has(each.laneId));
  assert.equal(pruned.length, 5, "the oldest closed lanes were pruned");
  assert.ok(pruned.some((each) => each.promoted), "the pruned set holds promoted follow-ups too");
  for (const each of pruned) {
    assert.equal(state.followups.some((followup) => followup.id === each.id), each.promoted,
      each.promoted ? "a promoted follow-up outlives its pruned lane" : "an unpromoted one goes with it");
  }
});

test("a decision option keeps its own visual proof, clipped to its caps, and refuses the wrong shape", () => {
  const h = harness();
  const decision = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    kind: "review",
    impact: { headline: "Two layouts work", detail: "Both pass the checks; the choice is the operator's." },
    options: [
      {
        id: "grid",
        label: "A grid",
        recommended: true,
        previewHtml: `<div>${"x".repeat(FACTORY_DECISION_OPTION_PREVIEW_LIMIT)}</div>`,
        metrics: { loadMs: 1200, bundle: "b".repeat(400) },
        diffSize: "d".repeat(FACTORY_DECISION_OPTION_DIFF_SIZE_LIMIT + 50),
        openRisk: "r".repeat(FACTORY_DECISION_OPTION_OPEN_RISK_LIMIT + 50),
        artifactIds: Array.from({ length: FACTORY_DECISION_OPTION_ARTIFACT_LIMIT }, (_, index) => `artifact-${index}`),
      },
      { id: "list", label: "A list" },
    ],
  }, h.ctx).value;
  const [grid, list] = decision.options;
  assert.equal(grid!.previewHtml!.length, FACTORY_DECISION_OPTION_PREVIEW_LIMIT);
  assert.deepEqual(grid!.metrics, { loadMs: 1200, bundle: "b".repeat(FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT) });
  assert.equal(grid!.diffSize!.length, FACTORY_DECISION_OPTION_DIFF_SIZE_LIMIT);
  assert.equal(grid!.openRisk!.length, FACTORY_DECISION_OPTION_OPEN_RISK_LIMIT);
  assert.equal(grid!.artifactIds!.length, FACTORY_DECISION_OPTION_ARTIFACT_LIMIT);
  assert.equal(grid!.label, "A grid", "the fields a decision always had are still there");
  assert.equal(grid!.recommended, true);
  assert.equal(list!.previewHtml, undefined, "an option with no proof carries none");

  const raise = (options: Parameters<typeof raiseDecision>[1]["options"]) => raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    impact: { headline: "Whatever", detail: "Whatever." },
    options,
  }, h.ctx);
  assert.throws(() => raise([{ id: "go", label: "Go", metrics: { a: true } as never }]), FactoryValidationError);
  assert.throws(
    () => raise([{ id: "go", label: "Go", metrics: Object.fromEntries(Array.from({ length: 13 }, (_, index) => [`m${index}`, index])) }]),
    FactoryValidationError,
  );
  // A metric named like an object's prototype machinery is refused, never dropped: assigning it would silently lose
  // the entry (or mutate the map's prototype), and the card would draw numbers the Leader never sent.
  for (const name of ["__proto__", "constructor", "prototype"]) {
    assert.throws(
      () => raise([{ id: "go", label: "Go", metrics: { [name]: 1200 } }]),
      FactoryValidationError,
      name,
    );
  }
  assert.throws(
    () => raise([{ id: "go", label: "Go", artifactIds: Array.from({ length: 21 }, (_, index) => `a-${index}`) }]),
    FactoryValidationError,
  );
});

test("stage visits, whole-attempt timing and transitions aggregate across a lane's runs", () => {
  const h = harness();
  assert.equal(h.lane.stageVisits.plan, 1, "creating a lane is its first visit");
  assert.equal(h.lane.currentStageStartedAt, h.lane.stageRuns[0]!.startedAt);

  h.pass("plan done");
  assert.equal(h.lane.stageVisits.plan, 1);
  assert.equal(h.lane.stageVisits.implement, 1);
  const planRun = h.lane.stageRuns[0]!;
  assert.ok(planRun.durationMs !== undefined && planRun.durationMs > 0, "an attempt is timed when it ends");
  assert.equal(h.lane.stageTimeMs.plan, planRun.durationMs);
  assert.deepEqual(h.lane.transitions.map((transition) => [transition.from, transition.to, transition.label, transition.count]), [
    ["plan", "implement", "advance", 1],
  ]);
  assert.equal(h.lane.transitions[0]!.lastDetail, "plan done");

  h.pass();
  const looped = h.fail("the login test fails");
  assert.equal(looped.currentStageId, "implement");
  assert.equal(h.lane.stageVisits.implement, 2, "a loop back is a second visit");
  assert.equal(h.lane.stageVisits.verify, 1);
  const loopTransition = h.lane.transitions.find((transition) => transition.label === "loop-back")!;
  assert.deepEqual([loopTransition.from, loopTransition.to, loopTransition.count], ["verify", "implement", 1]);
  assert.equal(loopTransition.lastDetail, "the login test fails");
  assert.equal(
    h.lane.stageTimeMs.verify,
    h.lane.stageRuns.filter((run) => run.stageId === "verify").reduce((total, run) => total + (run.durationMs ?? 0), 0),
    "a stage's total is the sum of its settled attempts",
  );

  // Spend verify's budget: each failure loops and counts up the same edge, then the last one escalates.
  h.pass();
  h.fail("still failing");
  h.pass();
  h.fail("failing again");
  h.pass();
  h.fail("no budget left");
  assert.equal(h.lane.stageVisits.implement, 4, "every loop back to implement counted a visit");
  const loops = h.lane.transitions.find((transition) => transition.label === "loop-back")!;
  assert.equal(loops.count, 3, "the same edge counts up instead of adding rows");
  const escalation = h.lane.transitions.find((transition) => transition.label === "escalate")!;
  assert.deepEqual([escalation.from, escalation.to, escalation.count], ["verify", "waiting", 1]);

  // Answering the escalation resumes the lane: waiting -> verify, one visit and one resume more.
  const decision = h.state.decisions.find((each) => each.id === h.lane.waitingDecisionId)!;
  answerDecision(h.state, { decisionId: decision.id, optionId: "retry" }, h.ctx);
  assert.equal(h.lane.stageVisits.verify, 5);
  const resume = h.lane.transitions.find((transition) => transition.label === "resume")!;
  assert.deepEqual([resume.from, resume.to, resume.count, resume.lastDetail], ["waiting", "verify", 1, "retry"]);

  // A lane that fails a stage with no loop records the terminal failure.
  const failing = harness();
  failing.lane.pipeline.stages[0]!.loopTo = undefined;
  failing.fail("the planner gave up");
  const terminal = failing.lane.transitions.find((transition) => transition.label === "fail")!;
  assert.deepEqual([terminal.from, terminal.to, terminal.count], ["plan", "error", 1]);
  assert.equal(terminal.lastDetail, "the planner gave up");
});

test("a same-stage retry aggregates under its own label", () => {
  const h = harness();
  const pipeline = defaultPipeline();
  pipeline.stages[1]!.loopTo = "implement";
  h.lane.pipeline = pipeline;
  h.pass();
  h.fail("try once more");
  h.fail("and once more");
  const retry = h.lane.transitions.find((transition) => transition.label === "retry")!;
  assert.deepEqual([retry.from, retry.to, retry.count], ["implement", "implement", 2]);
  assert.equal(h.lane.stageVisits.implement, 3);
  assert.equal(h.lane.transitions.some((transition) => transition.label === "loop-back"), false);
});

test("a lane that completes and one that is closed record their own terminal transitions", () => {
  const h = harness();
  for (let index = 0; index < 6; index += 1) h.pass(`stage ${index}`);
  assert.equal(h.lane.status, "completed");
  const complete = h.lane.transitions.at(-1)!;
  assert.deepEqual([complete.from, complete.to, complete.label], ["shepherd", "done", "complete"]);
  assert.equal(complete.count, 1);

  const closing = harness();
  closing.pass();
  closeLane(closing.state, { laneId: closing.lane.id }, closing.ctx);
  const closed = closing.lane.transitions.at(-1)!;
  assert.deepEqual([closed.from, closed.to, closed.label], ["implement", "closed", "close"]);

  const aborted = harness();
  const escalation = escalate(aborted.state, { laneId: aborted.lane.id, reason: "The budget is spent." }, aborted.ctx).value;
  answerDecision(aborted.state, { decisionId: escalation.id, optionId: "abort" }, aborted.ctx);
  const abort = aborted.lane.transitions.find((transition) => transition.label === "abort")!;
  assert.deepEqual([abort.from, abort.to, abort.label], ["waiting", "error", "abort"]);
  assert.equal(aborted.lane.transitions.at(-1)!.label, "close", "the abort closed the lane too");
});

test("a retry budget that runs out settles the pass and escalates, with no extra run and no arena", () => {
  const h = harness();
  h.pass();
  h.pass();
  const before = h.lane.stageRuns.length;
  for (let index = 0; index < 4; index += 1) {
    const runs = h.lane.stageRuns.length;
    const failed = h.fail("the login test fails");
    if (failed.status === "waiting_decision") {
      assert.equal(h.lane.stageRuns.length, runs, "the exhausting failure created no new run");
      break;
    }
    assert.equal(h.lane.stageRuns.length, runs + 1, "each failure inside the budget starts the next attempt");
    h.pass();
  }
  assert.equal(h.lane.status, "waiting_decision");
  assert.equal(h.lane.loopCounts["verify->implement"], 3, "the budget stopped at its limit");
  assert.equal(h.lane.stageRuns.filter((run) => run.stageId === "verify").length, 4, "four attempts, no fifth");
  assert.equal(h.lane.stageRuns.some((run) => run.status === "running"), false, "nothing new was started");
  assert.ok(h.lane.stageRuns.length > before);
  const decision = h.state.decisions.find((each) => each.id === h.lane.waitingDecisionId)!;
  assert.equal(decision.kind, "escalation");
  assert.equal(decision.whatChanged, 'Stage "verify" stopped at its loop budget.');
  assert.match(decision.whyBlocked, /used all 3 loop\(s\) back to "implement"/u);
  assert.equal(decision.recommendation, "Retry the stage or close the lane.");
  assert.equal(decision.questions.length, 1);
  assert.deepEqual(decision.options.map((option) => option.id), ["retry", "abort"]);
});

test("a lane records the conversation that leads it, and clearing it leaves none", () => {
  const h = harness();
  const set = setLeaderSession(h.state, { laneId: h.lane.id, sessionId: "session-41" }, h.ctx);
  assert.equal(set.value.leaderSessionId, "session-41");
  assert.deepEqual(set.events.map((event) => event.type), ["lane.leader_assigned"]);
  const assigned = set.events[0]!;
  assert.ok(assigned.type === "lane.leader_assigned" && assigned.laneId === h.lane.id && assigned.sessionId === "session-41");

  // The session a lane already records is the session it has: no event, no clock tick.
  const before = h.lane.updatedAt;
  const again = setLeaderSession(h.state, { laneId: h.lane.id, sessionId: "session-41" }, h.ctx);
  assert.deepEqual(again.events, []);
  assert.equal(h.lane.updatedAt, before);

  // A blank or oversized id is refused rather than clipped: a clipped id names another conversation.
  assert.throws(() => setLeaderSession(h.state, { laneId: h.lane.id, sessionId: "   " }, h.ctx), FactoryValidationError);
  assert.throws(
    () => setLeaderSession(h.state, { laneId: h.lane.id, sessionId: "s".repeat(FACTORY_LEADER_SESSION_ID_LIMIT + 1) }, h.ctx),
    FactoryValidationError,
  );
  assert.equal(h.lane.leaderSessionId, "session-41", "a refused leader leaves the recorded one in place");
  assert.throws(() => setLeaderSession(h.state, { laneId: "ghost", sessionId: "session-42" }, h.ctx), FactoryNotFoundError);

  const cleared = setLeaderSession(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(cleared.value.leaderSessionId, undefined);
  assert.deepEqual(cleared.events.map((event) => event.type), ["lane.leader_assigned"]);
  const clearedEvent = cleared.events[0]!;
  assert.ok(clearedEvent.type === "lane.leader_assigned" && clearedEvent.sessionId === undefined, "clearing names no session");
  assert.deepEqual(setLeaderSession(h.state, { laneId: h.lane.id }, h.ctx).events, [], "clearing a lane with no leader changes nothing");

  closeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.throws(() => setLeaderSession(h.state, { laneId: h.lane.id, sessionId: "session-43" }, h.ctx), FactoryConflictError);
});

test("pausing a lane stops it where it is and resuming puts it back to work", () => {
  const h = harness();
  const paused = pauseLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(paused.value.status, "paused");
  assert.ok(paused.value.pausedAt);
  assert.deepEqual(paused.events.map((event) => event.type), ["lane.paused"]);
  assert.equal(h.lane.stageRuns.at(-1)!.status, "running", "the attempt in hand is left alone");

  // A paused lane is neither finished nor work in hand: nothing settles it until it is resumed.
  assert.throws(() => completeStage(h.state, { laneId: h.lane.id, outcome: "passed" }, h.ctx), FactoryConflictError);
  assert.throws(() => loopTo(h.state, { laneId: h.lane.id }, h.ctx), FactoryConflictError);
  assert.equal(h.lane.status, "paused", "a refused completion never resumes the lane");
  assert.throws(() => pauseLane(h.state, { laneId: h.lane.id }, h.ctx), FactoryConflictError, "pausing a paused lane conflicts");

  const resumed = resumeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(resumed.value.status, "running", "a lane holding no card goes back to work");
  assert.equal(resumed.value.pausedAt, undefined);
  assert.deepEqual(resumed.events.map((event) => event.type), ["lane.resumed"]);
  const resumedEvent = resumed.events[0]!;
  assert.ok(resumedEvent.type === "lane.resumed" && resumedEvent.status === "running");
  assert.throws(() => resumeLane(h.state, { laneId: h.lane.id }, h.ctx), FactoryConflictError, "only a paused lane resumes");
  assert.throws(() => resumeLane(h.state, { laneId: "ghost" }, h.ctx), FactoryNotFoundError);
  assert.throws(() => pauseLane(h.state, { laneId: "ghost" }, h.ctx), FactoryNotFoundError);

  // Back at work: the same attempt settles and the lane walks on.
  h.pass("plan done");
  assert.equal(h.lane.currentStageId, "implement");

  // Paused while waiting on a card: the answer is folded in and the lane stays paused, and its resume waits on the card.
  const card = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    impact: { headline: "Pick", detail: "Pick one." },
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;
  assert.equal(h.lane.status, "waiting_decision");
  pauseLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(h.lane.status, "paused");
  assert.equal(h.lane.waitingDecisionId, card.id);
  const answered = answerDecision(h.state, { decisionId: card.id, optionId: "go" }, h.ctx);
  assert.equal(answered.value.lane.status, "paused", "answering a card never silently resumes a paused lane");
  assert.equal(answered.value.lane.waitingDecisionId, undefined, "the card it waited on is answered and done");
  assert.equal(h.currentRun()!.status, "running", "the waiting attempt is re-armed for the resume");
  assert.equal(resumeLane(h.state, { laneId: h.lane.id }, h.ctx).value.status, "running");

  // Paused while waiting, with the card still open: the resume goes back to waiting on that card.
  const second = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    impact: { headline: "Pick again", detail: "Pick one." },
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;
  pauseLane(h.state, { laneId: h.lane.id }, h.ctx);
  const stillWaiting = resumeLane(h.state, { laneId: h.lane.id }, h.ctx);
  assert.equal(stillWaiting.value.status, "waiting_decision", "a lane holding a card resumes into waiting on it");
  assert.equal(stillWaiting.value.waitingDecisionId, second.id);
  const resumedWaiting = stillWaiting.events[0]!;
  assert.ok(resumedWaiting.type === "lane.resumed" && resumedWaiting.status === "waiting_decision");

  // An escalation raised while paused records its card and leaves the lane paused, so the resume brings the card back.
  const third = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    impact: { headline: "Third", detail: "Third pick." },
    options: [{ id: "go", label: "Go" }],
  }, h.ctx).value;
  answerDecision(h.state, { decisionId: third.id, optionId: "go" }, h.ctx);
  pauseLane(h.state, { laneId: h.lane.id }, h.ctx);
  const escalated = escalate(h.state, { laneId: h.lane.id, reason: "Stuck while paused." }, h.ctx);
  assert.equal(h.lane.status, "paused", "an escalation raised while paused leaves the lane paused");
  assert.equal(h.lane.waitingDecisionId, escalated.value.id, "the lane remembers the card it was escalated to");
  assert.equal(resumeLane(h.state, { laneId: h.lane.id }, h.ctx).value.status, "waiting_decision");
});

test("a paused lane is kept by the lane cap and closing it clears its pause", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const make = (title: string) => createLane(state, {
    title,
    prompt: "Do the thing.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
  }, ctx).value;

  const paused = make("Paused lane");
  pauseLane(state, { laneId: paused.id }, ctx);
  for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 5; index += 1) {
    const lane = make(`Closed ${index}`);
    closeLane(state, { laneId: lane.id }, ctx);
  }
  assert.ok(state.lanes.some((lane) => lane.id === paused.id), "a paused lane is never pruned, however many lanes closed");

  const closed = closeLane(state, { laneId: paused.id }, ctx);
  assert.equal(closed.value.status, "closed");
  assert.equal(closed.value.pausedAt, undefined, "a closed lane is not paused");
  assert.throws(() => resumeLane(state, { laneId: paused.id }, ctx), FactoryConflictError, "a closed lane cannot be resumed");
  assert.throws(() => pauseLane(state, { laneId: paused.id }, ctx), FactoryConflictError, "a closed lane cannot be paused");
});

test("a draft of a spec is recorded, claimed or dismissed, and is never a lane", () => {
  const state = emptyFactoryState();
  const ctx = context();

  const created = createDraft(state, {
    title: "Fix the login form",
    spec: "Make the login form accept a recovery code.",
    group: "checkout",
    pipeline: "default-sdlc",
    pool: "builders",
    sourceSessionId: "session-9",
  }, ctx);
  assert.equal(created.value.status, "pending");
  assert.equal(created.value.group, "checkout");
  assert.equal(created.value.pipeline, "default-sdlc");
  assert.equal(created.value.pool, "builders");
  assert.equal(created.value.sourceSessionId, "session-9");
  assert.equal(created.value.createdAt, created.value.updatedAt);
  assert.deepEqual(created.events.map((event) => event.type), ["draft.created"]);
  assert.equal(state.lanes.length, 0, "a draft is never a lane");
  assert.deepEqual(JSON.parse(JSON.stringify(state.drafts)).length, 1);

  const bare = createDraft(state, { title: "Bare draft", spec: "Do the thing." }, ctx).value;
  assert.equal(bare.group, "default");
  assert.equal(bare.pipeline, undefined);
  assert.equal(bare.pool, undefined);
  assert.equal(bare.sourceSessionId, undefined);

  const long = createDraft(state, {
    title: "t".repeat(FACTORY_DRAFT_TITLE_LIMIT + 20),
    spec: "s".repeat(FACTORY_DRAFT_SPEC_LIMIT + 20),
  }, ctx).value;
  assert.equal(long.title.length, FACTORY_DRAFT_TITLE_LIMIT, "a long draft title is clipped, not refused");
  assert.equal(long.spec.length, FACTORY_DRAFT_SPEC_LIMIT, "a draft's spec is capped like a lane prompt");
  assert.throws(() => createDraft(state, { title: "  ", spec: "x" }, ctx), FactoryValidationError);
  assert.throws(() => createDraft(state, { title: "No spec", spec: "   " }, ctx), FactoryValidationError);
  assert.throws(() => createDraft(state, { title: "Bad group", spec: "x", group: 5 as unknown as string }, ctx), FactoryValidationError);

  const claimed = claimDraft(state, { draftId: created.value.id }, ctx);
  assert.equal(claimed.value.status, "claimed");
  assert.ok(claimed.value.claimedAt);
  assert.deepEqual(claimed.events.map((event) => event.type), ["draft.claimed"]);
  assert.deepEqual(claimDraft(state, { draftId: created.value.id }, ctx).events, [], "claiming twice changes nothing");
  assert.throws(() => dismissDraft(state, { draftId: created.value.id }, ctx), FactoryConflictError, "a claimed draft became work");

  const dismissed = dismissDraft(state, { draftId: bare.id }, ctx);
  assert.equal(dismissed.value.status, "dismissed");
  assert.ok(dismissed.value.dismissedAt);
  assert.deepEqual(dismissed.events.map((event) => event.type), ["draft.dismissed"]);
  assert.deepEqual(dismissDraft(state, { draftId: bare.id }, ctx).events, [], "dismissing twice changes nothing");
  assert.throws(() => claimDraft(state, { draftId: bare.id }, ctx), FactoryConflictError, "a dismissed draft is not claimable");
  assert.throws(() => claimDraft(state, { draftId: "ghost" }, ctx), FactoryNotFoundError);
  assert.throws(() => dismissDraft(state, { draftId: "ghost" }, ctx), FactoryNotFoundError);
  assert.equal(state.lanes.length, 0, "claiming and dismissing a draft never touched a lane");
});

test("pending drafts and settled ones are each capped, so drafting over and over cannot grow the document", () => {
  const state = emptyFactoryState();
  const ctx = context();
  for (let index = 0; index < FACTORY_DRAFT_LIMIT + 5; index += 1) {
    createDraft(state, { title: `Pending ${index}`, spec: "Do it." }, ctx);
  }
  assert.equal(state.drafts.length, FACTORY_DRAFT_LIMIT, "only the newest pending drafts stay");
  assert.equal(state.drafts.at(-1)!.title, `Pending ${FACTORY_DRAFT_LIMIT + 4}`);

  for (let index = 0; index < FACTORY_SETTLED_DRAFT_LIMIT + 5; index += 1) {
    const draft = createDraft(state, { title: `Settled ${index}`, spec: "Do it." }, ctx).value;
    dismissDraft(state, { draftId: draft.id }, ctx);
  }
  const settled = state.drafts.filter((draft) => draft.status !== "pending");
  assert.equal(settled.length, FACTORY_SETTLED_DRAFT_LIMIT, "only the newest settled drafts stay");
  assert.equal(settled.at(-1)!.title, `Settled ${FACTORY_SETTLED_DRAFT_LIMIT + 4}`);
  // A draft on its way to being settled is pending while it is recorded, so the first of them passed through the
  // pending cap and took the oldest pending draft with it; the pending side stays at its cap from then on.
  const pending = state.drafts.filter((draft) => draft.status === "pending");
  assert.equal(pending.length, FACTORY_DRAFT_LIMIT - 1, "the pending side stays within its cap");
  assert.equal(pending.at(-1)!.title, `Pending ${FACTORY_DRAFT_LIMIT + 4}`, "the newest pending drafts are the ones kept");
});

test("a follow-up is assigned to a lane without its status changing", () => {
  const h = harness();
  const followup = recordFollowup(h.state, { laneId: h.lane.id, title: "Extract the field", problem: "Long view." }, h.ctx).value;
  const other = h.create({ title: "The lane that does the work" });

  const assigned = assignFollowup(h.state, { followupId: followup.id, laneId: other.id }, h.ctx);
  assert.equal(assigned.value.assignedTo, other.id);
  assert.ok(assigned.value.assignedAt);
  assert.equal(assigned.value.status, "open", "assigning hands the work over without settling the follow-up");
  assert.equal(assigned.value.laneId, h.lane.id, "the lane that found it still owns the record");
  assert.deepEqual(assigned.events.map((event) => event.type), ["followup.assigned"]);
  const event = assigned.events[0]!;
  assert.ok(event.type === "followup.assigned" && event.followupId === followup.id && event.assignedTo === other.id && event.laneId === h.lane.id);

  const before = h.state.followups.find((each) => each.id === followup.id)!.assignedAt;
  assert.deepEqual(assignFollowup(h.state, { followupId: followup.id, laneId: other.id }, h.ctx).events, [], "assigning the same lane changes nothing");
  assert.equal(h.state.followups.find((each) => each.id === followup.id)!.assignedAt, before);

  // A different lane is a reassignment, and the assignment survives the follow-up being settled and the lane closing.
  const reassigned = assignFollowup(h.state, { followupId: followup.id, laneId: h.lane.id }, h.ctx);
  assert.equal(reassigned.value.assignedTo, h.lane.id);
  assert.deepEqual(reassigned.events.map((event) => event.type), ["followup.assigned"]);
  const promoted = promoteFollowup(h.state, { followupId: followup.id, promotedTo: "lane-9" }, h.ctx).value;
  assert.equal(promoted.assignedTo, h.lane.id, "promoting leaves the assignment alone");

  assert.throws(() => assignFollowup(h.state, { followupId: "ghost", laneId: other.id }, h.ctx), FactoryNotFoundError);
  assert.throws(() => assignFollowup(h.state, { followupId: followup.id, laneId: "ghost" }, h.ctx), FactoryNotFoundError);
  closeLane(h.state, { laneId: other.id }, h.ctx);
  const open = recordFollowup(h.state, { laneId: h.lane.id, title: "Another one", problem: "Later." }, h.ctx).value;
  assert.throws(() => assignFollowup(h.state, { followupId: open.id, laneId: other.id }, h.ctx), FactoryConflictError, "a closed lane takes no work");
});

test("drafts and follow-ups survive the decision and lane caps", () => {
  const state = emptyFactoryState();
  const ctx = context();
  const lane = createLane(state, {
    title: "Busy lane",
    prompt: "Do the thing.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
  }, ctx).value;
  const draft = createDraft(state, { title: "A draft", spec: "Do it." }, ctx).value;
  const followup = recordFollowup(state, { laneId: lane.id, title: "Later work", problem: "Later." }, ctx).value;

  // Many settled decisions and many finished lanes: neither cap touches a draft or a follow-up of a lane still in hand.
  for (let index = 0; index < 210; index += 1) {
    const raised = raiseDecision(state, {
      whatChanged: "What changed.",
      whyBlocked: "Why blocked.",
      recommendation: "Recommended.",
      laneId: lane.id,
      impact: { headline: `Card ${index}`, detail: "Answer me." },
      options: [{ id: "go", label: "Go" }],
    }, ctx).value;
    answerDecision(state, { decisionId: raised.id, optionId: "go" }, ctx);
  }
  for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 5; index += 1) {
    const finished = createLane(state, {
      title: `Closed ${index}`,
      prompt: "Do it.",
      repoDir: "/repos/hui",
      cwd: "/worktrees/hui",
      pipeline: defaultPipeline(),
    }, ctx).value;
    closeLane(state, { laneId: finished.id }, ctx);
  }
  capDecisions(state);
  capLanes(state);

  assert.equal(state.decisions.length, 200, "the settled decision cap still applies");
  assert.deepEqual(state.drafts.map((each) => each.id), [draft.id], "a draft is its own record and no cap touches it");
  assert.equal(state.drafts[0]!.status, "pending");
  assert.deepEqual(state.followups.map((each) => each.id), [followup.id], "a follow-up of a lane still in hand stays");
  assert.equal(state.lanes.some((each) => each.id === lane.id), true);
});

test("draftPreview collapses whitespace, leaves short specs intact, and clips long specs with an ellipsis", () => {
  assert.equal(draftPreview(""), "");
  assert.equal(draftPreview("   \n\t\r\n  "), "");
  assert.equal(draftPreview("  # Heading\n\nFirst\tline\n   second   line  "), "# Heading First line second line");

  const exact = "a".repeat(FACTORY_DRAFT_PREVIEW_LIMIT);
  assert.equal(draftPreview(exact), exact, "a spec at the exact limit stays intact without an ellipsis");

  const long = `${"a".repeat(FACTORY_DRAFT_PREVIEW_LIMIT - 1)}  extra words that overflow`;
  const preview = draftPreview(long);
  assert.equal(preview.endsWith("…"), true);
  assert.equal(preview, `${"a".repeat(FACTORY_DRAFT_PREVIEW_LIMIT - 1)}…`, "trailing spaces before the ellipsis are trimmed");
  assert.ok(preview.length <= FACTORY_DRAFT_PREVIEW_LIMIT + 1);
});

test("a card option may name the GitHub action it runs, and any other action is refused", () => {
  const h = harness();
  const card = raiseDecision(h.state, {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    kind: "escalation",
    impact: { headline: "Merge the pull request?", detail: "The checks are green." },
    options: [
      { id: "approve-merge", label: "Approve and merge", recommended: true, action: "merge" },
      { id: "ready-only", label: "Mark ready only", action: "mark-ready" },
      { id: "keep-waiting", label: "Keep waiting" },
    ],
  }, h.ctx).value;
  assert.equal(card.options[0]!.action, "merge");
  assert.equal(card.options[1]!.action, "mark-ready");
  assert.equal(card.options[2]!.action, undefined, "an option with no GitHub step carries no action");

  assert.throws(
    () => raiseDecision(h.state, {
      whatChanged: "What changed.",
      whyBlocked: "Why blocked.",
      recommendation: "Recommended.",
      laneId: h.lane.id,
      impact: { headline: "Bad action", detail: "Not a GitHub action." },
      options: [{ id: "go", label: "Go", action: "delete-branch" as never }],
    }, h.ctx),
    (error: unknown) => error instanceof FactoryValidationError && /action must be one of mark-ready, merge/u.test(error.message),
  );
});

test("an action or abort card's question must mirror its options in order, single-select on options", () => {
  const h = harness();
  const base = {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    impact: { headline: "Merge the pull request?", detail: "The checks are green." },
  };
  const options = [
    { id: "approve-merge", label: "Approve and merge", recommended: true, action: "merge" as const },
    { id: "keep-waiting", label: "Keep waiting" },
  ];
  const question = (overrides: Record<string, unknown> = {}): FactoryDecisionQuestion => ({
    header: "Decision", question: "Merge?", multiSelect: false, input: "options",
    options: [{ label: "Approve and merge" }, { label: "Keep waiting" }],
    ...overrides,
  } as FactoryDecisionQuestion);
  const matched = raiseDecision(h.state, {
    ...base, laneId: h.lane.id, options,
    questions: [question()],
  }, h.ctx).value;
  assert.equal(matched.options[0]!.action, "merge");
  answerDecision(h.state, { decisionId: matched.id, optionId: "approve-merge" }, h.ctx);

  const refused: Array<[string, unknown, unknown]> = [
    ["mismatched labels", options, [question({ options: [{ label: "Yes, merge" }, { label: "Not yet" }] })]],
    ["labels reordered", options, [question({ options: [{ label: "Keep waiting" }, { label: "Approve and merge" }] })]],
    ["multi-select", options, [question({ multiSelect: true })]],
    ["non-options input", options, [question({ input: "text", options: [] })]],
    ["abort card with mismatched labels", [{ id: "abort", label: "Close the lane", recommended: true }, { id: "retry", label: "Retry the stage" }],
      [question({ options: [{ label: "Close it" }, { label: "Try again" }] })]],
  ];
  for (const [label, offered, questions] of refused) {
    const other = harness();
    assert.throws(
      () => raiseDecision(other.state, {
        ...base, laneId: other.lane.id,
        options: offered as never,
        questions: questions as never,
      }, other.ctx),
      FactoryValidationError,
      `an action or abort card refuses a question with ${label}`,
    );
  }
});

test("a decision refuses a remote preview image or video URL while accepting gateway media and inline data URLs", () => {
  const h = harness();
  const base = {
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
    laneId: h.lane.id,
    impact: { headline: "Pick an option", detail: "Compare the proof." },
  };
  const accepted = raiseDecision(h.state, {
    ...base,
    preview: { previewImage: "/__hui/media/m1/shot.png", previewVideo: "data:video/mp4;base64,AAAA" },
    options: [{ id: "go", label: "Go", previewImage: "data:image/png;base64,AAAA" }],
  }, h.ctx).value;
  assert.equal(accepted.previewImage, "/__hui/media/m1/shot.png");
  assert.equal(accepted.previewVideo, "data:video/mp4;base64,AAAA");
  assert.equal(accepted.options[0]!.previewImage, "data:image/png;base64,AAAA");

  for (const bad of ["https://tracker.example/open.png", "javascript:alert(1)", "data:text/html,<p>x</p>", "/artifacts/lane/shot.png"]) {
    const h2 = harness();
    assert.throws(() => raiseDecision(h2.state, {
      ...base, laneId: h2.lane.id,
      preview: { previewImage: bad },
      options: [{ id: "go", label: "Go" }],
    }, h2.ctx), FactoryValidationError, `previewImage refuses ${bad}`);
    const h3 = harness();
    assert.throws(() => raiseDecision(h3.state, {
      ...base, laneId: h3.lane.id,
      options: [{ id: "go", label: "Go", previewImage: bad }],
    }, h3.ctx), FactoryValidationError, `an option's previewImage refuses ${bad}`);
  }
  for (const bad of ["https://tracker.example/clip.mp4", "data:image/png;base64,AAAA", "javascript:alert(1)"]) {
    const h2 = harness();
    assert.throws(() => raiseDecision(h2.state, {
      ...base, laneId: h2.lane.id,
      preview: { previewVideo: bad },
      options: [{ id: "go", label: "Go" }],
    }, h2.ctx), FactoryValidationError, `previewVideo refuses ${bad}`);
    const h3 = harness();
    assert.throws(() => raiseDecision(h3.state, {
      ...base, laneId: h3.lane.id,
      options: [{ id: "go", label: "Go" }],
      questions: [{ header: "Q", question: "Which?", multiSelect: false, input: "options", options: [{ label: "Go", previewVideo: bad }] }],
    }, h3.ctx), FactoryValidationError, `a question option's previewVideo refuses ${bad}`);
  }
});

test("a stage attempt keeps the context its own session reported, bounded, and nothing writes a derived one", () => {
  const h = harness();
  // The run as the ledger holds it now: read afresh each time, so an assertion on one state never narrows the next.
  const run = () => h.state.lanes.find((lane) => lane.id === h.lane.id)!.stageRuns
    .find((each) => each.stageId === "plan" && each.attempt === 1)!;

  // Naming the role, route, model or token spend writes no context: nothing here derives one from the attempt's spend.
  updateStageRunAttribution(h.state, {
    laneId: h.lane.id, stageId: "plan", attempt: 1, role: "Planner", route: "planner", model: "openai/gpt-5", tokens: 18_000,
  }, h.ctx);
  assert.equal(run().tokens, 18_000);
  assert.equal(run().contextUsed, undefined, "a token spend is never read as a context occupancy");
  assert.equal(run().contextWindow, undefined, "no default window is written");
  assert.equal(run().contextParts, undefined, "no split is invented");

  updateStageRunAttribution(h.state, {
    laneId: h.lane.id, stageId: "plan", attempt: 1,
    contextUsed: 43_000.7,
    contextWindow: 200_000,
    contextParts: [
      { id: "system", label: "System prompt", tokens: 4_000 },
      { id: "tools", label: "t".repeat(FACTORY_CONTEXT_LABEL_LIMIT + 40), tokens: 900.9 },
      { id: "toolResults", label: "Tool outputs", tokens: 12_000 },
      { id: "conversation", label: "Conversation", tokens: 18_000 },
      { id: "summary", label: "Summarized conversation", tokens: 8_000 },
      { id: "memory", label: "Memory view", tokens: 1_000 },
      { id: "tools", label: "Tool definitions", tokens: 9_000 },
      { id: "system", label: "System prompt", tokens: 2_000 },
      { id: "conversation", label: "Conversation", tokens: 500 },
    ],
  }, h.ctx);
  assert.equal(run().contextUsed, 43_000, "a count is truncated to a whole number");
  assert.equal(run().contextWindow, 200_000);
  assert.equal(run().contextParts?.length, FACTORY_CONTEXT_PART_LIMIT, "the parts list is capped");
  assert.equal(run().contextParts?.[1]?.label.length, FACTORY_CONTEXT_LABEL_LIMIT, "a long label is clipped");
  assert.equal(run().contextParts?.[1]?.tokens, 900);

  // A number that cannot be a context writes nothing, and a part that cannot be one is dropped rather than stored.
  updateStageRunAttribution(h.state, {
    laneId: h.lane.id, stageId: "plan", attempt: 1,
    contextUsed: Number.NaN,
    contextWindow: -5,
    contextParts: [{ id: "", label: "Unnamed", tokens: 10 }, { id: "tools", label: "Tools", tokens: -2 }],
  }, h.ctx);
  assert.equal(run().contextUsed, 43_000);
  assert.equal(run().contextWindow, 200_000);
  assert.equal(run().contextParts?.length, FACTORY_CONTEXT_PART_LIMIT, "an unusable list never empties the report already there");
});
