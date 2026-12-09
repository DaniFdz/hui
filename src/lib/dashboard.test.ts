/**
 * The Dashboard's projection: which of the three lanes a session lands in and which its card speaks for, an ask read as
 * the row it is (its group and its text, and nothing a status, worker or stage filter may narrow), lane order and order
 * inside each lane, what is not a session in flight (archived, subagents), each filter dimension, the choices the
 * operator can pick them from, the board's rows by session, and the revisions a session still owes.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { CoordinationSessionRow, CoordinationSnapshot, DurableAsk } from "../api/schema/coordination.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";
import {
  EMPTY_FILTERS, LOCAL_WORKER, askMatchesFilters, askNeedsOperator, coordinationRowBySession, filterOptions, laneOf,
  matchesFilters, pendingRevisions, summarizeSessions,
  type DashboardRow, type SessionFilters, type SessionLaneKey, type SessionSummary,
} from "./dashboard.ts";

function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id, title: `Session ${id}`, group: "", cwd: "/work", displayCwd: "~/work", tool: "pi", status: "idle",
    stage: "investigation", stageOrigin: "default", createdAt: "2026-10-23T10:00:00Z", updatedAt: "2026-10-23T11:00:00Z",
    ...overrides,
  };
}

function ask(id: string, overrides: Partial<DurableAsk> = {}): DurableAsk {
  return {
    id, sessionId: `session-of-${id}`, sessionTitle: `Session of ${id}`, group: "", kind: "question", title: `Ask ${id}`,
    question: "Which way?", options: [], freeText: true, evidence: [], state: "open",
    createdAt: "2026-10-23T11:30:00Z",
    ...overrides,
  };
}

const listed = (...sessions: SessionView[]): SessionGroup[] => [{ label: "", sessions }];
const ids = (rows: readonly DashboardRow[]) => rows.map((row) => row.kind === "ask" ? row.ask.id : row.session.id);
const lane = (summary: SessionSummary, key: SessionLaneKey) => summary.lanes.find((entry) => entry.key === key)!.rows;
const shown = (summary: SessionSummary) => ids(summary.lanes.flatMap((entry) => entry.rows));
const matched = (groups: readonly SessionGroup[], filters: Partial<SessionFilters>) =>
  shown(summarizeSessions(groups, { ...EMPTY_FILTERS, ...filters }));

test("each session lands in the lane that names what the operator can do, and all three lanes are always there", () => {
  assert.equal(laneOf(session("s", { status: "waiting" })), "needs-you");
  assert.equal(laneOf(session("s", { status: "error" })), "needs-you");
  assert.equal(laneOf(session("s", { status: "disconnected" })), "needs-you");
  assert.equal(laneOf(session("s", { status: "idle", runFailed: true })), "needs-you");
  assert.equal(laneOf(session("s", { status: "running" })), "flight");
  assert.equal(laneOf(session("s", { status: "starting" })), "flight");
  assert.equal(laneOf(session("s", { status: "reconnecting" })), "flight");
  assert.equal(laneOf(session("s", { status: "idle", unread: true })), "ready");
  assert.equal(laneOf(session("s", { status: "idle" })), "ready");

  const summary = summarizeSessions(listed(
    session("waiting", { status: "waiting" }),
    session("failed", { status: "idle", runFailed: true, updatedAt: "2026-10-23T11:54:00Z" }),
    session("error", { status: "error", updatedAt: "2026-10-23T11:55:00Z" }),
    session("unread", { status: "idle", unread: true }),
    session("running", { status: "running" }),
    session("shipped", { status: "idle", stage: "done" }),
    session("parked", { status: "idle" }),
  ));
  assert.deepEqual(summary.lanes.map(({ key, label }) => [key, label]), [
    ["needs-you", "Needs you"], ["flight", "In flight"], ["ready", "Ready & Parked"],
  ], "lane order and labels are fixed");
  assert.deepEqual(ids(lane(summary, "needs-you")), ["waiting", "failed", "error"], "the longest wait leads the lane");
  assert.deepEqual(ids(lane(summary, "flight")), ["running"]);
  assert.deepEqual(ids(lane(summary, "ready")), ["unread", "shipped", "parked"], "an unread answer and a finished stage are parked too");

  const empty = summarizeSessions([]);
  assert.deepEqual(empty.lanes.map((entry) => entry.key), ["needs-you", "flight", "ready"]);
  assert.deepEqual(empty.lanes.map((entry) => entry.rows.length), [0, 0, 0]);
  assert.equal(empty.total, 0);
  assert.equal(empty.matched, 0);
  assert.equal(empty.asks, 0);
});

test("a pending question is the card's, so its session is not drawn a second time", () => {
  const groups = listed(session("blocked", { status: "waiting", question: { id: "q1", method: "confirm", title: "Go?" } }));
  assert.deepEqual(ids(lane(summarizeSessions(groups), "needs-you")), ["blocked"], "without a board the session speaks for itself");
  const summary = summarizeSessions(groups, EMPTY_FILTERS, [ask("q1", { sessionId: "blocked", kind: "question" })]);
  assert.deepEqual(ids(lane(summary, "needs-you")), ["q1"], "the card is the row, and the session behind it is not");
  assert.equal(summary.matched, 1, "the session is still counted");
  assert.equal(summary.asks, 1);
});

test("an ask leads the lane it is in, and only asks that still want the operator are drawn", () => {
  const asks = [
    ask("late", { createdAt: "2026-10-23T11:50:00Z" }),
    ask("early", { createdAt: "2026-10-23T08:00:00Z" }),
    ask("unreadable", { createdAt: "someday" }),
    ask("undelivered", { state: "answered", createdAt: "2026-10-23T09:00:00Z" }),
    ask("done", { state: "delivered" }),
    ask("dismissed", { state: "dismissed" }),
    ask("expired", { state: "expired" }),
  ];
  assert.deepEqual(asks.map(askNeedsOperator), [true, true, true, true, false, false, false],
    "an ask waiting for delivery still wants the operator; a settled one does not");
  const summary = summarizeSessions(listed(session("crashed", { status: "error", updatedAt: "2026-10-23T07:00:00Z" })), EMPTY_FILTERS, asks);
  assert.deepEqual(ids(lane(summary, "needs-you")),
    ["early", "undelivered", "late", "unreadable", "crashed"], "the decisions come first, longest wait first, then the stopped session");
  assert.equal(summary.asks, 4);
});

test("a session idle in Done is parked, and an archived session or a subagent is in no lane", () => {
  const summary = summarizeSessions(listed(
    session("done", { status: "idle", stage: "done", unread: true }),
    session("archived", { status: "waiting", archived: true }),
    session("archived-child", { status: "running", parentId: "archived", archived: true }),
    session("parent", { status: "running" }),
    session("busy-child", { status: "running", parentId: "parent" }),
    session("parked-child", { status: "idle", parentId: "parent" }),
  ));
  assert.equal(summary.total, 2, "a finished session is still a session in flight");
  assert.deepEqual(ids(lane(summary, "ready")), ["done"]);
  assert.deepEqual(ids(lane(summary, "flight")), ["parent"]);
  assert.deepEqual(ids(lane(summary, "needs-you")), [], "an archived question is not the operator's");
  assert.deepEqual([...summary.subagents], [["parent", { total: 2, active: 1 }]], "an idle subagent counts but is not active");
  assert.equal(summary.statuses.running, 1, "a subagent never counts as a session in flight");
});

test("each lane leads with the row to pick up first: longest wait first, newest first in flight, an unreadable time last", () => {
  const summary = summarizeSessions(listed(
    session("answer-late", { status: "waiting", updatedAt: "2026-10-23T11:50:00Z" }),
    session("answer-early", { status: "waiting", updatedAt: "2026-10-23T08:00:00Z" }),
    session("answer-unknown", { status: "waiting", updatedAt: "someday" }),
    session("fix-late", { status: "error", updatedAt: "2026-10-23T11:40:00Z" }),
    session("fix-early", { status: "disconnected", updatedAt: "2026-10-23T07:00:00Z" }),
    session("fix-failed", { status: "idle", runFailed: true, updatedAt: "2026-10-23T08:30:00Z" }),
    session("flight-new", { status: "running", updatedAt: "2026-10-23T11:59:00Z" }),
    session("flight-old", { status: "starting", updatedAt: "2026-10-23T09:00:00Z" }),
    session("flight-unknown", { status: "reconnecting", updatedAt: "??" }),
    session("ready-late", { status: "idle", unread: true, updatedAt: "2026-10-23T11:20:00Z" }),
    session("ready-early", { status: "idle", updatedAt: "2026-10-23T05:00:00Z" }),
    session("ready-unknown", { status: "idle", updatedAt: "" }),
  ));
  assert.deepEqual(ids(lane(summary, "needs-you")),
    ["fix-early", "answer-early", "fix-failed", "fix-late", "answer-late", "answer-unknown"],
    "one lane, longest wait first, whatever put each row in it");
  assert.deepEqual(ids(lane(summary, "flight")), ["flight-new", "flight-old", "flight-unknown"], "in flight, newest first");
  assert.deepEqual(ids(lane(summary, "ready")), ["ready-early", "ready-late", "ready-unknown"]);
});

test("each filter dimension narrows the lanes on its own, and no filter leaves every lane", () => {
  const groups: SessionGroup[] = [
    { label: "Alpha", sessions: [
      session("alpha-run", { group: "Alpha", status: "running", stage: "implementation", worker: { id: "w1", name: "Workspace One" } }),
      session("alpha-local", { group: "Alpha", status: "idle", stage: "implementation" }),
    ] },
    { label: "Beta", sessions: [
      session("beta-error", { group: "Beta", status: "error", stage: "testing", worker: { id: "w2", name: "Workspace Two" } }),
    ] },
  ];
  assert.deepEqual(matched(groups, {}), ["beta-error", "alpha-run", "alpha-local"], "needs you, then flight, then ready");
  assert.deepEqual(matched(groups, { group: "Alpha" }), ["alpha-run", "alpha-local"]);
  assert.deepEqual(matched(groups, { status: "error" }), ["beta-error"]);
  assert.deepEqual(matched(groups, { worker: "w1" }), ["alpha-run"]);
  assert.deepEqual(matched(groups, { worker: LOCAL_WORKER }), ["alpha-local"], "a session with no worker is this gateway's");
  assert.deepEqual(matched(groups, { stage: "testing" }), ["beta-error"]);
  assert.deepEqual(matched(groups, { group: "Beta", stage: "testing" }), ["beta-error"]);
  assert.deepEqual(matched(groups, { group: "Beta", stage: "done" }), [], "one dimension that fails hides the session");
});

test("the text query reads the title, displayed path and group, trimmed and case-insensitive", () => {
  const groups = listed(
    session("title", { title: "Retry-safe checkout" }),
    session("path", { displayCwd: "~/work/HUI" }),
    session("group", { group: "Payments" }),
    session("other", { title: "Something else", displayCwd: "/tmp", group: "Other" }),
  );
  assert.deepEqual(matched(groups, { query: "  RETRY  " }), ["title"]);
  assert.deepEqual(matched(groups, { query: "hui" }), ["path"]);
  assert.deepEqual(matched(groups, { query: "payments" }), ["group"]);
  assert.deepEqual(matched(groups, { query: "nothing" }), []);
  assert.equal(matched(groups, { query: "   " }).length, 4, "a blank query is no filter");
});

test("an ask carries a group and text, and no status, worker or stage a filter may narrow", () => {
  const asks = [ask("plan", { group: "Alpha", title: "Approve the retry plan", question: "Ship it?", options: [{ id: "yes", label: "Approve" }] })];
  assert.equal(askMatchesFilters(asks[0]!, EMPTY_FILTERS), true);
  assert.equal(askMatchesFilters(asks[0]!, { ...EMPTY_FILTERS, group: "Alpha" }), true);
  assert.equal(askMatchesFilters(asks[0]!, { ...EMPTY_FILTERS, group: "Beta" }), false);
  for (const filters of [{ status: "running" }, { worker: "w1" }, { stage: "testing" }] as Partial<SessionFilters>[]) {
    assert.equal(askMatchesFilters(asks[0]!, { ...EMPTY_FILTERS, ...filters }), false, `a ${Object.keys(filters)[0]} filter leaves an ask out`);
  }
  assert.equal(askMatchesFilters(asks[0]!, { ...EMPTY_FILTERS, query: " RETRY " }), true, "the query reads the card's own words");
  assert.equal(askMatchesFilters(asks[0]!, { ...EMPTY_FILTERS, query: "approve" }), true, "and the options it offers");
  assert.equal(askMatchesFilters(asks[0]!, { ...EMPTY_FILTERS, query: "session of plan" }), true, "and the session it belongs to");
  assert.equal(askMatchesFilters(asks[0]!, { ...EMPTY_FILTERS, query: "elsewhere" }), false);

  const summary = summarizeSessions(listed(session("run", { status: "running" })), { ...EMPTY_FILTERS, status: "running" }, asks);
  assert.deepEqual(ids(summary.lanes.flatMap((entry) => entry.rows)), ["run"], "the ask is filtered out of the lane with it");
  assert.equal(summary.asks, 0);
  const byGroup = summarizeSessions(listed(), { ...EMPTY_FILTERS, group: "Alpha" }, asks);
  assert.deepEqual(ids(byGroup.lanes[0]!.rows), ["plan"]);
  assert.equal(byGroup.asks, 1);
});

test("total counts every session in flight while matched and the counts follow the filters", () => {
  const summary = summarizeSessions(listed(
    session("run", { status: "running" }),
    session("wait", { status: "waiting" }),
    session("idle", { status: "idle" }),
    session("done", { status: "idle", stage: "done" }),
  ), { ...EMPTY_FILTERS, status: "waiting" });
  assert.equal(summary.total, 4);
  assert.equal(summary.matched, 1);
  assert.deepEqual(summary.statuses, { waiting: 1, error: 0, disconnected: 0, reconnecting: 0, running: 0, starting: 0, idle: 0 });
  assert.deepEqual(summary.stages, { investigation: 1, implementation: 0, testing: 0, done: 0 });
  assert.deepEqual(shown(summary), ["wait"]);
});

test("filter choices count every session in flight and every ask, and leave out a value that never occurs", () => {
  const groups: SessionGroup[] = [
    { label: "Alpha", sessions: [
      session("alpha-run", { group: "Alpha", status: "running", stage: "implementation", worker: { id: "w", name: "Workspace" } }),
      session("alpha-test", { group: "Alpha", status: "running", stage: "testing" }),
      session("beta-error", { group: "Beta", status: "error", stage: "done" }),
    ] },
    { label: "", sessions: [
      session("finished", { status: "idle", stage: "done" }),
      session("child", { parentId: "alpha-run", status: "running" }),
      session("archived", { status: "waiting", archived: true }),
    ] },
  ];
  const options = filterOptions(groups);
  assert.deepEqual(options.groups, [
    { value: "Alpha", label: "ALPHA", count: 2 },
    { value: "Beta", label: "BETA", count: 1 },
  ], "an ungrouped session offers no choice: the empty value already means every group");
  assert.deepEqual(options.statuses, [
    { value: "running", label: "Running", count: 2 },
    { value: "error", label: "Error", count: 1 },
    { value: "idle", label: "Idle", count: 1 },
  ], "the archived question never becomes a choice, and a finished session is one");
  assert.deepEqual(options.workers, [
    { value: LOCAL_WORKER, label: "This gateway", count: 3 },
    { value: "w", label: "Workspace", count: 1 },
  ]);
  assert.deepEqual(options.stages, [
    { value: "done", label: "Done", count: 2 },
    { value: "implementation", label: "Implementation", count: 1 },
    { value: "testing", label: "Testing", count: 1 },
  ], "counts decide the order, and a tie goes to the label");

  const asks = [ask("plan", { group: "Beta" }), ask("settled", { group: "Beta", state: "delivered" })];
  assert.deepEqual(filterOptions(groups, EMPTY_FILTERS, asks).groups, [
    { value: "Alpha", label: "ALPHA", count: 2 },
    { value: "Beta", label: "BETA", count: 2 },
  ], "an ask adds to its group's count, and a settled one adds nothing");
  assert.deepEqual(filterOptions(groups, { ...EMPTY_FILTERS, status: "running" }, asks).groups
    .map(({ value, count }) => [value, count]), [["Alpha", 2], ["Beta", 0]],
  "a status filter leaves no ask to count");
});

test("a choice is counted with the other filters applied, its own dimension left out", () => {
  const groups: SessionGroup[] = [
    { label: "Alpha", sessions: [
      session("alpha-run", { group: "Alpha", status: "running", stage: "implementation", worker: { id: "w1", name: "Workspace One" } }),
      session("alpha-error", { group: "Alpha", status: "error", stage: "implementation", worker: { id: "w2", name: "Workspace Two" } }),
    ] },
    { label: "Beta", sessions: [session("beta-run", { group: "Beta", status: "running", stage: "testing" })] },
  ];

  const byGroup = filterOptions(groups, { ...EMPTY_FILTERS, group: "Alpha" });
  assert.deepEqual(byGroup.groups, [
    { value: "Alpha", label: "ALPHA", count: 2 },
    { value: "Beta", label: "BETA", count: 1 },
  ], "a group choice is counted over every session in flight: its own filter is left out");
  assert.deepEqual(byGroup.statuses, [
    { value: "error", label: "Error", count: 1 },
    { value: "running", label: "Running", count: 1 },
  ], "status counts follow the group filter, so a pick shows the rows it promised");
  assert.deepEqual(byGroup.stages.map(({ value, count }) => [value, count]), [["implementation", 2], ["testing", 0]],
    "a stage the filtered sessions never reach stays listed, with nothing to show");
  assert.deepEqual(byGroup.workers.map(({ value, count }) => [value, count]), [["w1", 1], ["w2", 1], [LOCAL_WORKER, 0]]);

  const searched = filterOptions(groups, { ...EMPTY_FILTERS, query: "  ALPHA " });
  assert.deepEqual(searched.groups.map(({ value, count }) => [value, count]), [["Alpha", 2], ["Beta", 0]],
    "a search narrows the group counts too, and no value vanishes");
  assert.deepEqual(searched.statuses.map(({ value, count }) => [value, count]), [["error", 1], ["running", 1]]);

  // The promise in SPEC: a choice carries the count it would show. Picking it shows exactly that many sessions.
  for (const option of filterOptions(groups, { ...EMPTY_FILTERS, status: "running" }).groups) {
    assert.equal(summarizeSessions(groups, { ...EMPTY_FILTERS, status: "running", group: option.value }).matched, option.count);
  }

  assert.deepEqual(filterOptions(listed(session("loose", { status: "running" }))).groups, [],
    "an ungrouped session offers no group choice: the empty value already means every group");
});

test("matchesFilters reads only the five dimensions and treats an empty value as no filter", () => {
  const stuck = session("stuck", {
    title: "Fix the retry", displayCwd: "~/repo", group: "Alpha", status: "error", stage: "testing",
    worker: { id: "w", name: "Workspace" },
  });
  assert.equal(matchesFilters(stuck, EMPTY_FILTERS), true);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, group: "Alpha" }), true);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, group: "Beta" }), false);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, status: "error" }), true);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, status: "waiting" }), false);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, stage: "testing" }), true);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, stage: "done" }), false);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, worker: "w" }), true);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, worker: LOCAL_WORKER }), false);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, query: " REPO " }), true);
  assert.equal(matchesFilters(stuck, { ...EMPTY_FILTERS, query: "elsewhere" }), false);
});

/** One session's row on the board, as a chief records it. */
function row(sessionId: string, overrides: Partial<CoordinationSessionRow> = {}): CoordinationSessionRow {
  return {
    sessionId, title: `Session ${sessionId}`, group: "hui", state: "executing", dependsOn: [], files: [],
    contractRev: 0, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 0, autoAnsweredCount: 0,
    updatedAt: "2026-10-23T11:00:00Z",
    ...overrides,
  };
}

const board = (...rows: CoordinationSessionRow[]): CoordinationSnapshot => ({
  revision: 3,
  groups: [{ group: "hui", revision: 3, sessions: rows, revisions: [], openAsks: 0 }],
  asks: [],
  counts: { needsYou: 0, openPlans: 0, openQuestions: 0, inFlight: rows.length, ready: 0 },
});

test("each session's board row is read once for the whole snapshot, and no board reads nothing", () => {
  const snapshot = board(row("a", { state: "planning" }), row("b", { state: "ready", group: "other" }));
  const rows = coordinationRowBySession(snapshot);
  assert.equal(rows.get("a")?.state, "planning");
  assert.equal(rows.get("b")?.state, "ready");
  assert.equal(coordinationRowBySession(undefined).size, 0);
  assert.equal(coordinationRowBySession({ ...snapshot, groups: [] }).size, 0);
});

test("the revisions a session still owes are what its contract moved past what it applied, and never negative", () => {
  assert.equal(pendingRevisions(row("a", { contractRev: 5, appliedRev: 2 })), 3);
  assert.equal(pendingRevisions(row("a", { contractRev: 4, appliedRev: 4 })), 0);
  assert.equal(pendingRevisions(row("a", { contractRev: 1, appliedRev: 4 })), 0, "a session ahead of its group owes nothing");
});
