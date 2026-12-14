/** The status board's merge, proved without a gateway: one row per session a group works on, the state each one is in,
 * a live pending question beside the durable asks, and the five numbers the header shows. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { CoordinationSessionRow, DurableAsk } from "../api/coordination.ts";
import type { SessionGoal } from "../api/sessions.ts";
import { coordinationCounts, liveAsk, orderAsks, projectCoordination, type CoordinationSessionFacts, type PendingQuestion } from "./projection.ts";
import type { CoordinationState } from "./store.ts";

const NOW = new Date("2026-04-01T12:00:00.000Z");

const session = (id: string, extra: Partial<CoordinationSessionFacts> = {}): CoordinationSessionFacts => ({
  id, title: `Session ${id}`, group: "hui", updatedAt: "2026-04-01T10:00:00.000Z", ...extra,
});

const storedRow = (id: string, extra: Partial<CoordinationSessionRow> = {}): CoordinationSessionRow => ({
  sessionId: id, title: `Session ${id}`, group: "hui", state: "planning", dependsOn: [], files: [],
  contractRev: 0, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 0, autoAnsweredCount: 0, driver: "operator",
  updatedAt: "2026-04-01T10:00:00.000Z", ...extra,
});

/** A session's own objective, which is the settled signal now that the board's stage is gone. */
const goal = (status: SessionGoal["status"]): SessionGoal => ({
  objective: "Ship the shared status dashboard", status, createdAt: "2026-04-01T08:00:00.000Z",
  updatedAt: "2026-04-01T11:00:00.000Z", continuations: 0,
});

const durableAsk = (id: string, extra: Partial<DurableAsk> = {}): DurableAsk => ({
  id, sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: "Deploy?",
  question: "Deploy to staging?", options: [], freeText: true, evidence: [], state: "open",
  createdAt: "2026-04-01T09:00:00.000Z", ...extra,
});

function stored(extra: Partial<CoordinationState> = {}): CoordinationState {
  return { version: 1, revision: 0, groups: {}, asks: [], ...extra };
}

const project = (input: {
  sessions: CoordinationSessionFacts[];
  questions?: Map<string, PendingQuestion[]>;
  state?: CoordinationState;
}) => projectCoordination({ sessions: input.sessions, pendingQuestionsBySession: input.questions ?? new Map(), stored: input.state ?? stored(), now: NOW });

test("every session a group works on gets one row, and the ones nobody works on are left out", async () => {
  const board = project({
    sessions: [
      session("planning"),
      session("executing", { autonomous: true }),
      session("blocked", { runFailedAt: "2026-04-01T09:00:00.000Z" }),
      session("archived", { archived: true }),
      session("child", { parentId: "planning" }),
      session("bot-chat", { bot: "chief" }),
    ],
  });
  assert.deepEqual(board.groups.map((group) => group.group), ["hui"]);
  const rows = new Map(board.groups[0]!.sessions.map((row) => [row.sessionId, row.state]));
  assert.deepEqual([...rows.keys()].sort(), ["blocked", "executing", "planning"]);
  assert.equal(rows.get("planning"), "planning");
  assert.equal(rows.get("executing"), "executing");
  assert.equal(rows.get("blocked"), "blocked");
  // Blocked first, so what cannot move without the operator is at the top of the lane.
  assert.equal(board.groups[0]!.sessions[0]!.sessionId, "blocked");
});

test("a stored row lends the board what a chief knows, and a settled one keeps its state", async () => {
  const board = project({
    sessions: [session("s1"), session("s2"), session("s3")],
    state: stored({
      revision: 7,
      groups: {
        hui: {
          revision: 3,
          rows: {
            s1: storedRow("s1", { planSummary: "Split the store", dependsOn: ["s0"], files: ["server/coordination/store.ts"], contractRev: 2, appliedRev: 1, supervisorAttempts: 1, supervisorBudget: 4, lastSupervisorNote: "Asked once" }),
            s2: storedRow("s2", { state: "merged" }),
            s3: storedRow("s3", { state: "ready" }),
          },
          revisions: [{ seq: 1, statement: "Ship it", by: "operator", at: "2026-04-01T08:00:00.000Z", affectedSessionIds: ["s1"] }],
        },
      },
    }),
  });
  const rows = new Map(board.groups[0]!.sessions.map((row) => [row.sessionId, row]));
  const first = rows.get("s1")!;
  assert.equal(first.state, "planning");
  assert.equal(first.planSummary, "Split the store");
  assert.deepEqual(first.dependsOn, ["s0"]);
  assert.deepEqual(first.files, ["server/coordination/store.ts"]);
  assert.equal(first.contractRev, 2);
  assert.equal(first.appliedRev, 1);
  assert.equal(first.supervisorAttempts, 1);
  assert.equal(first.supervisorBudget, 4);
  assert.equal(first.lastSupervisorNote, "Asked once");
  assert.equal(rows.get("s2")!.state, "merged", "a chief who merged the work says so, and the row keeps it");
  assert.equal(rows.get("s3")!.state, "ready", "a row a chief marked ready is finished work");
  assert.equal(board.groups[0]!.revision, 3);
  assert.deepEqual(board.groups[0]!.revisions.map((rev) => rev.seq), [1]);
  assert.equal(board.revision, 7);
  // A row nobody wrote was written against the group's current contract.
  assert.equal(project({ sessions: [session("s3")], state: stored({ groups: { hui: { revision: 5, rows: {}, revisions: [] } } }) }).groups[0]!.sessions[0]!.contractRev, 5);
});

test("a session's own finished goal is what makes it ready, once nothing blocks it and no chief merged it", () => {
  const board = project({
    sessions: [
      session("finished", { goal: goal("complete") }),
      session("paused", { goal: goal("paused") }),
      session("no-goal"),
      session("blocked-finished", { goal: goal("complete"), runFailedAt: "2026-04-01T09:00:00.000Z" }),
      session("merged-finished", { goal: goal("complete") }),
    ],
    // A stored row that still says the session is executing does not outrank its own settled goal.
    state: stored({ groups: { hui: { revision: 0, rows: {
      finished: storedRow("finished", { state: "executing" }),
      "merged-finished": storedRow("merged-finished", { state: "merged" }),
    }, revisions: [] } } }),
  });
  const rows = new Map(board.groups[0]!.sessions.map((row) => [row.sessionId, row.state]));
  assert.equal(rows.get("finished"), "ready", "a completed goal is finished work awaiting its merge");
  assert.equal(rows.get("paused"), "planning", "a paused goal is the supervisor's to settle, so the row is derived as before");
  assert.equal(rows.get("no-goal"), "planning", "a session with no goal says nothing about being finished");
  assert.equal(rows.get("blocked-finished"), "blocked", "what cannot move without the operator comes before a finished goal");
  assert.equal(rows.get("merged-finished"), "merged", "a chief who merged the work still says so");
  assert.equal(board.counts.ready, 1, "only the session whose goal finished counts as ready");
  assert.equal(board.counts.inFlight, 2, "and the other two still move");
});

test("a live pending question becomes an ask, and the durable one it mirrors keeps what was recorded", async () => {
  const question: PendingQuestion = {
    id: "q1", method: "questionnaire", title: "Which database?",
    questions: [{ header: "Database", question: "Which database should this use?", input: "options", options: [
      { label: "Postgres", description: "The boring one" }, { label: "SQLite" },
    ] }],
  };
  const board = project({
    sessions: [session("s1", { autonomous: true, initialPrompt: "Add the shared status dashboard.\nMore detail.", progress: {
      markdown: "Writing the store.\nSecond line.", steps: [{ step: "Design", status: "completed" }, { step: "Write the store", status: "in_progress" }],
    } })],
    questions: new Map([["s1", [question]]]),
    state: stored({ asks: [durableAsk("q1", { state: "answered", answeredAt: "2026-04-01T11:00:00.000Z", answerOptionId: "0" })] }),
  });
  assert.equal(board.asks.length, 1, "one card, not two");
  const ask = board.asks[0]!;
  assert.equal(ask.state, "answered", "what the store recorded about the card wins");
  assert.equal(ask.answerOptionId, "0");
  // The session's own facts still describe it once the store knows nothing.
  const fresh = project({ sessions: [session("s1", { initialPrompt: "Add the dashboard." })], questions: new Map([["s1", [question]]]) });
  assert.deepEqual(fresh.asks[0], {
    id: "q1", sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: "Which database?",
    question: "Which database should this use?", originRequest: "Add the dashboard.",
    questionId: "q1",
    options: [{ id: "0", label: "Postgres", description: "The boring one" }, { id: "1", label: "SQLite" }],
    questions: [{
      header: "Database", question: "Which database should this use?", input: "options",
      options: [{ id: "0", label: "Postgres", description: "The boring one" }, { id: "1", label: "SQLite" }],
    }],
    freeText: true, evidence: [], state: "open", createdAt: NOW.toISOString(),
  });
  const described = project({ sessions: [session("s1", { initialPrompt: "Add the dashboard.\nSecond line.", progress: {
    markdown: "Writing the store.\nSecond line.", steps: [{ step: "Design", status: "completed" }, { step: "Write the store", status: "in_progress" }],
  } })], questions: new Map([["s1", [question]]]) }).asks[0]!;
  assert.equal(described.originRequest, "Add the dashboard.", "the first line only");
  assert.equal(described.blocks, "Write the store", "the step the card says it is on");
  assert.equal(described.why, "Writing the store.");
});

test("a session with a live card is blocked on it, and a card with no session is left out of the rows", async () => {
  const board = project({
    sessions: [session("s1")],
    state: stored({ groups: { hui: { revision: 0, rows: { s1: storedRow("s1", { state: "ready" }) }, revisions: [] } } }),
    questions: new Map([["s1", [{ id: "q1", method: "secret", title: "Stripe key", message: "Paste the test key" }]]]),
  });
  assert.equal(board.groups[0]!.sessions[0]!.state, "blocked", "waiting on the operator outranks a finished row");
  assert.equal(board.asks[0]!.kind, "secret");
  assert.equal(board.asks[0]!.question, "Paste the test key");
  assert.equal(board.asks[0]!.freeText, true);
  assert.deepEqual(board.counts, { needsYou: 1, openPlans: 0, openQuestions: 1, inFlight: 0, ready: 0 });
  // A question for a session the board does not draw (an archived one, or a child) is not shown.
  const orphan = project({ sessions: [session("s1", { archived: true })], questions: new Map([["s1", [{ id: "q1", method: "confirm", title: "Go?", message: "Go?" }]]]) });
  assert.deepEqual(orphan.asks, []);
  assert.deepEqual(orphan.groups, []);
});

test("a card draws every question of a questionnaire, each with its own options, and the first one is the ask's own", () => {
  const ask = liveAsk(session("s1"), {
    id: "q1", method: "questionnaire", title: "Scope",
    questions: [
      { header: "Scope", question: "How far should this go?", input: "options", options: [
        { label: "The store only", description: "Ship the file, leave the board alone" }, { label: "The board too" },
      ] },
      { header: "Naming", question: "What should the flag be called?", input: "text", multiSelect: false, options: [] },
    ],
  }, NOW);
  assert.deepEqual(ask.questions, [
    { header: "Scope", question: "How far should this go?", input: "options", options: [
      { id: "0", label: "The store only", description: "Ship the file, leave the board alone" }, { id: "1", label: "The board too" },
    ] },
    { header: "Naming", question: "What should the flag be called?", input: "text", options: [] },
  ]);
  assert.equal(ask.question, "How far should this go?", "the ask's own question stays the first one's");
  assert.deepEqual(ask.options.map((option) => option.label), ["The store only", "The board too"], "and so do its options");
  assert.equal(ask.freeText, true);
  // A multi-select question says so, and each question numbers its own options.
  const multi = liveAsk(session("s1"), {
    id: "q2", method: "questionnaire", title: "Tools",
    questions: [
      { header: "Tools", question: "Which may it use?", input: "options", multiSelect: true, options: [{ label: "bash" }, { label: "write" }] },
      { header: "Notes", question: "Anything else?", input: "text", options: [] },
    ],
  }, NOW);
  assert.deepEqual(multi.questions?.map((each) => [each.header, each.input, each.multiSelect]), [
    ["Tools", "options", true], ["Notes", "text", undefined],
  ]);
  assert.deepEqual(multi.questions?.[0]?.options, [{ id: "0", label: "bash" }, { id: "1", label: "write" }]);
  assert.deepEqual(multi.questions?.[1]?.options, []);
});

test("a slider's bounds and a text box's prompt reach the card, so it can check the number it is given", () => {
  const ask = liveAsk(session("s1"), {
    id: "q1", method: "questionnaire", title: "Budget",
    questions: [
      { header: "Budget", question: "How much may it spend?", input: "slider", multiSelect: false, options: [], min: 0, max: 100, step: 5, unit: "\u20ac" },
      { header: "Name", question: "What should it be called?", input: "text", multiSelect: false, options: [], placeholder: "A short name" },
    ],
  }, NOW);
  assert.deepEqual(ask.questions, [
    { header: "Budget", question: "How much may it spend?", input: "slider", options: [], min: 0, max: 100, step: 5, unit: "\u20ac" },
    { header: "Name", question: "What should it be called?", input: "text", options: [], placeholder: "A short name" },
  ], "a slider carries the range, the step and the unit its own card labels the answer with");
  // A question with no bounds of its own carries none: an options question checks its labels, not a range.
  const plains = liveAsk(session("s1"), {
    id: "q2", method: "questionnaire", title: "Pick",
    questions: [{ header: "Pick", question: "Pick one", input: "options", options: [{ label: "Slow" }, { label: "Fast" }] }],
  }, NOW);
  assert.deepEqual(Object.keys(plains.questions![0]!).sort(), ["header", "input", "options", "question"]);
});

test("a runtime's own options are drawn in order, and a confirm takes no typed answer", () => {
  const facts = session("s1");
  assert.deepEqual(liveAsk(facts, { id: "q1", method: "select", title: "Which", options: ["Alpha", "Beta"] }, NOW).options, [
    { id: "Alpha", label: "Alpha" }, { id: "Beta", label: "Beta" },
  ]);
  assert.equal(liveAsk(facts, { id: "q2", method: "confirm", title: "Proceed?", message: "Proceed?" }, NOW).freeText, false);
  const recommended = liveAsk(facts, {
    id: "q3", method: "questionnaire", title: "Pick",
    questions: [{ header: "Pick", question: "Pick one", input: "options", options: [{ label: "Slow" }, { label: "Fast" }] }],
  }, NOW);
  assert.deepEqual(recommended.options.map((option) => option.label), ["Slow", "Fast"]);
});

test("the counts say what still needs the operator and what is moving", () => {
  const asks: DurableAsk[] = [
    durableAsk("plan", { kind: "plan" }),
    durableAsk("question", { kind: "question" }),
    durableAsk("done", { state: "delivered" }),
  ];
  const rows = [
    storedRow("a", { state: "planning" }), storedRow("b", { state: "executing" }), storedRow("c", { state: "ready" }),
    storedRow("d", { state: "blocked" }), storedRow("e", { state: "merged" }),
  ];
  assert.deepEqual(coordinationCounts(asks, rows), { needsYou: 2, openPlans: 1, openQuestions: 1, inFlight: 2, ready: 1 });
});

test("the asks that still want the operator come first, newest first inside each half", () => {
  const ordered = orderAsks([
    durableAsk("old-open", { createdAt: "2026-04-01T08:00:00.000Z" }),
    durableAsk("settled", { createdAt: "2026-04-01T11:00:00.000Z", state: "delivered" }),
    durableAsk("new-open", { createdAt: "2026-04-01T10:00:00.000Z", state: "answered" }),
  ]);
  assert.deepEqual(ordered.map((ask) => ask.id), ["new-open", "old-open", "settled"]);
});

test("two groups keep their own rows, revisions and open asks, sorted by label", () => {
  const board = project({
    sessions: [session("s1", { group: "zeta" }), session("s2", { group: "alpha" })],
    state: stored({ asks: [durableAsk("a1", { group: "zeta" }), durableAsk("a2", { group: "alpha", state: "delivered" })] }),
  });
  assert.deepEqual(board.groups.map((group) => group.group), ["alpha", "zeta"]);
  assert.deepEqual(board.groups.map((group) => group.openAsks), [0, 1]);
  assert.deepEqual(board.groups.map((group) => group.sessions.length), [1, 1]);
});

test("asks whose session is archived or deleted are omitted from the board snapshot", () => {
  const board = project({
    sessions: [session("archived-one", { archived: true })],
    state: stored({ asks: [durableAsk("orphan", { sessionId: "deleted-one" }), durableAsk("archived-ask", { sessionId: "archived-one" })] }),
  });
  assert.deepEqual(board.asks, []);
  assert.equal(board.counts.needsYou, 0);
});

test("archiving a session hides its row and asks, and restoring it brings both back", () => {
  const state = stored({ asks: [durableAsk("a1", { sessionId: "s1" })] });
  const archived = project({ sessions: [session("s1", { archived: true })], state });
  assert.deepEqual(archived.asks, []);
  assert.deepEqual(archived.groups, []);
  assert.equal(archived.counts.needsYou, 0);

  const restored = project({ sessions: [session("s1", { archived: false })], state });
  assert.deepEqual(restored.asks.map((ask) => ask.id), ["a1"]);
  assert.equal(restored.groups[0]?.sessions[0]?.sessionId, "s1");
  assert.equal(restored.counts.needsYou, 1);
});

test("a state the gateway or a chief wrote stands, so a mode switch and a plan's approval reach the board at once", async () => {
  const { projectCoordination } = await import("./projection.ts");
  const facts = [{ id: "s1", title: "Parser rewrite", group: "hui", updatedAt: "2026-05-01T08:00:00.000Z" }];
  const stored = (state: "planning" | "executing" | "ready") => ({
    version: 1, revision: 1, asks: [],
    groups: { hui: { revision: 0, revisions: [], rows: { s1: { sessionId: "s1", title: "Parser rewrite", group: "hui", state, dependsOn: [], files: [], contractRev: 0, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 0, autoAnsweredCount: 0, driver: "operator", updatedAt: "2026-05-01T08:00:00.000Z" } } } },
  }) as never;
  const board = (state: "planning" | "executing" | "ready") => projectCoordination({ sessions: facts, pendingQuestionsBySession: new Map(), stored: stored(state) });
  assert.equal(board("executing").groups[0]!.sessions[0]!.state, "executing", "a session approved into executing says so before its record does");
  assert.equal(board("planning").groups[0]!.sessions[0]!.state, "planning", "and one switched off says planning");
  // A row a chief or the gateway settled as ready stands over what the facts would derive.
  assert.equal(board("ready").groups[0]!.sessions[0]!.state, "ready", "finished work the gateway recorded stays finished");
});

test("every row says who keeps it moving: the supervisor for an Autonomous session, the operator for anything else", () => {
  const board = project({
    sessions: [
      session("handed-off", { autonomous: true }),
      session("kept", { autonomous: false }),
      session("unknown-mode"),
    ],
    state: stored(),
  });
  const driver = (id: string) => board.groups.flatMap((group) => group.sessions).find((row) => row.sessionId === id)?.driver;
  assert.equal(driver("handed-off"), "supervisor");
  assert.equal(driver("kept"), "operator");
  assert.equal(driver("unknown-mode"), "operator", "a row whose mode nobody stated is the operator's");
});

test("a stored driver never overrides the session's own record", () => {
  // A row written while the session was Autonomous, then handed back to the operator: the projection re-derives it.
  const board = project({
    sessions: [session("kept", { autonomous: false })],
    state: stored({ groups: { hui: { revision: 0, revisions: [], rows: { kept: storedRow("kept", { state: "executing", driver: "supervisor" }) } } } }),
  });
  assert.equal(board.groups[0]!.sessions[0]!.driver, "operator");
});
