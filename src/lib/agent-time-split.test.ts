import assert from "node:assert/strict";
import { test } from "vitest";
import {
  AGENT_TIME_SPLIT_COLORS, allocateTicks, formatActivityTimeSplitDuration, formatTimeSplitDuration, normalizeTimeSlices, sliceShares, totalTimeMs,
  type AgentTimeSlice,
} from "./agent-time-split.ts";

const slice = (id: string, ms: number, extra: Partial<AgentTimeSlice> = {}): AgentTimeSlice => ({ id, label: id, ms, ...extra });

test("sanitised slices take the affectUI colour order and keep their own colours", () => {
  const slices = normalizeTimeSlices([
    slice("working", 25_100_000), slice("tool", 6_500_000), slice("waiting", -5), slice("idle", Number.NaN),
    slice("explicit", 1_000, { color: "hotpink" }),
  ]);
  assert.equal(slices.length, 4);
  assert.deepEqual(slices.map(({ id, ms, color }) => ({ id, ms, color })), [
    { id: "working", ms: 25_100_000, color: AGENT_TIME_SPLIT_COLORS[0] },
    { id: "tool", ms: 6_500_000, color: AGENT_TIME_SPLIT_COLORS[1] },
    { id: "explicit", ms: 1_000, color: "hotpink" },
    { id: "other", ms: 0, color: AGENT_TIME_SPLIT_COLORS[4] },
  ]);
  assert.equal(totalTimeMs(slices), 31_601_000);
});

test("more than four slices keep the three largest and roll the rest into Other (n)", () => {
  const slices = normalizeTimeSlices([
    slice("one", 10), slice("two", 40), slice("three", 20), slice("four", 30), slice("five", 5), slice("six", 1),
  ]);
  assert.deepEqual(slices.map(({ id, label, ms }) => ({ id, label, ms })), [
    { id: "two", label: "two", ms: 40 },
    { id: "three", label: "three", ms: 20 },
    { id: "four", label: "four", ms: 30 },
    { id: "other", label: "Other (3)", ms: 16 },
  ]);
  assert.equal(normalizeTimeSlices([]).length, 0);
});

test("shares round to whole percentages that sum to a hundred and tiny pieces read <1%", () => {
  const shares = sliceShares([slice("a", 1_000), slice("b", 1_000), slice("c", 1_000)]);
  assert.deepEqual(shares.map(({ percent }) => percent), [34, 33, 33]);
  assert.equal(shares.reduce((sum, share) => sum + share.percent, 0), 100);
  const tiny = sliceShares([slice("big", 99_999), slice("tiny", 1), slice("none", 0)]);
  assert.deepEqual(tiny.map(({ label }) => label), ["100%", "<1%", "0%"]);
  assert.deepEqual(sliceShares([slice("empty", 0)]).map(({ label }) => label), ["0%"]);
});

test("tick allocation gives every positive slice at least one tick and sums to the strip", () => {
  const slices = normalizeTimeSlices([slice("working", 25_100_000), slice("tool", 6_500_000), slice("waiting", 10_410_000), slice("idle", 3_390_000)]);
  for (const ticks of [12, 60, 160]) {
    const counts = allocateTicks(slices, ticks);
    assert.equal(counts.reduce((sum, count) => sum + count, 0), ticks, `sum at ${ticks}`);
    assert.ok(counts.every((count) => count >= 1), `each positive slice gets one at ${ticks}`);
    assert.deepEqual(counts, allocateTicks(slices, ticks));
  }
  assert.deepEqual(allocateTicks([slice("big", 100), slice("tiny", 1), slice("zero", 0)], 12), [11, 1, 0]);
  assert.deepEqual(allocateTicks([slice("zero", 0)], 60), [0]);
  assert.equal(allocateTicks(slices, 1).reduce((sum, count) => sum + count, 0), 12, "ticks clamp to 12");
  assert.equal(allocateTicks(slices, 1_000).reduce((sum, count) => sum + count, 0), 160, "ticks clamp to 160");
});

test("durations read as hours and minutes, minutes under an hour, and days past 100 hours", () => {
  assert.deepEqual(
    [0, -100, 29_000, 60_000, 22 * 60_000, 6 * 3_600_000 + 30 * 60_000, 38 * 3_600_000 + 48 * 60_000, 100 * 3_600_000, 108 * 3_600_000 + 30 * 60_000].map(formatTimeSplitDuration),
    ["0m", "0m", "<1m", "1m", "22m", "6h 30m", "38h 48m", "100h 00m", "4d 12h"],
  );
});

test("the Activity formatter keeps compact seconds under an hour and affectUI hours or days above it", () => {
  assert.deepEqual(
    [0, 250, 12_400, 194_000, 3_900_000, 38 * 3_600_000 + 48 * 60_000, 108 * 3_600_000 + 30 * 60_000].map(formatActivityTimeSplitDuration),
    ["0m", "250ms", "12s", "3m 14s", "1h 05m", "38h 48m", "4d 12h"],
  );
});
