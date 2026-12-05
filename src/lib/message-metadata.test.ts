import assert from "node:assert/strict";
import { test } from "vitest";
import { elapsedLabel, metricSummary, relativeTime, replyDraft } from "./message-metadata.ts";
import { normalizeTranscript } from "./transcript-state.ts";

test("reply preserves the draft and quotes every line without sending", () => {
  const first = replyDraft("Existing draft", "one\r\n\ntwo");
  assert.equal(first, "Existing draft\n\n> one\n> \n> two\n\n");
  assert.equal(replyDraft(first, "second"), "Existing draft\n\n> one\n> \n> two\n\n> second\n\n");
  assert.equal(replyDraft("alpha\n\n\n", "third"), "alpha\n\n\n> third\n\n");
});
test("time labels handle boundaries, clock skew and missing measurements", () => {
  assert.equal(elapsedLabel(87000), "1m 27s");
  assert.equal(elapsedLabel(40), "40 ms");
  assert.equal(relativeTime(1000, 0), "just now");
  assert.equal(relativeTime(0, 180000), "3m ago");
  assert.equal(metricSummary(), "");
  assert.equal(metricSummary({ outputTokens: 0 }), "0 output tokens");
});
test("a metric summary names the run, its output tokens, its decode rate and its first-token wait", () => {
  assert.equal(metricSummary({ outputTokens: 1234567 }), "1,234,567 output tokens");
  assert.equal(metricSummary({ durationMs: 4_200, outputTokens: 248 }), "Completed in 4s · 248 output tokens",
    "a row measured before HUI timed a request reads exactly as it did");
  assert.equal(
    metricSummary({ durationMs: 4_200, outputTokens: 248, tokensPerSecond: 59, ttftMs: 840 }),
    "Completed in 4s · 248 output tokens · 59.0 tok/s · 0.84s TTFT",
  );
  // Each measurement stands alone: a whole answer carries no first-token wait, and one number never hides another.
  assert.equal(metricSummary({ outputTokens: 1, tokensPerSecond: 120.4 }), "1 output token · 120 tok/s");
  assert.equal(metricSummary({ ttftMs: 1_200 }), "1.20s TTFT");
});
test("snapshot normalization retains measured zeroes and rejects invalid values", () => {
  const [entry] = normalizeTranscript([{ kind: "message", role: "assistant", text: "Answer", metrics: { inputTokens: 0, outputTokens: -1, costUsd: NaN, durationMs: 87, completedAt: 1234 } }]);
  assert.deepEqual(entry?.metrics, { inputTokens: 0, durationMs: 87, completedAt: 1234 });
});
