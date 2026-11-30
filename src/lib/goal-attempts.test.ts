/**
 * The goal measure's answers: what a direction makes better, which runs count as settled, how the best one compares to
 * the baseline, the measurement's own noise, and the number formatting the Run status goal section prints.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { SessionGoal } from "../api/sessions.ts";
import { formatChangePercent, formatMetricValue, formatSignedValue, goalMeasure } from "./goal-attempts.ts";

type Attempt = NonNullable<SessionGoal["attempts"]>[number];

const goal = (attempts: Attempt[], direction: "lower" | "higher" = "lower"): SessionGoal => ({
  objective: "make the build fast",
  status: "active",
  createdAt: "2026-11-14T09:00:00.000Z",
  updatedAt: "2026-11-14T10:00:00.000Z",
  continuations: 2,
  metric: { label: "build time", unit: "s", direction },
  attempts,
});

const attempt = (n: number, value: number | undefined, decision: Attempt["decision"], hypothesis = `hypothesis ${n}`): Attempt => ({
  n,
  hypothesis,
  value,
  decision,
  at: "2026-11-14T09:30:00.000Z",
});

test("the best run is the smallest for a lower-is-better metric and the largest for a higher-is-better one", () => {
  const values = [attempt(1, 10, "baseline"), attempt(2, 5, "kept"), attempt(3, 20, "reverted")];
  const lower = goalMeasure(goal(values, "lower"));
  assert.ok(lower);
  assert.equal(lower.baseline.n, 1);
  assert.equal(lower.best?.n, 2, "a lower build time is the better one");
  assert.equal(lower.improvement, 5, "5s off the baseline is a positive improvement");
  assert.equal(lower.changePercent, -50, "and the measured value itself dropped by half");

  const higher = goalMeasure(goal(values, "higher"));
  assert.ok(higher);
  assert.equal(higher.best?.n, 3, "a higher throughput is the better one");
  assert.equal(higher.improvement, 10);
  assert.equal(higher.changePercent, 100, "the measured value itself doubled");
});

test("flipping the direction on the same values turns the same drop from a win into a loss", () => {
  const values = [attempt(1, 10, "baseline"), attempt(2, 5, "kept")];
  const lower = goalMeasure(goal(values, "lower"));
  const higher = goalMeasure(goal(values, "higher"));
  assert.ok(lower && higher);
  assert.equal(lower.rows[1]?.verdict, "better");
  assert.equal(higher.rows[1]?.verdict, "worse", "the same 10 → 5 drop is a regression when higher is better");
  assert.ok((lower.improvement ?? 0) > 0);
  assert.equal(higher.improvement, 0, "no run beat the baseline, so nothing improved");
  assert.ok(higher.rows.every((row) => row.verdict !== "better"), "a lower value is never a win when higher is better");
  // A regression is never a win, whichever way the value moved: only the direction-aware verdict says so.
  assert.equal(higher.best?.n, 1, "the baseline stays the best run of a metric that got worse");
  assert.equal(higher.changePercent, 0, "and the best value is unchanged, however low the other run measured");
});

test("a reverted run is measured, while a running or discarded one is not", () => {
  const measure = goalMeasure(goal([
    attempt(1, 10, "baseline"),
    attempt(2, 8, "reverted"),
    attempt(3, 4, "running"),
    attempt(4, 2, "discarded"),
  ], "lower"));
  assert.ok(measure);
  assert.equal(measure.runs, 4, "the panel holds every row the goal recorded");
  assert.equal(measure.best?.n, 2, "a reverted run still counts as a measurement");
  assert.equal(measure.improvement, 2);
  assert.deepEqual(measure.rows.map((row) => row.verdict), ["baseline", "better", "none", "none"], "an unsettled run decides nothing");
});

test("a discarded run that measured better than the best is neither the best nor a win", () => {
  const measure = goalMeasure(goal([
    attempt(1, 10, "baseline"),
    attempt(2, 6, "kept"),
    attempt(3, 1, "discarded"),
  ], "lower"));
  assert.ok(measure);
  assert.equal(measure.best?.n, 2, "a discarded measurement does not set the best");
  assert.equal(measure.improvement, 4, "and it does not inflate the improvement");
  assert.equal(measure.rows[2]?.verdict, "none");
  assert.equal(measure.rows[2]?.delta, -9, "the value it measured is still the value it shows");
});

test("each row carries its own distance from the baseline and the verdict its direction gives it", () => {
  const measure = goalMeasure(goal([
    attempt(1, 10, "baseline"),
    attempt(2, 7.5, "kept"),
    attempt(3, 10, "kept"),
    attempt(4, 13, "reverted"),
    attempt(5, undefined, "running"),
  ], "lower"));
  assert.ok(measure);
  assert.deepEqual(measure.rows.map((row) => row.delta), [0, -2.5, 0, 3, undefined]);
  assert.deepEqual(measure.rows.map((row) => row.verdict), ["baseline", "better", "even", "worse", "none"]);
});

test("a goal with no metric, no attempts or no baseline measures nothing", () => {
  assert.equal(goalMeasure(undefined), undefined);
  assert.equal(goalMeasure({ ...goal([]), attempts: undefined }), undefined);
  assert.equal(goalMeasure({ ...goal([attempt(1, 10, "kept")]), metric: undefined }), undefined, "no metric, no direction");
  assert.equal(goalMeasure(goal([attempt(1, 10, "kept"), attempt(2, 5, "kept")])), undefined, "nothing to measure against");
  assert.equal(goalMeasure(goal([attempt(1, 10, "running")])), undefined, "a baseline that never settled is no baseline");
});

test("a zero baseline has no percentage, and no settled run leaves no best", () => {
  const zero = goalMeasure(goal([attempt(1, 0, "baseline"), attempt(2, 4, "kept")], "higher"));
  assert.ok(zero);
  assert.equal(zero.changePercent, undefined, "a share of zero is not a change anyone can read");
  assert.equal(zero.best?.n, 2, "the best run is still measured");

  const unsettled = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, undefined, "running")]));
  assert.ok(unsettled);
  assert.equal(unsettled.best?.n, 1, "the baseline is the only measurement there is");
  const cleared = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, undefined, "running")], "lower"));
  assert.ok(cleared);
  assert.equal(cleared.changePercent, 0, "the best is the baseline itself");
  assert.equal(cleared.improvement, 0);
});

test("the noise floor is the settled values' median absolute deviation, only once three of them settled", () => {
  const two = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, 12, "kept")]));
  assert.ok(two);
  assert.equal(two.noiseFloor, undefined, "two runs say nothing about spread");
  assert.equal(two.confidence, undefined);

  const three = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, 12, "kept"), attempt(3, 11, "kept")]));
  assert.ok(three);
  assert.equal(three.noiseFloor, 1, "the values 10, 11, 12 sit within one unit of their median");
  assert.equal(three.improvement, 0);

  const flat = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, 10, "kept"), attempt(3, 10, "kept")]));
  assert.ok(flat);
  assert.equal(flat.noiseFloor, 0, "identical values spread not at all");
  assert.equal(flat.confidence, undefined, "and nothing can be said in units of no noise");

  const spread = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, 9.8, "kept"), attempt(3, 10.2, "kept")]));
  assert.ok(spread);
  assert.ok(Math.abs((spread.noiseFloor ?? 0) - 0.2) < 1e-9, `median deviation is 0.2, not ${spread.noiseFloor}`);
});

test("confidence carries the improvement's own sign, in noise floors", () => {
  const values = [attempt(1, 10, "baseline"), attempt(2, 8, "kept"), attempt(3, 12, "reverted")];
  const lower = goalMeasure(goal(values, "lower"));
  assert.ok(lower);
  // Settled values 10, 8, 12: median 10, deviations 0, 2, 2, so the noise floor is 2.
  assert.equal(lower.noiseFloor, 2);
  assert.equal(lower.improvement, 2);
  assert.equal(lower.confidence, 1, "one noise floor better than the baseline");

  const higher = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, 14, "reverted"), attempt(3, 6, "kept")], "higher"));
  assert.ok(higher);
  // Settled values 10, 14, 6: median 10, deviations 0, 4, 4, so the noise floor is 4, and the best is 14.
  assert.equal(higher.noiseFloor, 4);
  assert.equal(higher.improvement, 4);
  assert.equal(higher.confidence, 1);

  // Better is never negative here: the baseline is one of the settled values, so it holds the best whenever a run stayed
  // level or regressed. A regression is a zero improvement with worse rows, never a signed score.
  const regression = goalMeasure(goal([attempt(1, 10, "baseline"), attempt(2, 14, "kept"), attempt(3, 11, "kept")], "lower"));
  assert.ok(regression);
  assert.equal(regression.noiseFloor, 1);
  assert.equal(regression.improvement, 0, "the baseline stays the best run");
  assert.equal(regression.confidence, 0);
  assert.deepEqual(regression.rows.map((row) => row.verdict), ["baseline", "worse", "worse"]);
});

test("a value keeps two decimals at most, loses its trailing zeros, and carries its unit with no space", () => {
  assert.equal(formatMetricValue(12.84, "s"), "12.84s");
  assert.equal(formatMetricValue(1.28, "s"), "1.28s");
  assert.equal(formatMetricValue(128, "MB"), "128MB");
  assert.equal(formatMetricValue(12.8, "s"), "12.8s", "a trailing zero is trimmed");
  assert.equal(formatMetricValue(12.004, "s"), "12s", "and so is a third decimal");
  assert.equal(formatMetricValue(12.006, "s"), "12.01s", "a third decimal that rounds up shows two");
  assert.equal(formatMetricValue(3, undefined), "3");
  assert.equal(formatMetricValue(-1.5, "s"), "−1.5s", "HUI's own minus, like every other number here");
});

test("a signed value speaks its sign and a change percent keeps its decimals", () => {
  assert.equal(formatSignedValue(-11.56, "s"), "−11.56s");
  assert.equal(formatSignedValue(3, "ms"), "+3ms");
  assert.equal(formatSignedValue(0, "s"), "0s", "no change takes no sign");
  assert.equal(formatSignedValue(-0.001, "s"), "0s", "and neither does a change too small to print");
  assert.equal(formatSignedValue(2.5, "MB"), "+2.5MB");

  assert.equal(formatChangePercent(-90, 1), "−90.0%");
  assert.equal(formatChangePercent(-65, 0), "−65%");
  assert.equal(formatChangePercent(-90.04, 1), "−90.0%");
  assert.equal(formatChangePercent(12.5, 0), "+13%", "a rise says so, so it can never pass for a drop");
  assert.equal(formatChangePercent(0, 0), "0%");
  assert.doesNotMatch(formatChangePercent(-12, 1), /-/u, "never the ASCII hyphen");
});
