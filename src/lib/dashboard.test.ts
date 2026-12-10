/**
 * The Dashboard's projection: which of the three lanes a session lands in and which its card speaks for, an ask read as
 * the row it is (its group and its text, and nothing a status, worker or stage filter may narrow), lane order and order
 * inside each lane, what is not a session in flight (archived, subagents), each filter dimension, the choices the
 * operator can pick them from, the board's rows by session, the revisions a session still owes, and what one card draws
 * and answers question by question.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { AskQuestion, CoordinationSessionRow, CoordinationSnapshot, DurableAsk } from "../api/schema/coordination.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";
import {
  EMPTY_FILTERS, LOCAL_WORKER, askAnswerEntries, askCardQuestions, askDrafts, askMatchesFilters, askNeedsOperator,
  askQuestionAnswered, coordinationRowBySession, filterOptions, laneOf, matchesFilters, pendingRevisions, storedAskDrafts,
  summarizeSessions, unansweredAskQuestion,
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

  // A questionnaire draws every question it asks, so every one of them is the card's own words.
  const questionnaire = ask("two", { title: "Scope", question: "Which scope?", options: [{ id: "0", label: "One lane" }], questions: [
    { header: "Scope", question: "Which scope should the queue answer?", input: "options", options: [{ id: "0", label: "One lane" }] },
    { header: "Cadence", question: "How often should the queue redraw?", input: "options", options: [{ id: "0", label: "Every fifteen minutes" }] },
  ] });
  for (const query of ["cadence", "fifteen", "how often", "scope"]) {
    assert.equal(askMatchesFilters(questionnaire, { ...EMPTY_FILTERS, query }), true, `a card is found by ${query}, one of its later questions`);
  }
  assert.equal(askMatchesFilters(questionnaire, { ...EMPTY_FILTERS, query: "elsewhere" }), false);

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

/** Two questions a live questionnaire asks, each with its own options and its own way of taking an answer. */
const questionnaire: AskQuestion[] = [
  { header: "Storage", question: "Which store should the queue use?", input: "options", options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }] },
  { header: "Naming", question: "What should the queue be called?", input: "text", options: [] },
];

test("a card draws every question a questionnaire carries, and the one question any other ask is", () => {
  const drawn = askCardQuestions(ask("q", { questions: questionnaire }));
  assert.deepEqual(drawn, [
    { header: "Storage", question: "Which store should the queue use?", input: "options", multiSelect: false, options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }] },
    { header: "Naming", question: "What should the queue be called?", input: "text", multiSelect: false, options: [] },
  ], "each question keeps its own header, words, input and options");

  assert.deepEqual(askCardQuestions(ask("plain", { question: "Ship it?", options: [{ id: "go", label: "Go" }] })), [
    { header: "", question: "Ship it?", input: "options", multiSelect: false, options: [{ id: "go", label: "Go" }] },
  ], "an ask that is not a questionnaire is the one question it always was");
  assert.deepEqual(askCardQuestions(ask("multi", { questions: [{ ...questionnaire[0]!, multiSelect: true }] })).map((question) => question.multiSelect),
    [true], "a question that takes several says so, and one that does not takes one");
});

test("a card's drafts are index-aligned with its questions, and a question nobody touched is empty", () => {
  const two = ask("q", { questions: questionnaire });
  assert.deepEqual(askDrafts(two, new Map()), [{ selected: [], text: "" }, { selected: [], text: "" }], "every question is drawn with a draft");
  assert.deepEqual(askDrafts(two, new Map([["q", [{ selected: ["1"], text: "now" }]]])),
    [{ selected: ["1"], text: "now" }, { selected: [], text: "" }], "a question the operator has not reached is padded, never dropped");
  assert.deepEqual(askDrafts(two, new Map([["q", [{ selected: ["1"], text: "" }, { selected: [], text: "aurora" }, { selected: [], text: "extra" }]]])),
    [{ selected: ["1"], text: "" }, { selected: [], text: "aurora" }], "a draft past the last question is not drawn");
});

test("a question holds an answer once its own input has one", () => {
  const options = askCardQuestions(ask("o"))[0]!;
  assert.equal(askQuestionAnswered(options, undefined), false, "no draft is no answer");
  assert.equal(askQuestionAnswered(options, { selected: [], text: "" }), false);
  assert.equal(askQuestionAnswered(options, { selected: ["go"], text: "" }), true, "a pick answers a question of options");
  assert.equal(askQuestionAnswered(options, { selected: [], text: "ship it" }), true, "and so do words of its own");
  assert.equal(askQuestionAnswered(options, { selected: [], text: "   " }), false, "whitespace is not words");

  const text = { header: "", question: "Name it?", input: "text" as const, multiSelect: false, options: [] };
  assert.equal(askQuestionAnswered(text, { selected: [], text: "" }), false, "a question of words takes words, and nothing else");
  assert.equal(askQuestionAnswered(text, { selected: ["0"], text: "" }), false);
  assert.equal(askQuestionAnswered(text, { selected: [], text: "aurora" }), true);

  const slider = { header: "", question: "How many?", input: "slider" as const, multiSelect: false, options: [] };
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "4" }), true, "a slider takes a number");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "four" }), false, "and a word that is not one is no answer");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "" }), false, "a number nobody typed answers nothing");
});

test("a slider answers only with a number its own range takes, on one of its own steps", () => {
  const slider = askCardQuestions(ask("s", {
    question: "How many lanes?",
    questions: [{ header: "Lanes", question: "How many lanes?", input: "slider", options: [], min: 1, max: 9, step: 2, unit: "lanes" }],
  }))[0]!;
  assert.deepEqual([slider.min, slider.max, slider.step, slider.unit], [1, 9, 2, "lanes"], "the card is handed the range it checked");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "5" }), true, "a number inside the range and on a step is the answer");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "1" }), true, "the range's own ends are inside it");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "9" }), true);
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "0" }), false, "below the range is no answer");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "11" }), false, "above the range is none either");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "4" }), false, "and a number between two steps is not one");
  assert.equal(askQuestionAnswered(slider, { selected: [], text: "four" }), false);

  // The waiting question names the slider, so the card says which one it needs rather than posting what the session refuses.
  const card = ask("s", {
    question: "How many lanes?",
    questions: [{ header: "Lanes", question: "How many lanes?", input: "slider", options: [], min: 1, max: 9, step: 1 }],
  });
  assert.equal(unansweredAskQuestion(card, new Map([["s", [{ selected: [], text: "12" }]]]))?.header, "Lanes", "a number the session would refuse leaves the question waiting");
  assert.equal(unansweredAskQuestion(card, new Map([["s", [{ selected: [], text: "6" }]]])), undefined);
});

test("the first question still waiting is the one the card names, in the order it draws them", () => {
  const two = ask("q", { questions: questionnaire });
  assert.deepEqual(unansweredAskQuestion(two, new Map()), askCardQuestions(two)[0], "an untouched card waits on its first question");
  assert.equal(unansweredAskQuestion(two, new Map([["q", [{ selected: ["0"], text: "" }]]]))?.header, "Naming",
    "the first question answered leaves the next one waiting");
  assert.equal(unansweredAskQuestion(two, new Map([["q", [{ selected: ["0"], text: "" }, { selected: [], text: "aurora" }]]])), undefined,
    "every question answered leaves nothing waiting");
});

test("an answer carries one entry per question, in order, with the labels the card offered", () => {
  const two = ask("q", { questions: questionnaire });
  assert.deepEqual(askAnswerEntries(two, new Map()), [{ selected: [] }, { selected: [] }],
    "a question left blank is an empty entry, because the session reads answers by position");
  assert.deepEqual(askAnswerEntries(two, new Map([["q", [{ selected: ["1"], text: "" }, { selected: [], text: "  aurora  " }]]])),
    [{ selected: ["SQLite"] }, { selected: [], custom: "aurora" }], "an option id is sent as its label, and words trimmed");
  assert.deepEqual(askAnswerEntries(two, new Map([["q", [{ selected: ["gone"], text: "" }]]])), [{ selected: [] }, { selected: [] }],
    "a label the question no longer offers is not sent");
  const plain = ask("plain", { question: "Ship it?", options: [{ id: "go", label: "Go" }] });
  assert.deepEqual(askAnswerEntries(plain, new Map([["plain", [{ selected: ["go"], text: "" }]]])), [{ selected: ["Go"] }],
    "the one question of any other ask is answered the same way");
});

test("what the gateway already recorded is drawn back as drafts, matched to the option ids the card draws", () => {
  const two = ask("q", {
    state: "answered",
    questions: questionnaire,
    answerAnswers: [{ selected: ["SQLite"] }, { selected: [], custom: "aurora" }],
    deliveryError: "That session is still starting.",
  });
  assert.deepEqual(storedAskDrafts(two), [{ selected: ["1"], text: "" }, { selected: [], text: "aurora" }],
    "a committed answer comes back as the options it picked and the words it typed");

  const option = ask("a1", { state: "answered", answerText: "Behind a flag", answerOptionId: "flag", options: [{ id: "flag", label: "Behind a flag" }] });
  assert.deepEqual(storedAskDrafts(option), [{ selected: ["flag"], text: "" }],
    "an answer HUI recorded as one option draws that option back, not the label it repeats as the answer's words");

  const written = ask("a2", { state: "answered", answerText: "behind a flag", freeText: true });
  assert.deepEqual(storedAskDrafts(written), [{ selected: [], text: "behind a flag" }], "words alone come back as words");

  // A card answered before HUI kept one entry per question recorded its words after the option's own label, so what
  // follows that label is what the operator typed and the box draws it back rather than dropping it on a reload.
  const both = ask("a5", {
    state: "answered", answerText: "Behind a flag\n\nand keep the old branch", answerOptionId: "flag",
    options: [{ id: "flag", label: "Behind a flag" }],
  });
  assert.deepEqual(storedAskDrafts(both), [{ selected: ["flag"], text: "and keep the old branch" }],
    "an option and the words typed beside it both come back");
  assert.deepEqual(storedAskDrafts({ ...both, answerText: "Behind a flag" }), [{ selected: ["flag"], text: "" }],
    "a text no longer than the label is the label alone, and leaves no words");
  assert.deepEqual(storedAskDrafts({ ...both, answerText: "behind a flag\n\nand keep the old branch" }), [{ selected: ["flag"], text: "" }],
    "and the words are only found behind the label the option actually repeats");

  assert.equal(storedAskDrafts(ask("a3")), undefined, "an ask nobody answered records no draft");
  assert.deepEqual(storedAskDrafts(ask("a4", { state: "delivered", answerAnswers: [{ selected: ["Postgres"] }], questions: questionnaire, answerText: "Postgres" }))
    ?.map((draft) => draft.selected), [["0"], []], "an answer for one question leaves the others empty");
});
