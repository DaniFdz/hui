import assert from "node:assert/strict";
import { test } from "vitest";

import { cacheHitRate, metricCache, metricPercent, metricPrefillRate, metricRate, metricSeconds, metricSecondsCompact } from "./model-metrics.ts";

test("a cache hit is the share of prompt tokens the provider served from its cache", () => {
  assert.equal(cacheHitRate({ inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 100 }), 0.6);
  assert.equal(cacheHitRate({ inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }), 0, "a reported zero is a miss, not unknown");
  assert.equal(cacheHitRate({ inputTokens: 100 }), undefined, "a provider that reports no cache counts is not a total miss");
  assert.equal(cacheHitRate({ cacheReadTokens: 0 }), undefined, "no prompt tokens leave no share");
  assert.equal(cacheHitRate({ inputTokens: 100, cacheReadTokens: 50 }), 1 / 3);
});

test("the metric lines name prefill and cache and never invent a measured zero", () => {
  const metric = {
    inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 0,
    ttftMs: 1_200, generationMs: 900, durationMs: 2_100, tokensPerSecond: 22.2, promptTokensPerSecond: 83.3,
  };
  assert.equal(metricPrefillRate(metric), "83.3 tok/s prompt (est.)");
  assert.equal(metricPrefillRate({}), "—", "a request with no first token measured says nothing else");
  assert.equal(metricCache(metric), "75.0% hit · 300 read");
  assert.equal(metricCache({ inputTokens: 100 }), "Not reported");
  assert.equal(metricRate(undefined), "—");
  assert.equal(metricSeconds(undefined), "—");
  assert.equal(metricSeconds(12_000), "12 s");
  assert.equal(metricSecondsCompact(undefined), "—");
  assert.equal(metricSecondsCompact(840), "0.84s", "a sentence reads the same duration without the space");
  assert.equal(metricSecondsCompact(12_000), "12s");
  assert.equal(metricPercent(undefined), "—");
});
