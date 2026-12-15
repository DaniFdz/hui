/**
 * What a turn's reasoning and tool work adds up to: each step's kind, measured or live duration and the model the
 * transcript attributed to it; the kinds used with their totals; the models that worked with their effort, role, time,
 * tokens and cost; the failed count; and the file, pull-request, issue and session sources the calls proved. Pure data
 * for the Reasoning Summary card, so the view only draws what this decides.
 */
import type { TranscriptItem } from "../api/sessions.ts";
import { toolReferences, usefulReference, type ToolReference } from "./activity-trail.ts";
import { THINKING_LABELS, isThinkingLevel } from "./thinking.ts";
import { toolActivityKind } from "./tool-kinds.ts";

export type ReasoningKind = "reasoning" | "read" | "edit" | "write" | "search" | "run" | "fetch" | "browser" | "other" | "error";
export type TrailItem = Extract<TranscriptItem, { kind: "thinking" | "tool" | "error" }>;

export type ReasoningStep = {
  id: string;
  item: TrailItem;
  kind: ReasoningKind;
  ms?: number;
  running: boolean;
  failed: boolean;
  model?: string;
  thinkingLevel?: string;
};

export type ReasoningKindTotal = {
  kind: ReasoningKind;
  ms?: number;
  running: boolean;
  models: readonly string[];
};

export type ReasoningModel = {
  key: string;
  provider: string;
  id: string;
  name: string;
  effort: number;
  effortLevel?: string;
  effortLabel?: string;
  role: ReasoningKind;
  roleLabel: string;
  roleVerb: string;
  ms?: number;
  steps: readonly ReasoningStep[];
  tokens?: number;
  costUsd?: number;
  running: boolean;
};

export type ReasoningSummary = {
  steps: readonly ReasoningStep[];
  kinds: readonly ReasoningKindTotal[];
  models: readonly ReasoningModel[];
  sources: readonly ToolReference[];
  failed: number;
  ms?: number;
  live: boolean;
  runningModel?: string;
  remainingMs: number;
};

export type ReasoningSummaryOptions = {
  streaming: boolean;
  now?: number;
  turnStartedAt?: number;
  cwd?: string;
  models?: readonly { provider: string; id: string; name: string }[];
  currentModel?: { provider: string; id: string; name: string };
};

const KIND_INFO: Record<ReasoningKind, { label: string; role: string; roleVerb: string }> = {
  reasoning: { label: "Reasoning", role: "Reasoning", roleVerb: "Reasoning" },
  read: { label: "Read", role: "Reading", roleVerb: "Reading" },
  edit: { label: "Edit", role: "Editing", roleVerb: "Editing" },
  write: { label: "Write", role: "Writing", roleVerb: "Writing" },
  search: { label: "Search", role: "Searching", roleVerb: "Searching" },
  run: { label: "Run", role: "Running", roleVerb: "Running" },
  fetch: { label: "Fetch", role: "Fetching", roleVerb: "Fetching" },
  browser: { label: "Browser", role: "Browsing", roleVerb: "Browsing" },
  other: { label: "Other", role: "Working", roleVerb: "Working" },
  error: { label: "Error", role: "Error", roleVerb: "Errored" },
};

/** The words a kind reads as: its label, its role name and the verb a running role uses. */
export function reasoningKindInfo(kind: ReasoningKind): { label: string; role: string; roleVerb: string } {
  const info = KIND_INFO[kind];
  return { label: info.label, role: info.role, roleVerb: info.roleVerb };
}

/** A step's clock: tenths of a second under ten seconds, whole seconds under a minute, then padded minutes and hours.
 * It rounds to the precision it prints and carries into the larger unit, so a span never reads `60s` or `1m 60s`. A
 * span nothing measured is absent rather than zero. */
export function reasoningDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 10_000) {
    const tenths = Math.round(ms / 100);
    if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`;
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}m`;
}

/** Model and effort fields an item may carry once a transcript row records what produced it. */
type ItemAttribution = { model?: unknown; thinkingLevel?: unknown };

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function finiteNumber(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function finiteNonNegative(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function currentModelKey(options: ReasoningSummaryOptions): string | undefined {
  const current = options.currentModel;
  return current ? `${current.provider}/${current.id}` : undefined;
}

function parseModelKey(key: string): { provider: string; id: string } {
  const slash = key.indexOf("/");
  if (slash === -1) return { provider: "", id: key };
  return { provider: key.slice(0, slash), id: key.slice(slash + 1) };
}

function modelName(key: string, provider: string, id: string, options: ReasoningSummaryOptions): string {
  if (key === currentModelKey(options)) return options.currentModel!.name;
  const catalog = options.models?.find((model) => model.provider === provider && model.id === id);
  return catalog ? catalog.name : id;
}

const EFFORT_RANK: Readonly<Record<string, number>> = {
  off: 0,
  minimal: 1,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 4,
  ultra: 4,
};

/** Canonical order used only to break a tie inside one rank: the later, stronger level wins. */
const EFFORT_ORDER: Readonly<Record<string, number>> = {
  off: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
  ultra: 7,
};

function modelEffort(steps: readonly ReasoningStep[]): { effort: number; effortLevel?: string; effortLabel?: string } {
  let bestRank: number | undefined;
  let bestOrder = -1;
  let effortLevel: string | undefined;
  for (const step of steps) {
    const level = step.thinkingLevel;
    if (level === undefined) continue;
    const rank = EFFORT_RANK[level] ?? 0;
    const order = EFFORT_ORDER[level] ?? -1;
    if (bestRank === undefined || rank > bestRank || (rank === bestRank && order > bestOrder)) {
      bestRank = rank;
      bestOrder = order;
      effortLevel = level;
    }
  }
  const effort = bestRank ?? 0;
  const effortLabel = effortLevel !== undefined && isThinkingLevel(effortLevel) ? THINKING_LABELS[effortLevel] : undefined;
  return {
    effort,
    ...(effortLevel !== undefined ? { effortLevel } : {}),
    ...(effortLabel !== undefined ? { effortLabel } : {}),
  };
}

function modelRole(steps: readonly ReasoningStep[]): ReasoningKind {
  const totals = new Map<ReasoningKind, number | undefined>();
  const order: ReasoningKind[] = [];
  for (const step of steps) {
    if (!totals.has(step.kind)) {
      totals.set(step.kind, undefined);
      order.push(step.kind);
    }
    if (step.ms !== undefined) totals.set(step.kind, (totals.get(step.kind) ?? 0) + step.ms);
  }
  let role: ReasoningKind = order[0] ?? "other";
  let best = -1;
  for (const kind of order) {
    const value = totals.get(kind) ?? 0;
    if (value > best) {
      best = value;
      role = kind;
    }
  }
  return role;
}

function stepTokens(step: ReasoningStep): number | undefined {
  const input = finiteNumber(step.item.metrics?.inputTokens);
  const output = finiteNumber(step.item.metrics?.outputTokens);
  if (input === undefined && output === undefined) return undefined;
  return (input ?? 0) + (output ?? 0);
}

/** What each call proved, remembered per item object: a live turn redraws once a second, and rescanning a long
 * call's arguments and output on each redraw is what a long trail cannot afford. A changed call is a new object. */
const STEP_REFERENCES = new WeakMap<Extract<TrailItem, { kind: "tool" }>, ToolReference[]>();

function stepReferences(item: Extract<TrailItem, { kind: "tool" }>): ToolReference[] {
  const remembered = STEP_REFERENCES.get(item);
  if (remembered) return remembered;
  // Every reference one call proved, before the view dedupes and caps them: a call printing five pull requests lists
  // all five, never only the first three.
  const references = toolReferences(item, Infinity);
  STEP_REFERENCES.set(item, references);
  return references;
}

function referenceKey(reference: ToolReference): string {
  if (reference.kind === "file") return `file:${reference.path}`;
  if (reference.kind === "session") return `session:${reference.query}`;
  return `link:${reference.href}`;
}

type KindAccumulator = { kind: ReasoningKind; ms?: number; running: boolean; models: string[] };

/** The whole summary of one turn's reasoning and tool stretch, from its items alone. A settled summary never reads
 * the wall clock. A live one gives at most its last still-running step — even when a settled step follows it, as a
 * parallel call that finished first — a synthetic span from `now` back to the start it can prove: its own timestamp
 * when it carries one, else the latest start or end the other steps proved, else the turn's start; no other step gets
 * one, so two unsettled steps never both count the same wall time. Its total is the sum of defined step spans, capped
 * at wall time since a known turn start, or that wall span alone when no step defined one. A step's model and thinking
 * level are only what the transcript attributed to it: unattributed steps produce no model groups. */
export function reasoningSummary(items: readonly TrailItem[], options: ReasoningSummaryOptions): ReasoningSummary {
  const live = options.streaming === true;
  let nowCache: number | undefined;
  let nowRead = false;
  const readNow = (): number => {
    if (!nowRead) {
      nowRead = true;
      nowCache = options.now ?? Date.now();
    }
    return nowCache as number;
  };

  const turnStartedAt = finiteNumber(options.turnStartedAt);
  const lastIndex = items.length - 1;

  const steps: ReasoningStep[] = [];
  // Each step's own start and proved end, so the one running step's live span reads another step's clock, never its
  // own twice.
  const starts: (number | undefined)[] = [];
  const ends: (number | undefined)[] = [];
  let runningIndex = -1;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const kind: ReasoningKind = item.kind === "thinking" ? "reasoning" : item.kind === "error" ? "error" : toolActivityKind(item);
    const isLast = index === lastIndex;
    const running = live && (item.kind === "tool"
      ? (item.status ?? "running") === "running"
      : item.kind === "thinking"
        ? isLast && item.metrics?.completedAt === undefined
        : false);
    const failed = item.kind === "error" || (item.kind === "tool" && (item.failed === true || item.status === "failed"));

    const metrics = item.metrics;
    const timestamp = finiteNumber(metrics?.timestamp);
    const completedAt = finiteNumber(metrics?.completedAt);
    const durationMs = finiteNonNegative(metrics?.durationMs);
    let ms: number | undefined;
    if (durationMs !== undefined) ms = durationMs;
    else if (timestamp !== undefined && completedAt !== undefined && completedAt >= timestamp) ms = completedAt - timestamp;

    const attribution = item as TrailItem & ItemAttribution;
    const model = nonEmpty(attribution.model);
    const thinkingLevel = nonEmpty(attribution.thinkingLevel);

    if (running) runningIndex = index;
    steps.push({
      id: item.id,
      item,
      kind,
      ...(ms !== undefined ? { ms } : {}),
      running,
      failed,
      ...(model !== undefined ? { model } : {}),
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    });

    let end = completedAt;
    if (durationMs !== undefined && timestamp !== undefined) {
      end = Math.max(end ?? Number.NEGATIVE_INFINITY, timestamp + durationMs);
    }
    starts.push(timestamp);
    ends.push(end);
  }

  // Only the last still-running step counts live time, even with settled steps after it: a parallel call that finished
  // first keeps its own receipt, while the call the turn is still waiting on keeps counting from its own start or the
  // latest start or end proved before it, so two unsettled steps never both count the same wall time.
  if (live && runningIndex >= 0) {
    const target = steps[runningIndex]!;
    if (target.ms === undefined) {
      let otherEnd: number | undefined;
      let otherStart: number | undefined;
      for (let index = 0; index < steps.length; index += 1) {
        if (index === runningIndex) continue;
        const end = ends[index];
        const start = starts[index];
        if (end !== undefined) otherEnd = Math.max(otherEnd ?? Number.NEGATIVE_INFINITY, end);
        if (start !== undefined) otherStart = Math.max(otherStart ?? Number.NEGATIVE_INFINITY, start);
      }
      const proved = Math.max(otherEnd ?? Number.NEGATIVE_INFINITY, otherStart ?? Number.NEGATIVE_INFINITY);
      const start = starts[runningIndex] ?? (Number.isFinite(proved) ? proved : undefined) ?? turnStartedAt;
      if (start !== undefined && Number.isFinite(start)) {
        const now = readNow();
        if (Number.isFinite(now)) target.ms = Math.max(0, now - start);
      }
    }
  }

  const kinds: ReasoningKindTotal[] = [];
  const kindStates = new Map<ReasoningKind, { acc: KindAccumulator; seen: Set<string> }>();
  for (const step of steps) {
    let state = kindStates.get(step.kind);
    if (!state) {
      state = { acc: { kind: step.kind, running: false, models: [] }, seen: new Set() };
      kindStates.set(step.kind, state);
      kinds.push(state.acc);
    }
    const acc = state.acc;
    if (step.ms !== undefined) acc.ms = (acc.ms ?? 0) + step.ms;
    if (step.running) acc.running = true;
    if (step.model !== undefined && !state.seen.has(step.model)) {
      state.seen.add(step.model);
      acc.models.push(step.model);
    }
  }

  const modelGroups: { key: string; provider: string; id: string; steps: ReasoningStep[] }[] = [];
  const groupByKey = new Map<string, { key: string; provider: string; id: string; steps: ReasoningStep[] }>();
  for (const step of steps) {
    if (step.model === undefined) continue;
    let group = groupByKey.get(step.model);
    if (!group) {
      const { provider, id } = parseModelKey(step.model);
      group = { key: step.model, provider, id, steps: [] };
      groupByKey.set(step.model, group);
      modelGroups.push(group);
    }
    group.steps.push(step);
  }

  const models: ReasoningModel[] = modelGroups.map((group) => {
    const role = modelRole(group.steps);
    const info = reasoningKindInfo(role);
    const effort = modelEffort(group.steps);
    let ms: number | undefined;
    let tokens: number | undefined;
    let costUsd: number | undefined;
    let running = false;
    for (const step of group.steps) {
      if (step.ms !== undefined) ms = (ms ?? 0) + step.ms;
      const stepToken = stepTokens(step);
      if (stepToken !== undefined) tokens = (tokens ?? 0) + stepToken;
      const stepCost = finiteNumber(step.item.metrics?.costUsd);
      if (stepCost !== undefined) costUsd = (costUsd ?? 0) + stepCost;
      if (step.running) running = true;
    }
    return {
      key: group.key,
      provider: group.provider,
      id: group.id,
      name: modelName(group.key, group.provider, group.id, options),
      effort: effort.effort,
      ...(effort.effortLevel !== undefined ? { effortLevel: effort.effortLevel } : {}),
      ...(effort.effortLabel !== undefined ? { effortLabel: effort.effortLabel } : {}),
      role,
      roleLabel: info.role,
      roleVerb: info.roleVerb,
      ...(ms !== undefined ? { ms } : {}),
      steps: group.steps,
      ...(tokens !== undefined ? { tokens } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      running,
    };
  });

  let runningModel: string | undefined;
  for (const step of steps) {
    if (step.running && step.model !== undefined) {
      runningModel = step.model;
      break;
    }
  }

  const failed = steps.filter((step) => step.failed).length;

  const sources: ToolReference[] = [];
  const seenSources = new Set<string>();
  for (const step of steps) {
    if (step.item.kind !== "tool") continue;
    for (const reference of stepReferences(step.item)) {
      if (!usefulReference(reference, options.cwd)) continue;
      const key = referenceKey(reference);
      if (seenSources.has(key)) continue;
      seenSources.add(key);
      sources.push(reference);
    }
  }

  let totalMs: number | undefined;
  for (const step of steps) if (step.ms !== undefined) totalMs = (totalMs ?? 0) + step.ms;
  if (live && turnStartedAt !== undefined) {
    const now = readNow();
    if (Number.isFinite(now) && turnStartedAt <= now) {
      const wall = now - turnStartedAt;
      totalMs = totalMs === undefined ? wall : Math.min(totalMs, wall);
    }
  }

  const remainingMs = live
    ? Math.max(1, Math.max(1, (totalMs ?? 0) / 0.82) - (totalMs ?? 0))
    : 0;

  return {
    steps,
    kinds,
    models,
    sources,
    failed,
    ...(totalMs !== undefined ? { ms: totalMs } : {}),
    live,
    ...(runningModel !== undefined ? { runningModel } : {}),
    remainingMs,
  };
}
