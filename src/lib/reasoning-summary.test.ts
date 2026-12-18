/**
 * What the activity trail's summary model decides: each step's kind, clock, running mark and model attribution, the
 * kind counts, the models that worked with their effort, role, time, tokens and cost, the failed count, the
 * deduplicated sources, the live label, and the words a compact fold, its counts and a screen reader announcement
 * print.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import {
  reasoningAnnouncement,
  reasoningCounts,
  reasoningDuration,
  reasoningKindInfo,
  reasoningSummary,
  type ReasoningKind,
  type TrailItem,
} from "./reasoning-summary.ts";

const thinking = (extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "thinking", id: "think-1", text: "plan", ...extra }) as unknown as TrailItem;
const call = (name: string, extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "tool", id: name, name, ...extra }) as unknown as TrailItem;
const error = (extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "error", id: "err-1", text: "boom", ...extra }) as unknown as TrailItem;
const attributed = (item: TrailItem, extra: { model?: string; thinkingLevel?: string }): TrailItem =>
  ({ ...item, ...extra }) as unknown as TrailItem;

test("every reasoning kind carries its label, role, verbs, count noun and live label", () => {
  const expectations: readonly (readonly [ReasoningKind, string, string, string, string, string, string, string])[] = [
    ["reasoning", "Reasoning", "Reasoning", "Reasoning", "Reasoned", "thought", "thoughts", "Thinking…"],
    ["read", "Read", "Reading", "Reading", "Read", "read", "reads", "Working…"],
    ["edit", "Edit", "Editing", "Editing", "Edited", "edit", "edits", "Working…"],
    ["write", "Write", "Writing", "Writing", "Wrote", "write", "writes", "Working…"],
    ["search", "Search", "Searching", "Searching", "Searched", "search", "searches", "Working…"],
    ["run", "Run", "Running", "Running", "Ran", "run", "runs", "Working…"],
    ["fetch", "Fetch", "Fetching", "Fetching", "Fetched", "fetch", "fetches", "Working…"],
    ["browser", "Browser", "Browsing", "Browsing", "Browsed", "browser step", "browser steps", "Working…"],
    ["other", "Other", "Working", "Working", "Worked", "call", "calls", "Working…"],
    ["error", "Error", "Error", "Errored", "Errored", "error", "errors", "Working…"],
  ];
  for (const [kind, label, role, roleVerb, done, one, many, liveLabel] of expectations) {
    assert.deepEqual(reasoningKindInfo(kind), { label, role, roleVerb, done, noun: { one, many }, liveLabel }, kind);
  }
  // The kind info is a copy: a view that mutates what it was handed cannot corrupt the next read.
  const first = reasoningKindInfo("run");
  first.noun.one = "mutated";
  assert.equal(reasoningKindInfo("run").noun.one, "run");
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

test("kind totals keep first appearance order and count each kind", () => {
  const summary = reasoningSummary([
    call("bash", { id: "b", status: "running" }),
    attributed(thinking({ id: "a", metrics: { durationMs: 2_000, completedAt: 2_000 } }), { model: "anthropic/claude" }),
    call("read", { id: "c", status: "running", metrics: { durationMs: 0 } }),
    attributed(call("bash", { id: "d", status: "succeeded", metrics: { durationMs: 1_000 } }), { model: "anthropic/claude" }),
    attributed(call("read", { id: "e", status: "succeeded" }), { model: "openai/gpt" }),
    attributed(call("bash", { id: "f", status: "succeeded" }), { model: "openai/gpt" }),
  ], { streaming: true, now: 5_000 });
  assert.deepEqual(summary.kinds, [
    { kind: "run", count: 3 },
    { kind: "reasoning", count: 1 },
    { kind: "read", count: 2 },
  ]);
});

test("steps carry only the model the transcript attributed, with its provider and catalog or current name", () => {
  const summary = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { durationMs: 1_000 } }), { model: "anthropic/claude-sonnet" }),
    call("read", { id: "b", metrics: { durationMs: 500 } }),
    attributed(call("bash", { id: "c", status: "succeeded", metrics: { durationMs: 2_000 } }), {
      model: "openrouter/anthropic/claude",
    }),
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
    "anthropic/claude-sonnet", undefined, "openrouter/anthropic/claude", "bare-model", undefined, "openai/gpt-5",
  ], "an unattributed or empty-model step carries no model");
  assert.deepEqual(summary.steps.map((step) => step.modelProvider), [
    "anthropic", undefined, "openrouter", "", undefined, "openai",
  ]);
  assert.deepEqual(summary.steps.map((step) => step.modelName), [
    "Claude Sonnet", undefined, "Claude via OpenRouter", "bare-model", undefined, "GPT-5",
  ], "a catalog entry or the current model names it, and without either the id names it");
  const bare = summary.steps[1]!;
  assert.deepEqual(Object.keys(bare).filter((key) => key.startsWith("model")), [],
    "an unattributed step carries no model key at all");
});

test("the page's current model only names an attributed step and never attributes an unattributed one", () => {
  const currentModel = { provider: "openai", id: "gpt-5", name: "GPT-5" };
  const summary = reasoningSummary([thinking({ id: "a" }), call("read", { id: "b" })], { streaming: false, currentModel });
  assert.deepEqual(summary.steps.map((step) => step.model), [undefined, undefined]);
  assert.deepEqual(summary.steps.map((step) => step.modelName), [undefined, undefined]);
  assert.deepEqual(summary.models, [], "an unattributed stretch names no model, not even the page's current one");
});

test("models group only what the transcript attributed, naming each from the catalog, the current model or its id", () => {
  const summary = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { durationMs: 1_000 } }), { model: "anthropic/claude-sonnet", thinkingLevel: "high" }),
    call("read", { id: "b", metrics: { durationMs: 500 } }),
    attributed(call("bash", { id: "c", status: "succeeded", metrics: { durationMs: 2_000 } }), {
      model: "openrouter/anthropic/claude",
    }),
    attributed(call("bash", { id: "d", status: "succeeded", metrics: { durationMs: 300 } }), { model: "openai/gpt-5" }),
    attributed(call("write", { id: "e", metrics: { durationMs: 100 } }), { model: "" }),
  ], {
    streaming: false,
    currentModel: { provider: "openai", id: "gpt-5", name: "GPT-5" },
    models: [
      { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet" },
      { provider: "openrouter", id: "anthropic/claude", name: "Claude via OpenRouter" },
    ],
  });
  assert.deepEqual(summary.models.map((model) => model.key), [
    "anthropic/claude-sonnet", "openrouter/anthropic/claude", "openai/gpt-5",
  ], "one group per attributed model key, in first-appearance order, with no group for an unattributed step");
  assert.deepEqual(summary.models.map((model) => [model.provider, model.id, model.name]), [
    ["anthropic", "claude-sonnet", "Claude Sonnet"],
    ["openrouter", "anthropic/claude", "Claude via OpenRouter"],
    ["openai", "gpt-5", "GPT-5"],
  ], "a catalog entry names a model, the current model names itself, and without either the id names it");
  assert.deepEqual(summary.models.map((model) => model.steps.map((step) => step.id)), [
    ["a"], ["c"], ["d"],
  ], "each group keeps its own steps in transcript order");

  const bare = reasoningSummary([attributed(call("read", { id: "r" }), { model: "bare-model" })], { streaming: false });
  assert.deepEqual(bare.models.map((model) => [model.provider, model.id, model.name]), [["", "bare-model", "bare-model"]]);
});

test("a model's effort meter takes its highest attributed level and prints a word only for a named level", () => {
  const effortOf = (levels: readonly (string | undefined)[]) => {
    const summary = reasoningSummary(levels.map((level, index) => attributed(
      call("read", { id: `r${index}`, status: "succeeded" }),
      { model: "anthropic/claude", ...(level === undefined ? {} : { thinkingLevel: level }) },
    )), { streaming: false });
    const model = summary.models[0]!;
    return [model.effort, model.effortLevel, model.effortLabel];
  };
  assert.deepEqual(effortOf([undefined]), [0, undefined, undefined], "nothing attributed is zero bars and no word");
  assert.deepEqual(effortOf(["low"]), [1, "low", "Low"]);
  assert.deepEqual(effortOf(["low", "high", "medium"]), [3, "high", "High"], "the highest rank wins over order");
  assert.deepEqual(effortOf(["high", "low"]), [3, "high", "High"]);
  assert.deepEqual(effortOf(["off"]), [0, "off", "Off"]);
  assert.deepEqual(effortOf(["minimal"]), [1, "minimal", "Minimal"]);
  assert.deepEqual(effortOf(["medium"]), [2, "medium", "Medium"]);
  assert.deepEqual(effortOf(["xhigh"]), [4, "xhigh", "Extra high"]);
  assert.deepEqual(effortOf(["max"]), [4, "max", "Maximum"]);
  assert.deepEqual(effortOf(["low", "max"]), [4, "max", "Maximum"], "a tie inside one rank lets the stronger level name it");
  assert.deepEqual(effortOf(["turbo"]), [0, "turbo", undefined], "an unknown level fills no bar and prints no word");
});

test("a model's role follows its most measured time, reads its verb while live and its past tense once settled", () => {
  const measured = reasoningSummary([
    attributed(call("read", { id: "r", status: "succeeded", metrics: { durationMs: 1_000 } }), { model: "openai/gpt" }),
    attributed(call("bash", { id: "b", status: "succeeded", metrics: { durationMs: 5_000 } }), { model: "openai/gpt" }),
    attributed(thinking({ id: "t", metrics: { durationMs: 2_000 } }), { model: "openai/gpt" }),
  ], { streaming: false });
  assert.deepEqual(
    measured.models.map((model) => [model.role, model.roleLabel, model.roleVerb, model.roleDone, model.ms, model.running]),
    [["run", "Running", "Running", "Ran", 8_000, false]],
    "the run took the most measured time and reads its past tense once settled",
  );

  const tie = reasoningSummary([
    attributed(call("read", { id: "r", status: "succeeded", metrics: { durationMs: 1_000 } }), { model: "openai/gpt" }),
    attributed(call("bash", { id: "b", status: "succeeded", metrics: { durationMs: 1_000 } }), { model: "openai/gpt" }),
  ], { streaming: false });
  assert.equal(tie.models[0]?.role, "read", "a tie falls to the first kind the model ran");
  assert.equal(tie.models[0]?.roleDone, "Read");

  const unmeasured = reasoningSummary([
    attributed(thinking({ id: "t" }), { model: "openai/gpt" }),
    attributed(call("bash", { id: "b", status: "succeeded" }), { model: "openai/gpt" }),
  ], { streaming: false });
  assert.equal(unmeasured.models[0]?.role, "reasoning", "nothing measured keeps the first kind it ran");
  assert.equal(unmeasured.models[0]?.roleDone, "Reasoned");

  const live = reasoningSummary([
    attributed(call("bash", { id: "b", status: "running", metrics: { timestamp: 1_000 } }), { model: "openai/gpt" }),
  ], { streaming: true, now: 4_000 });
  assert.deepEqual(
    live.models.map((model) => [model.running, model.roleVerb, model.roleDone]),
    [[true, "Running", "Ran"]],
    "a running model carries its present-tense verb beside the settled word",
  );

  const settledWithRunning = reasoningSummary([
    attributed(call("read", { id: "r", status: "succeeded", metrics: { durationMs: 2_000 } }), { model: "openai/gpt", thinkingLevel: "high" }),
    attributed(call("bash", { id: "b", status: "succeeded", metrics: { durationMs: 500 } }), { model: "openai/gpt", thinkingLevel: "low" }),
  ], { streaming: true, now: 10_000 });
  assert.equal(settledWithRunning.models[0]?.running, false, "a model whose steps all settled is never marked running");
  assert.equal(settledWithRunning.models[0]?.roleDone, "Read");
});

test("a model sums only the tokens and cost its own steps measured", () => {
  const measured = reasoningSummary([
    attributed(thinking({ id: "a", metrics: { durationMs: 1_000, inputTokens: 100, outputTokens: 20, costUsd: 0.1 } }), { model: "anthropic/claude" }),
    attributed(call("bash", { id: "b", status: "succeeded", metrics: { durationMs: 1_000, inputTokens: 50, costUsd: 0.02 } }), { model: "anthropic/claude" }),
    attributed(call("read", { id: "c", status: "succeeded", metrics: { durationMs: 500 } }), { model: "anthropic/claude" }),
    call("read", { id: "d", status: "succeeded", metrics: { inputTokens: 999, outputTokens: 999, costUsd: 9 } }),
  ], { streaming: false });
  assert.equal(measured.models[0]?.tokens, 170, "the tokens of both measured steps add up, the third measured none");
  assert.ok(Math.abs((measured.models[0]?.costUsd ?? 0) - 0.12) < 1e-9,
    "both measured costs add up, and an unattributed step's cost joins no model");
  assert.equal(measured.models[0]?.steps.length, 3, "an unattributed step belongs to no model's steps");

  const unmeasured = reasoningSummary([
    attributed(call("read", { id: "r", status: "succeeded", metrics: { durationMs: 500 } }), { model: "anthropic/claude" }),
  ], { streaming: false });
  assert.equal(unmeasured.models[0]?.tokens, undefined, "a model whose steps measured no tokens carries none");
  assert.equal(unmeasured.models[0]?.costUsd, undefined, "and no invented cost");
  assert.equal("tokens" in unmeasured.models[0]!, false);
  assert.equal("costUsd" in unmeasured.models[0]!, false);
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
    assert.deepEqual(first.steps.map((step) => step.running), [false, false, false]);
    assert.equal(spy.mock.calls.length, 0);
  } finally {
    spy.mockRestore();
  }
});

test("an empty trail is a quiet empty summary", () => {
  assert.deepEqual(reasoningSummary([], { streaming: false }), {
    steps: [], kinds: [], models: [], sources: [], failed: 0, live: false,
    work: "thought", liveLabel: "Thinking…",
  });
  assert.deepEqual(reasoningSummary([], { streaming: true, now: 1_000 }), {
    steps: [], kinds: [], models: [], sources: [], failed: 0, live: true,
    work: "thought", liveLabel: "Thinking…",
  });
});

test("a summary says whether it only thought or worked, and a tool or error makes it work", () => {
  assert.equal(reasoningSummary([thinking({ id: "a" }), thinking({ id: "b" })], { streaming: false }).work, "thought");
  assert.equal(reasoningSummary([thinking({ id: "a" }), call("read", { id: "b" })], { streaming: false }).work, "worked");
  assert.equal(reasoningSummary([call("bash", { id: "a" })], { streaming: false }).work, "worked");
  assert.equal(reasoningSummary([error({ id: "a" })], { streaming: false }).work, "worked", "a failure is work, not thought");
  assert.equal(reasoningSummary([], { streaming: false }).work, "thought");
});

test("a live summary names what it is doing from its running step, else its newest, else thought", () => {
  assert.equal(reasoningSummary([], { streaming: true, now: 1_000 }).liveLabel, "Thinking…");
  assert.equal(reasoningSummary([thinking({ id: "th" })], { streaming: true, now: 10_000 }).liveLabel, "Thinking…");
  assert.equal(reasoningSummary([call("bash", { id: "b", status: "running" })], { streaming: true, now: 10_000 }).liveLabel, "Working…");
  assert.equal(reasoningSummary([
    call("bash", { id: "b", status: "running" }),
    thinking({ id: "th", metrics: { completedAt: 5_000 } }),
  ], { streaming: true, now: 10_000 }).liveLabel, "Working…", "a running step speaks over a newer settled one");
  assert.equal(reasoningSummary([call("read", { id: "r", status: "succeeded" })], { streaming: false }).liveLabel, "Working…",
    "a settled summary still carries its newest step's live words for a later live redraw");
});

test("compact counts skip a thought-only stretch and print the rest in canonical order with a +N tail", () => {
  const onlyThought = reasoningSummary([thinking({ id: "a", metrics: { durationMs: 1_900 } })], { streaming: false });
  assert.equal(reasoningCounts(onlyThought), "", "`Thought for 1.9s` already says it, so no `1 thought` follows");
  assert.equal(reasoningCounts(reasoningSummary([], { streaming: false })), "");

  const order = reasoningSummary([
    thinking({ id: "t1" }),
    call("web_fetch", { id: "t2" }),
    call("browser", { id: "t3" }),
    call("bash", { id: "t4" }),
    call("grep", { id: "t5" }),
    call("read", { id: "t6" }),
    call("write", { id: "t7" }),
    call("apply_patch", { id: "t8" }),
    call("codemode", { id: "t9" }),
    error({ id: "t10" }),
  ], { streaming: false });
  assert.equal(reasoningCounts(order, 20), "1 edit, 1 write, 1 read, 1 search, 1 run, 1 fetch, 1 browser step, 1 call, 1 error, 1 thought",
    "canonical order, never appearance order");

  const counts = reasoningSummary([
    call("bash", { id: "b1", status: "succeeded" }),
    thinking({ id: "t1" }),
    call("bash", { id: "b2", status: "succeeded" }),
  ], { streaming: false });
  assert.equal(reasoningCounts(counts), "2 runs, 1 thought", "plural nouns follow their number");

  const many = reasoningSummary([
    call("apply_patch", { id: "e1" }),
    call("apply_patch", { id: "e2" }),
    call("read", { id: "r1" }),
    call("bash", { id: "b1" }),
    error({ id: "x1" }),
  ], { streaming: false });
  assert.equal(reasoningCounts(many), "2 edits, 1 read, 1 run, +1", "three kinds shown, the rest in the tail");
  assert.equal(reasoningCounts(many, 1), "2 edits, +3");
  assert.equal(reasoningCounts(many, 0), "");

  const single = reasoningSummary([call("bash", { id: "b1" })], { streaming: false });
  assert.equal(reasoningCounts(single), "1 run");

  const two = reasoningSummary([thinking({ id: "t1" }), thinking({ id: "t2" }), error({ id: "x1" })], { streaming: false });
  assert.equal(reasoningCounts(two), "1 error, 2 thoughts", "a stretch with an error counts, and repeats its plurals");
});

test("a settled announcement reads what it did, how long, what it counted and how many steps", () => {
  const worked = reasoningSummary([
    call("bash", { id: "b1", status: "succeeded", metrics: { durationMs: 2_900 } }),
    thinking({ id: "t1", metrics: { durationMs: 1_900 } }),
  ], { streaming: false });
  assert.equal(worked.ms, 4_800);
  assert.equal(reasoningAnnouncement(worked), "Worked for 4.8s, 1 run, 1 thought, 2 steps");

  const thought = reasoningSummary([thinking({ id: "t1", metrics: { durationMs: 1_900 } })], { streaming: false });
  assert.equal(reasoningAnnouncement(thought), "Thought for 1.9s, 1 step");

  const unmeasured = reasoningSummary([call("bash", { id: "b1", status: "succeeded" })], { streaming: false });
  assert.equal(reasoningAnnouncement(unmeasured), "Worked, 1 run, 1 step");

  const manySteps = reasoningSummary([
    call("read", { id: "r1", metrics: { durationMs: 1_000 } }),
    call("read", { id: "r2", metrics: { durationMs: 1_000 } }),
    call("read", { id: "r3", metrics: { durationMs: 1_000 } }),
    call("read", { id: "r4", metrics: { durationMs: 1_000 } }),
  ], { streaming: false });
  assert.equal(reasoningAnnouncement(manySteps), "Worked for 4.0s, 4 reads, 4 steps");

  const live = reasoningSummary([thinking({ id: "t1" })], { streaming: true, now: 10_000 });
  assert.equal(reasoningAnnouncement(live), "", "a live stretch announces nothing; it is still going");
  assert.equal(reasoningAnnouncement(reasoningSummary([], { streaming: false })), "",
    "an empty stretch has nothing to announce");
});
