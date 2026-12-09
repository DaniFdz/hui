/** HUI's supervisor, tier 1: which model answers, and the two strict verdicts — including everything unreadable,
 * timed out or ambiguous, which is the decision that keeps the operator in charge. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { DEFAULT_SETTINGS, normalizeSettings } from "../hui-settings.ts";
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
  const question = await failing.question({ model: "fixture/mini", cwd: "/tmp", question: { title: "Which?", detail: "", options: [{ id: "0", label: "A" }] }, digest: "x" });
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
    model: "fixture/mini", cwd: "/tmp", digest: "Session: Add a cache",
    question: { title: "Which database?", detail: "The tests use one file.", options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }] },
  });
  assert.deepEqual(verdict, { verdict: "answer_technical", rationale: "sqlite is enough", optionId: "1" });
  assert.match(prompt, /Which database\?/u);
  assert.match(prompt, /The tests use one file\./u);
  assert.match(prompt, /- 0: Postgres\n- 1: SQLite/u);
  assert.match(prompt, /Digest:\nSession: Add a cache$/u);
});
