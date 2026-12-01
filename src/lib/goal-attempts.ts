/**
 * A goal's measured attempts, read for the Run status goal section: the baseline every attempt is measured against, the
 * best settled one for the metric's own direction, and one row per attempt with the verdict that direction gives it.
 * Better is a direction-aware answer, never the raw sign of a value, so a regression cannot be drawn as a win; the
 * popover's metric line and table, and the trigger's own detail, all read this one module and cannot disagree about what
 * a run measured. The noise floor and the confidence derived from it are computed here and tested, for a later surface:
 * no current view reads them.
 */
import type { SessionGoal } from "../api/sessions.ts";

export type GoalAttempt = NonNullable<SessionGoal["attempts"]>[number];
export type GoalMetric = NonNullable<SessionGoal["metric"]>;

/** One attempt's verdict: only "better" is a win, and only a settled measurement can earn it. */
export type GoalAttemptVerdict = "baseline" | "better" | "worse" | "even" | "none";

export type GoalAttemptRow = {
  attempt: GoalAttempt;
  /** The measured value's distance from the baseline, when both carry a finite one. */
  delta?: number;
  verdict: GoalAttemptVerdict;
};

export type GoalMeasure = {
  metric: GoalMetric;
  /** The run every other one is measured against: the first settled attempt whose decision is "baseline". */
  baseline: GoalAttempt & { value: number };
  /** The settled run with the best measurement for the metric's direction, the baseline included. */
  best: (GoalAttempt & { value: number }) | undefined;
  /** The attempts the panel holds, running and discarded ones included. */
  runs: number;
  /** The best value's signed change from the baseline, in percent: lower-is-better improvement reads negative. */
  changePercent: number | undefined;
  /** How far the best is from the baseline in the metric's own units: positive is better, negative is worse. The
   * baseline is always a settled candidate, so a best can tie it or beat it but never lose to it: this is structurally
   * at least 0, and 0 means nothing beat the baseline. */
  improvement: number | undefined;
  /** The measurement's own spread: the median absolute deviation of the settled values, once three settled. */
  noiseFloor: number | undefined;
  /** The improvement in noise floors, once the settled values spread at all. */
  confidence: number | undefined;
  /** One row per attempt, in the order the goal recorded them. */
  rows: readonly GoalAttemptRow[];
};

type MeasuredAttempt = GoalAttempt & { value: number };

const MINUS = "−";

/** An attempt whose measurement settled: not still running, not discarded, and carrying a finite value. */
function settledAttempt(attempt: GoalAttempt): attempt is MeasuredAttempt {
  if (attempt.decision === "running" || attempt.decision === "discarded") return false;
  return Number.isFinite(attempt.value);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** Whether `value` beats `baseline` for this metric. Equality is not a win, and neither is a smaller-is-worse metric. */
function isBetter(value: number, baseline: number, direction: GoalMetric["direction"]): boolean {
  return direction === "lower" ? value < baseline : value > baseline;
}

/** One attempt's verdict against the baseline: only a settled run of a metric's own direction is ever "better". */
function verdictOf(attempt: GoalAttempt, baseline: MeasuredAttempt, direction: GoalMetric["direction"]): GoalAttemptVerdict {
  if (attempt.decision === "baseline") return "baseline";
  if (!settledAttempt(attempt)) return "none";
  if (attempt.value === baseline.value) return "even";
  return isBetter(attempt.value, baseline.value, direction) ? "better" : "worse";
}

/**
 * The goal's measured runs, or undefined when it has no metric or no settled baseline to measure against. A reverted
 * attempt still counts as settled — it was measured — while a running or discarded one measured nothing, so it can
 * neither set the best nor win a row.
 */
export function goalMeasure(goal: SessionGoal | undefined): GoalMeasure | undefined {
  const metric = goal?.metric;
  const attempts = goal?.attempts ?? [];
  if (!metric || attempts.length === 0) return undefined;
  const settled = attempts.filter(settledAttempt);
  const baseline = settled.find((attempt) => attempt.decision === "baseline");
  if (!baseline) return undefined;

  let best: MeasuredAttempt | undefined;
  for (const attempt of settled) {
    if (!best || isBetter(attempt.value, best.value, metric.direction)) best = attempt;
  }

  const changePercent = best === undefined || baseline.value === 0
    ? undefined
    : ((best.value - baseline.value) / Math.abs(baseline.value)) * 100;
  const improvement = best === undefined
    ? undefined
    : metric.direction === "lower" ? baseline.value - best.value : best.value - baseline.value;

  let noiseFloor: number | undefined;
  if (settled.length >= 3) {
    const center = median(settled.map((attempt) => attempt.value));
    noiseFloor = median(settled.map((attempt) => Math.abs(attempt.value - center)));
  }
  const confidence = noiseFloor !== undefined && noiseFloor > 0 && improvement !== undefined
    ? improvement / noiseFloor
    : undefined;

  const rows = attempts.map((attempt): GoalAttemptRow => {
    const value = attempt.value;
    const delta = typeof value === "number" && Number.isFinite(value) ? value - baseline.value : undefined;
    return { attempt, delta, verdict: verdictOf(attempt, baseline, metric.direction) };
  });

  return {
    metric,
    baseline,
    best,
    runs: attempts.length,
    changePercent,
    improvement,
    noiseFloor,
    confidence,
    rows,
  };
}

/** Two decimals at most, trailing zeros trimmed, and the unit right against the number: `12.84s`, `1.28s`, `128MB`. */
export function formatMetricValue(value: number, unit?: string): string {
  return `${trimAmount(value)}${unit ?? ""}`;
}

/** The same reading with its sign spoken: a `+` for a gain, HUI's typographic minus for a loss (`−11.56s`, `+3ms`). */
export function formatSignedValue(value: number, unit?: string): string {
  const rounded = roundAmount(value);
  const sign = rounded > 0 ? "+" : rounded < 0 ? MINUS : "";
  return `${sign}${trimAmount(Math.abs(rounded))}${unit ?? ""}`;
}

/** A percentage with a fixed number of decimals, never a positive value passed off as a drop: `−90.0%`, `+12%`. */
export function formatChangePercent(percent: number, digits: 0 | 1): string {
  const rounded = roundAmount(percent);
  const sign = rounded > 0 ? "+" : rounded < 0 ? MINUS : "";
  return `${sign}${Math.abs(rounded).toFixed(digits)}%`;
}

function roundAmount(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A rounded amount as text: `12.84`, `1.28`, `128`, with no trailing zeros and HUI's own minus for a negative one. */
function trimAmount(value: number): string {
  const rounded = roundAmount(value);
  return rounded < 0 ? `${MINUS}${-rounded}` : String(rounded);
}
