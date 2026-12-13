/** HUI's supervisor, tier 0: every gate that keeps it out of a session, the one question it may never answer and the
 * operator-only actions it hands to tier 1 as hints, and the three places it stops trying — all decided with no model, no
 * transcript and no turn. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { INTERRUPTED_RUN_PROMPT, interruptedRunPrompt } from "../sessions/interrupted-run.ts";
import {
  COMPOSER_DRAFT_TTL_MS, MAX_SESSION_CONTINUATIONS, MAX_STALL_CONTINUATIONS, NO_PROGRESS_ESCALATE_STREAK,
  OPERATOR_COOLDOWN_MS, OPERATOR_ONLY_CATEGORIES, classifyStop, isAbsoluteQuestion, isOperatorOnlyQuestion,
  operatorOnlyCategoriesIn, operatorOnlyHints, progressAfterContinuation, type StopFacts,
} from "./supervisor-guards.ts";

const NOW = Date.parse("2026-05-01T12:00:00.000Z");

const facts = (over: Partial<StopFacts> = {}): StopFacts => ({
  autonomous: true, archived: false, botChat: false, subagent: false, planning: false, paused: false,
  status: "idle", queued: 0, runningWatchers: 0, workingSubagents: 0, openAbsoluteQuestions: 0,
  fingerprint: "stop-1", artifactHash: "work-1", stallAttempts: 0, totalContinuations: 0, noProgressStreak: 0,
  interrupted: false, retryableFailure: false, groupSupervisorOff: false, ...over,
});

test("a credential and a plan are absolute, and every other operator-only action is a hint tier 1 answers for", () => {
  // The two shapes the gateway holds: a live question's method, and an ask's kind.
  assert.equal(isAbsoluteQuestion({ id: "q", method: "secret", title: "API key" }), true);
  assert.equal(isAbsoluteQuestion({ id: "a", kind: "secret", title: "Token" }), true);
  assert.equal(isAbsoluteQuestion({ id: "a", kind: "plan", title: "Approve the plan" }), true);
  for (const text of [
    "Shall I merge it?", "Ready to deploy", "Delete the branch?", "Force-push to main",
    "Publish the release", "Run this in production", "Which credentials should I use",
    "The billing account", "DROP TABLE users", "rm -rf the folder",
  ]) {
    assert.ok(operatorOnlyHints({ id: "q", method: "question", title: text }).length > 0, text);
    assert.equal(isAbsoluteQuestion({ id: "q", method: "question", title: text }), false, `${text} is a hint, not a rule of its own`);
  }
  for (const text of [
    "Is this UX clear?", "A UI preference question", "A product decision I cannot make",
    "Which design do you prefer?", "Which approach do you prefer?", "This needs owner approval",
  ]) {
    assert.deepEqual(operatorOnlyHints({ id: "q", method: "question", message: text }).map((category) => category.id), ["taste"], text);
  }
  // The words count wherever a question keeps them: an option's label and a questionnaire's own question.
  assert.deepEqual(operatorOnlyHints({ id: "q", method: "question", title: "Next?", options: ["Deploy now", "Later"] }).map((category) => category.id), ["deploy"]);
  assert.deepEqual(operatorOnlyHints({ id: "q", method: "questionnaire", title: "Pick", questions: [{ header: "Ship", question: "Merge or not?", options: ["Yes"] }] }).map((category) => category.id), ["merge"]);
  // A technical question reaches for none of them: the gateway may answer it.
  for (const question of [
    { id: "q", method: "question", title: "Which test runner?", options: ["vitest", "node:test"] },
    { id: "q", method: "questionnaire", title: "Style", questions: [{ header: "Naming", question: "camelCase or snake_case?", options: ["camelCase"] }] },
    { id: "q", method: "confirm", title: "Retry the flaky check?" },
    { id: "a", kind: "question", title: "Which fixture should the test use?" },
  ]) {
    assert.deepEqual(operatorOnlyHints(question), [], question.title);
    assert.equal(isAbsoluteQuestion(question), false, question.title);
  }
});

test("every state that is somebody else's decision leaves the session alone", () => {
  const skips: Array<[Partial<StopFacts>, string]> = [
    [{ autonomous: false }, "not-autonomous"],
    [{ planning: true }, "planning"],
    [{ paused: true }, "paused"],
    [{ archived: true }, "archived"],
    [{ botChat: true }, "bot-chat"],
    [{ subagent: true }, "subagent"],
    [{ goalStatus: "complete" }, "goal-settled"],
    [{ goalStatus: "paused" }, "goal-settled"],
    ...["starting", "running", "reconnecting", "disconnected"].map((status) => [{ status }, "active-turn"] as [Partial<StopFacts>, string]),
    [{ queued: 1 }, "queued"],
    [{ runningWatchers: 1 }, "watcher-running"],
    [{ workingSubagents: 1 }, "subagent-working"],
    [{ openAbsoluteQuestions: 1 }, "hard-question"],
  ];
  for (const [over, skip] of skips) assert.deepEqual(classifyStop(facts(over), NOW), { kind: "skip", skip }, JSON.stringify(over));
  // An idle, Autonomous, unfinished session with nothing else known is HUI's to look at.
  assert.deepEqual(classifyStop(facts(), NOW), { kind: "triage-stop" });
});

test("a draft the operator is typing in is left for ten minutes, and their last word for one", () => {
  assert.deepEqual(classifyStop(facts({ composerDraftAt: NOW - COMPOSER_DRAFT_TTL_MS + 1_000 }), NOW), { kind: "skip", skip: "composer-draft" });
  assert.deepEqual(classifyStop(facts({ composerDraftAt: NOW - COMPOSER_DRAFT_TTL_MS }), NOW), { kind: "triage-stop" }, "an abandoned draft stops counting");
  assert.deepEqual(classifyStop(facts({ lastOperatorAt: NOW - OPERATOR_COOLDOWN_MS + 1_000 }), NOW), { kind: "skip", skip: "operator-cooldown" });
  assert.deepEqual(classifyStop(facts({ lastOperatorAt: NOW - OPERATOR_COOLDOWN_MS }), NOW), { kind: "triage-stop" });
});

test("an open technical question is the reason the session stopped, and a credential or a plan is not", () => {
  const question = { id: "q1", method: "question", title: "Which runner?", options: ["vitest"] };
  assert.deepEqual(classifyStop(facts({ question, status: "waiting" }), NOW), { kind: "triage-question", question, hints: [] });
  assert.deepEqual(classifyStop(facts({ question: { id: "q2", method: "secret", title: "API key" }, status: "waiting" }), NOW), { kind: "triage-stop" });
  // A question is never answered while the operator is still typing: the cooldown settles first.
  assert.deepEqual(classifyStop(facts({ question, status: "waiting", lastOperatorAt: NOW - 1_000 }), NOW), { kind: "skip", skip: "operator-cooldown" });
});

test("an operator-only word is the judge's to weigh, not a verdict tier 0 has already reached", () => {
  // The merge this asks about is the operator's, and the question says "land", not "merge".
  const landing = { id: "q1", method: "question", title: "Should I land this PR?", options: ["Yes", "No"] };
  const merge = operatorOnlyHints(landing);
  assert.deepEqual(merge.map((category) => category.id), ["merge"]);
  assert.deepEqual(classifyStop(facts({ question: landing, status: "waiting" }), NOW), {
    kind: "triage-question", question: landing, hints: merge,
  });

  // A local, recoverable delete is the gateway's: the word reaches the judge as a hint instead of blocking the session.
  const local = { id: "q2", method: "confirm", title: "Delete this branch?" };
  const decision = classifyStop(facts({ question: local, status: "waiting" }), NOW);
  assert.notEqual(decision.kind, "skip", "it no longer blocks the session");
  assert.deepEqual(decision, { kind: "triage-question", question: local, hints: operatorOnlyHints(local) });
  assert.deepEqual(operatorOnlyHints(local).map((category) => category.id), ["delete"], "the judge is told what it is looking at");

  // The stop the last verdict already read is not judged again: the operator has the question, and it costs no call.
  assert.deepEqual(classifyStop(facts({ question: landing, status: "waiting", lastFingerprint: "stop-1" }), NOW), {
    kind: "skip", skip: "unchanged",
  });
});

test("a credential and a plan stay absolute, whatever words surround them", () => {
  for (const question of [
    { id: "q", method: "secret", title: "Anything" },
    { id: "a", kind: "secret", title: "Anything" },
    { id: "p", kind: "plan", title: "Anything" },
  ]) {
    assert.equal(isAbsoluteQuestion(question), true);
    assert.equal(operatorOnlyHints(question).length, 0);
    assert.deepEqual(classifyStop(facts({ question, status: "waiting" }), NOW), { kind: "triage-stop" }, JSON.stringify(question));
  }
});

test("every operator-only action lives in one list, from the words that hint at it to the prompt that shows it", () => {
  const ids = OPERATOR_ONLY_CATEGORIES.map((category) => category.id);
  assert.deepEqual(ids, ["merge", "deploy", "publish", "delete", "money", "credentials", "production", "taste"]);
  assert.equal(new Set(ids).size, ids.length, "each category is named once");
  for (const [text, category] of [["Land this PR?", "merge"], ["Ship it to production", "production"], ["Spend the credits", "money"], ["Rename the prod database", "production"]] as const) {
    assert.deepEqual(operatorOnlyHints({ id: "q", method: "question", title: text }).map((each) => each.id), [category], text);
  }
  assert.deepEqual(operatorOnlyCategoriesIn("which runner should the tests use").map((each) => each.id), []);
});

test("a questionnaire of more than one question, or one whose question offers no option, is the operator's card, and one question of options is HUI's to answer", () => {
  const two = {
    id: "q1", method: "questionnaire", title: "Scope",
    questions: [
      { header: "Scope", question: "How far should this go?", options: ["The store only", "The board too"] },
      { header: "Naming", question: "What should the flag be called?", options: ["--dry-run", "--plan-only"] },
    ],
  };
  const one = { id: "q2", method: "questionnaire", title: "Naming", questions: [{ header: "Naming", question: "camelCase or snake_case?", options: ["camelCase"] }] };
  // A single question with nothing to pick is a slider's number or a long text: the gateway's answer names an option,
  // so the session refuses it and writes that refusal onto the operator's own card.
  const slider = { id: "q3", method: "questionnaire", title: "Lanes", questions: [{ header: "Lanes", question: "How many lanes should the queue draw?", options: [] }] };
  const text = { id: "q4", method: "questionnaire", title: "Naming", questions: [{ header: "Naming", question: "What should the queue be called?", options: [] }] };
  assert.equal(isOperatorOnlyQuestion(two), true);
  assert.equal(isOperatorOnlyQuestion(one), false);
  assert.equal(isOperatorOnlyQuestion(slider), true);
  assert.equal(isOperatorOnlyQuestion(text), true);
  // HUI composes one answer entry for a questionnaire and the session wants one per question, so it never answers this
  // one: the session waits exactly where a credential's or a plan's question leaves it, with the card on the dashboard.
  assert.deepEqual(classifyStop(facts({ question: two, status: "waiting" }), NOW), { kind: "skip", skip: "hard-question" });
  assert.deepEqual(classifyStop(facts({ question: slider, status: "waiting" }), NOW), { kind: "skip", skip: "hard-question" });
  assert.deepEqual(classifyStop(facts({ question: text, status: "waiting" }), NOW), { kind: "skip", skip: "hard-question" });
  assert.deepEqual(classifyStop(facts({ question: one, status: "waiting" }), NOW), { kind: "triage-question", question: one, hints: [] });
  // A plain technical question keeps the rule it had: HUI answers it itself.
  assert.deepEqual(classifyStop(facts({ question: { id: "q3", method: "question", title: "Which runner?", options: ["vitest"] }, status: "waiting" }), NOW), {
    kind: "triage-question", question: { id: "q3", method: "question", title: "Which runner?", options: ["vitest"] }, hints: [],
  });
});

test("a session that ran out of room escalates instead of trying again", () => {
  assert.deepEqual(classifyStop(facts({ noProgressStreak: NO_PROGRESS_ESCALATE_STREAK }), NOW), {
    kind: "escalate", cause: "no-progress", reason: `${NO_PROGRESS_ESCALATE_STREAK} continuations in a row changed nothing`,
  });
  assert.deepEqual(classifyStop(facts({ stallAttempts: MAX_STALL_CONTINUATIONS }), NOW), {
    kind: "escalate", cause: "stalls", reason: `${MAX_STALL_CONTINUATIONS} continuations without finishing the work`,
  });
  assert.deepEqual(classifyStop(facts({ totalContinuations: MAX_SESSION_CONTINUATIONS }), NOW), {
    kind: "escalate", cause: "budget", reason: `the session used all ${MAX_SESSION_CONTINUATIONS} of its continuations`,
  });
  // The streak is the first thing that runs out, so an idle session escalates on it and not on the cap behind it.
  assert.equal(classifyStop(facts({ noProgressStreak: 2, stallAttempts: 9, totalContinuations: 30 }), NOW).kind, "escalate");
  assert.equal((classifyStop(facts({ noProgressStreak: 1, stallAttempts: 4, totalContinuations: 19 }), NOW) as { kind: string }).kind, "triage-stop");
});

test("a run HUI lost or had to retry is resumed mechanically, with nothing asked of a model", () => {
  assert.deepEqual(classifyStop(facts({ interrupted: true, resumePrompt: "Fix the login bug" }), NOW), {
    kind: "resume", prompt: interruptedRunPrompt("Fix the login bug"), retry: false,
  });
  assert.deepEqual(classifyStop(facts({ interrupted: true }), NOW), { kind: "resume", prompt: INTERRUPTED_RUN_PROMPT, retry: false });
  assert.deepEqual(classifyStop(facts({ retryableFailure: true }), NOW), { kind: "resume", prompt: INTERRUPTED_RUN_PROMPT, retry: true });
});

test("the same stop is never judged twice, and a changed one is", () => {
  assert.deepEqual(classifyStop(facts({ lastFingerprint: "stop-1" }), NOW), { kind: "skip", skip: "unchanged" });
  assert.deepEqual(classifyStop(facts({ lastFingerprint: "stop-0" }), NOW), { kind: "triage-stop" });
  // A resume is not a verdict: HUI lost that run, so it resumes it whatever the last verdict was about.
  assert.equal(classifyStop(facts({ lastFingerprint: "stop-1", interrupted: true }), NOW).kind, "resume");
});

test("a continuation's progress is a streak only when the work stayed where it was", () => {
  assert.deepEqual(progressAfterContinuation({ noProgressStreak: 0 }, "work-1"), { noProgressStreak: 0, lastArtifactHash: "work-1" }, "the first look is the baseline");
  assert.deepEqual(progressAfterContinuation({ noProgressStreak: 0, lastArtifactHash: "work-1" }, "work-1"), { noProgressStreak: 1, lastArtifactHash: "work-1" });
  assert.deepEqual(progressAfterContinuation({ noProgressStreak: 1, lastArtifactHash: "work-1" }, "work-1"), { noProgressStreak: 2, lastArtifactHash: "work-1" });
  assert.deepEqual(progressAfterContinuation({ noProgressStreak: 2, lastArtifactHash: "work-1" }, "work-2"), { noProgressStreak: 0, lastArtifactHash: "work-2" }, "new work clears it");
});
