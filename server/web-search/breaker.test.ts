import assert from "node:assert/strict";
import { test } from "vitest";
import { Breaker } from "./breaker.ts";
import { HARD_COOLDOWN_MS, SOFT_COOLDOWN_MS } from "./types.ts";

test("202, 403 and 429 skip an engine for the hard cooldown, and the verdict says why", () => {
  for (const status of [202, 403, 429]) {
    const breaker = new Breaker();
    assert.deepEqual(breaker.verdict("brave", 0), { open: false });
    breaker.failure("brave", { status, reason: "answered" }, 0);
    assert.deepEqual(breaker.verdict("brave", 0), { open: true, reason: `answered ${status}` });
    assert.deepEqual(breaker.verdict("brave", HARD_COOLDOWN_MS - 1), { open: true, reason: `answered ${status}` });
    // The cooldown is the engine's alone: another engine is asked as usual.
    assert.deepEqual(breaker.verdict("mojeek", 0), { open: false });
  }
});

test("a challenge the caller detected is a hard block, with no status to name", () => {
  const breaker = new Breaker();
  breaker.failure("ddg", { challenge: true, reason: "the page was a captcha" }, 0);
  const verdict = breaker.verdict("ddg", 0);
  assert.deepEqual(verdict, { open: true, reason: "answered a bot challenge" });
  assert.deepEqual(breaker.verdict("ddg", HARD_COOLDOWN_MS - 1), verdict, "the hard cooldown, not the soft one");
});

test("the cooldown runs out and the engine is asked again", () => {
  const breaker = new Breaker();
  breaker.failure("brave", { status: 429, reason: "rate limited" }, 1_000);
  assert.equal(breaker.verdict("brave", 1_000).open, true);
  assert.equal(breaker.verdict("brave", 1_000 + HARD_COOLDOWN_MS - 1).open, true);
  assert.equal(breaker.verdict("brave", 1_000 + HARD_COOLDOWN_MS).open, false, "the cooldown is over to the millisecond");
});

test("a 5xx skips an engine only after consecutive failures, and a success resets the run", () => {
  const breaker = new Breaker();
  breaker.failure("mojeek", { status: 500, reason: "server error" }, 0);
  assert.deepEqual(breaker.verdict("mojeek", 0), { open: false }, "one flaky second does not hide an engine");
  breaker.success("mojeek", 1);
  breaker.failure("mojeek", { status: 500, reason: "server error" }, 2);
  assert.equal(breaker.verdict("mojeek", 2).open, false, "the run was reset, so this is the first again");
  breaker.failure("mojeek", { status: 503, reason: "server error" }, 3);
  assert.deepEqual(breaker.verdict("mojeek", 3), { open: true, reason: "answered 503 2 times in a row" });
  assert.equal(breaker.verdict("mojeek", 3 + SOFT_COOLDOWN_MS).open, false, "a soft skip is shorter than a block");
});

test("a network failure with no status is a soft failure too, and a run of them says so", () => {
  const breaker = new Breaker({ softFailures: 3 });
  for (const now of [0, 1]) breaker.failure("brave", { reason: "could not reach brave" }, now);
  assert.equal(breaker.verdict("brave", 1).open, false);
  breaker.failure("brave", { reason: "could not reach brave" }, 2);
  assert.deepEqual(breaker.verdict("brave", 2), { open: true, reason: "did not answer 3 times in a row" });
});

test("an answer that is not a failure of the engine does not count against it", () => {
  const breaker = new Breaker();
  for (const status of [200, 301, 400, 404]) breaker.failure("brave", { status, reason: "a status this caller disliked" }, 0);
  assert.deepEqual(breaker.verdict("brave", 0), { open: false });
  breaker.success("brave", 0);
  assert.deepEqual(breaker.verdict("brave", 0), { open: false });
});

test("a success on a skipped engine does not reopen it early: the cooldown holds", () => {
  const breaker = new Breaker();
  breaker.failure("brave", { status: 429, reason: "rate limited" }, 0);
  // Something answered on the engine while HUI was not asking it. That proves nothing about the block, so the skip
  // holds until its own clock has run out: an engine that flaps in and out of the rotation costs every caller the wait.
  breaker.success("brave", 60_000);
  assert.equal(breaker.verdict("brave", 60_000).open, true);
  assert.equal(breaker.verdict("brave", HARD_COOLDOWN_MS - 1).open, true);
  assert.equal(breaker.verdict("brave", HARD_COOLDOWN_MS).open, false);
});

test("a hard block that interrupts a soft one escalates, and a second block does not extend it", () => {
  const breaker = new Breaker({ softFailures: 1 });
  breaker.failure("brave", { status: 500, reason: "server error" }, 0);
  assert.equal(breaker.verdict("brave", 0).open, true);
  breaker.failure("brave", { status: 429, reason: "rate limited" }, 1);
  assert.deepEqual(breaker.verdict("brave", 1), { open: true, reason: "answered 429" }, "the longer cooldown wins");
  breaker.failure("brave", { status: 403, reason: "forbidden" }, 2);
  assert.equal(breaker.verdict("brave", HARD_COOLDOWN_MS * 2 - 1).open, false, "a second block never doubles the wait");
  assert.equal(breaker.verdict("brave", HARD_COOLDOWN_MS + 2).open, false, "the clock restarted from the later block, once");
});

test("a verdict repeats only a status number, never anything the network said", () => {
  const breaker = new Breaker();
  breaker.failure("brave", { status: 429, reason: "<html>Rate limit exceeded for account 12345</html>" }, 0);
  const verdict = breaker.verdict("brave", 0);
  assert.equal(verdict.open, true);
  assert.equal(verdict.open && verdict.reason, "answered 429");
});
