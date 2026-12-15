/**
 * What the Reasoning Summary card's model decides: each step's kind, clock, running mark and model attribution, the
 * kind totals, each model's effort, role, time, tokens and cost, the failed count, the deduplicated sources and the
 * live bar's remainder.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { reasoningDuration, reasoningKindInfo, reasoningSummary, type TrailItem } from "./reasoning-summary.ts";

const thinking = (extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "thinking", id: "think-1", text: "plan", ...extra }) as unknown as TrailItem;
const call = (name: string, extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "tool", id: name, name, ...extra }) as unknown as TrailItem;
const error = (extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "error", id: "err-1", text: "boom", ...extra }) as unknown as TrailItem;
const attributed = (item: TrailItem, extra: { model?: string; thinkingLevel?: string }): TrailItem =>
  ({ ...item, ...extra }) as unknown as TrailItem;

test("every reasoning kind carries its label, role and verb", () => {
  const expectations = [
    ["reasoning", "Reasoning", "Reasoning", "Reasoning"],
    ["read", "Read", "Reading", "Reading"],
    ["edit", "Edit", "Editing", "Editing"],
    ["write", "Write", "Writing", "Writing"],
    ["search", "Search", "Searching", "Searching"],
    ["run", "Run", "Running", "Running"],
    ["fetch", "Fetch", "Fetching", "Fetching"],
    ["browser", "Browser", "Browsing", "Browsing"],
    ["other", "Other", "Working", "Working"],
    ["error", "Error", "Error", "Errored"],
  ] as const;
  for (const [kind, label, role, roleVerb] of expectations) {
    assert.deepEqual(reasoningKindInfo(kind), { label, role, roleVerb }, kind);
  }
});

test("reasoning durations read tenths under ten seconds, whole seconds, then padded minutes and hours", () => {
  assert.equal(reasoningDuration(undefined), undefined);
  assert.equal(reasoningDuration(Number.NaN), undefined);
  assert.equal(reasoningDuration(-1), undefined);
  assert.equal(reasoningDuration(Number.POSITIVE_INFINITY), undefined);
  assert.equal(reasoningDuration(0), "0.0s");
  assert.equal(reasoningDuration(3_800), "3.8s");
  assert.equal(reasoningDuration(9_900), "9.9s");
  assert.equal(reasoningDuration(9_949), "9.9s");
  assert.equal(reasoningDuration(9_950), "10s", "a tenth that rounds up to ten seconds reads as whole seconds");
  assert.equal(reasoningDuration(12_000), "12s");
  assert.equal(reasoningDuration(12_400), "12s");
  assert.equal(reasoningDuration(12_600), "13s");
  assert.equal(reasoningDuration(59_000), "59s");
  assert.equal(reasoningDuration(59_499), "59s");
  assert.equal(reasoningDuration(59_500), "1m 00s", "seconds round into the next minute, never into 60s");
  assert.equal(reasoningDuration(60_000), "1m 00s");
  assert.equal(reasoningDuration(119_499), "1m 59s");
  assert.equal(reasoningDuration(119_600), "2m 00s");
  assert.equal(reasoningDuration(119_999), "2m 00s", "seconds never round into a second 60");
  assert.equal(reasoningDuration(184_000), "3m 04s");
  assert.equal(reasoningDuration(3_599_000), "59m 59s");
  assert.equal(reasoningDuration(3_599_700), "1h 00m", "minutes round into the next hour, never into 60m");
  assert.equal(reasoningDuration(3_600_000), "1h 00m");
  assert.equal(reasoningDuration(3_720_000), "1h 02m");
  assert.equal(reasoningDuration(7_344_000), "2h 02m");
});

test("a step's kind follows its item: thinking is reasoning, tools take their tool kind, errors are errors", () => {
  const items = [
    thinking({ id: "s" }),
    call("read", { id: "t1" }),
    call("apply_patch", { id: "t2" }),
    call("write", { id: "t3" }),
    call("web_search", { id: "t4" }),
    call("bash", { id: "t5" }),
    call("web_fetch", { id: "t6" }),
    call("browser", { id: "t7" }),
    call("codemode", { id: "t8" }),
    error({ id: "e" }),
  ];
  const summary = reasoningSummary(items, { streaming: false });
  assert.deepEqual(summary.steps.map((step) => step.kind), [
    "reasoning", "read", "edit", "write", "search", "run", "fetch", "browser", "other", "error",
  ]);
  assert.deepEqual(summary.steps.map((step) => step.id), ["s", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "e"]);
  assert.equal(summary.steps[0]?.item, items[0], "the step keeps the item it was built from");
});

test("only a streaming summary marks steps running, and a settled one never reads the clock", () => {
  const spy = vi.spyOn(Date, "now");
  try {
    const items = [
      thinking({ id: "a" }),
      thinking({ id: "b", metrics: { completedAt: 5_000 } }),
      call("read", { id: "c" }),
      call("bash", { id: "d", status: "running" }),
      call("edit", { id: "e", status: "succeeded" }),
      call("write", { id: "f", status: "failed" }),
      error({ id: "g" }),
    ];
    const settled = reasoningSummary(items, { streaming: false, now: 123_456 });
    assert.equal(settled.live, false);
    assert.deepEqual(settled.steps.map((step) => step.running), [false, false, false, false, false, false, false]);
    assert.equal(spy.mock.calls.length, 0, "a settled summary never reads Date.now");

    const live = reasoningSummary(items, { streaming: true, now: 10_000 });
    assert.equal(live.live, true);
    assert.deepEqual(live.steps.map((step) => step.running), [false, false, true, true, false, false, false],
      "a stale thinking row before later steps is not running; a running tool stays marked");
    assert.equal(spy.mock.calls.length, 0, "a provided now skips Date.now while streaming");
  } finally {
    spy.mockRestore();
  }
});

test("a step's measured duration prefers durationMs, then its timestamps, then the live clock or a provable start", () => {
  const measured = reasoningSummary([
    thinking({ id: "a", metrics: { durationMs: 3_800, timestamp: 1_000, completedAt: 9_000 } }),
    call("read", { id: "b", metrics: { durationMs: 0, timestamp: 1_000, completedAt: 9_000 } }),
    call("bash", { id: "c", metrics: { durationMs: -5, timestamp: 1_000, completedAt: 4_500 } }),
    call("write", { id: "d", metrics: { timestamp: 5_000, completedAt: 4_000 } }),
    call("edit", { id: "e", metrics: { timestamp: 5_000 } }),
    call("grep", { id: "f", metrics: { completedAt: 5_000 } }),
    error({ id: "g", metrics: { timestamp: 2_000, completedAt: 2_000 } }),
  ], { streaming: false });
  assert.deepEqual(measured.steps.map((step) => step.ms), [3_800, 0, 3_500, undefined, undefined, undefined, 0]);

  const own = reasoningSummary([
    thinking({ id: "a", metrics: { timestamp: 10_000 } }),
    call("bash", { id: "b", status: "running", metrics: { timestamp: 13_000 } }),
    thinking({ id: "c", metrics: { timestamp: 20_000 } }),
  ], { streaming: true, now: 15_000 });
  assert.deepEqual(own.steps.map((step) => step.ms), [undefined, undefined, 0],
    "only the newest unsettled step counts, and a future start clamps to zero");

  const prior = reasoningSummary([
    call("read", { id: "a", status: "succeeded", metrics: { timestamp: 1_000, durationMs: 4_000 } }),
    call("edit", { id: "b", status: "succeeded", metrics: { timestamp: 2_000, completedAt: 6_000 } }),
    thinking({ id: "c", metrics: { completedAt: 7_000 } }),
    thinking({ id: "d" }),
  ], { streaming: true, now: 12_000 });
  assert.equal(prior.steps[3]?.ms, 5_000, "a live step without its own timestamp counts from the latest end proved before it");

  const turn = reasoningSummary([
    call("read", { id: "a", status: "succeeded" }),
    thinking({ id: "b" }),
  ], { streaming: true, now: 50_000, turnStartedAt: 45_000 });
  assert.equal(turn.steps[1]?.ms, 5_000, "with no proved end the turn's start is the fallback");

  const nothing = reasoningSummary([thinking({ id: "a" })], { streaming: true, now: 50_000 });
  assert.equal(nothing.steps[0]?.ms, undefined, "a live step with nothing to start from gets no invented clock");
});

test("a live clock without an explicit now reads Date.now once", () => {
  const spy = vi.spyOn(Date, "now").mockReturnValue(20_000);
  try {
    const summary = reasoningSummary([
      thinking({ id: "a", metrics: { timestamp: 12_000 } }),
      thinking({ id: "b", metrics: { timestamp: 16_000 } }),
    ], { streaming: true });
    assert.deepEqual(summary.steps.map((step) => step.ms), [undefined, 4_000], "only the newest unsettled step counts");
    assert.equal(summary.ms, 4_000);
    assert.equal(spy.mock.calls.length, 1);
  } finally {
    spy.mockRestore();
  }
});

test("a summary totals its measured steps, or counts a live turn from its start while nothing measured", () => {
  const measured = reasoningSummary([
    thinking({ id: "a", metrics: { durationMs: 2_000 } }),
    call("read", { id: "b", status: "succeeded", metrics: { durationMs: 0 } }),
    call("bash", { id: "c", status: "succeeded" }),
    call("edit", { id: "d", status: "succeeded", metrics: { timestamp: 1_000, completedAt: 3_500 } }),
  ], { streaming: false, turnStartedAt: 0 });
  assert.equal(measured.ms, 4_500);

  const noneSettled = reasoningSummary([thinking()], { streaming: false, turnStartedAt: 1_000, now: 9_000 });
  assert.equal(noneSettled.ms, undefined);

  const liveFromTurn = reasoningSummary([call("read", { status: "succeeded" })], {
    streaming: true, now: 17_000, turnStartedAt: 12_000,
  });
  assert.equal(liveFromTurn.steps[0]?.ms, undefined);
  assert.equal(liveFromTurn.ms, 5_000, "a live stretch with no measured step still counts from the turn's start");

  const emptyLive = reasoningSummary([], { streaming: true, now: 17_000, turnStartedAt: 12_000 });
  assert.equal(emptyLive.ms, 5_000);

  const liveMeasured = reasoningSummary([thinking({ metrics: { timestamp: 12_000 } })], {
    streaming: true, now: 17_000, turnStartedAt: 0,
  });
  assert.equal(liveMeasured.ms, 5_000, "measured steps win over the turn's start");

  const backwardsTurn = reasoningSummary([call("read", { status: "succeeded" })], {
    streaming: true, now: 10_000, turnStartedAt: 12_000,
  });
  assert.equal(backwardsTurn.ms, undefined, "a turn that started after now has no span to count");

  const nonFiniteTurn = reasoningSummary([call("read", { status: "succeeded" })], {
    streaming: true, now: 10_000, turnStartedAt: Number.NaN,
  });
  assert.equal(nonFiniteTurn.ms, undefined);
});

test("only the newest unsettled step counts live time, so two unfinished steps never double the total", () => {
  const thinkingAndTool = reasoningSummary([
    thinking({ id: "th" }),
    call("bash", { id: "b", status: "running" }),
  ], { streaming: true, now: 10_000, turnStartedAt: 6_000 });
  assert.deepEqual(thinkingAndTool.steps.map((step) => step.running), [false, true]);
  assert.equal(thinkingAndTool.steps[0]?.ms, undefined, "a stale thinking row gets no live clock");
  assert.equal(thinkingAndTool.steps[1]?.ms, 4_000);
  assert.equal(thinkingAndTool.ms, 4_000, "the total is the one live span, never its double");

  const parallel = reasoningSummary([
    call("read", { id: "a", status: "running", metrics: { timestamp: 1_000 } }),
    call("bash", { id: "b", status: "running" }),
  ], { streaming: true, now: 10_000 });
  assert.deepEqual(parallel.steps.map((step) => step.running), [true, true], "parallel calls both keep their motion");
  assert.equal(parallel.steps[0]?.ms, undefined, "the earlier running call invents no clock");
  assert.equal(parallel.steps[1]?.ms, 9_000, "only the newest unsettled call counts");
  assert.equal(parallel.ms, 9_000);

  const afterMeasured = reasoningSummary([
    call("read", { id: "a", status: "succeeded", metrics: { timestamp: 2_000, durationMs: 5_000 } }),
    call("bash", { id: "b", status: "running" }),
  ], { streaming: true, now: 10_000, turnStartedAt: 1_000 });
  assert.equal(afterMeasured.steps[1]?.ms, 3_000, "the running step counts from the latest proved end, not the turn's start");
  assert.equal(afterMeasured.ms, 8_000);

  const staleThinking = reasoningSummary([
    thinking({ id: "th", metrics: { timestamp: 1_000 } }),
    call("read", { id: "r", status: "succeeded", metrics: { durationMs: 2_000 } }),
  ], { streaming: true, now: 10_000, turnStartedAt: 0 });
  assert.equal(staleThinking.steps[0]?.running, false);
  assert.equal(staleThinking.steps[0]?.ms, undefined, "a stale thinking row before later steps is never live");
  assert.equal(staleThinking.steps[1]?.running, false);
  assert.equal(staleThinking.ms, 2_000, "a live row of settled work totals only what it measured");

  const liveThinking = reasoningSummary([thinking({ id: "th" })], { streaming: true, now: 10_000, turnStartedAt: 6_000 });
  assert.equal(liveThinking.steps[0]?.running, true);
  assert.equal(liveThinking.steps[0]?.ms, 4_000);
  assert.equal(liveThinking.ms, 4_000, "a single live thinking step counts its own span");

  const settledLive = reasoningSummary([
    call("read", { id: "a", status: "succeeded" }),
    call("edit", { id: "b", status: "succeeded" }),
  ], { streaming: true, now: 10_000, turnStartedAt: 6_000 });
  assert.deepEqual(settledLive.steps.map((step) => step.running), [false, false]);
  assert.equal(settledLive.ms, 4_000, "settled items with no measurement still fall back to the turn's span");

  const sharedMetrics = reasoningSummary([
    call("read", { id: "a", status: "succeeded", metrics: { durationMs: 3_000 } }),
    call("bash", { id: "b", status: "succeeded", metrics: { durationMs: 3_000 } }),
  ], { streaming: true, now: 10_000, turnStartedAt: 6_000 });
  assert.equal(sharedMetrics.ms, 4_000, "the live total never exceeds wall time since a known turn start");
});

test("a running step that a settled step follows keeps counting live time, from its own start or the latest proved end", () => {
  const parallelSettled = reasoningSummary([
    call("read", { id: "a", status: "running", metrics: { timestamp: 1_000 } }),
    call("bash", { id: "b", status: "succeeded", metrics: { timestamp: 1_000, completedAt: 3_000 } }),
  ], { streaming: true, now: 10_000, turnStartedAt: 0 });
  assert.deepEqual(parallelSettled.steps.map((step) => step.running), [true, false]);
  assert.equal(parallelSettled.steps[0]?.ms, 9_000, "the running call counts from its own timestamp, never from the call after it");
  assert.equal(parallelSettled.steps[1]?.ms, 2_000, "the settled call keeps its own receipt");
  assert.equal(parallelSettled.ms, 10_000, "the total reflects the running call and stays capped at wall time");

  const provedEnd = reasoningSummary([
    call("read", { id: "a", status: "running" }),
    call("bash", { id: "b", status: "succeeded", metrics: { timestamp: 1_000, completedAt: 3_000 } }),
  ], { streaming: true, now: 10_000, turnStartedAt: 0 });
  assert.equal(provedEnd.steps[0]?.ms, 7_000, "with no timestamp of its own it counts from the latest proved end, not the turn's start");
  assert.equal(provedEnd.ms, 9_000);

  const turnStart = reasoningSummary([
    call("read", { id: "a", status: "running" }),
    call("bash", { id: "b", status: "succeeded" }),
  ], { streaming: true, now: 10_000, turnStartedAt: 6_000 });
  assert.equal(turnStart.steps[0]?.ms, 4_000, "with nothing else proved it counts from the turn's start");
  assert.equal(turnStart.ms, 4_000);

  const settledLive = reasoningSummary([
    call("read", { id: "a", status: "running", metrics: { timestamp: 1_000, completedAt: 4_000 } }),
    call("bash", { id: "b", status: "succeeded", metrics: { timestamp: 1_000, completedAt: 3_000 } }),
  ], { streaming: true, now: 10_000, turnStartedAt: 0 });
  assert.equal(settledLive.steps[0]?.ms, 3_000, "a running call that already reported its completion invents no live clock");
  assert.equal(settledLive.ms, 5_000);
});

test("a live bar reserves its remaining track, and a settled one has none", () => {
  assert.equal(reasoningSummary([], { streaming: false, now: 10_000 }).remainingMs, 0);
  assert.equal(reasoningSummary([], { streaming: true, now: 10_000 }).remainingMs, 1);
  assert.equal(reasoningSummary([], { streaming: true, now: 10_000, turnStartedAt: 10_000 }).remainingMs, 1);

  const measured = reasoningSummary([thinking({ metrics: { durationMs: 8_200 } })], { streaming: true, now: 9_000 });
  assert.equal(measured.ms, 8_200);
  assert.equal(measured.live, true);
  assert.ok(Math.abs(measured.remainingMs - 1_800) < 1e-6);

  const tiny = reasoningSummary([thinking({ metrics: { durationMs: 0.5 } })], { streaming: true, now: 1_000 });
  assert.equal(tiny.remainingMs, 1, "the remaining track is never shorter than one millisecond");
});

test("kind totals keep first appearance order, sum only defined ms, and list their models in order", () => {
  const summary = reasoningSummary([
    call("bash", { id: "b", status: "running" }),
    attributed(thinking({ id: "a", metrics: { durationMs: 2_000, completedAt: 2_000 } }), { model: "anthropic/claude" }),
    call("read", { id: "c", status: "running", metrics: { durationMs: 0 } }),
    attributed(call("bash", { id: "d", status: "succeeded", metrics: { durationMs: 1_000 } }), { model: "anthropic/claude" }),
    attributed(call("read", { id: "e", status: "succeeded" }), { model: "openai/gpt" }),
    attributed(call("bash", { id: "f", status: "succeeded" }), { model: "openai/gpt" }),
  ], { streaming: true, now: 5_000 });
  assert.deepEqual(summary.kinds.map((total) => total.kind), ["run", "reasoning", "read"]);
  const [runKind, reasoningKind, readKind] = summary.kinds;
  assert.ok(reasoningKind && runKind && readKind);
  assert.deepEqual(reasoningKind, { kind: "reasoning", ms: 2_000, running: false, models: ["anthropic/claude"] });
  assert.deepEqual(runKind, { kind: "run", ms: 1_000, running: true, models: ["anthropic/claude", "openai/gpt"] });
  assert.deepEqual(readKind, { kind: "read", ms: 0, running: true, models: ["openai/gpt"] });

  const unmeasured = reasoningSummary([
    call("edit", { id: "x", status: "succeeded" }),
    call("grep", { id: "y", status: "succeeded", metrics: { durationMs: 0 } }),
  ], { streaming: false });
  assert.deepEqual(unmeasured.kinds, [
    { kind: "edit", running: false, models: [] },
    { kind: "search", ms: 0, running: false, models: [] },
  ], "a kind that measured nothing has no ms, while a measured zero keeps its zero");
});

test("steps group into the models the transcript attributed, in first appearance order, with names from the catalog", () => {
  const summary = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { durationMs: 1_000 } }), { model: "anthropic/claude-sonnet", thinkingLevel: "medium" }),
    call("read", { id: "b", metrics: { durationMs: 500 } }),
    attributed(call("bash", { id: "c", status: "succeeded", metrics: { durationMs: 2_000 } }), {
      model: "openrouter/anthropic/claude", thinkingLevel: "high",
    }),
    attributed(call("edit", { id: "d", metrics: { durationMs: 1_500 } }), { model: "anthropic/claude-sonnet", thinkingLevel: "low" }),
    attributed(call("grep", { id: "e", metrics: { durationMs: 100 } }), { model: "bare-model" }),
    attributed(call("write", { id: "f", metrics: { durationMs: 200 } }), { model: "" }),
    attributed(call("bash", { id: "g", metrics: { durationMs: 300 } }), { model: "openai/gpt-5" }),
  ], {
    streaming: false,
    currentModel: { provider: "openai", id: "gpt-5", name: "GPT-5" },
    models: [
      { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet" },
      { provider: "openrouter", id: "anthropic/claude", name: "Claude via OpenRouter" },
    ],
  });

  assert.deepEqual(summary.steps.map((step) => step.model), [
    "anthropic/claude-sonnet", undefined, "openrouter/anthropic/claude",
    "anthropic/claude-sonnet", "bare-model", undefined, "openai/gpt-5",
  ], "an un-attributed or empty-model step carries no model");
  assert.deepEqual(summary.steps.map((step) => step.thinkingLevel), [
    "medium", undefined, "high", "low", undefined, undefined, undefined,
  ], "effort is only ever what the transcript attributed");
  assert.deepEqual(summary.models.map((model) => model.key), [
    "anthropic/claude-sonnet", "openrouter/anthropic/claude", "bare-model", "openai/gpt-5",
  ]);

  const [anthropic, openrouter, bare, openai] = summary.models;
  assert.ok(anthropic && openrouter && bare && openai);
  assert.equal(anthropic.provider, "anthropic");
  assert.equal(anthropic.id, "claude-sonnet");
  assert.equal(anthropic.name, "Claude Sonnet", "a catalog entry names the model");
  assert.deepEqual(anthropic.steps.map((step) => step.id), ["a", "d"]);
  assert.equal(anthropic.ms, 2_500);
  assert.equal(anthropic.effort, 2);
  assert.equal(anthropic.effortLevel, "medium");
  assert.equal(anthropic.effortLabel, "Medium");
  assert.equal(anthropic.role, "edit", "the step kind with the greatest summed ms wins the role");
  assert.equal(anthropic.roleLabel, "Editing");
  assert.equal(anthropic.roleVerb, "Editing");
  assert.equal(anthropic.running, false);

  assert.equal(openai.provider, "openai");
  assert.equal(openai.id, "gpt-5");
  assert.equal(openai.name, "GPT-5", "the current model names its own key");
  assert.deepEqual(openai.steps.map((step) => step.id), ["g"]);
  assert.equal(openai.ms, 300);
  assert.equal(openai.effort, 0, "no attributed effort leaves the meter empty");
  assert.equal(openai.effortLevel, undefined);
  assert.equal(openai.effortLabel, undefined);
  assert.equal(openai.role, "run");
  assert.equal(openai.roleLabel, "Running");
  assert.equal(openai.roleVerb, "Running");

  assert.equal(openrouter.provider, "openrouter");
  assert.equal(openrouter.id, "anthropic/claude", "everything after the first slash is the id");
  assert.equal(openrouter.name, "Claude via OpenRouter");
  assert.equal(openrouter.effort, 3);
  assert.equal(openrouter.effortLevel, "high");
  assert.equal(openrouter.role, "run");
  assert.equal(openrouter.roleLabel, "Running");
  assert.equal(openrouter.roleVerb, "Running");

  assert.equal(bare.provider, "", "a key with no slash has no provider");
  assert.equal(bare.id, "bare-model");
  assert.equal(bare.name, "bare-model", "without a catalog or current match the id names it");
  assert.equal(bare.effort, 0);
  assert.equal(bare.effortLevel, undefined);
  assert.equal(bare.effortLabel, undefined);
  assert.equal(bare.role, "search");
  assert.equal(bare.ms, 100);
});

test("the page's current model only names an attributed model and never attributes an unattributed step", () => {
  const currentModel = { provider: "openai", id: "gpt-5", name: "GPT-5" };
  const summary = reasoningSummary([thinking({ id: "a" }), call("read", { id: "b" })], { streaming: false, currentModel });
  assert.deepEqual(summary.steps.map((step) => step.model), [undefined, undefined]);
  assert.deepEqual(summary.steps.map((step) => step.thinkingLevel), [undefined, undefined]);
  assert.deepEqual(summary.models, [], "unattributed steps produce no model groups");
});

test("a model's effort comes only from the effort the transcript attributed to its steps", () => {
  const summary = reasoningSummary([
    attributed(thinking({ id: "a" }), { model: "openai/gpt-5" }),
    thinking({ id: "b" }),
    attributed(thinking({ id: "c" }), { model: "openai/gpt-5", thinkingLevel: "max" }),
  ], {
    streaming: false,
    currentModel: { provider: "openai", id: "gpt-5", name: "GPT-5" },
  });
  assert.deepEqual(summary.steps.map((step) => step.thinkingLevel), [undefined, undefined, "max"]);
  assert.deepEqual(summary.steps.map((step) => step.model), ["openai/gpt-5", undefined, "openai/gpt-5"]);
  assert.equal(summary.models.length, 1);
  assert.equal(summary.models[0]?.effort, 4);
  assert.equal(summary.models[0]?.effortLevel, "max");
  assert.equal(summary.models[0]?.effortLabel, "Maximum");
});

test("a model's effort is the strongest level among its steps, breaking ties to the later level", () => {
  const modelFor = (levels: (string | undefined)[]) => reasoningSummary(
    levels.map((thinkingLevel, index) => attributed(
      thinking({ id: `s${index}` }),
      thinkingLevel === undefined ? { model: "p/m" } : { model: "p/m", thinkingLevel },
    )),
    { streaming: false },
  ).models[0];

  assert.equal(modelFor(["off"])?.effort, 0);
  assert.equal(modelFor(["off"])?.effortLevel, "off");
  assert.equal(modelFor(["off"])?.effortLabel, "Off");
  assert.equal(modelFor(["minimal"])?.effort, 1);
  assert.equal(modelFor(["minimal"])?.effortLabel, "Minimal");
  assert.equal(modelFor(["minimal", "low"])?.effort, 1);
  assert.equal(modelFor(["minimal", "low"])?.effortLevel, "low", "equal ranks keep the later level");
  assert.equal(modelFor(["low", "minimal"])?.effortLevel, "low", "canonical order, not sequence order, picks the later level");
  assert.equal(modelFor(["medium"])?.effort, 2);
  assert.equal(modelFor(["high"])?.effort, 3);
  assert.equal(modelFor(["medium", "xhigh"])?.effort, 4);
  assert.equal(modelFor(["high", "max"])?.effortLevel, "max");
  assert.equal(modelFor(["max", "ultra"])?.effortLevel, "ultra");
  assert.equal(modelFor(["ultra", "xhigh"])?.effortLevel, "ultra");
  assert.equal(modelFor(["xhigh", "high"])?.effortLevel, "xhigh", "the stronger level wins over high");
  assert.equal(modelFor([undefined])?.effort, 0);
  assert.equal(modelFor([undefined])?.effortLevel, undefined);
  assert.equal(modelFor([undefined])?.effortLabel, undefined);
  assert.equal(modelFor(["turbo"])?.effort, 0, "an unknown level ranks at zero");
  assert.equal(modelFor(["turbo"])?.effortLevel, "turbo");
  assert.equal(modelFor(["turbo"])?.effortLabel, undefined);
  assert.equal(modelFor(["turbo", "off"])?.effortLevel, "off", "a known level wins a zero-rank tie");
  assert.equal(modelFor(["turbo", "off"])?.effortLabel, "Off");
});

test("a model's role is the kind it spent the most measured time on, first kind on ties or with no measurements", () => {
  const tie = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { durationMs: 200 } }), { model: "p/m" }),
    attributed(call("read", { id: "b", metrics: { durationMs: 500 } }), { model: "p/m" }),
    attributed(call("read", { id: "c", metrics: { durationMs: 200 } }), { model: "p/m" }),
    attributed(call("edit", { id: "d", metrics: { durationMs: 700 } }), { model: "p/m" }),
  ], { streaming: false });
  assert.equal(tie.models[0]?.role, "read", "read and edit tie at 700ms; read appeared first");
  assert.equal(tie.models[0]?.roleLabel, "Reading");
  assert.equal(tie.models[0]?.roleVerb, "Reading");
  assert.equal(tie.models[0]?.ms, 1_600);

  const editWins = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { durationMs: 200 } }), { model: "p/m" }),
    attributed(call("read", { id: "b", metrics: { durationMs: 500 } }), { model: "p/m" }),
    attributed(call("edit", { id: "c", metrics: { durationMs: 800 } }), { model: "p/m" }),
  ], { streaming: false });
  assert.equal(editWins.models[0]?.role, "edit");
  assert.equal(editWins.models[0]?.roleLabel, "Editing");

  const unmeasured = reasoningSummary([
    attributed(thinking({ id: "a" }), { model: "p/m" }),
    attributed(call("bash", { id: "b" }), { model: "p/m" }),
  ], { streaming: false });
  assert.equal(unmeasured.models[0]?.role, "reasoning", "with no measurements the first kind holds the role");
  assert.equal(unmeasured.models[0]?.ms, undefined);
});

test("a model sums its steps' input and output tokens and cost when any step reported them", () => {
  const summary = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { inputTokens: 100, outputTokens: 20, costUsd: 0.01 } }), { model: "p/m" }),
    attributed(call("read", { id: "b", metrics: { inputTokens: 50 } }), { model: "p/m" }),
    attributed(call("edit", { id: "c", metrics: { outputTokens: 30 } }), { model: "p/m" }),
    attributed(call("bash", { id: "d", metrics: { durationMs: 100 } }), { model: "p/m" }),
  ], { streaming: false });
  assert.equal(summary.models[0]?.tokens, 200);
  assert.equal(summary.models[0]?.costUsd, 0.01);
  assert.equal(summary.models[0]?.ms, 100);

  const zero = reasoningSummary([
    attributed(thinking({ id: "z", metrics: { inputTokens: 0, outputTokens: 0, costUsd: 0 } }), { model: "p/m" }),
  ], { streaming: false });
  assert.equal(zero.models[0]?.tokens, 0, "a reported zero is a measurement");
  assert.equal(zero.models[0]?.costUsd, 0);

  const none = reasoningSummary([
    attributed(thinking({ id: "n", metrics: { durationMs: 10 } }), { model: "p/m" }),
  ], { streaming: false });
  const model = none.models[0];
  assert.ok(model);
  assert.equal(model.tokens, undefined);
  assert.equal(model.costUsd, undefined);
  assert.deepEqual(Object.keys(model).filter((key) => key === "tokens" || key === "costUsd"), []);
});

test("the running model is the first running step with a model, and a model runs while any of its steps does", () => {
  const summary = reasoningSummary([
    attributed(call("bash", { id: "a", status: "succeeded" }), { model: "p/one" }),
    call("read", { id: "b", status: "running" }),
    attributed(call("bash", { id: "c", status: "running" }), { model: "p/two" }),
    attributed(call("bash", { id: "d", status: "running" }), { model: "p/one" }),
  ], { streaming: true, now: 10_000 });
  assert.equal(summary.runningModel, "p/two", "a running step without a model is skipped");
  const one = summary.models.find((model) => model.key === "p/one");
  const two = summary.models.find((model) => model.key === "p/two");
  assert.equal(one?.running, true);
  assert.equal(two?.running, true);

  const settled = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { completedAt: 1_000 } }), { model: "p/one" }),
  ], { streaming: false });
  assert.equal(settled.runningModel, undefined);
  assert.equal(settled.models[0]?.running, false);

  const unmodeled = reasoningSummary([call("read", { status: "running" })], { streaming: true, now: 10_000 });
  assert.equal(unmodeled.runningModel, undefined);
});

test("failed counts errors and failed tool calls, counting one failed call once", () => {
  const summary = reasoningSummary([
    error({ id: "e1" }),
    error({ id: "e2" }),
    call("read", { id: "t1", failed: true, status: "failed" }),
    call("bash", { id: "t2", status: "failed" }),
    call("edit", { id: "t3", status: "succeeded" }),
    call("write", { id: "t4", status: "running" }),
    thinking({ id: "s1" }),
    call("grep", { id: "t5", failed: false, status: "succeeded" }),
  ], { streaming: false });
  assert.equal(summary.failed, 4);
  assert.deepEqual(summary.steps.map((step) => step.failed), [true, true, true, true, false, false, false, false]);
});

test("sources dedupe the references its tool calls proved, drop scratch files outside the cwd and keep every unique one", () => {
  const summary = reasoningSummary([
    call("read", { id: "r1", args: { path: "/repo/a.ts" } }),
    call("read", { id: "r2", args: { path: "/repo/a.ts" } }),
    call("bash", { id: "b1", output: "https://github.com/DaniFdz/HUI/pull/580 and session:abc12345" }),
    call("bash", { id: "b2", output: "https://github.com/DaniFdz/HUI/pull/580 session:abc12345" }),
    call("read", { id: "r3", args: { path: "/tmp/scratch/note.txt" } }),
    call("read", { id: "r4", args: { path: "/tmp/hui-work/keep.txt" } }),
    call("bash", { id: "b3", output: "wrote 8f14e45f-ceea-467a-9b1d-000000000001.json" }),
    thinking({ id: "s1", args: { path: "/repo/not-a-call.ts" } }),
    error({ id: "e1", args: { path: "/repo/not-a-call.ts" } }),
    call("bash", { id: "b4", output: "https://github.com/DaniFdz/HUI/issues/12" }),
  ], { streaming: false, cwd: "/tmp/hui-work" });
  assert.deepEqual(summary.sources, [
    { kind: "file", path: "/repo/a.ts" },
    { kind: "pull", number: 580, href: "https://github.com/DaniFdz/HUI/pull/580" },
    { kind: "session", query: "abc12345" },
    { kind: "file", path: "/tmp/hui-work/keep.txt" },
    { kind: "issue", number: 12, href: "https://github.com/DaniFdz/HUI/issues/12" },
  ]);

  const scratch = call("read", { id: "r3", args: { path: "/tmp/scratch/note.txt" } });
  assert.deepEqual(reasoningSummary([scratch], { streaming: false }).sources, [], "no cwd leaves scratch files out");
  assert.deepEqual(reasoningSummary([scratch], { streaming: false, cwd: "/repo" }).sources, []);
  assert.deepEqual(reasoningSummary([scratch], { streaming: false, cwd: "/tmp/scratch" }).sources,
    [{ kind: "file", path: "/tmp/scratch/note.txt" }]);
  assert.deepEqual(reasoningSummary([scratch], { streaming: false, cwd: "/" }).sources,
    [{ kind: "file", path: "/tmp/scratch/note.txt" }], "a conversation rooted at / works in every temp root");

  const many = Array.from({ length: 5 }, (_, index) =>
    call("read", { id: `m${index}`, args: { path: `/repo/file-${index}.ts` } }));
  assert.equal(reasoningSummary(many, { streaming: false }).sources.length, 5, "the summary itself does not cap sources");

  const links = call("bash", {
    id: "links",
    output: Array.from({ length: 5 }, (_, index) => `https://github.com/DaniFdz/HUI/pull/${index + 1}`).join(" "),
  });
  assert.deepEqual(
    reasoningSummary([links], { streaming: false }).sources.map((reference) => reference.kind === "pull" ? reference.number : undefined),
    [1, 2, 3, 4, 5],
    "one call printing five pull requests proves all five sources",
  );
});

test("a settled summary is deterministic, ignoring now and the wall clock", () => {
  const items = [
    thinking({ id: "a", metrics: { timestamp: 1_000, completedAt: 5_000 } }),
    call("bash", { id: "b", status: "running" }),
    call("read", { id: "c", metrics: { timestamp: 4_000 } }),
  ];
  const spy = vi.spyOn(Date, "now");
  try {
    const first = reasoningSummary(items, { streaming: false, now: 1 });
    const second = reasoningSummary(items, { streaming: false, now: 9_999_999 });
    assert.deepEqual(first, second);
    assert.equal(first.ms, 4_000);
    assert.equal(first.remainingMs, 0);
    assert.equal(first.runningModel, undefined);
    assert.deepEqual(first.steps.map((step) => step.running), [false, false, false]);
    assert.equal(spy.mock.calls.length, 0);
  } finally {
    spy.mockRestore();
  }
});

test("an empty trail is a quiet empty summary", () => {
  assert.deepEqual(reasoningSummary([], { streaming: false }), {
    steps: [], kinds: [], models: [], sources: [], failed: 0, live: false, remainingMs: 0,
  });
  assert.deepEqual(reasoningSummary([], { streaming: true, now: 1_000 }), {
    steps: [], kinds: [], models: [], sources: [], failed: 0, live: true, remainingMs: 1,
  });
});
