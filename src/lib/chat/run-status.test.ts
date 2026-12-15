import assert from "node:assert/strict";
import { test } from "vitest";
import type { ProgressCard, SessionFinding, SessionGoal, SessionView, SubagentTaskView } from "../../api/sessions.ts";
import { FINISHED_BATCH_VISIBLE_MS } from "../subagent-activity.ts";
import { goalSectionStatus, goalStatusLabel, runStatus, runStatusHeadCopyTiming, runStatusIndicator, runStatusMorphBoxes, runStatusMorphPhase, runStatusMorphTiming, runStatusPanelChosen, runStatusPanelOpen, runStatusSessions, runStatusTriggerPainted, type RunStatusPanelState } from "./run-status.ts";

const now = Date.parse("2026-11-14T12:00:00.000Z");
const startedAt = new Date(now - 60_000).toISOString();
const endedAt = new Date(now - 10_000).toISOString();
const goal = (status: SessionGoal["status"] = "active"): SessionGoal => ({
  objective: "ship the release",
  status,
  createdAt: "2026-11-14T11:00:00.000Z",
  updatedAt: "2026-11-14T11:30:00.000Z",
  continuations: 3,
});
const progress: ProgressCard = {
  markdown: "HUI's utility model writes this",
  steps: [
    { step: "Read the brief", status: "completed" },
    { step: "Verify the presentation", status: "in_progress" },
    { step: "Publish it", status: "pending" },
  ],
};
const task = (taskId: string, status: SubagentTaskView["status"], extra: Partial<SubagentTaskView> = {}): SubagentTaskView => ({
  taskId,
  sessionId: `s-${taskId}`,
  parentSessionId: "s",
  title: `Check ${taskId}`,
  status,
  startedAt,
  updatedAt: endedAt,
  ...extra,
});

test("a conversation with nothing to report draws no trigger", () => {
  const model = runStatus({ goal: undefined, progress: undefined, subagents: [], streaming: false, waiting: false, now });
  assert.equal(model.visible, false);
  assert.equal(model.tone, "idle");
  assert.equal(model.detail, undefined);
});

test("a bare streaming turn or pending question still has Run status to open", () => {
  const streaming = runStatus({ goal: undefined, progress: undefined, subagents: [], streaming: true, waiting: false, now });
  assert.equal(streaming.visible, true);
  assert.equal(streaming.tone, "running");
  assert.equal(streaming.label, "Working");
  assert.equal(streaming.detail, undefined, "nothing live but the turn itself");
  const waiting = runStatus({ goal: undefined, progress: undefined, subagents: [], streaming: false, waiting: true, now });
  assert.equal(waiting.visible, true);
  assert.equal(waiting.tone, "waiting");
  assert.equal(waiting.label, "Waiting for your answer");
});

test("a goal, plan and running helpers summarize live work without a plan count", () => {
  const model = runStatus({
    goal: goal(),
    progress,
    subagents: [task("a", "running"), task("b", "running"), task("c", "queued")],
    streaming: true,
    waiting: false,
    now,
  });
  assert.equal(model.visible, true);
  assert.equal(model.tone, "running");
  assert.equal(model.label, "Working");
  assert.equal(model.detail, "goal · 3 helpers");
  assert.equal(model.attention, false);
  assert.equal(model.plan?.done, 1);
  assert.equal(model.plan?.total, 3);
  assert.equal(model.plan?.current?.step, "Verify the presentation");
  assert.equal(model.plan?.allComplete, false);
  assert.deepEqual(
    { total: model.helpers?.total, running: model.helpers?.running, queued: model.helpers?.queued, finished: model.helpers?.finished },
    { total: 3, running: 2, queued: 1, finished: 0 },
  );
  assert.match(model.summary, /^Run status: Working, goal pursuing, 1 of 3 steps done, 3 of 3 helpers active$/u);
});

test("side work counts live helpers and watchers with a stable sorted active-set signature", () => {
  const watchers = (["running", "done", "failed"] as const).map((state) => ({
    id: state, purpose: state, target: "", outcome: "", command: "true", pid: null, logPath: "/tmp/log",
    state, startedAt, lastLine: "",
  }));
  const subagents = [task("z", "queued"), task("b", "starting"), task("a", "running"), task("done", "completed"), task("failed", "failed")];
  const input = { goal: undefined, progress, subagents, watchers, streaming: false, waiting: false, now };
  const model = runStatus(input);
  assert.deepEqual(model.activity, { count: 4, signature: "helper:a|helper:b|helper:z|watcher:running" });
  assert.equal(model.detail, "3 helpers · 1 watcher");
  assert.doesNotMatch(model.summary, /side tasks/u);
  assert.deepEqual(runStatus({ ...input, subagents: [...subagents].reverse(), watchers: [...watchers].reverse(), streaming: true }).activity, model.activity);
  const changed = runStatus({ ...input, subagents: subagents.map((item) => item.taskId === "a" ? { ...item, status: "completed" as const } : item) });
  assert.equal(changed.activity.count, 3);
  assert.notEqual(changed.activity.signature, model.activity.signature);
  const noPlan = runStatus({ ...input, progress: undefined });
  assert.deepEqual(noPlan.activity, model.activity);
  assert.doesNotMatch(noPlan.summary, /side tasks active/u);
  assert.match(noPlan.summary, /3 of 5 helpers active/u);
  assert.match(noPlan.summary, /1 of 3 watchers running/u);
  const empty = runStatus({ ...input, subagents: [], watchers: [] });
  assert.deepEqual(empty.activity, { count: 0, signature: "" });
  assert.doesNotMatch(empty.summary, /side task/u);
  assert.equal(runStatus({ ...input, subagents: [], watchers: watchers.slice(0, 1) }).detail, "1 watcher");
  assert.equal(runStatus({ ...input, subagents: [task("one", "queued")], watchers: [] }).detail, "1 helper");
  assert.equal(empty.detail, undefined, "a plan alone adds no pill detail");
  assert.equal(runStatus({ ...input, goal: goal(), streaming: true }).detail, "goal · 3 helpers · 1 watcher");
  assert.equal(runStatus({ ...input, goal: goal("blocked") }).detail, "3 helpers · 1 watcher", "a goal label needs no repeated goal detail");
});

test("running child sessions contribute live detail and activity between helpers and watchers", () => {
  const childSessions = (["running", "idle", "waiting", "error", "running"] as const).map((status, index) => ({
    id: `child-${index}`, title: `Child ${index}`, parentId: "s", status,
  } as SessionView));
  const watchers = [{ id: "w", purpose: "Watch", target: "", outcome: "", command: "true", pid: null,
    logPath: "", state: "running" as const, startedAt, lastLine: "" }];
  const input = { goal: goal(), progress, subagents: [task("a", "running")], childSessions, watchers, streaming: false, waiting: false, now };
  const active = runStatus(input);
  assert.equal(active.detail, "goal · 1 helper · 2 sessions · 1 waiting · 1 failed · 1 watcher", "a waiting child and a failed one surface beside the running ones");
  assert.equal(active.label, "Working", "the parent's own working turn keeps the head");
  assert.equal(active.attention, true, "a child holding a question is the operator's to clear");
  assert.equal(active.liveSessions, 2);
  assert.strictEqual(active.childSessions, childSessions);
  assert.deepEqual(active.activity, { count: 4, signature: "helper:a|session:child-0|session:child-4|watcher:w" });
  assert.match(active.summary, /1 of 1 helpers active, 2 sessions running, 1 session waiting, 1 session failed, 1 of 1 watchers running/u);
  assert.deepEqual(runStatus({ ...input, childSessions: [...childSessions].reverse(), streaming: true }).activity, active.activity);
  const one = runStatus({ ...input, childSessions: childSessions.slice(0, 1) });
  assert.equal(one.detail, "goal · 1 helper · 1 session · 1 watcher");
  assert.equal(runStatus({ ...input, childSessions: childSessions.slice(3, 4) }).detail, "goal · 1 helper · 1 failed · 1 watcher", "a failed child reaches the pill's detail while its own turn works");
  assert.notEqual(one.activity.signature, active.activity.signature);
  const settled = runStatus({ ...input, childSessions: childSessions.map((session) => ({ ...session, status: "idle" })) });
  assert.equal(settled.detail, "goal · 1 helper · 1 watcher");
  assert.equal(settled.activity.count, 2);
  const alone = runStatus({ ...input, goal: undefined, progress: undefined, subagents: [], watchers: [] });
  assert.equal(alone.visible, true);
  assert.equal(alone.label, "Working");
  assert.equal(alone.detail, "2 sessions · 1 waiting · 1 failed");
  // Once the running children settle, a child still waiting is the most urgent thing left: it takes the head, and the
  // pill's own count of a failed child rides along in the accessible name.
  const escalated = runStatus({ ...input, goal: undefined, progress: undefined, subagents: [], watchers: [], childSessions: childSessions.slice(1, 4) });
  assert.equal(escalated.visible, true, "children still have rows to inspect");
  assert.equal(escalated.tone, "waiting");
  assert.equal(escalated.label, "Session waiting");
  assert.equal(escalated.detail, undefined);
  assert.match(escalated.summary, /1 session failed/u, "a failure the head leaves out is still announced");
  assert.deepEqual(escalated.activity, { count: 0, signature: "" });
  // Nothing but idle children is no live work at all: the pill keeps its quiet word and adds nothing.
  const rest = runStatus({ ...input, goal: undefined, progress: undefined, subagents: [], watchers: [], childSessions: childSessions.slice(1, 2) });
  assert.equal(rest.visible, true);
  assert.equal(rest.tone, "idle");
  assert.equal(rest.label, "Status");
  assert.equal(rest.detail, undefined);
  assert.equal(rest.attention, false);
  assert.deepEqual(rest.activity, { count: 0, signature: "" });
});

test("a child failure escalates the pill once the parent has nothing of its own live", () => {
  const failed = (status: SessionView["status"], extra: Partial<SessionView> = {}) => ({ id: `${status}-child`, title: `Child ${status}`, parentId: "s", status, ...extra } as SessionView);
  for (const child of [failed("error"), failed("idle", { runFailed: true }), failed("disconnected")]) {
    const model = runStatus({ goal: undefined, progress: undefined, subagents: [], streaming: false, waiting: false, now, childSessions: [child] });
    assert.equal(model.tone, "attention", child.status);
    assert.equal(model.label, "Session failed");
    assert.equal(model.attention, true);
    assert.equal(model.summary.match(/failed/gu)?.length, 1, "the name does not say it twice");
  }
  const two = runStatus({ goal: undefined, progress: undefined, subagents: [], streaming: false, waiting: false, now, childSessions: [failed("error"), failed("waiting")] });
  assert.equal(two.tone, "waiting", "a question outranks a failure");
  assert.equal(two.label, "Session waiting");
  assert.match(two.summary, /1 session failed/u);
  assert.equal(runStatus({ goal: undefined, progress: undefined, subagents: [], streaming: false, waiting: false, now, childSessions: [failed("error"), failed("waiting"), failed("waiting")] }).label, "2 sessions waiting");
});

test("the Sessions section sorts a waiting child above live work and folds what it cannot show", () => {
  const child = (id: string, status: SessionView["status"], extra: Partial<SessionView> = {}) =>
    ({ id, title: `Child ${id}`, parentId: "s", status, updatedAt: endedAt, ...extra } as SessionView);
  const summary = runStatusSessions([
    child("rest", "idle", { updatedAt: startedAt }),
    child("run", "running"),
    child("ask", "waiting"),
    child("boom", "error"),
    child("unread", "idle", { unread: true }),
    child("away", "reconnecting"),
  ]);
  assert.deepEqual(summary.visible.map((row) => row.session.id), ["ask", "boom", "run", "away"], "a question, then a failure, then live work, a machine being reconnected last of it");
  assert.deepEqual(summary.foldedIdle.map((row) => row.session.id), ["unread", "rest"], "an unread idle child leads its lane");
  assert.deepEqual(summary.visible.map((row) => row.kind), ["waiting", "failed", "running", "away"]);
  assert.deepEqual(summary.visible.map((row) => row.stateLabel), ["Waiting", "Error", "Running", "Reconnecting to its machine…"]);
  assert.deepEqual(summary.visible.map((row) => row.lane), ["needs-you", "needs-you", "working", "working"]);
  assert.equal(summary.header.label, "2 need you");
  assert.equal(summary.header.status, "waiting");
  assert.equal(summary.active, 4);
  assert.equal(summary.foldedIdleUnread, 1);

  // A connection HUI is rebuilding is live work, not a question: it keeps the working lane and counts as neither of the
  // head's lane words (the bot work queue's `workLane` draws the same line). A machine it has lost is the operator's.
  const away = runStatusSessions([child("away", "reconnecting")]);
  assert.deepEqual(away.visible.map((row) => row.lane), ["working"]);
  assert.equal(away.header.label, "1 active", "a child being reconnected is working without running");
  const gone = runStatusSessions([child("gone", "disconnected")]);
  assert.deepEqual(gone.visible.map((row) => [row.lane, row.kind, row.stateLabel]), [["needs-you", "away", "Disconnected from its machine"]]);
  assert.deepEqual(gone.header, { label: "1 needs you" }, "a lane holding only a lost machine has no tint to name");
  assert.deepEqual(runStatusSessions([child("run", "running"), child("gone", "disconnected")]).visible.map((row) => row.session.id),
    ["gone", "run"], "a machine out of reach sorts above live work, not into the middle of it");
  assert.equal(runStatusSessions([child("run", "running"), child("up", "starting")]).header.label, "2 active",
    "a child still starting keeps the count from claiming every row is running");
  assert.equal(runStatusSessions([child("bg", "idle", { background: true })]).header.label, "1 active", "background work is working, not running");
  assert.deepEqual(runStatusSessions([child("up", "starting"), child("away", "reconnecting")]).visible.map((row) => row.session.id),
    ["away", "up"], "a machine being reconnected comes before one still starting, whatever their timestamps say");

  // The quiet lane alone still draws a few rows, then folds the rest behind one disclosure.
  const idle = runStatusSessions(Array.from({ length: 24 }, (_, index) => child(`idle-${String(index).padStart(2, "0")}`, "idle")));
  assert.equal(idle.visible.length, 4);
  assert.equal(idle.foldedIdle.length, 16);
  assert.equal(idle.moreIdle, 4);
  assert.equal(idle.header.label, "24 sessions");

  // With live work present, all of it is visible until the cap, and the idle rows fold from the first one.
  const busy = runStatusSessions([...Array.from({ length: 26 }, (_, index) => child(`run-${String(index).padStart(2, "0")}`, "running")), ...Array.from({ length: 18 }, (_, index) => child(`rest-${index}`, "idle", { unread: true }))]);
  assert.equal(busy.visible.length, 8);
  assert.equal(busy.foldedActive.length, 16);
  assert.equal(busy.moreActive, 2);
  assert.equal(busy.foldedIdle.length, 16);
  assert.equal(busy.moreIdle, 2);
  assert.equal(busy.foldedIdleUnread, 16);
  assert.deepEqual(busy.header, { label: "26 of 44 active" });

  // An unread child alone names itself, and one session reads as one session.
  assert.deepEqual(runStatusSessions([child("one", "idle", { unread: true })]).header, { label: "1 unread", status: "unread" });
  assert.deepEqual(runStatusSessions([child("one", "idle")]).visible.map((row) => row.kind), ["idle"]);
  assert.equal(runStatusSessions([child("one", "running")]).header.label, "1 running", "a sole live child carries no idle share");
});

test("a session row's one line says what it asks, why it stopped, how far it got, or its pull request", () => {
  const child = (extra: Partial<SessionView>) => ({ id: "c", title: "Child", parentId: "s", status: "idle", ...extra } as SessionView);
  const detail = (session: SessionView): string | undefined => runStatusSessions([session]).visible[0]?.detail;
  assert.equal(detail(child({ status: "waiting", question: { id: "q", method: "select", title: "Which branch?" } })), "Which branch?");
  assert.equal(detail(child({ status: "error", failure: "Provider refused" })), "Provider refused");
  assert.equal(detail(child({ runFailed: true, failure: "No answer", creationError: "ignored" })), "No answer");
  assert.equal(detail(child({ runFailed: true, creationError: "Checkout failed" })), "Checkout failed");
  assert.equal(detail(child({ status: "starting", creating: { phase: "checkout" } })), "Checking out files");
  assert.equal(detail(child({ status: "running", progress })), "1/3 · Verify the presentation");
  assert.equal(detail(child({ status: "idle", progress: { markdown: "", steps: [{ step: "Done", status: "completed" }] } })), "1/1 steps");
  assert.equal(detail(child({ status: "running", progress: { markdown: "", steps: [{ step: "Going", status: "in_progress" }] } })), "0/1 · Going");
  assert.equal(detail(child({ pullRequests: [{ repository: "o/r", number: 412, url: "https://x/412", state: "open" }] })), "#412 open");
  assert.equal(detail(child({ pullRequests: [{ repository: "o/r", number: 7, url: "https://x/7" }, { repository: "o/r", number: 412, url: "https://x/412", state: "merged" }] })), "#412 merged", "the latest pull request");
  assert.equal(detail(child({ progress: { markdown: "", steps: [{ step: "Done", status: "completed" }] }, pullRequests: [{ repository: "o/r", number: 412, url: "https://x/412", state: "merged" }] })), "1/1 steps · #412 merged");
  assert.equal(detail(child({ status: "waiting", question: { id: "q", method: "confirm", title: "Ship it?" }, pullRequests: [{ repository: "o/r", number: 9, url: "https://x/9", state: "open" }] })), "Ship it?", "the question outranks its pull request");
  assert.equal(detail(child({})), undefined);
});

test("an open question outranks a running turn and marks the trigger for attention", () => {
  const model = runStatus({ goal: goal(), progress, subagents: [], streaming: true, waiting: true, now });
  assert.equal(model.tone, "waiting");
  assert.equal(model.label, "Waiting for your answer");
  assert.equal(model.attention, true);
});

test("a blocked goal stays blocked while its turn finishes, and a paused one reads as paused", () => {
  const blocked = runStatus({ goal: goal("blocked"), progress, subagents: [], streaming: true, waiting: false, now });
  assert.equal(blocked.tone, "blocked");
  assert.equal(blocked.label, "Goal blocked");
  assert.equal(blocked.attention, true);

  const paused = runStatus({ goal: goal("paused"), progress, subagents: [], streaming: false, waiting: false, now });
  assert.equal(paused.tone, "paused");
  assert.equal(paused.label, "Goal paused");
  assert.equal(paused.attention, false);
});

test("a completed job reads as done, and some time between turns still says the goal is pursued", () => {
  const complete = runStatus({
    goal: goal("complete"),
    progress: { markdown: "", steps: progress.steps.map((step) => ({ ...step, status: "completed" as const })) },
    subagents: [task("a", "completed"), task("b", "completed")],
    streaming: false,
    waiting: false,
    now,
  });
  assert.equal(complete.tone, "done");
  assert.equal(complete.label, "Goal achieved");
  assert.equal(complete.detail, undefined);
  assert.equal(complete.plan?.allComplete, true);

  const between = runStatus({ goal: goal(), progress, subagents: [], streaming: false, waiting: false, now });
  assert.equal(between.tone, "idle");
  assert.equal(between.label, "Pursuing goal");
});

test("a failed helper raises attention once the turn is over", () => {
  const model = runStatus({
    goal: undefined,
    progress,
    subagents: [task("a", "completed"), task("b", "failed", { error: "Provider refused" })],
    streaming: false,
    waiting: false,
    now,
  });
  assert.equal(model.tone, "attention");
  assert.equal(model.label, "Helper failed");
  assert.equal(model.attention, true);
  assert.equal(model.helpers?.failed, 1);
  assert.equal(model.helpers?.finished, 2);
  assert.equal(model.detail, undefined, "finished helpers and plan counts add no live detail");
});

test("helpers alone name live helpers, and a whole successful batch reads as done", () => {
  const active = runStatus({ goal: undefined, progress: undefined, subagents: [task("a", "running"), task("b", "completed"), task("c", "queued")], streaming: false, waiting: false, now });
  assert.equal(active.detail, "2 helpers");
  assert.equal(active.label, "Working");

  const done = runStatus({ goal: undefined, progress: undefined, subagents: [task("a", "completed"), task("b", "completed")], streaming: false, waiting: false, now });
  assert.equal(done.tone, "done");
  assert.equal(done.label, "Done");
  assert.equal(done.detail, undefined);
  assert.equal(done.helpers?.allSucceeded, true);
});

test("a goal names its state once: the head keeps the word, and the section repeats it only when the head says something else", () => {
  // With the goal as the only thing to report, the head is the pill's own word: the Goal section prints its title alone,
  // and the accessible name does not say the state a second time either.
  for (const status of ["active", "paused", "blocked", "complete"] as const) {
    const model = runStatus({ goal: goal(status), progress: undefined, subagents: [], streaming: false, waiting: false, now });
    assert.equal(model.label, goalStatusLabel(status), `the head carries the ${status} goal's own word`);
    assert.equal(goalSectionStatus(model, goal(status)), undefined, "the Goal section prints no second copy of that word");
    assert.equal(model.summary, `Run status: ${goalStatusLabel(status)}`, "and the name says it once");
  }

  // A head that says something else leaves the goal's state to the section, and the name carries it once.
  const paused = goal("paused");
  const running = runStatus({ goal: paused, progress, subagents: [], streaming: true, waiting: false, now });
  assert.equal(running.label, "Working");
  assert.equal(goalSectionStatus(running, paused), "Goal paused");
  assert.match(running.summary, /^Run status: Working, goal paused, 1 of 3 steps done$/u);

  const waiting = runStatus({ goal: paused, progress: undefined, subagents: [], streaming: true, waiting: true, now });
  assert.equal(waiting.label, "Waiting for your answer");
  assert.equal(goalSectionStatus(waiting, paused), "Goal paused", "an open question keeps its own word in the head");
  assert.equal(waiting.summary.match(/paused/gu)?.length, 1, "and the name names the goal's state once");

  const failed = runStatus({ goal: paused, progress: undefined, subagents: [task("a", "failed", { error: "Provider refused" })], streaming: false, waiting: false, now });
  assert.equal(failed.label, "Helper failed");
  assert.equal(goalSectionStatus(failed, paused), "Goal paused");
  assert.equal(failed.summary.match(/paused/gu)?.length, 1);

  // The section's word follows the same decision when the head names another state of the same goal: a complete goal
  // under a running turn still reads Goal achieved in its section, while an idle panel says it in the head instead.
  const complete = goal("complete");
  const completeWhileWorking = runStatus({ goal: complete, progress: undefined, subagents: [], streaming: true, waiting: false, now });
  assert.equal(completeWhileWorking.label, "Working");
  assert.equal(goalSectionStatus(completeWhileWorking, complete), goalStatusLabel("complete"));
});

test("a goal's measured runs join the detail and the name right after the goal's noun", () => {
  const measured: SessionGoal = {
    ...goal(),
    metric: { label: "build time", unit: "s", direction: "lower" },
    attempts: [
      { n: 1, hypothesis: "warm cache", value: 20, decision: "baseline", at: startedAt },
      { n: 2, hypothesis: "parallel steps", value: 7, decision: "kept", at: endedAt },
      { n: 3, hypothesis: "skip the type check", value: 18, decision: "reverted", at: endedAt },
      { n: 4, hypothesis: "split the bundle", decision: "running", at: endedAt },
    ],
  };
  const helper = task("a", "running");

  // A head that says something else names the goal in the detail first, and the runs follow it.
  const working = runStatus({ goal: measured, progress: undefined, subagents: [helper], streaming: false, waiting: false, now });
  assert.equal(working.detail, "goal · 4 runs · best −65% · 1 helper");
  assert.equal(working.summary, "Run status: Working, goal pursuing, 4 runs, best −65%, 1 of 1 helpers active");

  // A head that already is the goal's own word starts the detail at the runs, and the name follows the same order.
  const pursuing = runStatus({ goal: measured, progress: undefined, subagents: [], streaming: false, waiting: false, now });
  assert.equal(pursuing.label, "Pursuing goal");
  assert.equal(pursuing.detail, "4 runs · best −65%");
  assert.equal(pursuing.summary, "Run status: Pursuing goal, 4 runs, best −65%");

  // Without a settled baseline there is no best to name, but the runs are still what the panel holds.
  const unsettled = runStatus({
    goal: { ...measured, attempts: [{ n: 1, hypothesis: "warm cache", decision: "running", at: startedAt }] },
    progress: undefined,
    subagents: [],
    streaming: false,
    waiting: false,
    now,
  });
  assert.equal(unsettled.detail, "1 run", "one run reads as one run");
  assert.doesNotMatch(unsettled.summary, /best/u);

  // A goal holding only its settled baseline is one run, and a change of zero is no best: the baseline is not an
  // improvement on itself.
  const baselineOnly = runStatus({
    goal: { ...measured, attempts: [{ n: 1, hypothesis: "warm cache", value: 20, decision: "baseline", at: startedAt }] },
    progress: undefined,
    subagents: [],
    streaming: false,
    waiting: false,
    now,
  });
  assert.equal(baselineOnly.detail, "1 run");
  assert.equal(baselineOnly.summary, "Run status: Pursuing goal, 1 run", "no `best 0%` for a goal that measured only its baseline");

  // A best that merely ties the baseline improves nothing, so it has no best fact either.
  const tied = runStatus({
    goal: {
      ...measured,
      attempts: [
        { n: 1, hypothesis: "warm cache", value: 20, decision: "baseline", at: startedAt },
        { n: 2, hypothesis: "the same steps, run again", value: 20, decision: "kept", at: endedAt },
      ],
    },
    progress: undefined,
    subagents: [],
    streaming: false,
    waiting: false,
    now,
  });
  assert.equal(tied.detail, "2 runs", "the runs are still named");
  assert.doesNotMatch(tied.summary, /best/u, "a tie with the baseline is no improvement");

  // A goal with no attempts at all keeps exactly the strings it printed before attempts existed.
  const none = runStatus({ goal: { ...goal(), metric: { label: "build time", unit: "s", direction: "lower" } }, progress: undefined, subagents: [helper], streaming: false, waiting: false, now });
  assert.equal(none.detail, "goal · 1 helper");
  assert.equal(none.summary, "Run status: Working, goal pursuing, 1 of 1 helpers active");
  assert.doesNotMatch(none.summary, /runs|best/u);
});

test("a finished batch leaves the trigger once it has been gone for an hour", () => {
  const old = {
    ...task("a", "completed"),
    startedAt: new Date(now - FINISHED_BATCH_VISIBLE_MS - 120_000).toISOString(),
    endedAt: new Date(now - FINISHED_BATCH_VISIBLE_MS - 60_000).toISOString(),
    updatedAt: new Date(now - FINISHED_BATCH_VISIBLE_MS - 60_000).toISOString(),
  };
  const expired = runStatus({ goal: undefined, progress: undefined, subagents: [old], streaming: false, waiting: false, now });
  assert.equal(expired.visible, false);
  assert.equal(expired.helpers, undefined);
});

test("a closed surface's dot reads the run's own model, so a state its cards stopped showing leaves no dot", () => {
  const child = (status: SessionView["status"]) => ({ id: `child-${status}`, title: "Child", parentId: "s", status } as SessionView);
  const indicator = (options: Partial<Parameters<typeof runStatus>[0]>) => runStatusIndicator(runStatus({ goal: undefined, progress: undefined, subagents: [], streaming: false, waiting: false, now, ...options }));
  const long = new Date(now - FINISHED_BATCH_VISIBLE_MS - 60_000).toISOString();
  const expired = { ...task("a", "failed"), startedAt: new Date(now - FINISHED_BATCH_VISIBLE_MS - 120_000).toISOString(), updatedAt: long };
  assert.equal(indicator({ waiting: true }), "waiting", "a question outranks everything");
  assert.equal(indicator({ childSessions: [child("waiting")] }), "waiting", "and so does a child's question");
  assert.equal(indicator({ goal: goal("blocked") }), "attention");
  assert.equal(indicator({ subagents: [task("a", "failed")] }), "attention", "a failed helper in the batch the card still shows");
  assert.equal(indicator({ subagents: [expired] }), undefined, "a failure the card dropped an hour ago asks for nothing");
  assert.equal(indicator({ childSessions: [child("error")] }), "attention");
  assert.equal(indicator({ streaming: true }), "running");
  assert.equal(indicator({ childSessions: [child("running")] }), "running");
  assert.equal(indicator({}), undefined, "a run with nothing live and nothing wrong carries no dot");
});

test("a new conversation draws the pill with its panel closed", () => {
  // A fresh conversation is drawn closed, a run in flight included: nothing opens the panel on its own.
  const fresh: RunStatusPanelState = { open: false };
  assert.equal(runStatusPanelOpen(fresh), false, "a new conversation starts with its panel closed");
  assert.equal(runStatusTriggerPainted(runStatusPanelOpen(fresh)), true, "so the pill is the only box drawn");
});

test("a run leaves the Run status popover closed and the operator's open holds until they close it", () => {
  // The state is the one boolean the operator owns, and the getter reads nothing else: no run edge, no window width and no
  // render can decide the answer behind their back.
  assert.equal(runStatusPanelOpen.length, 1, "the open state is read from the operator's state alone");
  assert.equal(runStatusPanelOpen({ open: false }), false, "a run leaves the panel closed");

  const opened = runStatusPanelChosen(true);
  assert.deepEqual(opened, { open: true }, "the operator's open is the whole state");
  assert.equal(runStatusPanelOpen(opened), true);
  // Nothing else writes it, so an open outlives every frame that follows: a streamed render, the end of the run it was
  // opened in, and a run the conversation starts on its own (a watcher settling, a helper finishing) all leave it alone.
  assert.equal(runStatusPanelOpen(opened), true, "a later render still reads the operator's open");
  assert.equal(runStatusPanelOpen(opened), true, "and the run boundary after it writes nothing");

  const closed = runStatusPanelChosen(false);
  assert.deepEqual(closed, { open: false }, "the operator's close is the whole state");
  assert.equal(runStatusPanelOpen(closed), false, "and it holds past that run's end and the next run too");

  // An open after a close works again: the panel is theirs to take back whenever they want it, mid-run or idle.
  const reopened = runStatusPanelChosen(true);
  assert.deepEqual(reopened, { open: true });
  assert.equal(runStatusPanelOpen(reopened), true, "an open after a close puts the panel back");
  assert.equal(runStatusTriggerPainted(runStatusPanelOpen(reopened)), false, "and the panel is the only box drawn");
});

test("the pill is drawn exactly while the panel is not out", () => {
  // One box: an open panel's title line carries the pill's copy, so the trigger keeps its box as the anchor and is not
  // painted beside or above the panel. The pill returns only once a close has landed.
  assert.equal(runStatusTriggerPainted(true), false, "an open panel does not draw the pill");
  assert.equal(runStatusTriggerPainted(false), true, "the closed panel draws it again");
  // The trigger's paint and the panel's open are one decision, whichever way the operator left it.
  assert.equal(runStatusTriggerPainted(runStatusPanelOpen({ open: true })), false);
  assert.equal(runStatusTriggerPainted(runStatusPanelOpen({ open: false })), true);
});

test("background watchers keep the trigger alive and count as working", () => {  const watcher = (id: string, state: "running" | "done" | "failed" | "dead") => ({
    id,
    purpose: `Watch ${id}`,
    target: "",
    outcome: "",
    command: "bash watch.sh",
    pid: null,
    logPath: `/tmp/${id}.log`,
    state,
    startedAt: new Date(now - 60_000).toISOString(),
    lastLine: "still waiting",
  });
  const model = runStatus({
    goal: undefined,
    progress: undefined,
    subagents: [],
    watchers: [watcher("a", "running"), watcher("b", "running"), watcher("c", "done")],
    streaming: false,
    waiting: false,
    now,
  });
  assert.equal(model.visible, true);
  assert.equal(model.tone, "running");
  assert.equal(model.label, "Working");
  assert.equal(model.detail, "2 watchers");
  assert.match(model.summary, /2 of 3 watchers running/u);

  const failed = runStatus({
    goal: undefined,
    progress: undefined,
    subagents: [],
    watchers: [watcher("a", "failed")],
    streaming: false,
    waiting: false,
    now,
  });
  assert.equal(failed.tone, "attention");
  assert.equal(failed.label, "Watcher failed");
  assert.equal(failed.attention, true);
  assert.match(failed.summary, /1 watcher$/u);
});

test("the top stays pinned while the right edge travels from the pill to the actions group", () => {
  // The leftmost pill grows into the measured panel at the fixed right edge of the actions group.
  const pill = { x: 1100, y: 20, width: 104, height: 28 };
  const panel = { x: 884, y: 20, width: 420, height: 360 };
  const boxes = runStatusMorphBoxes({ pill, panel, pillRadius: 999, panelRadius: 14, reducedMotion: false });
  assert.deepEqual(boxes, {
    // Exactly the pill's rect and the panel's corner: the pill's own round at 28px tall.
    from: { x: 1100, y: 20, width: 104, height: 28, radius: 14 },
    // And the panel's settled rect, unchanged by the morph.
    to: { x: 884, y: 20, width: 420, height: 360, radius: 14 },
  });
  // The box's top-right corner is the trigger's, and its width is the trigger's: no scale is involved.
  assert.equal(boxes!.from.x + boxes!.from.width, pill.x + pill.width);
  assert.equal(boxes!.from.y, pill.y);
  assert.equal(boxes!.from.width, pill.width);
  assert.equal(boxes!.from.height, pill.height);
  // The measured panel carries the actions group's right edge, not the pill's.
  assert.equal(boxes!.to.y, pill.y, "the settled top edge is the pill's");
  assert.equal(boxes!.to.x + boxes!.to.width, 1304, "the settled right edge is the actions group's");
  assert.notEqual(boxes!.to.x + boxes!.to.width, pill.x + pill.width);
  assert.equal(boxes!.to.width, panel.width, "while the box keeps the panel's own width");
  assert.equal(boxes!.to.height, panel.height);
});

test("the settled box is wherever the panel rests: a panel off the pill's corner is not clamped onto it", () => {
  const pill = { x: 100, y: 40, width: 90, height: 24 };
  // A panel whose right edge is four pixels left of the pill's and whose top is 36 below it: the start box is still the
  // pill's own rect, and the end box is the panel's as measured. Clamping it onto the pill would hide a placement that
  // moved the panel, which the tests that read the settled corner must catch.
  const panel = { x: 286, y: 76, width: 300, height: 240 };
  const boxes = runStatusMorphBoxes({ pill, panel, pillRadius: 20, panelRadius: 6, reducedMotion: false });
  assert.deepEqual(boxes, {
    from: { x: 100, y: 40, width: 90, height: 24, radius: 12 },
    to: { x: 286, y: 76, width: 300, height: 240, radius: 6 },
  });
  assert.notEqual(boxes!.to.x + boxes!.to.width, pill.x + pill.width, "the measured right edge is kept, not the pill's");
  assert.notEqual(boxes!.to.y, pill.y, "and so is the measured top edge");
});

test("reduced motion, or a box nobody laid out, draws no morph", () => {
  const pill = { x: 10, y: 10, width: 80, height: 24 };
  const panel = { x: 0, y: 40, width: 300, height: 300 };
  const radii = { pillRadius: 999, panelRadius: 14 };
  assert.equal(runStatusMorphBoxes({ pill, panel, ...radii, reducedMotion: true }), undefined);
  assert.equal(runStatusMorphBoxes({ pill: undefined, panel, ...radii, reducedMotion: false }), undefined);
  assert.equal(runStatusMorphBoxes({ pill, panel: undefined, ...radii, reducedMotion: false }), undefined, "a panel measured before Web Awesome laid it out animates nothing");
  assert.equal(runStatusMorphBoxes({ pill, panel: { x: 0, y: 0, width: 0, height: 0 }, ...radii, reducedMotion: false }), undefined);
});

test("only a real open or close morphs, and a render that keeps the panel's state draws nothing new", () => {
  assert.equal(runStatusMorphPhase(false, true, false), "opening");
  assert.equal(runStatusMorphPhase(true, false, false), "closing");
  // A streamed frame re-renders the panel while it stays open: the same state asks for no second animation.
  assert.equal(runStatusMorphPhase(true, true, false), undefined);
  assert.equal(runStatusMorphPhase(false, false, false), undefined);
  assert.equal(runStatusMorphPhase(undefined, false, false), undefined, "a panel that starts closed draws no fold");
  // A window that asked for no motion never animates, whichever way the panel changed.
  assert.equal(runStatusMorphPhase(false, true, true), undefined);
  assert.equal(runStatusMorphPhase(true, false, true), undefined);
});

test("the head's copy is held across the growth and written once the box has arrived, so it never travels", () => {
  // The head is the panel's title, left-aligned at the card's padding: inside a box that grows to the left, copy painted
  // during the growth would glide with the box's left edge. It waits out the whole growth, then fades in on the box that
  // has arrived — where its x stays still in every frame it is painted.
  assert.deepEqual(runStatusHeadCopyTiming({ duration: 180 }, "opening"), { delay: 180, duration: 126 });
  assert.deepEqual(runStatusHeadCopyTiming({ duration: 400 }, "opening"), { delay: 400, duration: 280 }, "the hold is the shape's own duration");
  assert.equal(runStatusHeadCopyTiming({ duration: 0 }, "opening").duration, 1, "a fade no shorter than a frame");
  // A close is the mirror: the copy goes with the fold's first frame, before the box starts moving back.
  assert.deepEqual(runStatusHeadCopyTiming({ duration: 180 }, "closing"), { delay: 0, duration: 1 });
});

test("the morph's timing reads the shell's own tokens and refuses a duration it cannot use", () => {
  assert.deepEqual(runStatusMorphTiming(" 180ms ", " cubic-bezier(0.16, 1, 0.3, 1) "), { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
  assert.deepEqual(runStatusMorphTiming("0.2s", ""), { duration: 200, easing: "ease-out" });
  assert.equal(runStatusMorphTiming("0ms", "ease"), undefined, "no animation when the token says none");
  assert.equal(runStatusMorphTiming("", "ease"), undefined);
  assert.equal(runStatusMorphTiming("normal", "ease"), undefined);
  assert.equal(runStatusMorphTiming("180", "ease"), undefined, "a duration without a unit is not a duration");
});

test("findings alone keep the pill alive, idle, with their counts in the detail and the name", () => {
  const finding = (id: string, severity: SessionFinding["severity"], sessionId = "s"): SessionFinding => ({
    id, sessionId, agent: sessionId, title: `Finding ${id}`, severity, createdAt: new Date(now - 60_000).toISOString(),
  });
  const input = { goal: undefined, progress: undefined, subagents: [], streaming: false, waiting: false, now };
  const one = runStatus({ ...input, findings: [finding("a", "critical")] });
  assert.equal(one.visible, true);
  assert.equal(one.tone, "idle");
  assert.equal(one.label, "Status");
  assert.equal(one.detail, "1 finding");
  assert.equal(one.attention, false);
  assert.deepEqual(one.activity, { count: 0, signature: "" }, "findings are not live work");
  assert.deepEqual(one.findings?.counts, { total: 1, critical: 1, warning: 0, note: 0 });
  assert.equal(one.summary, "Run status: Status, 1 finding (1 critical)");

  const notes = runStatus({ ...input, findings: [finding("a", "note")] });
  assert.equal(notes.detail, "1 finding");
  assert.equal(notes.summary, "Run status: Status, 1 finding (1 note)");

  const two = runStatus({ ...input, findings: [finding("a", "critical"), finding("b", "warning", "child")] });
  assert.equal(two.detail, "2 findings");
  assert.deepEqual(two.findings?.counts, { total: 2, critical: 1, warning: 1, note: 0 });
  assert.equal(two.summary, "Run status: Status, 2 findings (1 critical · 1 warning)");

  assert.equal(runStatus({ ...input, findings: [] }).visible, false, "an empty findings list is nothing to report");
  assert.equal(runStatus(input).findings, undefined);
});

test("findings join the detail after watchers and the name after the watcher facts, without moving the tone", () => {
  const findings: SessionFinding[] = [
    { id: "a", sessionId: "s", agent: "s", title: "Fix", severity: "critical", createdAt: new Date(now - 60_000).toISOString() },
    { id: "b", sessionId: "s", agent: "s", title: "Check", severity: "warning", createdAt: new Date(now - 30_000).toISOString() },
  ];
  const watchers = [{ id: "w", purpose: "Watch", target: "", outcome: "", command: "true", pid: null,
    logPath: "", state: "running" as const, startedAt, lastLine: "" }];
  const withFindings = runStatus({ goal: goal(), progress, subagents: [task("a", "running")], watchers, findings, streaming: false, waiting: false, now });
  assert.equal(withFindings.detail, "goal · 1 helper · 1 watcher · 2 findings");
  assert.match(withFindings.summary, /1 of 1 helpers active, 1 of 1 watchers running, 2 findings \(1 critical · 1 warning\)$/u);
  const without = runStatus({ goal: goal(), progress, subagents: [task("a", "running")], watchers, streaming: false, waiting: false, now });
  assert.equal(withFindings.tone, without.tone);
  assert.equal(withFindings.label, without.label);
  assert.equal(withFindings.attention, without.attention);
  assert.deepEqual(withFindings.activity, without.activity, "findings leave the active set alone");
});
