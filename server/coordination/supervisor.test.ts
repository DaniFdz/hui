/** HUI's supervisor: one pass over a stopped Autonomous session — the prefixed continuation it sends, the question it
 * answers itself, the durable card it raises instead, the counters a restart reads back, and the contract that keeps it
 * away from a bot's chat, a paused session and another session's stop. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import type { DurableAsk } from "../api/coordination.ts";
import type { SessionStatus } from "../api/sessions.ts";
import { normalizeSettings } from "../hui-settings.ts";
import { INTERRUPTED_RUN_PROMPT, interruptedRunPrompt } from "../sessions/interrupted-run.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import { CoordinationConflictError, CoordinationNotFoundError, CoordinationStore } from "./store.ts";
import { operatorOnlyHints, type GuardQuestion, type OperatorOnlyCategory } from "./supervisor-guards.ts";
import { questionVerdictFromAnswer, type QuestionVerdict, type StopJudgeRequest, type StopVerdict } from "./supervisor-judge.ts";
import { createSupervisor, supervisorArtifactHash, supervisorDigestText, type SupervisorDeps } from "./supervisor.ts";

const root = await mkdtemp(join(tmpdir(), "hui-supervisor-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const NOW = Date.parse("2026-05-01T12:00:00.000Z");
const TIME = "2026-05-01T11:00:00.000Z";

const record = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  id, title: `Session ${id}`, group: "hui", cwd: "/tmp/work", tool: "durable", createdAt: TIME, updatedAt: TIME,
  autonomous: true, ...extra,
});

/** A goal its session finished: the one fact that settles a session now that the board's stage is gone. */
const finishedGoal: SessionRecord["goal"] = {
  objective: "Fix the login bug", status: "complete", createdAt: TIME, updatedAt: TIME, continuations: 1,
};

let counter = 0;

type HarnessOptions = {
  records?: readonly SessionRecord[];
  statuses?: Record<string, SessionStatus>;
  watchers?: Record<string, readonly { state: string }[]>;
  subagents?: Record<string, readonly { status: string }[]>;
  questions?: Record<string, readonly GuardQuestion[]>;
  artifacts?: Record<string, string>;
  settings?: unknown;
  stop?: (request: StopJudgeRequest) => Promise<StopVerdict> | StopVerdict;
  question?: (request: {
    question: { title: string; detail: string; options: readonly { id: string; label: string }[] };
    hints: readonly OperatorOnlyCategory[];
  }) => Promise<QuestionVerdict> | QuestionVerdict;
  answerQuestion?: (id: string, questionId: string, body: Record<string, unknown>) => Promise<void>;
  prompt?: (id: string, text: string) => Promise<void>;
  ensure?: (record: SessionRecord) => boolean;
  isLive?: (id: string) => boolean;
  lastOperatorAt?: Record<string, number>;
  lastAssistant?: Record<string, string>;
  composerDraft?: Record<string, { at: number }>;
  groupSupervisorMode?: Record<string, "auto" | "rules-only" | "off">;
};

function harness(options: HarnessOptions = {}) {
  const store = new CoordinationStore({ file: join(root, `coordination-${counter += 1}.json`), now: () => new Date(NOW) });
  const prompted: Array<{ id: string; text: string; requestId: string }> = [];
  const answered: Array<{ id: string; questionId: string; body: Record<string, unknown> }> = [];
  const asked: StopJudgeRequest[] = [];
  const judgedQuestions: Array<{ title: string }> = [];
  const booted: string[] = [];
  let inFlight = 0;
  let peak = 0;
  const session = (id: string) => (options.records ?? []).find((each) => each.id === id);
  const deps: SupervisorDeps = {
    store,
    records: async () => options.records ?? [],
    status: (id) => options.statuses?.[id] ?? "idle",
    isLive: (id) => options.isLive?.(id) ?? false,
    ensure: (each) => {
      booted.push(each.id);
      return options.ensure?.(each) ?? true;
    },
    watchers: (id) => options.watchers?.[id] ?? [],
    subagents: (id) => options.subagents?.[id] ?? [],
    questions: (id) => options.questions?.[id] ?? [],
    hasComposerDraft: (id) => options.composerDraft?.[id],
    lastOperatorAt: (id) => options.lastOperatorAt?.[id],
    lastAssistant: (id) => options.lastAssistant?.[id],
    ...(options.groupSupervisorMode ? { groupSupervisorMode: async (group: string) => options.groupSupervisorMode?.[group] } : {}),
    artifactHash: (each) => supervisorArtifactHash({ lastReply: options.lastAssistant?.[each.id], activity: 1 }),
    prompt: async (id, text, requestId) => {
      prompted.push({ id, text, requestId });
      if (options.prompt) await options.prompt(id, text);
      (options.records ?? []).find((each) => each.id === id);
    },
    answerQuestion: async (id, questionId, body) => {
      answered.push({ id, questionId, body });
      if (options.answerQuestion) await options.answerQuestion(id, questionId, body);
    },
    runJudge: {
      stop: async (request) => {
        asked.push(request);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        try {
          return options.stop ? await options.stop(request) : { verdict: "continue", reason: "one test fails", nextStep: "fix the failing test" };
        } finally {
          inFlight -= 1;
        }
      },
      question: async (request) => {
        judgedQuestions.push({ title: request.question.title });
        return options.question ? options.question(request) : { verdict: "escalate_dashboard", rationale: "not sure" };
      },
    },
    settings: async () => normalizeSettings(options.settings ?? { models: { utility: "fixture/mini" } }),
    now: () => NOW,
  };
  const supervisor = createSupervisor(deps);
  const rows = async (group = "hui") => (await store.read()).groups[group]?.rows ?? {};
  const row = async (id: string, group = "hui") => (await rows(group))[id];
  return { supervisor, store, prompted, answered, asked, judgedQuestions, booted, row, rows, session, peak: () => peak };
}

const action = (steps: readonly { action: string }[]) => steps.map((step) => step.action);

test("a stopped Autonomous session is continued with one prefixed prompt, and the same stop never twice", async () => {
  const h = harness({ records: [record("s1")], lastAssistant: { s1: "The parser is half done." } });
  const first = await h.supervisor.scan();
  assert.deepEqual(action(first.steps), ["continued"]);
  assert.equal(h.prompted.length, 1);
  assert.equal(h.prompted[0]!.id, "s1");
  assert.match(h.prompted[0]!.text, /^\[Supervisor\] fix the failing test\n\nWhy: one test fails$/u);
  assert.match(h.prompted[0]!.requestId, /^supervisor:s1:[a-f0-9]{64}$/u, "one request id per session per stop");
  assert.equal(h.asked.length, 1, "one model call, on a compact digest");
  assert.match(h.asked[0]!.digest, /^Session: Session s1 \(hui\)\nStatus: idle/u);
  assert.match(h.asked[0]!.digest, /Last reply:\nThe parser is half done\.$/u);

  const stored = (await h.row("s1"))!;
  assert.equal(stored.supervisorAttempts, 1);
  assert.equal(stored.totalContinuations, 1);
  assert.equal(stored.noProgressStreak, 0, "the first continuation is the baseline");
  assert.equal(stored.lastArtifactHash, supervisorArtifactHash({ lastReply: "The parser is half done.", activity: 1 }));
  assert.equal(stored.lastSupervisorNote, "[Supervisor] Continued it: fix the failing test");
  assert.equal(stored.paused, undefined);

  // The same reply, the same status: nothing has changed, so HUI neither judges nor prompts again.
  const second = await h.supervisor.scan();
  assert.deepEqual(second.steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["unchanged"]);
  assert.equal(h.prompted.length, 1);
  assert.equal(h.asked.length, 1, "no second model call for facts already judged");
});

test("a session that says the same thing after two continuations escalates onto the dashboard", async () => {
  const h = harness({ records: [record("s1")], lastAssistant: { s1: "I could not get anywhere." } });
  await h.supervisor.scan();
  // Another reply that still changed no work: one more continuation, and the streak reaches one.
  await h.store.patchSessionRow("hui", (await h.row("s1"))!, { lastFingerprint: "another-stop" });
  await h.supervisor.scan();
  assert.equal((await h.row("s1"))!.noProgressStreak, 1);
  assert.equal((await h.row("s1"))!.totalContinuations, 2);
  await h.store.patchSessionRow("hui", (await h.row("s1"))!, { lastFingerprint: "a-third-stop" });
  const third = await h.supervisor.scan();
  assert.deepEqual(action(third.steps), ["continued"], "nothing was produced again, so the streak reaches two");
  assert.equal((await h.row("s1"))!.noProgressStreak, 2);
  await h.store.patchSessionRow("hui", (await h.row("s1"))!, { lastFingerprint: "a-fourth-stop" });
  const fourth = await h.supervisor.scan();
  assert.deepEqual(action(fourth.steps), ["escalated"]);
  assert.equal(h.prompted.length, 3, "the fourth pass raises a card instead of prompting");
  const stored = (await h.row("s1"))!;
  assert.equal(stored.paused, true);
  assert.match(stored.lastSupervisorNote ?? "", /^\[Supervisor\] Stopped driving it: 2 continuations in a row changed nothing\./u);
  const stalled = (await h.store.read()).asks.filter((ask) => ask.kind === "stalled");
  assert.equal(stalled.length, 1);
  assert.equal(stalled[0]!.state, "open");
  assert.equal(stalled[0]!.sessionId, "s1");
  assert.match(stalled[0]!.question, /^2 continuations in a row changed nothing\. What should it do next\?$/u);

  // A paused session is nobody's to continue, so the next pass leaves it entirely alone.
  const after = await h.supervisor.scan();
  assert.deepEqual(after.steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["paused"]);
  assert.equal((await h.store.read()).asks.filter((ask) => ask.kind === "stalled").length, 1, "one card per stalled stop");
});

test("a technical question is answered by HUI itself, delivered, counted and noted", async () => {
  const h = harness({
    records: [record("s1")],
    statuses: { s1: "waiting" },
    questions: { s1: [{ id: "q1", method: "questionnaire", title: "Which database?", questions: [{ header: "Database", question: "Which one?", options: ["Postgres", "SQLite"] }] }] },
    question: () => ({ verdict: "answer_technical", rationale: "the tests use one file", optionId: "1" }),
  });
  await h.store.raiseAsk({
    id: "q1", sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: "Which database?",
    question: "Which one?", options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }], freeText: true, evidence: [],
    state: "open", createdAt: TIME, questionId: "q1",
  });
  const outcome = await h.supervisor.scan();
  assert.deepEqual(action(outcome.steps), ["answered"]);
  assert.deepEqual(h.judgedQuestions, [{ title: "Which database?" }]);
  assert.deepEqual(h.answered, [{ id: "s1", questionId: "q1", body: { answers: [{ selected: ["SQLite"] }] } }]);
  assert.equal(h.prompted.length, 0, "an answered question continues the session by itself");
  const ask = (await h.store.read()).asks.find((each) => each.id === "q1")!;
  assert.equal(ask.state, "delivered");
  const stored = (await h.row("s1"))!;
  assert.equal(stored.autoAnsweredCount, 1);
  assert.equal(stored.lastSupervisorNote, "[Supervisor answered] SQLite");
});

test("a question that is the operator's own is never answered, and never continued past", async () => {
  const h = harness({
    records: [record("s1")],
    statuses: { s1: "waiting" },
    questions: { s1: [{ id: "q1", method: "secret", title: "The Stripe API key" }] },
    question: () => ({ verdict: "answer_technical", rationale: "it would", text: "sk_test" }),
  });
  const ask = {
    id: "q1", sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "secret" as const, title: "The Stripe API key",
    question: "The Stripe API key", options: [], freeText: true, evidence: [], state: "open" as const, createdAt: TIME, questionId: "q1",
  };
  await h.store.raiseAsk(ask);
  const outcome = await h.supervisor.scan();
  assert.deepEqual(outcome.steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["hard-question"]);
  assert.deepEqual(h.answered, []);
  assert.deepEqual(h.judgedQuestions, []);
  assert.equal(h.prompted.length, 0);
  assert.equal((await h.store.read()).asks.find((each) => each.id === "q1")!.state, "open", "it stays on the dashboard");
});

test("a questionnaire only the operator can fill in is never answered, while a one-question card of options still is", async () => {
  const h = harness({
    records: [record("s1"), record("s2"), record("s3")],
    statuses: { s1: "waiting", s2: "waiting", s3: "waiting" },
    questions: {
      // Two questions: the gateway's own answer carries one entry, and the session's `parseAnswers` wants one per
      // question, so answering it would write that refusal onto the operator's own card.
      s1: [{ id: "q1", method: "questionnaire", title: "Scope", questions: [
        { header: "Scope", question: "How far should this go?", options: ["The store only", "The board too"] },
        { header: "Naming", question: "What should the flag be called?", options: ["--dry-run", "--plan-only"] },
      ] }],
      // One question: exactly what HUI answers itself today.
      s2: [{ id: "q2", method: "questionnaire", title: "Which database?", questions: [{ header: "Database", question: "Which one?", options: ["Postgres", "SQLite"] }] }],
      // One question that offers nothing to pick, a slider or a long text: the gateway's answer names an option, so the
      // session would refuse it onto the operator's card just as it would the two-question one.
      s3: [{ id: "q3", method: "questionnaire", title: "Lanes", questions: [{ header: "Lanes", question: "How many lanes should the queue draw?", options: [] }] }],
    },
    question: () => ({ verdict: "answer_technical", rationale: "the tests use one file", optionId: "1" }),
  });
  const card = (id: string, sessionId: string, title: string) => ({
    id, sessionId, sessionTitle: `Session ${sessionId}`, group: "hui", kind: "question" as const, title,
    question: title, options: [], freeText: true, evidence: [], state: "open" as const, createdAt: TIME, questionId: id,
  });
  await h.store.raiseAsk(card("q1", "s1", "Scope"));
  await h.store.raiseAsk(card("q2", "s2", "Which database?"));
  await h.store.raiseAsk(card("q3", "s3", "Lanes"));

  const steps = new Map((await h.supervisor.scan()).steps.map((step) => [step.sessionId, step.action === "skipped" ? step.skip : step.action]));
  assert.equal(steps.get("s1"), "hard-question", "the operator's card is left where they already look");
  assert.equal(steps.get("s2"), "answered", "a one-question questionnaire of options is still HUI's to answer");
  assert.equal(steps.get("s3"), "hard-question", "and so is one question nothing can be picked for");
  assert.deepEqual(h.answered, [{ id: "s2", questionId: "q2", body: { answers: [{ selected: ["SQLite"] }] } }], "nothing is answered for the cards that are not HUI's");
  assert.deepEqual(h.judgedQuestions, [{ title: "Which database?" }], "and no model is asked about it either");
  const asks = (await h.store.read()).asks;
  const left = asks.find((each) => each.id === "q1")!;
  assert.equal(left.state, "open", "it stays on the dashboard for the operator");
  assert.equal(left.deliveryError, undefined, "and nothing is written onto it");
  const unanswered = asks.find((each) => each.id === "q3")!;
  assert.equal(unanswered.state, "open", "a question with nothing to pick waits for the operator too");
  assert.equal(unanswered.deliveryError, undefined, "with no refused answer written onto it");
  assert.equal(asks.find((each) => each.id === "q2")!.state, "delivered");
});

test("an operator-only stop raises one card and stops driving the session", async () => {
  const h = harness({
    records: [record("s1")],
    stop: () => ({ verdict: "ask_operator", reason: "the design is the operator's", title: "Which shape?", question: "A list or a board?", options: ["A list", "A board"] }),
  });
  const outcome = await h.supervisor.scan();
  assert.deepEqual(action(outcome.steps), ["asked"]);
  assert.equal(h.prompted.length, 0);
  const asks = (await h.store.read()).asks;
  assert.equal(asks.length, 1);
  assert.equal(asks[0]!.kind, "question");
  assert.equal(asks[0]!.title, "Which shape?");
  assert.equal(asks[0]!.question, "A list or a board?");
  assert.deepEqual(asks[0]!.options.map((option) => option.label), ["A list", "A board"]);
  assert.equal((await h.row("s1"))!.paused, true);
});

test("wait_external and done send nothing and leave a note the dashboard shows", async () => {
  const waiting = harness({ records: [record("s1")], stop: () => ({ verdict: "wait_external", reason: "the check is still running" }) });
  assert.deepEqual(action((await waiting.supervisor.scan()).steps), ["waiting"]);
  assert.equal(waiting.prompted.length, 0);
  assert.equal((await waiting.row("s1"))!.lastSupervisorNote, "[Supervisor] Waiting: the check is still running");
  assert.equal((await waiting.row("s1"))!.paused, undefined);

  const done = harness({
    records: [record("s1", {
      progress: { markdown: "The report is written.", steps: [{ step: "write the report", status: "completed" }] },
    })],
    stop: () => ({ verdict: "done", reason: "the report is written" }),
  });
  assert.deepEqual(action((await done.supervisor.scan()).steps), ["finished"]);
  assert.equal(done.prompted.length, 0);
  assert.equal((await done.row("s1"))!.paused, true, "a finished session is not driven again");
  assert.equal((await done.row("s1"))!.lastSupervisorNote, "[Supervisor] Finished: the report is written");
});

test("a done nothing in the digest proves is the operator's question, never a recorded success", async () => {
  const goal = { objective: "Fix the login bug", status: "active" as const, createdAt: TIME, updatedAt: TIME, continuations: 0 };
  // A session that says it is done, about work nothing in the digest can point at. The reply is the claim, not the
  // proof, so this is the case that used to settle as a success.
  const h = harness({
    records: [record("s1", { goal })],
    lastAssistant: { s1: "Everything is finished. The work is done." },
    stop: () => ({ verdict: "done", reason: "the work is finished" }),
  });
  assert.deepEqual(action((await h.supervisor.scan()).steps), ["asked"]);
  assert.equal(h.prompted.length, 0, "nothing is continued past a completion nobody can prove");
  const asks = await h.store.read().then((state) => state.asks);
  assert.equal(asks.length, 1);
  assert.equal(asks[0]!.kind, "question");
  assert.equal(asks[0]!.title, `"Session s1" finished without proof`);
  assert.match(asks[0]!.question, /^It says the work is done for "Fix the login bug", but it names no branch, no pull request and no completed step\./u);
  const stored = (await h.row("s1"))!;
  assert.equal(stored.paused, true, "the session stops being driven until the operator looks");
  assert.match(stored.lastSupervisorNote ?? "", /^\[Supervisor\] Asked you: it reports the work is done/u);

  // A branch is evidence, a pull request is evidence, and so is a plan whose every step is completed.
  const row = (values: { branch?: string; prLabel?: string }) => ({
    sessionId: "s1", title: "Session s1", group: "hui", state: "executing" as const, dependsOn: [] as string[], files: [] as string[],
    contractRev: 0, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 5, autoAnsweredCount: 0, driver: "supervisor" as const,
    updatedAt: TIME, ...values,
  });
  for (const [evidence, values] of [["a branch", { branch: "fix/login" }], ["a pull request", { prLabel: "#12" }]] as const) {
    const settled = harness({ records: [record("s1")], stop: () => ({ verdict: "done", reason: "the work is finished" }) });
    await settled.store.patchSessionRow("hui", row(values), {});
    assert.deepEqual(action((await settled.supervisor.scan()).steps), ["finished"], `${evidence} lets the work settle`);
  }
  const planned = harness({
    records: [record("s1", { progress: { markdown: "The form accepts a recovery code.", steps: [{ step: "the form", status: "completed" }] } })],
    stop: () => ({ verdict: "done", reason: "every step is completed" }),
  });
  assert.deepEqual(action((await planned.supervisor.scan()).steps), ["finished"]);
});

test("a question whose words name a merge reaches the judge with that hint, and a landing answer stays the operator's", async () => {
  const hints: string[][] = [];
  const landing = { id: "q1", method: "question", title: "Should I land this PR?", options: ["Yes", "No"] };
  const h = harness({
    records: [record("s1")],
    statuses: { s1: "waiting" },
    questions: { s1: [landing] },
    question: (request) => {
      hints.push(request.hints.map((category) => category.id));
      return questionVerdictFromAnswer('{"verdict":"answer_technical","rationale":"the diff is green","text":"Yes, land it."}', request.question.options);
    },
  });
  await h.store.raiseAsk({
    id: "q1", sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: landing.title,
    question: landing.title, options: [{ id: "0", label: "Yes" }, { id: "1", label: "No" }], freeText: true, evidence: [],
    state: "open", createdAt: TIME, questionId: "q1",
  });
  const outcome = await h.supervisor.scan();
  assert.deepEqual(hints, [["merge"]], "the judge is told what the question's words hinted at");
  assert.deepEqual(outcome.steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["hard-question"]);
  assert.deepEqual(h.answered, [], "the gateway does not answer it");
  const ask = (await h.store.read()).asks.find((each) => each.id === "q1")!;
  assert.equal(ask.state, "open", "the card stays where the operator already looks");
  assert.equal((await h.row("s1"))!.lastSupervisorNote, "[Supervisor] Left a question for you: merging a change is only yours to decide");
  assert.deepEqual(operatorOnlyHints(landing).map((category) => category.id), ["merge"]);
  // The same question is not judged again on the next sweep: it waits for the operator, it does not spend a model call.
  assert.deepEqual((await h.supervisor.scan()).steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["unchanged"]);
  assert.equal(hints.length, 1);
});

test("a run HUI lost is resumed mechanically, without a model call", async () => {
  const h = harness({
    records: [record("s1", { runStartedAt: TIME, runPrompt: "Fix the login bug" })],
    stop: () => {
      throw new Error("a lost run is never judged");
    },
  });
  const outcome = await h.supervisor.scan();
  assert.deepEqual(action(outcome.steps), ["resumed"]);
  assert.equal(h.prompted[0]!.text, `[Supervisor] ${interruptedRunPrompt("Fix the login bug")}`);
  assert.equal(h.asked.length, 0);
  // A run that failed and is retried is a resume too, and says so.
  const retried = harness({ records: [record("s1", { runFailedAt: TIME })] });
  const resumed = await retried.supervisor.scan();
  assert.deepEqual(resumed.steps.map((step) => (step.action === "resumed" ? [step.action, step.retry] : step.action)), [["resumed", true]]);
  assert.equal(retried.prompted[0]!.text, `[Supervisor] ${INTERRUPTED_RUN_PROMPT}`);
});

test("rules only never asks a model, and a gateway with no utility model asks nothing of one", async () => {
  const rules = harness({ records: [record("s1")], settings: { sessions: { supervisorMode: "rules-only" }, models: { utility: "fixture/mini" } } });
  assert.deepEqual((await rules.supervisor.scan()).steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["unchanged"]);
  assert.equal(rules.asked.length, 0);
  assert.equal(rules.prompted.length, 0);

  const bare = harness({ records: [record("s1")], settings: {} });
  await bare.supervisor.scan();
  assert.equal(bare.asked.length, 0);

  // Rules only still resumes a lost run: that one is mechanical.
  const lost = harness({ records: [record("s1", { runStartedAt: TIME })], settings: { sessions: { supervisorMode: "rules-only" } } });
  assert.deepEqual(action((await lost.supervisor.scan()).steps), ["resumed"]);

  // Per-group supervisorMode overrides the global setting: off skips even lost runs, auto enables the judge over global rules-only.
  const groupOff = harness({
    records: [record("s-off", { group: "Manual", runStartedAt: TIME })],
    settings: { sessions: { supervisorMode: "auto" }, models: { utility: "fixture/mini" } },
    groupSupervisorMode: { Manual: "off" },
  });
  assert.deepEqual((await groupOff.supervisor.scan()).steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["group-off"]);
  assert.equal(groupOff.prompted.length, 0);

  const groupAuto = harness({
    records: [record("s-auto", { group: "Fast" })],
    settings: { sessions: { supervisorMode: "rules-only" }, models: { utility: "fixture/mini" } },
    groupSupervisorMode: { Fast: "auto" },
  });
  assert.deepEqual(action((await groupAuto.supervisor.scan()).steps), ["continued"]);
  assert.equal(groupAuto.asked.length, 1);
});

test("a session a bot started, a child, an archived one and one whose goal is finished are never touched", async () => {
  const h = harness({
    records: [
      record("bot-chat", { bot: "chief-of-staff-hui" }),
      record("child", { parentId: "s1" }),
      record("archived", { archived: true }),
      record("done", { goal: finishedGoal }),
      record("paused-goal", { goal: { ...finishedGoal, status: "paused" } }),
      record("operator", { autonomous: false }),
      record("worker", { worker: "mac-mini" }),
    ],
  });
  const outcome = await h.supervisor.scan();
  // Only the sessions whose own goal is settled are looked at, and its own stop settles each.
  assert.deepEqual(outcome.steps.map((step) => [step.sessionId, step.action === "skipped" ? step.skip : step.action]), [["done", "goal-settled"], ["paused-goal", "goal-settled"]]);
  assert.equal(h.prompted.length, 0);
  assert.equal(h.asked.length, 0);
  assert.deepEqual(h.booted, []);
});

test("a gateway starting opens every Autonomous session it may drive, once each", async () => {
  const h = harness({
    records: [
      record("cold"), record("live"), record("paused"), record("worker", { worker: "mac-mini" }),
      record("done", { goal: finishedGoal }), record("child", { parentId: "cold" }),
    ],
    isLive: (id) => id === "live",
  });
  await h.store.patchSessionRow("hui", { sessionId: "paused", title: "Paused", group: "hui", state: "executing", dependsOn: [], files: [], contractRev: 0, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 5, autoAnsweredCount: 0, driver: "supervisor", updatedAt: TIME }, { paused: true });
  await h.supervisor.boot();
  assert.deepEqual(h.booted, ["cold"]);
});

test("the operator's control pauses, resumes and continues one session", async () => {
  const h = harness({ records: [record("s1")] });
  const paused = await h.supervisor.control("s1", "pause");
  assert.equal(paused.paused, true);
  assert.equal(paused.lastSupervisorNote, "[Supervisor] Paused by you.");
  assert.deepEqual((await h.supervisor.scan()).steps.map((step) => (step.action === "skipped" ? step.skip : step.action)), ["paused"]);

  const resumed = await h.supervisor.control("s1", "resume");
  assert.equal(resumed.paused, false);
  assert.equal(h.prompted.length, 1, "resuming drives it once, now");
  assert.match(h.prompted[0]!.text, /^\[Supervisor\] /u);
  const stored = (await h.row("s1"))!;
  assert.equal(stored.supervisorAttempts, 1);

  const forced = await h.supervisor.control("s1", "continue-now");
  assert.equal(forced.paused, false);
  assert.equal(h.prompted.length, 2, "continue-now judges the same stop again");

  await assert.rejects(() => h.supervisor.control("missing", "resume"), CoordinationNotFoundError);
  const ordinary = harness({ records: [record("s1", { autonomous: false })] });
  await assert.rejects(() => ordinary.supervisor.control("s1", "resume"), CoordinationConflictError);
  await assert.rejects(() => ordinary.supervisor.control("ghost", "resume"), CoordinationNotFoundError);
});

test("a run end judges that one session, and at most four sessions are judged at once", async () => {
  const ids = ["s1", "s2", "s3", "s4", "s5", "s6"];
  // Four verdicts wait for each other, so the fifth has to wait for one of them to finish.
  let arrived = 0;
  let release = () => {};
  const together = new Promise<void>((resolve) => { release = resolve; });
  const h = harness({
    records: ids.map((id) => record(id)),
    stop: async () => {
      arrived += 1;
      if (arrived === 4) release();
      await together;
      return { verdict: "continue", reason: "one test fails", nextStep: "fix the failing test" };
    },
  });
  const outcome = await h.supervisor.scan();
  assert.deepEqual(action(outcome.steps), ids.map(() => "continued"));
  assert.equal(h.peak(), 4, "MAX_CONCURRENT_AUTO_TURNS");

  const single = await h.supervisor.runEnded("s2");
  assert.deepEqual(action(single.steps), ["skipped"], "one session, and only that one");
  assert.equal((await h.supervisor.runEnded("ghost")).steps.length, 0);
});

test("a sweep takes back the cards their session moved on from, and writes once", async () => {
  const card = (id: string, sessionId: string, extra: Partial<DurableAsk> = {}): DurableAsk => ({
    id, sessionId, sessionTitle: `Session ${sessionId}`, group: "hui", kind: "question", title: "Which shape?",
    question: "A list or a board?", options: [], freeText: true, evidence: [], state: "open", createdAt: TIME, ...extra,
  });
  const movedOn = new Date(NOW - 60_000).toISOString();
  // Not drivable, so the sweep's only possible write is the one that settles a card.
  const h = harness({
    records: [
      record("shows-its-question", { autonomous: false }), record("shows-nothing", { autonomous: false }),
      record("ran-again", { autonomous: false, updatedAt: movedOn }), record("escalated", { autonomous: false }),
      record("escalated-ran-again", { autonomous: false, updatedAt: movedOn }),
    ],
    // What each open session shows right now: the first still waits on its question, the second has gone past it.
    questions: { "shows-its-question": [{ id: "q-shown" }] },
  });
  await h.store.raiseAsk(card("mirrored-question", "shows-nothing", { questionId: "q-gone" }));
  await h.store.raiseAsk(card("waiting-question", "shows-its-question", { questionId: "q-shown" }));
  await h.store.raiseAsk(card("stalled-card", "ran-again", { kind: "stalled" }));
  // The supervisor's own question card is raised after the stop settled, so the session shows no question for it: no
  // `questionId`, and only a later write to the record settles it.
  await h.store.raiseAsk(card("supervisor:escalated:question:0123456789ab", "escalated"));
  await h.store.raiseAsk(card("supervisor:escalated-ran-again:question:0123456789ab", "escalated-ran-again"));

  const before = await h.store.revision();
  assert.deepEqual((await h.supervisor.scan()).steps, [], "no session here is the supervisor's to drive");
  assert.equal(await h.store.revision(), before + 1, "three settled cards are one store write");
  const states = new Map((await h.store.read()).asks.map((ask) => [ask.id, ask.state]));
  assert.equal(states.get("mirrored-question"), "expired", "the session shows no such question");
  assert.equal(states.get("stalled-card"), "expired", "the session's record was written after the card");
  assert.equal(states.get("waiting-question"), "open", "the session still shows its own question");
  assert.equal(states.get("supervisor:escalated:question:0123456789ab"), "open", "a fresh escalation is the operator's to read");
  assert.equal(states.get("supervisor:escalated-ran-again:question:0123456789ab"), "expired", "the session's record was written after it");
});

test("a sweep that settles nothing writes nothing, and an answered card is never taken back", async () => {
  const h = harness({ records: [record("s1", { autonomous: false })] });
  const card = (id: string, extra: Partial<DurableAsk> = {}): DurableAsk => ({
    id, sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: "Which shape?",
    question: "A list or a board?", options: [], freeText: true, evidence: [], state: "open", createdAt: TIME, ...extra,
  });
  await h.store.raiseAsk(card("answered", { state: "answered" }));
  // An open card whose session has not moved on: it is the one that reaches the settle and comes back untouched.
  await h.store.raiseAsk(card("kept", { kind: "stalled" }));
  const before = await h.store.revision();
  assert.deepEqual((await h.supervisor.scan()).steps, []);
  assert.equal(await h.store.revision(), before, "an idle board does not redraw");
  const states = new Map((await h.store.read()).asks.map((ask) => [ask.id, ask.state]));
  assert.equal(states.get("answered"), "answered");
  assert.equal(states.get("kept"), "open");
});

test("a run end the operator stopped continues and prompts nothing", async () => {
  const h = harness({ records: [record("s1")], lastAssistant: { s1: "The parser is half done." } });
  assert.deepEqual((await h.supervisor.runEnded("s1", { stopped: true })).steps, []);
  assert.equal(h.prompted.length, 0);
  assert.equal(h.asked.length, 0);
  assert.equal(await h.row("s1"), undefined, "a stopped run writes nothing to the session");
});

test("a run end settles that session's cards seconds later, and nobody else's", async () => {
  const movedOn = new Date(NOW - 60_000).toISOString();
  const h = harness({
    records: [record("s1", { autonomous: false, updatedAt: movedOn }), record("s2", { autonomous: false, updatedAt: movedOn })],
    statuses: { s1: "idle", s2: "idle" },
  });
  const card = (id: string, sessionId: string): DurableAsk => ({
    id, sessionId, sessionTitle: `Session ${sessionId}`, group: "hui", kind: "stalled", title: "Stalled",
    question: "What next?", options: [], freeText: true, evidence: [], state: "open", createdAt: TIME,
  });
  await h.store.raiseAsk(card("s1-card", "s1"));
  await h.store.raiseAsk(card("s2-card", "s2"));

  assert.deepEqual((await h.supervisor.runEnded("s1")).steps, []);
  const states = new Map((await h.store.read()).asks.map((ask) => [ask.id, ask.state]));
  assert.equal(states.get("s1-card"), "expired");
  assert.equal(states.get("s2-card"), "open", "a run end is about one session only");
});

test("the digest is compact: the goal, the card's steps, the group, the git facts and a bounded reply", async () => {
  const long = "x".repeat(4_000);
  const digest = supervisorDigestText({
    title: "Fix the login bug", group: "hui", status: "idle",
    goal: "Make the login form accept a recovery code",
    progress: { summary: "The form accepts a recovery code.", steps: ["completed: the form", "in_progress: the check"] },
    groupRows: ["Other work — executing"],
    lastReply: long,
    branch: "fix/login",
    pullRequest: "#12",
    reason: "the last run failed",
  });
  assert.match(digest, /^Session: Fix the login bug \(hui\)\nStatus: idle$/mu);
  assert.match(digest, /Goal: Make the login form accept a recovery code/u);
  assert.match(digest, /Progress: The form accepts a recovery code\./u);
  assert.match(digest, /Plan:\n- completed: the form\n- in_progress: the check/u);
  assert.match(digest, /Git: fix\/login; #12/u);
  assert.match(digest, /Group:\n- Other work — executing/u);
  assert.match(digest, /Why it stopped: the last run failed/u);
  assert.ok(digest.includes("x".repeat(1_200)), "the reply is clipped, not dropped");
  assert.equal(digest.includes("x".repeat(1_201)), false);
  assert.equal(supervisorDigestText({ title: "Nothing yet", group: "hui", status: "idle", groupRows: [] }), "Session: Nothing yet (hui)\nStatus: idle");
});
