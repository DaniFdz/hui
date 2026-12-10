/** The status board's routes: what they publish, and the dual-mode answer that is committed before it is delivered — in
 * process to a session that still holds the question, as one prompt to a session that does not. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { AskAnswerResponse, AskListResponse, CoordinationError, CoordinationSnapshot, SupervisorControlResponse, type DurableAsk } from "../api/coordination.ts";
import type { RouteRequest } from "../http/route.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import type { CoordinationSessionRow } from "../api/coordination.ts";
import { liveAsk, type CoordinationSessionFacts, type PendingQuestion } from "../coordination/projection.ts";
import { Questionnaires } from "../agent-tools/questionnaires.ts";
import { CoordinationConflictError, CoordinationNotFoundError, CoordinationStore } from "../coordination/store.ts";
import { createCoordinationRoutes } from "./coordination.ts";

const root = await mkdtemp(join(tmpdir(), "hui-coordination-routes-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let counter = 0;
const newStore = () => new CoordinationStore({ file: join(root, `coordination-${counter += 1}.json`), now: () => new Date("2026-05-01T09:00:00.000Z") });

function request(method: string, path: string, body?: unknown): RouteRequest {
  return {
    method, path, query: new URLSearchParams(), headers: {},
    json: async () => body, bytes: async () => Buffer.alloc(0), stream: async function* () {}, signal: new AbortController().signal,
  };
}

type Answered = { sessionId: string; questionId: string; body: Record<string, unknown> };

function harness(options: {
  sessions?: CoordinationSessionFacts[];
  questions?: Record<string, PendingQuestion[]>;
  prompt?: (sessionId: string, prompt: string) => Promise<unknown>;
  supervised?: (sessionId: string, action: string) => Promise<CoordinationSessionRow>;
  /** What the session's own question route does with the body it is handed: its checks, and its refusals. */
  answerQuestion?: (sessionId: string, questionId: string, body: Record<string, unknown>) => Promise<void>;
} = {}) {
  const store = newStore();
  const answered: Answered[] = [];
  const prompted: Array<{ sessionId: string; prompt: string }> = [];
  const controlled: Array<{ sessionId: string; action: string }> = [];
  const sessions = options.sessions ?? [{ id: "s1", title: "Shared status", group: "hui", autonomous: true, updatedAt: "2026-05-01T08:00:00.000Z" }];
  const { handle } = createCoordinationRoutes({
    store,
    readSessions: async () => sessions,
    questions: (sessionId) => options.questions?.[sessionId] ?? [],
    answerQuestion: async (sessionId, questionId, body) => {
      answered.push({ sessionId, questionId, body });
      if (options.answerQuestion) await options.answerQuestion(sessionId, questionId, body);
    },
    prompt: async (sessionId, prompt) => {
      prompted.push({ sessionId, prompt });
      if (options.prompt) await options.prompt(sessionId, prompt);
      return { ok: true };
    },
    supervisor: async (sessionId, action) => {
      controlled.push({ sessionId, action });
      if (options.supervised) return options.supervised(sessionId, action);
      return { ...row(sessionId), paused: action === "pause" };
    },
  });
  return { handle, store, answered, prompted, controlled, sessions };
}

/** One session's row as the supervisor would leave it. */
const row = (sessionId: string, extra: Partial<CoordinationSessionRow> = {}): CoordinationSessionRow => ({
  sessionId, title: "Shared status", group: "hui", state: "executing", dependsOn: [], files: [], contractRev: 0,
  appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 5, autoAnsweredCount: 0, driver: "operator", updatedAt: "2026-05-01T09:00:00.000Z", ...extra,
});

const ask = (id: string, extra: Partial<DurableAsk> = {}): DurableAsk => ({
  id, sessionId: "s1", sessionTitle: "Shared status", group: "hui", kind: "plan", title: "Approve the plan",
  question: "Approve the plan?", options: [{ id: "approve", label: "Approve", recommended: true }, { id: "reject", label: "Send it back" }],
  freeText: true, evidence: [{ label: "3 tests pass" }], state: "open", createdAt: "2026-05-01T08:00:00.000Z",
  planMarkdown: "# Plan", planDigest: "digest-1", ...extra,
});

/** The session facts a live card is raised for, as the registry holds them. */
const FACTS: CoordinationSessionFacts = { id: "s1", title: "Shared status", group: "hui", updatedAt: "2026-05-01T08:00:00.000Z" };

/** A two-question questionnaire, as `ask_user_question` raises one. */
const SCOPE: PendingQuestion = {
  id: "q1", method: "questionnaire", title: "Scope",
  questions: [
    { header: "Scope", question: "How far should this go?", input: "options", multiSelect: false, options: [
      { label: "The store only", description: "Ship the file, leave the board alone" }, { label: "The board too" },
    ] },
    { header: "Naming", question: "What should the flag be called?", input: "options", multiSelect: false, options: [
      { label: "--dry-run" }, { label: "--plan-only" },
    ] },
  ],
};

/** The live card as the gateway raises it into the store (`services.ts`), so the ask the board draws is the one it drew. */
const raiseLive = (store: CoordinationStore, question: PendingQuestion = SCOPE) =>
  store.raiseAsk(liveAsk(FACTS, question, new Date("2026-05-01T08:00:00.000Z")));

test("the board publishes its groups, its asks and its counts", async () => {
  const { handle, store } = harness();
  await store.raiseAsk(ask("a1"));
  const snapshot = await handle(request("GET", "/__hui/coordination"));
  assert.equal(snapshot?.status, 200);
  expectSchema(CoordinationSnapshot, snapshot?.body);
  const board = snapshot!.body as { groups: Array<{ group: string; sessions: Array<{ state: string }> }>; asks: Array<{ id: string }>; counts: { needsYou: number } };
  assert.deepEqual(board.groups.map((group) => group.group), ["hui"]);
  assert.equal(board.groups[0]!.sessions[0]!.state, "blocked", "an open ask blocks its session on the board");
  assert.deepEqual(board.asks.map((one) => one.id), ["a1"]);
  assert.equal(board.counts.needsYou, 1);

  const listed = await handle(request("GET", "/__hui/asks"));
  assert.equal(listed?.status, 200);
  expectSchema(AskListResponse, listed?.body);
  assert.deepEqual((listed!.body as { asks: Array<{ id: string }> }).asks.map((one) => one.id), ["a1"]);

  assert.equal((await handle(request("POST", "/__hui/coordination")))?.status, 405);
  assert.equal((await handle(request("DELETE", "/__hui/asks")))?.status, 405);
  assert.equal(await handle(request("GET", "/__hui/something-else")), undefined);
});

test("answering a live question settles it in-process and marks the ask delivered", async () => {
  const { handle, store, answered, prompted } = harness({
    questions: { s1: [{ id: "q1", method: "questionnaire", title: "Which database?", questions: [{ header: "Database", question: "Which one?", options: [{ label: "Postgres" }, { label: "SQLite" }] }] }] },
  });
  await store.raiseAsk(ask("q1", { kind: "question", questionId: "q1" }));
  const response = await handle(request("POST", "/__hui/asks/q1/answer", { answers: [{ selected: ["Postgres"] }], requestId: "r1" }));
  assert.equal(response?.status, 200);
  expectSchema(AskAnswerResponse, response?.body);
  assert.deepEqual(answered, [{ sessionId: "s1", questionId: "q1", body: { answers: [{ selected: ["Postgres"] }] } }]);
  assert.deepEqual(prompted, [], "a live question is never also sent as a prompt");
  const settled = (response!.body as { ask: DurableAsk }).ask;
  assert.equal(settled.state, "delivered");
  assert.equal(settled.deliveredAt, "2026-05-01T09:00:00.000Z");
  assert.deepEqual(settled.answerAnswers, [{ selected: ["Postgres"] }], "the answer the card sent is kept with the card");

  // A resend of the same request is answered with the first outcome and delivers nothing again.
  const resent = await handle(request("POST", "/__hui/asks/q1/answer", { answers: [{ selected: ["Postgres"] }], requestId: "r1" }));
  assert.deepEqual((resent!.body as { ask: DurableAsk }).ask.state, "delivered");
  assert.equal(answered.length, 1);

  // A different answer to a delivered card is refused, and the questionnaire's own answer is part of what differs.
  const conflicting = await handle(request("POST", "/__hui/asks/q1/answer", { answers: [{ selected: ["SQLite"] }], requestId: "r2" }));
  assert.equal(conflicting?.status, 409);
  assert.match((conflicting!.body as { error: string }).error, /different answer/u);
  assert.equal(answered.length, 1, "a refused answer delivers nothing");
});

test("a card draws every question of its questionnaire, and the answer it sends carries one entry per question", async () => {
  const { handle, store, answered } = harness({ questions: { s1: [SCOPE] } });
  await raiseLive(store);

  const listed = await handle(request("GET", "/__hui/asks"));
  const card = (listed!.body as { asks: DurableAsk[] }).asks[0]!;
  assert.deepEqual(card.questions, [
    { header: "Scope", question: "How far should this go?", input: "options", options: [
      { id: "0", label: "The store only", description: "Ship the file, leave the board alone" }, { id: "1", label: "The board too" },
    ] },
    { header: "Naming", question: "What should the flag be called?", input: "options", options: [
      { id: "0", label: "--dry-run" }, { id: "1", label: "--plan-only" },
    ] },
  ], "the card draws both questions, each with its own options");
  assert.deepEqual(card.options.map((option) => option.label), ["The store only", "The board too"], "the ask's own options stay the first question's");

  // The answer a card composes from what it draws: one entry per question, the labels from that question's own options.
  const answers = card.questions!.map((each) => ({ selected: [each.options[0]!.label] }));
  const response = await handle(request("POST", "/__hui/asks/q1/answer", { answers, requestId: "r1" }));
  assert.equal(response?.status, 200);
  const settled = (response!.body as { ask: DurableAsk }).ask;
  assert.equal(settled.state, "delivered");
  assert.equal(answered.length, 1);
  const delivered = answered[0]!.body["answers"] as Array<{ selected: string[] }>;
  assert.equal(delivered.length, 2, "the session is handed one answer per question it asked");
  assert.deepEqual(delivered, [{ selected: ["The store only"] }, { selected: ["--dry-run"] }]);
  assert.equal(settled.deliveryError, undefined);
  assert.deepEqual(settled.answerAnswers, answers, "the answer is kept with the card, so a failed delivery can draw it back");
});

test("an answer whose entries do not match the questions is refused by the session, not papered over", async () => {
  const { handle, store, answered } = harness({
    questions: { s1: [SCOPE] },
    // The session's own check (`server/agent-tools/questionnaires.ts`, `parseAnswers`): one entry per question.
    answerQuestion: async (_sessionId, _questionId, body) => {
      const answers = body["answers"];
      if (!Array.isArray(answers) || answers.length !== SCOPE.questions!.length) throw new Error("Answer each question, or cancel.");
    },
  });
  await raiseLive(store);

  // A browser that drew one question sends one entry: the route forwards it as it is, so the session refuses it.
  const posted = [{ selected: ["The store only"] }];
  const response = await handle(request("POST", "/__hui/asks/q1/answer", { answers: posted, requestId: "r1" }));
  assert.equal(response?.status, 200);
  const refused = (response!.body as { ask: DurableAsk }).ask;
  assert.equal(refused.state, "answered", "the decision is committed, the card stays on the board");
  assert.equal(refused.deliveryError, "Answer each question, or cancel.");
  assert.equal((answered[0]!.body["answers"] as unknown[]).length, 1, "the route neither pads nor drops an entry");
  assert.deepEqual((await store.read()).asks[0]!.answerAnswers, posted, "what was committed is what the card would draw back");
});

test("the body a card composes is the one the session's own parser accepts", async () => {
  // The live tool call, exactly as `ask_user_question` makes it: one options question and one that takes typed words.
  const questionnaires = new Questionnaires();
  const settled = questionnaires.request("s1", { questions: [
    { header: "Scope", question: "How far should this go?", options: [{ label: "The store only" }, { label: "The board too" }] },
    { header: "Naming", question: "What should the flag be called?", input: "text", placeholder: "A short name" },
  ] });
  const live = questionnaires.questions("s1");
  assert.equal(live.length, 1, "the call is waiting on its card");
  const { handle, store } = harness({
    questions: { s1: live },
    // The session's own question route: the real `Questionnaires.answer`, which is the real `parseAnswers`.
    answerQuestion: async (sessionId, questionId, body) => {
      assert.equal(questionnaires.answer(sessionId, questionId, body), true, "the session holds this question");
    },
  });
  await raiseLive(store, live[0]!);

  const card = ((await handle(request("GET", "/__hui/asks")))!.body as { asks: DurableAsk[] }).asks[0]!;
  assert.deepEqual(card.questions?.map((each) => [each.header, each.input]), [["Scope", "options"], ["Naming", "text"]]);
  assert.equal(card.questions?.[1]?.placeholder, "A short name", "the text question carries what its field holds out for");

  // The body a card composes from what it draws: the label the operator saw, and the words they typed.
  const answers = card.questions!.map((each) => (each.input === "text" ? { selected: [], custom: "aurora" } : { selected: [each.options[0]!.label] }));
  assert.deepEqual(answers, [{ selected: ["The store only"] }, { selected: [], custom: "aurora" }]);
  const response = await handle(request("POST", `/__hui/asks/${card.id}/answer`, { answers, requestId: "r1" }));
  assert.equal(response?.status, 200);
  assert.equal((response!.body as { ask: DurableAsk }).ask.state, "delivered", "the session took the answer as it was sent");

  const result = await settled;
  assert.equal(result.cancelled, false, "the questionnaire settles answered, never cancelled");
  assert.deepEqual(result.answers.map((answer) => answer.header), ["Scope", "Naming"], "the session receives one answer per question it asked");
  assert.deepEqual(result.answers.map((answer) => answer.selected), [["The store only"], ["aurora"]]);
  assert.deepEqual((await store.read()).asks[0]!.answerAnswers, answers, "what the card sent is what it keeps");
});

test("a question the session no longer holds is delivered as one prompt naming the ask", async () => {
  const { handle, store, answered, prompted } = harness();
  // A plain decision, so this is the prompt path and never a plan's own approval.
  await store.raiseAsk(ask("a1", { kind: "decision" }));
  const response = await handle(request("POST", "/__hui/asks/a1/answer", { optionId: "approve", text: "Go ahead", requestId: "r1" }));
  assert.equal(response?.status, 200);
  assert.deepEqual(answered, []);
  assert.deepEqual(prompted, [{ sessionId: "s1", prompt: "[hui: answer a1] Approve the plan\n\nApprove\n\nGo ahead" }]);
  const settled = (response!.body as { ask: DurableAsk }).ask;
  assert.equal(settled.state, "delivered");
  assert.equal(settled.answerOptionId, "approve");
  assert.equal(settled.answerText, "Approve\n\nGo ahead");
});

test("an answer that could not be delivered stays on the board with the reason, and can be corrected", async () => {
  const { handle, store, prompted } = harness({ prompt: async () => { throw new Error("That session is still starting."); } });
  await store.raiseAsk(ask("a1"));
  const response = await handle(request("POST", "/__hui/asks/a1/answer", { optionId: "approve", requestId: "r1" }));
  assert.equal(response?.status, 200);
  const failed = (response!.body as { ask: DurableAsk }).ask;
  assert.equal(failed.state, "answered", "the decision is kept, the card stays open");
  assert.equal(failed.deliveryError, "That session is still starting.");
  assert.equal(prompted.length, 1);

  // The card is still the operator's: answering it again with another choice replaces the one that never landed.
  const correcting = harness({ prompt: async () => undefined });
  await correcting.store.raiseAsk(ask("a2"));
  await correcting.store.recordAnswer("a2", { optionId: "approve", requestId: "r1" });
  await correcting.store.markDeliveryError("a2", "That session is still starting.");
  const corrected = await correcting.handle(request("POST", "/__hui/asks/a2/answer", { optionId: "reject", requestId: "r2" }));
  assert.equal((corrected!.body as { ask: DurableAsk }).ask.state, "delivered");
  assert.equal((corrected!.body as { ask: DurableAsk }).ask.answerOptionId, "reject");
});

test("a stale plan, a second different answer and an unknown ask are refused", async () => {
  const { handle, store, prompted } = harness();
  await store.raiseAsk(ask("a1"));
  const stale = await handle(request("POST", "/__hui/asks/a1/answer", { optionId: "approve", requestId: "r1", expectedPlanDigest: "digest-2" }));
  assert.equal(stale?.status, 409);
  expectSchema(CoordinationError, stale?.body);
  assert.match((stale!.body as { error: string }).error, /plan changed/u);
  assert.deepEqual(prompted, [], "a refused answer delivers nothing");

  assert.equal((await handle(request("POST", "/__hui/asks/a1/answer", { optionId: "approve", requestId: "r2", expectedPlanDigest: "digest-1" })))?.status, 200);
  const conflicting = await handle(request("POST", "/__hui/asks/a1/answer", { optionId: "reject", requestId: "r3" }));
  assert.equal(conflicting?.status, 409);
  assert.match((conflicting!.body as { error: string }).error, /different answer/u);

  assert.equal((await handle(request("POST", "/__hui/asks/missing/answer", { optionId: "approve", requestId: "r4" })))?.status, 404);
});

test("an answer needs a request id and something to answer with", async () => {
  const { handle, store } = harness();
  await store.raiseAsk(ask("a1"));
  assert.equal((await handle(request("POST", "/__hui/asks/a1/answer", { optionId: "approve" })))?.status, 400);
  assert.equal((await handle(request("POST", "/__hui/asks/a1/answer", { requestId: "r1" })))?.status, 400);
  assert.match(((await handle(request("POST", "/__hui/asks/a1/answer", { requestId: "r1" })))!.body as { error: string }).error, /chosen option, typed text/u);
  const unreadable = await handle({ ...request("POST", "/__hui/asks/a1/answer"), json: async () => { throw new Error("bad json"); } });
  assert.equal(unreadable?.status, 400);
  assert.equal((await handle(request("GET", "/__hui/asks/a1/answer")))?.status, 405);
});

test("a malformed questionnaire answer is refused before anything is committed", async () => {
  const { handle, store } = harness({ questions: { s1: [SCOPE] } });
  await raiseLive(store);
  const malformed: Array<[unknown, RegExp]> = [
    ["nonsense", /answers must be an array/u],
    [["nonsense"], /answers\[0\] must be an object/u],
    [[{ selected: "The store only" }], /answers\[0\]\.selected must be a list/u],
    [[{ selected: [7] }], /answers\[0\]\.selected must be a list/u],
    [[{ selected: [], custom: 7 }], /answers\[0\]\.custom must be text/u],
  ];
  for (const [answers, expected] of malformed) {
    const response = await handle(request("POST", "/__hui/asks/q1/answer", { answers, requestId: "r1" }));
    assert.equal(response?.status, 400, JSON.stringify(answers));
    expectSchema(CoordinationError, response?.body);
    assert.match((response!.body as { error: string }).error, expected, JSON.stringify(answers));
  }
  const untouched = (await store.read()).asks[0]!;
  assert.equal(untouched.state, "open", "a refused body commits nothing");
  assert.equal(untouched.requestId, undefined);
  assert.equal(untouched.answerAnswers, undefined);

  // The same body with the entries a card really sends is taken.
  const valid = await handle(request("POST", "/__hui/asks/q1/answer", { answers: [{ selected: ["The store only"], custom: "a note" }, { selected: [] }], requestId: "r1" }));
  assert.equal(valid?.status, 200);
  assert.equal((valid!.body as { ask: DurableAsk }).ask.state, "delivered");
});

test("dismissing takes a card off the board once", async () => {
  const { handle, store } = harness();
  await store.raiseAsk(ask("a1"));
  const dismissed = await handle(request("POST", "/__hui/asks/a1/dismiss"));
  assert.equal(dismissed?.status, 200);
  expectSchema(AskAnswerResponse, dismissed?.body);
  assert.equal((dismissed!.body as { ask: DurableAsk }).ask.state, "dismissed");
  assert.equal(((await handle(request("POST", "/__hui/asks/a1/dismiss")))!.body as { ask: DurableAsk }).ask.state, "dismissed");
  assert.equal((await handle(request("POST", "/__hui/asks/missing/dismiss")))?.status, 404);
  assert.equal((await handle(request("GET", "/__hui/asks/a1/dismiss")))?.status, 405);
  assert.equal((await handle(request("POST", "/__hui/asks/a1/explode")))?.status, 405);
});

test("the operator pauses and resumes HUI's supervisor through one route", async () => {
  const { handle, controlled } = harness();
  const paused = await handle(request("POST", "/__hui/coordination/sessions/s1/supervisor", { action: "pause" }));
  assert.equal(paused?.status, 200);
  expectSchema(SupervisorControlResponse, paused?.body);
  assert.equal((paused!.body as { row: CoordinationSessionRow }).row.paused, true);
  const resumed = await handle(request("POST", "/__hui/coordination/sessions/s1/supervisor", { action: "resume" }));
  assert.equal((resumed!.body as { row: CoordinationSessionRow }).row.paused, false);
  await handle(request("POST", "/__hui/coordination/sessions/s1/supervisor", { action: "continue-now" }));
  assert.deepEqual(controlled, [
    { sessionId: "s1", action: "pause" }, { sessionId: "s1", action: "resume" }, { sessionId: "s1", action: "continue-now" },
  ]);

  const refused = await handle(request("POST", "/__hui/coordination/sessions/s1/supervisor", { action: "explode" }));
  assert.equal(refused?.status, 400);
  expectSchema(CoordinationError, refused?.body);
  assert.equal((await handle({ ...request("POST", "/__hui/coordination/sessions/s1/supervisor"), json: async () => { throw new Error("bad json"); } }))?.status, 400);
  assert.equal((await handle(request("GET", "/__hui/coordination/sessions/s1/supervisor")))?.status, 405);
});

test("a session the board does not draw raises no ask of its own", async () => {
  const { handle } = harness({
    sessions: [{ id: "s1", title: "Archived work", group: "hui", archived: true, updatedAt: "2026-05-01T08:00:00.000Z" }],
    questions: { s1: [{ id: "q1", method: "confirm", title: "Go?", message: "Go?" }] },
  });
  const listed = await handle(request("GET", "/__hui/asks"));
  assert.deepEqual((listed!.body as { asks: unknown[] }).asks, []);
});

test("a session HUI's supervisor cannot drive is refused, and one it does not know is not found", async () => {
  const { handle } = harness({
    supervised: async (sessionId) => {
      if (sessionId === "gone") throw new CoordinationNotFoundError("Unknown session: gone");
      throw new CoordinationConflictError("That session does not run Autonomous.");
    },
  });
  const unknown = await handle(request("POST", "/__hui/coordination/sessions/gone/supervisor", { action: "resume" }));
  assert.equal(unknown?.status, 404);
  expectSchema(CoordinationError, unknown?.body);
  const supervised = await handle(request("POST", "/__hui/coordination/sessions/s1/supervisor", { action: "resume" }));
  assert.equal(supervised?.status, 409);
  assert.match((supervised!.body as { error: string }).error, /does not run Autonomous/u);
});

test("an approval starts the work before the session is told, and a rejection sends the plan back", async () => {
  const handoffs: Array<{ sessionId: string; answer: string }> = [];
  const store = newStore();
  const prompted: Array<{ sessionId: string; prompt: string }> = [];
  const { handle } = createCoordinationRoutes({
    store,
    readSessions: async () => [{ id: "s1", title: "Parser rewrite", group: "hui", autonomous: false, updatedAt: "2026-05-01T08:00:00.000Z" }],
    questions: () => [],
    answerQuestion: async () => {},
    prompt: async (sessionId, prompt) => { prompted.push({ sessionId, prompt }); return { ok: true }; },
    supervisor: async (sessionId) => row(sessionId),
    onPlanAnswer: async (sessionId, answer) => { handoffs.push({ sessionId, answer }); },
  });
  await store.raiseAsk(ask("p1", { options: [{ id: "approve", label: "Approve", recommended: true }, { id: "reject", label: "Reject" }] }));

  const approved = await handle(request("POST", "/__hui/asks/p1/answer", { optionId: "approve", requestId: "r1" }));
  assert.equal(approved?.status, 200);
  assert.deepEqual(handoffs, [{ sessionId: "s1", answer: "approve" }], "the record changes before the message is delivered");
  assert.deepEqual(prompted, [{ sessionId: "s1", prompt: "[hui: plan approved] Execute the approved plan." }]);
  assert.equal((approved!.body as { ask: DurableAsk }).ask.state, "delivered");

  // A rejection sends the plan back with the operator's words, and starts nothing.
  await store.raiseAsk(ask("p2", { planDigest: "digest-2" }));
  const rejected = await handle(request("POST", "/__hui/asks/p2/answer", { optionId: "reject", text: "Keep the old flag name", requestId: "r2" }));
  assert.equal(rejected?.status, 200);
  assert.deepEqual(handoffs.map((each) => each.answer), ["approve", "reject"]);
  assert.deepEqual(prompted.at(-1), { sessionId: "s1", prompt: "[hui: plan rejected] Keep the old flag name" });

  // A card raised before the answer set changed still settles: its handoff id is read as an approval.
  await store.raiseAsk(ask("p3", { planDigest: "digest-3", options: [{ id: "approve-handoff", label: "Approve & hand off to Chief", recommended: true }] }));
  await handle(request("POST", "/__hui/asks/p3/answer", { optionId: "approve-handoff", requestId: "r3" }));
  assert.deepEqual(handoffs.map((each) => each.answer), ["approve", "reject", "approve"]);
  assert.deepEqual(prompted.at(-1), { sessionId: "s1", prompt: "[hui: plan approved] Execute the approved plan." });

  // Words with no option are the operator saying something else: delivered, nothing started.
  await store.raiseAsk(ask("p4", { planDigest: "digest-4" }));
  await handle(request("POST", "/__hui/asks/p4/answer", { text: "Wait for the schema change first", requestId: "r4" }));
  assert.equal(handoffs.length, 3, "typing words starts nothing");
  assert.match(prompted.at(-1)!.prompt, /^\[hui: answer p4\] Approve the plan\n\nWait for the schema change first/u);
});

test("a handoff that could not be written leaves the card on the board with the reason", async () => {
  const store = newStore();
  const prompted: string[] = [];
  const { handle } = createCoordinationRoutes({
    store,
    readSessions: async () => [{ id: "s1", title: "Parser rewrite", group: "hui", updatedAt: "2026-05-01T08:00:00.000Z" }],
    questions: () => [],
    answerQuestion: async () => {},
    prompt: async (_sessionId, prompt) => { prompted.push(prompt); return { ok: true }; },
    supervisor: async (sessionId) => row(sessionId),
    onPlanAnswer: async () => { throw new Error("HUI's session registry could not be written."); },
  });
  await store.raiseAsk(ask("p1", { options: [{ id: "approve-handoff", label: "Approve & hand off to Chief", recommended: true }] }));
  const refused = await handle(request("POST", "/__hui/asks/p1/answer", { optionId: "approve-handoff", requestId: "r1" }));
  assert.equal(refused?.status, 200);
  const card = (refused!.body as { ask: DurableAsk }).ask;
  assert.equal(card.state, "answered");
  assert.equal(card.deliveryError, "HUI's session registry could not be written.");
  assert.deepEqual(prompted, [], "the session is not told a handoff happened when it did not");
});
