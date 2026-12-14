import assert from "node:assert/strict";
import { test } from "vitest";
import { FINDING_REVEAL_LIMIT, FINDING_REVEAL_TTL_MS, pendingFindingReveal, requestFindingReveal, settleFindingReveal } from "./finding-reveal.ts";

test("a finding reveal waits for its session until the app that opens the card settles it", () => {
  requestFindingReveal("s-reveal-1", "f1", 1000);
  assert.deepEqual(pendingFindingReveal("s-reveal-1", 1000), { sessionId: "s-reveal-1", suggestionId: "f1", at: 1000 });
  assert.equal(pendingFindingReveal("s-other", 1000), undefined, "another session is handed nothing");
  settleFindingReveal("s-reveal-1", "another-card");
  assert.equal(pendingFindingReveal("s-reveal-1", 1000)?.suggestionId, "f1", "settling another card leaves the reveal");
  settleFindingReveal("s-reveal-1", "f1");
  assert.equal(pendingFindingReveal("s-reveal-1", 1000), undefined);
  settleFindingReveal("s-reveal-1", "f1");
  assert.equal(pendingFindingReveal("s-reveal-1", 1000), undefined, "settling twice is harmless");
});

test("a newer reveal for the same session replaces the one that waited", () => {
  requestFindingReveal("s-reveal-2", "f1", 1000);
  requestFindingReveal("s-reveal-2", "f2", 1500);
  assert.deepEqual(pendingFindingReveal("s-reveal-2", 1500), { sessionId: "s-reveal-2", suggestionId: "f2", at: 1500 });
  settleFindingReveal("s-reveal-2", "f2");
});

test("a reveal whose card never arrives expires past the wait", () => {
  requestFindingReveal("s-reveal-3", "f1", 1000);
  assert.equal(pendingFindingReveal("s-reveal-3", 1000 + FINDING_REVEAL_TTL_MS)?.suggestionId, "f1", "still waiting at the edge");
  assert.equal(pendingFindingReveal("s-reveal-3", 1001 + FINDING_REVEAL_TTL_MS), undefined);
  assert.equal(pendingFindingReveal("s-reveal-3", 1000), undefined, "an expired reveal is forgotten, not revived");
});

test("the oldest reveal is dropped once more sessions wait than the map holds", () => {
  const sessions = Array.from({ length: FINDING_REVEAL_LIMIT + 1 }, (_, index) => `s-reveal-limit-${index}`);
  for (const [index, id] of sessions.entries()) requestFindingReveal(id, `f${index}`, 1000 + index);
  assert.equal(pendingFindingReveal(sessions[0]!, 2000), undefined, "the first session waited the longest");
  for (const [index, id] of sessions.slice(1).entries()) {
    assert.equal(pendingFindingReveal(id, 2000)?.suggestionId, `f${index + 1}`);
    settleFindingReveal(id, `f${index + 1}`);
  }
});
