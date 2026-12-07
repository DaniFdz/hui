/** Presentation of HUI's own model-request measurements, and the cache-read share a provider's token counts imply.
 * The chat header's context popover and the Settings model-metrics dialog read the same sample, so both name its phases
 * the same way: prefill (time to first token and prompt throughput, an estimate that includes queueing), decode (output
 * throughput over the generation span) and the cache hit share of the prompt tokens the provider reported. */
import type { ModelMetric } from "../api/schema/model-metrics.ts";

const countFormat = new Intl.NumberFormat();

/** A rate or another value HUI did not measure reads "—", never a fabricated zero. */
export function metricRate(value: number | undefined): string {
  return value === undefined ? "—" : `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} tok/s`;
}

export function metricSeconds(ms: number | undefined): string {
  return ms === undefined ? "—" : `${seconds(ms)} s`;
}

/** The same durations without the space before the unit, for a sentence a transcript row reads ("0.84s TTFT"). */
export function metricSecondsCompact(ms: number | undefined): string {
  return ms === undefined ? "—" : `${seconds(ms)}s`;
}

function seconds(ms: number): string {
  return ms < 10_000 ? (ms / 1000).toFixed(2) : String(Math.round(ms / 1000));
}

export function metricCount(value: number | undefined): string {
  return value === undefined ? "—" : countFormat.format(value);
}

export function metricPercent(rate: number | undefined): string {
  return rate === undefined ? "—" : `${(rate * 100).toFixed(1)}%`;
}

export type MetricTokens = Pick<ModelMetric, "inputTokens" | "cacheReadTokens" | "cacheWriteTokens">;

/** The share of a request's prompt tokens the provider served from its cache: cache reads over new input, cache reads
 * and cache writes. Undefined when the provider reports no cache counts at all, so a provider that does not cache is
 * never shown as a total miss. */
export function cacheHitRate(metric: MetricTokens): number | undefined {
  const read = metric.cacheReadTokens;
  const write = metric.cacheWriteTokens;
  if (read === undefined && write === undefined) return undefined;
  const prompt = (metric.inputTokens ?? 0) + (read ?? 0) + (write ?? 0);
  return prompt > 0 ? (read ?? 0) / prompt : undefined;
}

/** Prefill as the context popover's row reads it: the prompt throughput measured over the wait to first token, said to
 * be an estimate (queue plus prefill). A request HUI saw no first token of says "—" alone, never "— prompt (est.)". */
export function metricPrefillRate(metric: Pick<ModelMetric, "promptTokensPerSecond">): string {
  const rate = metricRate(metric.promptTokensPerSecond);
  return metric.promptTokensPerSecond === undefined ? rate : `${rate} prompt (est.)`;
}

/** Cache as one line: the hit share and the read/write counts behind it, or that the provider reported none. */
export function metricCache(metric: MetricTokens): string {
  const rate = cacheHitRate(metric);
  if (rate === undefined) return "Not reported";
  const parts = [`${metricPercent(rate)} hit`];
  if (metric.cacheReadTokens !== undefined) parts.push(`${metricCount(metric.cacheReadTokens)} read`);
  if ((metric.cacheWriteTokens ?? 0) > 0) parts.push(`${metricCount(metric.cacheWriteTokens)} written`);
  return parts.join(" · ");
}
