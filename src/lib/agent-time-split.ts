/**
 * Pure maths for `<hui-agent-time-split>`: sanitizes the slices a caller passes,
 * merges more than four into the three largest plus a gray Other, allocates the
 * strip's ticks so every positive part gets one and no tick is lost to rounding,
 * rounds shares to whole percentages that sum to a hundred, and formats the
 * component's default hour-and-minute durations. Rendering belongs to
 * `components/agent-time-split.ts`.
 */

import { formatCompactDuration } from "./agent-tree.ts";

export type AgentTimeSlice = { id: string; label: string; ms: number; color?: string };

export const AGENT_TIME_SPLIT_COLORS = [
  "var(--session-color-blue)",
  "var(--session-color-purple)",
  "var(--session-color-pink)",
  "var(--session-color-yellow)",
  "var(--muted)",
] as const;

export const AGENT_TIME_SPLIT_DEFAULT_TICKS = 60;
export const AGENT_TIME_SPLIT_MIN_TICKS = 12;
export const AGENT_TIME_SPLIT_MAX_TICKS = 160;

export type TimeSliceShare = { percent: number; label: string };

const safeMs = (ms: number): number => typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;

const color = (index: number): string => AGENT_TIME_SPLIT_COLORS[Math.min(index, AGENT_TIME_SPLIT_COLORS.length - 1)]!;

/** Valid pieces with default colours; past `maxSlices`, the largest three stay and the rest become gray `Other (n)`. */
export function normalizeTimeSlices(slices: readonly AgentTimeSlice[], maxSlices = 4): AgentTimeSlice[] {
  const limit = Math.max(0, Math.trunc(maxSlices));
  if (limit === 0) return [];
  const clean = slices.map((slice) => ({ ...slice, ms: safeMs(slice.ms) }));
  const merged = clean.length <= limit
    ? clean
    : (() => {
        const keep = Math.max(1, limit - 1);
        const ranked = clean.map((slice, index) => ({ slice, index })).sort((left, right) => right.slice.ms - left.slice.ms || left.index - right.index);
        const keptIndices = new Set(ranked.slice(0, keep).map(({ index }) => index));
        const kept = clean.filter((_, index) => keptIndices.has(index));
        const rest = clean.filter((_, index) => !keptIndices.has(index));
        return [
          ...kept,
          { id: "other", label: `Other (${rest.length})`, ms: rest.reduce((sum, slice) => sum + slice.ms, 0), color: AGENT_TIME_SPLIT_COLORS.at(-1)! },
        ];
      })();
  return merged.map((slice, index) => slice.color ? slice : { ...slice, color: color(index) });
}

export function totalTimeMs(slices: readonly AgentTimeSlice[]): number {
  return slices.reduce((sum, slice) => sum + safeMs(slice.ms), 0);
}

/** Whole percentages summing to 100; a positive piece rounded to nothing reads `<1%`. */
export function sliceShares(slices: readonly AgentTimeSlice[]): TimeSliceShare[] {
  const total = totalTimeMs(slices);
  if (total <= 0) return slices.map(() => ({ percent: 0, label: "0%" }));
  const raw = slices.map((slice) => (safeMs(slice.ms) / total) * 100);
  const percents = raw.map(Math.floor);
  let remaining = 100 - percents.reduce((sum, value) => sum + value, 0);
  const ranked = raw.map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .filter(({ fraction }) => fraction > 0)
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (let index = 0; index < ranked.length && remaining > 0; index += 1) {
    percents[ranked[index]!.index]! += 1;
    remaining -= 1;
  }
  for (let index = 0; remaining > 0 && slices.length > 0; index = (index + 1) % slices.length) {
    percents[index]! += 1;
    remaining -= 1;
  }
  return slices.map((slice, index) => {
    const percent = percents[index] ?? 0;
    return { percent, label: safeMs(slice.ms) > 0 && percent === 0 ? "<1%" : `${percent}%` };
  });
}

/** Tick counts for `ticks` clamped to 12–160; each positive slice gets at least one and the counts sum to the total. */
export function allocateTicks(slices: readonly AgentTimeSlice[], ticks = AGENT_TIME_SPLIT_DEFAULT_TICKS): number[] {
  const clamped = Math.max(
    AGENT_TIME_SPLIT_MIN_TICKS,
    Math.min(AGENT_TIME_SPLIT_MAX_TICKS, Math.trunc(Number.isFinite(ticks) ? ticks : AGENT_TIME_SPLIT_DEFAULT_TICKS)),
  );
  const counts = slices.map(() => 0);
  const total = totalTimeMs(slices);
  if (total <= 0) return counts;
  const positive = slices.map((slice, index) => ({ slice, index }))
    .filter(({ slice }) => safeMs(slice.ms) > 0);
  if (positive.length === 0) return counts;
  if (positive.length >= clamped) {
    for (const { index } of positive.slice(0, clamped)) counts[index] = 1;
    return counts;
  }
  for (const { index } of positive) counts[index] = 1;
  const remaining = clamped - positive.length;
  const raw = slices.map((slice) => (safeMs(slice.ms) / total) * remaining);
  const floors = raw.map(Math.floor);
  for (const { index } of positive) counts[index]! += floors[index]!;
  let left = remaining - positive.reduce((sum, { index }) => sum + floors[index]!, 0);
  const ranked = positive.map(({ index }) => ({ index, fraction: raw[index]! - Math.floor(raw[index]!) }))
    .sort((leftItem, rightItem) => rightItem.fraction - leftItem.fraction || leftItem.index - rightItem.index);
  for (const { index } of ranked) {
    if (left <= 0) break;
    counts[index]! += 1;
    left -= 1;
  }
  for (let index = 0; left > 0; index = (index + 1) % ranked.length) {
    counts[ranked[index]!.index]! += 1;
    left -= 1;
  }
  return counts;
}

/** The component's default duration: `38h 48m`, minutes under an hour, `<1m` under a minute, days past 100 hours. */
export function formatTimeSplitDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  if (ms < 60_000) return "<1m";
  const minutes = Math.round(ms / 60_000);
  if (minutes > 6_000) {
    const totalHours = Math.floor(minutes / 60);
    return `${Math.floor(totalHours / 24)}d ${totalHours % 24}h`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours === 0 ? `${rest}m` : `${hours}h ${String(rest).padStart(2, "0")}m`;
}

/** HUI's Activity view format: compact seconds and milliseconds under an hour, the affectUI hours/minutes/days above it. */
export function formatActivityTimeSplitDuration(ms: number): string {
  return Number.isFinite(ms) && ms > 0 && ms < 3_600_000 ? formatCompactDuration(ms) : formatTimeSplitDuration(ms);
}
