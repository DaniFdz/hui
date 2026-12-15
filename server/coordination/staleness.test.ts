/** Which cards on the board the session they ask about has moved on from: a mirrored card once its session shows no
 * such question (a session HUI has not opened shows none), every other card on any write to its session's record after
 * it — no grace for any kind — a session the registry lost, and the one rule no scan may break: a card that already has
 * an answer still being delivered is never settled. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { DurableAsk } from "../api/coordination.ts";
import { askMovedOn, staleAskIds, type AskSessionFacts } from "./staleness.ts";

const RAISED = "2026-05-01T10:00:00.000Z";
const LATER = "2026-05-01T10:00:01.000Z";

function ask(extra: Partial<DurableAsk> = {}): DurableAsk {
  return {
    id: "a1", sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: "Deploy?",
    question: "Deploy to staging?", options: [], freeText: true, evidence: [], state: "open", createdAt: RAISED, ...extra,
  };
}

const facts = (extra: Partial<AskSessionFacts> = {}): AskSessionFacts =>
  ({ shownQuestionIds: [], updatedAt: RAISED, ...extra });

test("a session the registry lost settles its card, whatever the card asks", () => {
  for (const kind of ["question", "secret", "stalled", "failed", "conflict", "plan", "decision", "report"] as const) {
    assert.equal(askMovedOn(ask({ kind, questionId: "q1" }), undefined), true, `${kind}: nothing can deliver it`);
  }
});

test("a card that already has an answer is never settled, however much its session moved on", () => {
  const answered = ask({ state: "answered", kind: "question", questionId: "q1" });
  assert.equal(askMovedOn(answered, facts({ updatedAt: LATER })), false);
  assert.equal(askMovedOn(answered, undefined), false, "not even when its session is gone: the answer is still owed");
  assert.equal(askMovedOn(ask({ state: "delivered", questionId: "q1" }), facts()), false);
  assert.equal(askMovedOn(ask({ state: "dismissed", questionId: "q1" }), facts()), false);
  assert.deepEqual(staleAskIds([answered], new Map()), []);
});

test("a mirrored question card settles once its session shows no such question, and one it shows keeps it", () => {
  for (const kind of ["question", "secret"] as const) {
    const mirrored = ask({ kind, questionId: `q-${kind}` });
    assert.equal(askMovedOn(mirrored, facts({ shownQuestionIds: [`q-${kind}`] })), false, `${kind}: it is showing it right now`);
    assert.equal(askMovedOn(mirrored, facts({ shownQuestionIds: ["another"] })), true, `${kind}: a question it shows is not this one`);
    assert.equal(askMovedOn(mirrored, facts()), true, `${kind}: nothing waits on it`);
    // The record moving on says nothing about the question: only what the session shows does.
    assert.equal(askMovedOn(mirrored, facts({ shownQuestionIds: [`q-${kind}`], updatedAt: LATER })), false);
  }
});

test("a mirrored card of a session HUI does not have open settles, because a cold session shows no question", () => {
  for (const kind of ["question", "secret"] as const) {
    const mirrored = ask({ kind, questionId: `q-${kind}` });
    assert.equal(askMovedOn(mirrored, facts({ shownQuestionIds: [], updatedAt: LATER })), true);
    assert.equal(askMovedOn(mirrored, facts({ shownQuestionIds: [] })), true, "nothing was answered and nothing was dismissed");
  }
});

test("a question or secret card with no questionId is the supervisor's own: it settles on a later write, not before", () => {
  for (const kind of ["question", "secret"] as const) {
    // The stop settled before the card was raised, so the session shows no question while the operator still has a fresh
    // escalation to read: only a write to the record can tell the operator it has moved on.
    assert.equal(askMovedOn(ask({ kind }), facts({ shownQuestionIds: ["q-other"] })), false, `${kind}: the escalation is the operator's`);
    assert.equal(askMovedOn(ask({ kind }), facts({ shownQuestionIds: ["q-other"], updatedAt: LATER })), true, `${kind}: the session ran again`);
    assert.equal(askMovedOn(ask({ kind }), facts({ updatedAt: RAISED })), false, "the write the card came from");
  }
});

test("a stalled, failed or conflict card settles on any write after it, with no grace", () => {
  for (const kind of ["stalled", "failed", "conflict"] as const) {
    assert.equal(askMovedOn(ask({ kind }), facts({ updatedAt: LATER })), true, `${kind}: the session ran again`);
    assert.equal(askMovedOn(ask({ kind }), facts({ updatedAt: RAISED })), false, "the write the card came from");
  }
});

test("a plan, decision or report card settles on the next write after it too, because its own turn never writes one", () => {
  for (const kind of ["plan", "decision", "report"] as const) {
    assert.equal(askMovedOn(ask({ kind }), facts({ updatedAt: LATER })), true, `${kind}: the session was prompted on`);
    assert.equal(askMovedOn(ask({ kind }), facts({ updatedAt: RAISED })), false, `${kind}: the turn that raised it wrote the record`);
  }
});

test("a timestamp that does not parse keeps the card instead of guessing", () => {
  assert.equal(askMovedOn(ask({ kind: "stalled" }), facts({ updatedAt: "not a date" })), false);
  assert.equal(askMovedOn(ask({ createdAt: "not a date", kind: "stalled" }), facts({ updatedAt: LATER })), false);
  assert.equal(askMovedOn(ask({ kind: "plan" }), facts({ updatedAt: "not a date" })), false);
  assert.equal(askMovedOn(ask({ createdAt: "not a date", kind: "plan" }), facts({ updatedAt: LATER })), false);
});

test("the ids come back in the asks' order, and a session is looked up by the ask's own id", () => {
  const sessions = new Map<string, AskSessionFacts>([
    ["shown", facts({ shownQuestionIds: ["q-shown"] })],
    ["cold", facts()],
    ["moved-on", facts({ updatedAt: LATER })],
  ]);
  const asks = [
    ask({ id: "kept-shown", sessionId: "shown", questionId: "q-shown" }),
    ask({ id: "orphan", sessionId: "deleted", questionId: "q-gone" }),
    ask({ id: "settled-cold", sessionId: "cold", questionId: "q-cold" }),
    ask({ id: "settled-stall", sessionId: "moved-on", kind: "stalled" }),
    ask({ id: "kept-stall", sessionId: "cold", kind: "stalled" }),
    ask({ id: "answered", sessionId: "cold", state: "answered", questionId: "q-answered" }),
  ];
  assert.deepEqual(staleAskIds(asks, sessions), ["orphan", "settled-cold", "settled-stall"]);
  assert.deepEqual(staleAskIds([], sessions), []);
});
