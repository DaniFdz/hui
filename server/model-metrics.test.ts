import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { ModelMetricsStore, MODEL_METRIC_HISTORY } from "./model-metrics.ts";

const sample = (at: number, provider: string, overrides: Record<string, unknown> = {}) => ({
  at, provider, model: "qwen", status: "ok" as const, inputTokens: 100, outputTokens: 10, ttftMs: 1_000, durationMs: 3_000,
  generationMs: 2_000, tokensPerSecond: 5, promptTokensPerSecond: 100, ...overrides,
});

test("summarizes a provider's window and strips the session id", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hui-model-metrics-"));
  try {
    const store = new ModelMetricsStore(dir);
    store.record(sample(1_000, "llama-local"), "session-a");
    store.record(sample(2_000, "llama-local", { tokensPerSecond: 15, ttftMs: 500, status: "error" }), "session-b");
    store.record(sample(3_000, "other"), "session-a");
    await store.flush();
    const summary = await store.summary("llama-local", 0);
    assert.equal(summary.provider, "llama-local");
    assert.equal(summary.requests, 2);
    assert.equal(summary.last?.at, 2_000);
    assert.equal(summary.samples.length, 2);
    assert.equal(summary.average.tokensPerSecond, 10);
    assert.equal(summary.p50.tokensPerSecond, 5);
    assert.equal(summary.p95.tokensPerSecond, 15);
    assert.ok(summary.samples.every((entry) => !("session" in entry)));
    assert.equal((await store.latestForSession("session-b"))?.at, 2_000);
    assert.equal(await store.latestForSession("missing"), undefined);
    assert.equal((await store.summary("llama-local", 1_500)).requests, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("averages each request's cache hit share and leaves out requests without cache counts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hui-model-metrics-"));
  try {
    const store = new ModelMetricsStore(dir);
    store.record(sample(1_000, "llama-local", { cacheReadTokens: 300, cacheWriteTokens: 0 }));
    store.record(sample(2_000, "llama-local", { cacheReadTokens: 0, cacheWriteTokens: 0 }));
    store.record(sample(3_000, "other"));
    await store.flush();
    const summary = await store.summary("llama-local", 0);
    // 300 of 400 prompt tokens hit, then 0 of 100: the mean of the two requests, not a token-weighted sum.
    assert.equal(summary.average.cacheHitRate, 0.375);
    assert.equal(summary.p50.cacheHitRate, 0);
    assert.equal(summary.p95.cacheHitRate, 0.75);
    assert.equal((await store.summary("other", 0)).average.cacheHitRate, undefined, "a provider that reports no cache counts has no rate");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reloads the persisted history after a gateway restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hui-model-metrics-"));
  try {
    const first = new ModelMetricsStore(dir);
    first.record(sample(1_000, "llama-local"), "session-a");
    await first.flush();
    const file = await readFile(join(dir, "model-metrics.jsonl"), "utf8");
    assert.match(file, /"session":"session-a"/u);
    const second = new ModelMetricsStore(dir);
    const summary = await second.summary("llama-local", 0);
    assert.equal(summary.requests, 1);
    assert.equal((await second.latestForSession("session-a"))?.at, 1_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a session's latest sample is readable the moment it is recorded, and again after a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hui-model-metrics-"));
  try {
    const store = new ModelMetricsStore(dir);
    assert.equal(store.latest("session-a"), undefined, "nothing measured, nothing to answer");
    store.record(sample(1_000, "llama-local"), "session-a");
    // The write chain and the initial load are still pending: a snapshot built now must not read behind them.
    assert.equal(store.latest("session-a")?.at, 1_000);
    assert.equal("session" in store.latest("session-a")!, false, "the accessor answers the public shape");
    store.record(sample(2_000, "llama-local"), "session-a");
    assert.equal(store.latest("session-a")?.at, 2_000, "the newest sample of that session wins");
    store.record(sample(3_000, "other"), "session-b");
    assert.equal(store.latest("session-a")?.at, 2_000, "another session's sample is not this one's");
    await store.flush();

    const restarted = new ModelMetricsStore(dir);
    await restarted.summary("llama-local", 0);
    assert.equal(restarted.latest("session-a")?.at, 2_000, "the loaded history seeds the accessor");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a sample the capped history no longer holds is answered by neither accessor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hui-model-metrics-"));
  try {
    const store = new ModelMetricsStore(dir);
    store.record(sample(1_000, "llama-local"), "session-rolled-off");
    // The store compacts only past twice the cap, and a roll-off keeps the last cap, so this many samples after the
    // first one carry it off the history and over the compaction threshold at once.
    for (let index = 0; index < MODEL_METRIC_HISTORY * 2; index += 1) store.record(sample(2_000 + index, "llama-local"));
    store.record(sample(900_000, "llama-local"), "session-kept");
    await store.flush();
    assert.equal(store.latest("session-rolled-off"), undefined, "the stream's memory drops what the history dropped");
    assert.equal(await store.latestForSession("session-rolled-off"), undefined, "the route answers nothing for it either");
    assert.equal(store.latest("session-kept")?.at, 900_000, "a session still inside the window keeps its sample");
    assert.deepEqual(
      store.latest("session-kept"),
      await store.latestForSession("session-kept"),
      "both accessors answer the same sample",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
