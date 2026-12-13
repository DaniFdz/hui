/** HUI's supervisor, tier 1: which model answers, and the two strict verdicts — including everything unreadable,
 * timed out, ambiguous or about to take an action only the operator may take, which is the decision that keeps the
 * operator in charge. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { DEFAULT_SETTINGS, normalizeSettings } from "../hui-settings.ts";
import { OPERATOR_ONLY_CATEGORIES, operatorOnlyHints } from "./supervisor-guards.ts";
import {
  SUPERVISOR_JUDGE_TIMEOUT_MS, createSupervisorJudge, questionVerdictFromAnswer, stopVerdictFromAnswer,
  supervisorJudgeModel, supervisorMode,
} from "./supervisor-judge.ts";

const settings = (over: Record<string, unknown>) => normalizeSettings(over);

test("the operator chooses between a model's judgment and HUI's own rules", () => {
  assert.equal(supervisorMode(DEFAULT_SETTINGS), "auto");
  assert.equal(supervisorMode(settings({ sessions: { supervisorMode: "rules-only" } })), "rules-only");
  assert.equal(supervisorMode(settings({ sessions: { supervisorMode: "whatever" } })), "auto", "an unknown value is the gateway's own default");
  assert.equal(supervisorJudgeModel(DEFAULT_SETTINGS), undefined, "no utility model, no verdict");
  assert.equal(supervisorJudgeModel(settings({ models: { utility: "openai/gpt-mini" } })), "openai/gpt-mini");
  assert.equal(supervisorJudgeModel(settings({ sessions: { supervisorMode: "rules-only" }, models: { utility: "openai/gpt-mini" } })), undefined);
});

test("the supervisor route wins over the utility model, and one without a model is not a route", () => {
  const routed = settings({ models: { utility: "openai/gpt-mini", routes: [{ name: "supervisor", description: "", model: "anthropic/claude-haiku" }] } });
  assert.equal(supervisorJudgeModel(routed), "anthropic/claude-haiku");
  const inheriting = settings({ models: { utility: "openai/gpt-mini", routes: [{ name: "supervisor", description: "", model: "" }] } });
  assert.equal(supervisorJudgeModel(inheriting), "openai/gpt-mini", "a route with no model of its own falls back to the utility one");
  const other = settings({ models: { utility: "openai/gpt-mini", routes: [{ name: "worker", description: "", model: "anthropic/claude-haiku" }] } });
  assert.equal(supervisorJudgeModel(other), "openai/gpt-mini", "another route is not the supervisor's");
});

test("a stop verdict is read from a bare object, a fence or a sentence before it", () => {
  assert.deepEqual(stopVerdictFromAnswer('{"verdict":"continue","reason":"the tests fail","nextStep":"fix the failing test"}'), {
    verdict: "continue", reason: "the tests fail", nextStep: "fix the failing test",
  });
  assert.deepEqual(stopVerdictFromAnswer('Here it is:\n```json\n{"verdict":"wait_external","reason":"the check is running"}\n```'), {
    verdict: "wait_external", reason: "the check is running",
  });
  assert.deepEqual(stopVerdictFromAnswer('{"verdict":"ask_operator","reason":"it needs a decision","title":"Pick one","question":"Which?","options":["a","b","c","d","e"]}'), {
    verdict: "ask_operator", reason: "it needs a decision", title: "Pick one", question: "Which?", options: ["a", "b", "c", "d"],
  });
  assert.deepEqual(stopVerdictFromAnswer('{"verdict":"done","reason":"the report is written"}'), { verdict: "done", reason: "the report is written" });
});

test("a stop verdict that cannot be acted on asks the operator, never continues", () => {
  // A continuation with no next step would be the generic "continue" this supervisor never sends.
  assert.equal(stopVerdictFromAnswer('{"verdict":"continue","reason":"go on"}').verdict, "ask_operator");
  for (const answer of ["", "not json", '{"verdict":"explode"}', '{"verdict":"continue"}', "{}", '{"verdict":"wait_external"}']) {
    const verdict = stopVerdictFromAnswer(answer);
    assert.notEqual(verdict.verdict, "continue", answer);
  }
  assert.deepEqual(stopVerdictFromAnswer('{"verdict":"wait_external"}'), { verdict: "wait_external", reason: "it waits on something outside HUI" });
});

test("a question verdict answers only with an option the card draws or text of its own", () => {
  const options = [{ id: "0" }, { id: "1" }];
  assert.deepEqual(questionVerdictFromAnswer('{"verdict":"answer_technical","rationale":"either works","optionId":"1"}', options), {
    verdict: "answer_technical", rationale: "either works", optionId: "1",
  });
  assert.deepEqual(questionVerdictFromAnswer('{"verdict":"answer_technical","rationale":"named","text":"use vitest"}', options), {
    verdict: "answer_technical", rationale: "named", text: "use vitest",
  });
  // An answer nobody can deliver escalates, and so does everything else.
  for (const answer of [
    '{"verdict":"answer_technical","rationale":"a guess","optionId":"7"}',
    '{"verdict":"answer_technical","rationale":"silent"}',
    '{"verdict":"answer_technical"}',
    '{"verdict":"escalate_dashboard","rationale":"it is a product call"}',
    "nonsense",
    "",
  ]) {
    assert.equal(questionVerdictFromAnswer(answer, options).verdict, "escalate_dashboard", answer);
  }
});

test("a judge that cannot answer fails closed, and one that answers is read strictly", async () => {
  const prompts: string[] = [];
  const judge = createSupervisorJudge({
    run: async (options) => {
      prompts.push(options.prompt);
      return '{"verdict":"continue","reason":"one test fails","nextStep":"fix the failing test"}';
    },
  });
  assert.deepEqual(await judge.stop({ model: "fixture/mini", cwd: "/tmp", digest: "Session: Fix the login bug" }), {
    verdict: "continue", reason: "one test fails", nextStep: "fix the failing test",
  });
  assert.match(prompts[0]!, /Digest:\nSession: Fix the login bug$/u);

  const failing = createSupervisorJudge({ run: async () => { throw new Error(`timed out after ${SUPERVISOR_JUDGE_TIMEOUT_MS} ms`); } });
  const stop = await failing.stop({ model: "fixture/mini", cwd: "/tmp", digest: "x" });
  assert.equal(stop.verdict, "ask_operator");
  assert.match((stop as { reason: string }).reason, /did not answer/u);
  const question = await failing.question({ model: "fixture/mini", cwd: "/tmp", question: { title: "Which?", detail: "", options: [{ id: "0", label: "A" }] }, hints: [], digest: "x" });
  assert.equal(question.verdict, "escalate_dashboard");
});

test("a question prompt carries the options by id, so a verdict can name one", async () => {
  let prompt = "";
  const judge = createSupervisorJudge({
    run: async (options) => {
      prompt = options.prompt;
      return '{"verdict":"answer_technical","rationale":"sqlite is enough","optionId":"1"}';
    },
  });
  const verdict = await judge.question({
    model: "fixture/mini", cwd: "/tmp", digest: "Session: Add a cache", hints: [],
    question: { title: "Which database?", detail: "The tests use one file.", options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }] },
  });
  assert.deepEqual(verdict, { verdict: "answer_technical", rationale: "sqlite is enough", optionId: "1" });
  assert.match(prompt, /Which database\?/u);
  assert.match(prompt, /The tests use one file\./u);
  assert.match(prompt, /- 0: Postgres\n- 1: SQLite/u);
  assert.match(prompt, /Digest:\nSession: Add a cache$/u);
});

test("a verdict that would take an operator-only action is refused, and a technical one is not", () => {
  // The question's own words name no category: "land" is the merge, and the gateway never answers a merge.
  const options = [{ id: "0" }, { id: "1" }];
  assert.deepEqual(questionVerdictFromAnswer('{"verdict":"answer_technical","rationale":"the diff is green","text":"Yes, land it."}', options), {
    verdict: "escalate_dashboard", rationale: "merging a change is only yours to decide",
  });
  // A next step that takes one is the operator's card: that prompt is never sent.
  assert.deepEqual(stopVerdictFromAnswer('{"verdict":"continue","reason":"the diff is green","nextStep":"Squash and merge the pull request."}'), {
    verdict: "ask_operator",
    reason: "the next step is merging a change, which only you may decide",
    question: "Squash and merge the pull request.",
  });
  assert.equal(questionVerdictFromAnswer('{"verdict":"answer_technical","rationale":"it is simple","text":"Deploy it to production now."}').verdict, "escalate_dashboard");
  // The text is delivered beside a chosen option too, so it is refused whichever shape the answer took.
  assert.deepEqual(questionVerdictFromAnswer('{"verdict":"answer_technical","rationale":"either","optionId":"1","text":"then merge it"}', options), {
    verdict: "escalate_dashboard", rationale: "merging a change is only yours to decide",
  });
  // An answer the gateway may give stays one.
  assert.deepEqual(questionVerdictFromAnswer('{"verdict":"answer_technical","rationale":"std lib","text":"use node:test"}'), {
    verdict: "answer_technical", rationale: "std lib", text: "use node:test",
  });
});

test("both prompts state the operator-only actions from the one list, and a question's hints reach its prompt", async () => {
  const prompts: string[] = [];
  const judge = createSupervisorJudge({
    run: async (options) => {
      prompts.push(options.prompt);
      return prompts.length === 1
        ? '{"verdict":"wait_external","reason":"a check is running"}'
        : '{"verdict":"escalate_dashboard","rationale":"not mine"}';
    },
  });
  await judge.stop({ model: "fixture/mini", cwd: "/tmp", digest: "Session: Session s1 (hui)" });
  await judge.question({
    model: "fixture/mini", cwd: "/tmp", digest: "Session: Session s1 (hui)",
    question: { title: "Should I land this PR?", detail: "", options: [{ id: "0", label: "Yes" }, { id: "1", label: "No" }] },
    hints: operatorOnlyHints({ id: "q", method: "question", title: "Should I land this PR?" }),
  });
  for (const category of OPERATOR_ONLY_CATEGORIES) {
    assert.match(prompts[0]!, new RegExp(`^- ${category.label}$`, "mu"), `the stop prompt names ${category.id}`);
    assert.match(prompts[1]!, new RegExp(`^- ${category.label}$`, "mu"), `the question prompt names ${category.id}`);
  }
  assert.match(prompts[1]!, /hint at: merging a change\./u);
  assert.match(prompts[1]!, /demonstrably local and recoverable/u);
  assert.doesNotMatch(prompts[0]!, /hint at:/u, "a stop has no question to hint at");
});

/** The shape `runPiUtilityPrompt` rejects with when nothing came back and the same request could succeed. */
const gaveNothing = (message = "The utility model timed out.") => Object.assign(new Error(message), { retryable: true });

test("a judgement that came back with nothing is asked once more before the operator is asked", async () => {
  const prompts: string[] = [];
  const judge = createSupervisorJudge({
    run: async (options) => {
      prompts.push(options.prompt);
      if (prompts.length === 1) throw gaveNothing();
      return '{"verdict":"continue","reason":"one test fails","nextStep":"fix the failing test"}';
    },
  });
  assert.deepEqual(await judge.stop({ model: "fixture/mini", cwd: "/tmp", digest: "Session: Fix the login bug" }), {
    verdict: "continue", reason: "one test fails", nextStep: "fix the failing test",
  });
  assert.equal(prompts.length, 2, "a timed-out judgement gets a second attempt");
  assert.equal(prompts[0], prompts[1], "the retry sends the same digest");

  const questionPrompts: string[] = [];
  const questioning = createSupervisorJudge({
    run: async (options) => {
      questionPrompts.push(options.prompt);
      if (questionPrompts.length === 1) throw gaveNothing("The utility model returned no answer after 25s.");
      return '{"verdict":"answer_technical","rationale":"sqlite is enough","optionId":"1"}';
    },
  });
  const answered = await questioning.question({
    model: "fixture/mini", cwd: "/tmp", digest: "Session: Add a cache", hints: [],
    question: { title: "Which database?", detail: "The tests use one file.", options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }] },
  });
  assert.deepEqual(answered, { verdict: "answer_technical", rationale: "sqlite is enough", optionId: "1" });
  assert.equal(questionPrompts.length, 2, "the question a session stopped on is retried the same way");
});

test("a judgement that came back with nothing twice asks the operator, and another failure asks at once", async () => {
  let attempts = 0;
  const stalled = createSupervisorJudge({
    run: async () => {
      attempts += 1;
      throw gaveNothing();
    },
  });
  const stop = await stalled.stop({ model: "fixture/mini", cwd: "/tmp", digest: "x" });
  assert.equal(stop.verdict, "ask_operator", "a provider that stalls twice still keeps the operator in charge");
  assert.match((stop as { reason: string }).reason, /did not answer \(The utility model timed out\.\)/u);
  assert.equal(attempts, 2, "two attempts, then the card");

  // A refusal or a rejected key fails the same way however often it is asked, so it is asked once.
  const refused: string[] = [];
  const judge = createSupervisorJudge({
    run: async (options) => {
      refused.push(options.prompt);
      throw new Error("401 unauthorized");
    },
  });
  const once = await judge.stop({ model: "fixture/mini", cwd: "/tmp", digest: "x" });
  assert.equal(once.verdict, "ask_operator");
  assert.match((once as { reason: string }).reason, /401 unauthorized/u);
  assert.equal(refused.length, 1, "a failure nothing marks retryable is not asked again");
});
