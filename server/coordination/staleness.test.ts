/** Which cards on the board the session they ask about has moved on from: a session the registry lost, a question the
 * mirrored card of a live session no longer shows, and a record written past the card — with the grace a plan or a report
 * gets, none for a stop's card (the supervisor's own question included), and the one rule that no scan may break: a card
 * that already has an answer still being delivered is never settled. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { DurableAsk } from "../api/coordination.ts";
import { askMovedOn, PLAN_GRACE_MS, staleAskIds, type AskSessionFacts } from "./staleness.ts";

const RAISED = "2026-05-01T10:00:00.000Z";
const LATER = "2026-05-01T10:01:00.000Z";
const AFTER_GRACE = new Date(Date.parse(RAISED) + PLAN_GRACE_MS + 1).toISOString();
const INSIDE_GRACE = new Date(Date.parse(RAISED) + PLAN_GRACE_MS - 1).toISOString();

function ask(extra: Partial<DurableAsk> = {}): DurableAsk {
  return {
    id: "a1", sessionId: "s1", sessionTitle: "Session s1", group: "hui", kind: "question", title: "Deploy?",
    question: "Deploy to staging?", options: [], freeText: true, evidence: [], state: "open", createdAt: RAISED, ...extra,
  };
}

const facts = (extra: Partial<AskSessionFacts> = {}): AskSessionFacts =>
  ({ status: "waiting", live: true, updatedAt: RAISED, ...extra });

test("a session the registry lost settles its card, whatever the card asks", () => {
  for (const kind of ["question", "secret", "stalled", "failed", "conflict", "plan", "decision", "report"] as const) {
    assert.equal(askMovedOn(ask({ kind }), undefined), true, `${kind}: nothing can deliver it`);
  }
});

test("a card that already has an answer is never settled, however much its session moved on", () => {
  const answered = ask({ state: "answered", kind: "question" });
  assert.equal(askMovedOn(answered, { status: "idle", live: true, updatedAt: AFTER_GRACE }), false);
  assert.equal(askMovedOn(answered, undefined), false, "not even when its session is gone: the answer is still owed");
  assert.equal(askMovedOn(ask({ state: "delivered" }), undefined), false);
  assert.equal(askMovedOn(ask({ state: "dismissed" }), undefined), false);
  assert.deepEqual(staleAskIds([answered], new Map()), []);
});

test("a mirrored question card settles once its live session no longer shows it, and one it still waits on keeps it", () => {
  for (const kind of ["question", "secret"] as const) {
    const mirrored = ask({ kind, questionId: `q-${kind}` });
    assert.equal(askMovedOn(mirrored, facts({ status: "waiting" })), false, `${kind}: it is showing it right now`);
    assert.equal(askMovedOn(mirrored, facts({ status: "idle" })), true, `${kind}: nothing waits on it`);
    assert.equal(askMovedOn(mirrored, facts({ status: "running" })), true, "a session running again left it behind");
  }
});

test("a card the supervisor raised is a stop card: a session that has not moved on keeps it", () => {
  // It has no `questionId`, because it mirrors no pending question: the stop settled before the card was raised, so the
  // session reads `idle` while the operator still has a fresh escalation to read.
  for (const kind of ["question", "secret"] as const) {
    assert.equal(askMovedOn(ask({ kind }), facts({ status: "idle" })), false, `${kind}: the escalation is the operator's`);
    assert.equal(askMovedOn(ask({ kind }), facts({ status: "running" })), false, "no write to the record has moved past it");
  }
});

test("a card the supervisor raised settles on any write to the record after it, with no grace", () => {
  for (const kind of ["question", "secret"] as const) {
    assert.equal(askMovedOn(ask({ kind }), facts({ status: "idle", updatedAt: LATER })), true, `${kind}: the session ran again`);
    assert.equal(askMovedOn(ask({ kind }), facts({ status: "idle", updatedAt: INSIDE_GRACE })), true, `${kind}: no grace`);
    assert.equal(askMovedOn(ask({ kind }), facts({ status: "idle", updatedAt: RAISED })), false, "the write the card came from");
  }
});

test("a session HUI does not have open keeps its mirrored question card, because its questions are invisible", () => {
  for (const kind of ["question", "secret"] as const) {
    const mirrored = ask({ kind, questionId: `q-${kind}` });
    assert.equal(askMovedOn(mirrored, facts({ live: false, status: "idle" })), false);
    assert.equal(askMovedOn(mirrored, facts({ live: false, status: "running", updatedAt: AFTER_GRACE })), false);
  }
});

test("a stalled, failed or conflict card settles on any write after it", () => {
  for (const kind of ["stalled", "failed", "conflict"] as const) {
    assert.equal(askMovedOn(ask({ kind }), facts({ live: false, updatedAt: LATER })), true, `${kind}: the session ran again`);
    assert.equal(askMovedOn(ask({ kind }), facts({ live: false, updatedAt: RAISED })), false, "the write the card came from");
    assert.equal(askMovedOn(ask({ kind }), facts({ live: false, updatedAt: INSIDE_GRACE })), true, "no grace for a settled stop");
  }
});

test("a plan, decision or report card gets a grace, because the turn that raised it writes the record as it settles", () => {
  for (const kind of ["plan", "decision", "report"] as const) {
    assert.equal(askMovedOn(ask({ kind }), facts({ live: false, updatedAt: INSIDE_GRACE })), false, `${kind}: inside the grace`);
    assert.equal(askMovedOn(ask({ kind }), facts({ live: false, updatedAt: AFTER_GRACE })), true, `${kind}: moved on after it`);
  }
  assert.equal(PLAN_GRACE_MS, 5 * 60_000);
});

test("a timestamp that does not parse keeps the card instead of guessing", () => {
  assert.equal(askMovedOn(ask({ kind: "stalled" }), facts({ updatedAt: "not a date" })), false);
  assert.equal(askMovedOn(ask({ createdAt: "not a date", kind: "stalled" }), facts({ updatedAt: AFTER_GRACE })), false);
  assert.equal(askMovedOn(ask({ kind: "plan" }), facts({ updatedAt: "not a date" })), false);
});

test("the ids come back in the asks' order, and a session is looked up by the ask's own id", () => {
  const sessions = new Map<string, AskSessionFacts>([
    ["gone-question", facts({ live: false })],
    ["live-idle", facts({ status: "idle" })],
    ["live-waiting", facts({ status: "waiting" })],
    ["moved-on", facts({ updatedAt: LATER })],
  ]);
  const asks = [
    ask({ id: "kept-waiting", sessionId: "live-waiting", questionId: "q-waiting" }),
    ask({ id: "orphan", sessionId: "deleted" }),
    ask({ id: "kept-cold", sessionId: "gone-question", kind: "question", questionId: "q-cold" }),
    ask({ id: "settled-live", sessionId: "live-idle", questionId: "q-live" }),
    ask({ id: "settled-stall", sessionId: "moved-on", kind: "stalled" }),
    ask({ id: "answered", sessionId: "live-idle", state: "answered" }),
  ];
  assert.deepEqual(staleAskIds(asks, sessions), ["orphan", "settled-live", "settled-stall"]);
  assert.deepEqual(staleAskIds([], sessions), []);
});
