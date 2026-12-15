/**
 * Pure projection of a conversation's Run Trace Waterfall: groups transcript entries and subagent tasks into turns,
 * lays each reasoning step, tool call, subagent run, compaction and reply onto a shared horizontal timeline, flags the
 * slowest step, and rolls up per-turn duration, tokens, cache hit share and cost.
 */
import type { SubagentTaskView } from "../api/schema/session-events.ts";
import type { TranscriptMetrics } from "../api/schema/sessions.ts";

/** Minimal structural entry accepted by `buildSessionTrace`, satisfied by both `TranscriptEntry` and `TranscriptItem`. */
export type TraceInputEntry =
  | { metrics?: TranscriptMetrics; kind: "message"; role: "user" | "assistant"; text: string }
  | { metrics?: TranscriptMetrics; kind: "thinking"; text: string }
  | { metrics?: TranscriptMetrics; kind: "tool"; id: string; name: string; args?: unknown; output?: string; failed?: boolean }
  | { metrics?: TranscriptMetrics; kind: "compaction"; summary: string; tokensBefore: number }
  | { metrics?: TranscriptMetrics; kind: "call"; bot?: string; startedAt: number; endedAt: number; summary?: string }
  | { metrics?: TranscriptMetrics; kind: "error"; message?: string; text?: string };

export type TraceSpanKind = "thinking" | "tool" | "subagent" | "message" | "compaction" | "call" | "error";

export type TraceSpan = {
  id: string;
  kind: TraceSpanKind;
  label: string;
  detail?: string;
  startMs: number;
  durationMs: number;
  timed: boolean;
  offsetPercent: number;
  widthPercent: number;
  tokens?: number;
  costUsd?: number;
  failed?: boolean;
  running?: boolean;
  slowest?: boolean;
  sessionId?: string;
};

export type TraceTurn = {
  index: number;
  prompt: string;
  startedAt?: number;
  totalDurationMs: number;
  hasLiveTimings: boolean;
  totalTokens: number;
  cacheHitPercent: number | null;
  totalCostUsd: number | null;
  llmCalls: number;
  toolCalls: number;
  errorCount: number;
  spans: readonly TraceSpan[];
};

export type SessionTrace = {
  turns: readonly TraceTurn[];
  totalDurationMs: number;
  totalTokens: number;
  totalCostUsd: number | null;
  cacheHitPercent: number | null;
};

type RawSpan = {
  id: string;
  kind: TraceSpanKind;
  label: string;
  detail?: string;
  absStart?: number;
  durationMs?: number;
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  failed?: boolean;
  running?: boolean;
  sessionId?: string;
};

type RawTurn = {
  index: number;
  prompt: string;
  startedAt?: number;
  spans: RawSpan[];
};

function truncate(text: string, max: number): string {
  const sample = text.length > max * 4 ? text.slice(0, max * 4) : text;
  const clean = sample.replace(/\s+/gu, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function toolLabel(entry: Extract<TraceInputEntry, { kind: "tool" }>): { label: string; detail?: string } {
  const args = entry.args && typeof entry.args === "object" ? entry.args as Record<string, unknown> : undefined;
  const hint = typeof args?.["path"] === "string"
    ? args["path"]
    : typeof args?.["command"] === "string"
      ? args["command"]
      : typeof args?.["to"] === "string"
        ? args["to"]
        : typeof args?.["label"] === "string"
          ? args["label"]
          : typeof args?.["action"] === "string"
            ? args["action"]
            : undefined;
  const shortHint = hint ? truncate(hint, 42) : undefined;
  const outputPreview = entry.output ? truncate(entry.output, 140) : undefined;
  return {
    label: shortHint ? `${entry.name}: ${shortHint}` : entry.name,
    ...(outputPreview ? { detail: outputPreview } : {}),
  };
}

function entryMetricsSpan(entry: TraceInputEntry, id: string): RawSpan | undefined {
  const metrics = entry.metrics;
  const absStart = typeof metrics?.timestamp === "number" && Number.isFinite(metrics.timestamp) ? metrics.timestamp : undefined;
  const durationMs = typeof metrics?.durationMs === "number" && Number.isFinite(metrics.durationMs) && metrics.durationMs >= 0 ? metrics.durationMs : undefined;
  const inputTokens = metrics?.inputTokens;
  const outputTokens = metrics?.outputTokens;
  const cacheReadTokens = metrics?.cacheReadTokens;
  const cacheWriteTokens = metrics?.cacheWriteTokens;
  const tokens = inputTokens !== undefined || outputTokens !== undefined
    ? (inputTokens ?? 0) + (outputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
    : undefined;
  const common = {
    id,
    ...(absStart !== undefined ? { absStart } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(typeof metrics?.costUsd === "number" && Number.isFinite(metrics.costUsd) ? { costUsd: metrics.costUsd } : {}),
  };

  if (entry.kind === "thinking") {
    return { ...common, kind: "thinking", label: "Reasoning", ...(entry.text.trim() ? { detail: truncate(entry.text, 140) } : {}) };
  }
  if (entry.kind === "tool") {
    const { label, detail } = toolLabel(entry);
    return { ...common, kind: "tool", label, ...(detail ? { detail } : {}), ...(entry.failed ? { failed: true } : {}) };
  }
  if (entry.kind === "message" && entry.role === "assistant") {
    return { ...common, kind: "message", label: "Assistant reply", ...(entry.text.trim() ? { detail: truncate(entry.text, 140) } : {}) };
  }
  if (entry.kind === "compaction") {
    return { ...common, kind: "compaction", label: `Compaction (${entry.tokensBefore.toLocaleString()} tokens)`, detail: truncate(entry.summary, 140) };
  }
  if (entry.kind === "call") {
    const callDur = Math.max(0, entry.endedAt - entry.startedAt);
    return { ...common, kind: "call", label: entry.bot ? `Call · ${entry.bot}` : "Voice call", absStart: entry.startedAt, durationMs: callDur, ...(entry.summary ? { detail: truncate(entry.summary, 140) } : {}) };
  }
  if (entry.kind === "error") {
    return { ...common, kind: "error", label: "Error", detail: truncate(entry.message ?? entry.text ?? "Error", 140), failed: true };
  }
  return undefined;
}

function subagentRawSpan(task: SubagentTaskView, now: number): RawSpan {
  const absStart = Date.parse(task.startedAt);
  const running = task.status === "running" || task.status === "starting" || task.status === "queued";
  const absEnd = task.endedAt ? Date.parse(task.endedAt) : running ? now : Date.parse(task.updatedAt);
  const validStart = Number.isFinite(absStart) ? absStart : undefined;
  const validEnd = Number.isFinite(absEnd) ? absEnd : undefined;
  const durationMs = validStart !== undefined && validEnd !== undefined ? Math.max(0, validEnd - validStart) : undefined;
  const detail = task.error ?? task.summary;
  return {
    id: `subagent:${task.taskId}`,
    kind: "subagent",
    label: `Subagent: ${truncate(task.title, 36)}`,
    ...(detail ? { detail: truncate(detail, 140) } : {}),
    ...(validStart !== undefined ? { absStart: validStart } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    failed: task.status === "failed" || task.status === "timed_out" || task.status === "interrupted",
    running,
    sessionId: task.sessionId,
  };
}

function cacheShare(cacheRead: number, input: number, cacheWrite = 0): number | null {
  const denom = cacheRead + input + cacheWrite;
  return denom > 0 ? Math.round((cacheRead / denom) * 100) : null;
}

/** Projects a session's transcript and subagent tasks into per-turn waterfall timelines. */
export function buildSessionTrace(
  transcript: readonly TraceInputEntry[],
  subagents: readonly SubagentTaskView[],
  now = Date.now(),
): SessionTrace {
  const rawTurns: RawTurn[] = [];
  let current: RawTurn | undefined;

  for (let i = 0; i < transcript.length; i += 1) {
    const entry = transcript[i]!;
    if (entry.kind === "message" && entry.role === "user") {
      current = {
        index: rawTurns.length + 1,
        prompt: truncate(entry.text || "User message", 80),
        ...(typeof entry.metrics?.timestamp === "number" ? { startedAt: entry.metrics.timestamp } : {}),
        spans: [],
      };
      rawTurns.push(current);
      continue;
    }
    const span = entryMetricsSpan(entry, `entry:${i}`);
    if (!span) continue;
    if (!current) {
      current = {
        index: 1,
        prompt: "Session activity",
        ...(span.absStart !== undefined ? { startedAt: span.absStart } : {}),
        spans: [],
      };
      rawTurns.push(current);
    }
    if (current.startedAt === undefined && span.absStart !== undefined) current.startedAt = span.absStart;
    current.spans.push(span);
  }

  if (subagents.length > 0) {
    if (!rawTurns.length) {
      const firstStart = Date.parse(subagents[0]!.startedAt);
      rawTurns.push({
        index: 1,
        prompt: "Subagent activity",
        ...(Number.isFinite(firstStart) ? { startedAt: firstStart } : {}),
        spans: [],
      });
    }
    for (const task of subagents) {
      const span = subagentRawSpan(task, now);
      let target = rawTurns[rawTurns.length - 1]!;
      if (span.absStart !== undefined) {
        for (let t = rawTurns.length - 1; t >= 0; t -= 1) {
          const turnStart = rawTurns[t]!.startedAt;
          if (turnStart !== undefined && span.absStart >= turnStart - 1_000) {
            target = rawTurns[t]!;
            break;
          }
        }
      }
      target.spans.push(span);
    }
  }

  let sessionDurationMs = 0;
  let sessionTokens = 0;
  let sessionCost = 0;
  let hasSessionCost = false;
  let sessionCacheRead = 0;
  let sessionCacheWrite = 0;
  let sessionInput = 0;

  const turns: TraceTurn[] = rawTurns.filter((t) => t.spans.length > 0).map((turn, idx) => {
    const timedSpans = turn.spans.filter((s) => s.durationMs !== undefined && s.durationMs > 0);
    const hasLiveTimings = timedSpans.length > 0;
    const absStarts = turn.spans.map((s) => s.absStart).filter((v): v is number => v !== undefined);
    const baseStart = turn.startedAt ?? (absStarts.length ? Math.min(...absStarts) : undefined);

    let cursorMs = 0;
    const placed: { raw: RawSpan; startMs: number; durationMs: number; timed: boolean }[] = [];
    for (const raw of turn.spans) {
      const timed = raw.durationMs !== undefined && raw.durationMs > 0;
      const startMs = baseStart !== undefined && raw.absStart !== undefined
        ? Math.max(0, raw.absStart - baseStart)
        : cursorMs;
      const durationMs = timed ? raw.durationMs! : 0;
      placed.push({ raw, startMs, durationMs, timed });
      cursorMs = Math.max(cursorMs, startMs + durationMs);
    }

    const totalDurationMs = hasLiveTimings
      ? Math.max(1, ...placed.map((p) => p.startMs + p.durationMs))
      : 0;

    let slowestIdx = -1;
    if (timedSpans.length >= 2) {
      let maxDur = 0;
      for (let i = 0; i < placed.length; i += 1) {
        if (placed[i]!.timed && placed[i]!.durationMs > maxDur) {
          maxDur = placed[i]!.durationMs;
          slowestIdx = i;
        }
      }
    }

    let turnTokens = 0;
    let turnCost = 0;
    let hasTurnCost = false;
    let turnCacheRead = 0;
    let turnCacheWrite = 0;
    let turnInput = 0;
    let llmCalls = 0;
    let toolCalls = 0;
    let errorCount = 0;

    const count = placed.length;
    const spans: TraceSpan[] = placed.map((item, i) => {
      const { raw, startMs, durationMs, timed } = item;
      const offsetPercent = hasLiveTimings
        ? Math.min(98, (startMs / totalDurationMs) * 100)
        : (i / count) * 100;
      const widthPercent = hasLiveTimings
        ? timed
          ? Math.max(1.5, Math.min(100 - offsetPercent, (durationMs / totalDurationMs) * 100))
          : Math.min(4, 100 - offsetPercent)
        : 100 / count;

      if (raw.tokens !== undefined) turnTokens += raw.tokens;
      if (raw.costUsd !== undefined) { turnCost += raw.costUsd; hasTurnCost = true; }
      if (raw.cacheReadTokens !== undefined) turnCacheRead += raw.cacheReadTokens;
      if (raw.cacheWriteTokens !== undefined) turnCacheWrite += raw.cacheWriteTokens;
      if (raw.inputTokens !== undefined) turnInput += raw.inputTokens;
      if (raw.kind === "message" || raw.kind === "thinking") llmCalls += 1;
      if (raw.kind === "tool") toolCalls += 1;
      if (raw.failed || raw.kind === "error") errorCount += 1;

      return {
        id: raw.id,
        kind: raw.kind,
        label: raw.label,
        ...(raw.detail ? { detail: raw.detail } : {}),
        startMs,
        durationMs,
        timed,
        offsetPercent,
        widthPercent,
        ...(raw.tokens !== undefined ? { tokens: raw.tokens } : {}),
        ...(raw.costUsd !== undefined ? { costUsd: raw.costUsd } : {}),
        ...(raw.failed ? { failed: true } : {}),
        ...(raw.running ? { running: true } : {}),
        ...(i === slowestIdx ? { slowest: true } : {}),
        ...(raw.sessionId ? { sessionId: raw.sessionId } : {}),
      };
    });

    sessionDurationMs += totalDurationMs;
    sessionTokens += turnTokens;
    if (hasTurnCost) { sessionCost += turnCost; hasSessionCost = true; }
    sessionCacheRead += turnCacheRead;
    sessionCacheWrite += turnCacheWrite;
    sessionInput += turnInput;

    return {
      index: idx + 1,
      prompt: turn.prompt,
      ...(baseStart !== undefined ? { startedAt: baseStart } : {}),
      totalDurationMs,
      hasLiveTimings,
      totalTokens: turnTokens,
      cacheHitPercent: cacheShare(turnCacheRead, turnInput, turnCacheWrite),
      totalCostUsd: hasTurnCost ? turnCost : null,
      llmCalls,
      toolCalls,
      errorCount,
      spans,
    };
  });

  return {
    turns,
    totalDurationMs: sessionDurationMs,
    totalTokens: sessionTokens,
    totalCostUsd: hasSessionCost ? sessionCost : null,
    cacheHitPercent: cacheShare(sessionCacheRead, sessionInput, sessionCacheWrite),
  };
}
