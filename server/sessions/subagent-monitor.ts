/**
 * The live facts a helper's Agent Monitor card shows: its latest tool steps, its model, provider and cost so far, and
 * the question it waits on, read from the child's own session stream and kept in gateway memory only.
 *
 * It subscribes once per child, seeds from that child's first snapshot (its model, questions and whatever its
 * transcript already proves) and then follows the stream — tool calls, questions, status and model frames — without
 * scanning the history again (a resumed child seeds from whatever transcript its first snapshot carries, and a snapshot
 * that arrives before the history is there leaves its seeded steps empty until live calls add to them). A finished
 * child keeps its facts until it ages out, so the parent's card still has its
 * steps after the runtime is released; nothing here is persisted, so a gateway restart leaves a finished child with
 * only its registry card. The parent's snapshots are told only when a fact changed, and the caller coalesces those
 * notifications.
 */
import type { SessionStatus } from "../api/sessions.ts";
import type { RuntimeModel, RuntimeUsage } from "../runtimes/types.ts";
import type { SessionSnapshot, SessionStreamMessage } from "./live-sessions.ts";
import type { SubagentStatus } from "./sessions.ts";
import { buildStep, capSteps, outputPreview, stepsFromTranscript, type SubagentStep } from "./subagent-steps.ts";

/** How many children one monitor keeps facts for; beyond it, the oldest finished child is dropped. */
export const MAX_MONITORED_CHILDREN = 128;
/** How long a finished child's facts stay readable for its card. */
export const FINISHED_MONITOR_TTL_MS = 60 * 60_000;
/** What a waiting child says when nothing names its question. */
export const WAITING_FALLBACK = "Waiting for your input";
/** The longest waiting title a card carries: a questionnaire's first question can be long, and a card is small. */
const MAX_WAITING_CHARS = 120;
/** How long the latest batch stays drawn after it finishes, matching the browser's `latestSubagentBatch`. */
const FINISHED_BATCH_VISIBLE_MS = 60 * 60_000;

/**
 * The session ids of the latest batch of helpers the browser draws, so a snapshot carries monitor facts only for the
 * cards it shows and never for older batches' steps. Mirrors `latestSubagentBatch` in `src/lib/subagent-activity.ts`.
 */
export function latestBatchSessionIds(
  tasks: readonly { sessionId: string; status: string; startedAt: string; updatedAt: string; endedAt?: string }[],
  now: number,
): Set<string> {
  let batch: (typeof tasks)[number][] = [];
  let end = -Infinity;
  const sorted = [...tasks].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const task of sorted) {
    const start = Date.parse(task.startedAt);
    if (!Number.isFinite(start)) continue;
    if (start > end) batch = [];
    batch.push(task);
    const active = task.status === "queued" || task.status === "starting" || task.status === "running";
    end = Math.max(end, active ? Infinity : Date.parse(task.endedAt ?? task.updatedAt ?? task.startedAt));
  }
  return end + FINISHED_BATCH_VISIBLE_MS > now ? new Set(batch.map((task) => task.sessionId)) : new Set();
}

/** The facts a monitor adds to one child's task view; every field is absent when it is unknown. */
export type SubagentFacts = {
  /** The child's model label: its runtime model name when known, else its `provider/id`. */
  model?: string;
  /** The provider id its runtime reports (`anthropic`, `openai`, …), for the card's provider mark. */
  provider?: string;
  /** What the child has spent so far in USD. Zero is a fact; absent is unknown. */
  costUsd?: number;
  /** The question a waiting child holds, while it waits. */
  waiting?: string;
  /** The child's newest tool calls, oldest first, at most `MAX_SUBAGENT_STEPS`. */
  steps?: readonly SubagentStep[];
};

export type SubagentMonitorDeps = {
  /** Subscribes to a child's session stream, as `LiveSessions.watch` does. */
  watch(
    sessionId: string,
    subscriber: (message: SessionStreamMessage) => void,
  ): { snapshot: SessionSnapshot; unsubscribe: () => void };
  /** The child's live usage, as `LiveSessions.currentUsage` reports it. */
  usage(sessionId: string): RuntimeUsage | undefined;
  /** Epoch milliseconds. */
  now(): number;
  /** Told when this child's facts changed enough for the parent's snapshot to differ. */
  notify(parentId: string): void;
};

/** What is known about one watched child. */
type MonitoredChild = {
  sessionId: string;
  parentId: string;
  model?: string;
  provider?: string;
  status?: SessionStatus;
  costUsd?: number;
  waiting?: string;
  steps: SubagentStep[];
  /** The call behind each step still in flight: its arguments are what a finished label is written from. */
  calls: Map<string, { name: string; args?: unknown }>;
  unsubscribe: () => void;
  finished: boolean;
  finishedAt?: number;
};

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** One line, at most `max` characters including its ellipsis. A surrogate pair at the cut stays whole, as the step
 * projection's own clip keeps it. */
function clipText(value: string, max: number): string {
  const line = value.replace(/\s+/gu, " ").trim();
  if (line.length <= max) return line;
  const cut = max - 1;
  const end = /[\uD800-\uDBFF]/.test(line[cut - 1] ?? "") && /[\uDC00-\uDFFF]/.test(line[cut] ?? "") ? cut - 1 : cut;
  return `${line.slice(0, end).trimEnd()}…`;
}

/** The model a runtime reports, as a card names it: its name when it has one, else `provider/id`. */
function modelLabel(model: RuntimeModel | undefined): string | undefined {
  if (!model) return undefined;
  const name = model.name.trim();
  if (name) return name;
  const id = `${model.provider}/${model.id}`.trim();
  return id === "/" ? undefined : id;
}

/** The provider id a runtime reports, for the card's provider mark. */
function providerLabel(model: RuntimeModel | undefined): string | undefined {
  const provider = model?.provider.trim();
  return provider || undefined;
}

/** What a session's usage says it spent: an extension's own report when there is one, else the runtime's own cost. */
function costOf(usage: RuntimeUsage | undefined): number | undefined {
  if (!usage) return undefined;
  const reported = finite(usage.sessionCost?.usd);
  if (reported !== undefined) return reported;
  // The whole conversation's spend comes before the latest run's own: a child that ran more than one turn spent both.
  const total = usage.sessionTotal?.reported ? finite(usage.sessionTotal.usd) : undefined;
  if (total !== undefined) return total;
  return finite(usage.costUsd);
}

/** The question the child waits on, as its snapshot holds it: the first pending card's title, or the fallback while
 * it is waiting on something the snapshot does not name. */
function waitingOf(snapshot: SessionSnapshot): string | undefined {
  const title = snapshot.questions.map((question) => question.title.trim()).find(Boolean);
  if (title) return clipText(title, MAX_WAITING_CHARS);
  return snapshot.status === "waiting" ? WAITING_FALLBACK : undefined;
}

/** A child still starting or working: only its newest unmeasured tool call can be the one in flight. */
function activeStatus(status: SessionStatus | undefined): boolean {
  return status === "starting" || status === "running" || status === "waiting";
}

export class SubagentMonitor {
  #deps: SubagentMonitorDeps;
  #children = new Map<string, MonitoredChild>();
  #disposed = false;

  constructor(deps: SubagentMonitorDeps) {
    this.#deps = deps;
  }

  /** Follows one child. A child already watched is dropped first, so one session never keeps two subscriptions. */
  watch(record: { id: string; parentId: string; model?: string }): void {
    if (this.#disposed) return;
    this.#drop(record.id);
    const child: MonitoredChild = {
      sessionId: record.id,
      parentId: record.parentId,
      ...(record.model ? { model: record.model } : {}),
      steps: [],
      calls: new Map(),
      unsubscribe: () => {},
      finished: false,
    };
    this.#children.set(record.id, child);
    const watched = this.#deps.watch(record.id, (message) => this.#onMessage(child, message));
    child.unsubscribe = watched.unsubscribe;
    this.#seed(child, watched.snapshot);
    // Pruned with the new child already in, so the cap holds however many children arrive at once.
    this.#prune();
  }

  /** What the parent's snapshot adds for this child, or nothing when the monitor knows no child of that id. */
  facts(sessionId: string): SubagentFacts | undefined {
    const child = this.#children.get(sessionId);
    if (!child) return undefined;
    // Usage the runtime reports right now wins over the cost of an earlier frame: a run pays as it goes. A finished
    // child keeps the cost cached when it ended, so a later reopened runtime cannot make its card go backwards.
    const costUsd = child.finished ? child.costUsd : (costOf(this.#deps.usage(sessionId)) ?? child.costUsd);
    return {
      ...(child.model ? { model: child.model } : {}),
      ...(child.provider ? { provider: child.provider } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(child.waiting !== undefined && !child.finished ? { waiting: child.waiting } : {}),
      ...(child.steps.length ? { steps: child.steps.map((step) => ({ ...step })) } : {}),
    };
  }

  /** The child's task ended: keep its facts for the finished card, close what it left in flight and stop watching.
   * The runtime is still live here, so its cost is read before the caller releases the session. */
  finish(sessionId: string, taskStatus: SubagentStatus): void {
    const child = this.#children.get(sessionId);
    if (!child) return;
    const costUsd = costOf(this.#deps.usage(sessionId));
    if (costUsd !== undefined) child.costUsd = costUsd;
    this.#resolveRunning(child, taskStatus === "completed" ? "done" : "failed");
    child.waiting = undefined;
    child.finished = true;
    child.finishedAt = this.#deps.now();
    this.#unsubscribe(child);
    // The child that just settled is kept for its card: eviction past the cap waits for the next watch or finish.
    this.#prune(child.sessionId);
  }

  /** Drop the facts of deleted sessions and of the children of a deleted parent. */
  forget(ids: ReadonlySet<string>): void {
    for (const [sessionId, child] of [...this.#children]) {
      if (ids.has(sessionId) || ids.has(child.parentId)) this.#drop(sessionId);
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const child of this.#children.values()) child.unsubscribe();
    this.#children.clear();
  }

  #seed(child: MonitoredChild, snapshot: SessionSnapshot): void {
    const model = modelLabel(snapshot.model);
    if (model) child.model = model;
    const provider = providerLabel(snapshot.model);
    if (provider) child.provider = provider;
    child.status = snapshot.status;
    const costUsd = costOf(snapshot.usage);
    if (costUsd !== undefined) child.costUsd = costUsd;
    child.steps = stepsFromTranscript(snapshot.transcript, activeStatus(snapshot.status));
    // A seeded call's arguments are what its finished label is written from, as for one followed live.
    const kept = new Set(child.steps.map((step) => step.id));
    for (const entry of snapshot.transcript) {
      if (entry.kind !== "tool" || !kept.has(entry.id)) continue;
      child.calls.set(entry.id, { name: entry.name, ...(entry.args !== undefined ? { args: entry.args } : {}) });
    }
    child.waiting = waitingOf(snapshot);
  }

  #onMessage(child: MonitoredChild, message: SessionStreamMessage): void {
    // A child replaced by another `watch` of the same id is no longer this record's.
    if (this.#children.get(child.sessionId) !== child) return;
    switch (message.kind) {
      case "snapshot": this.#onSnapshot(child, message.snapshot); return;
      case "event": this.#onEvent(child, message.event); return;
      case "status": this.#onStatus(child, message.status); return;
      case "model": this.#onModel(child, message.model); return;
      case "closed": this.#onClosed(child); return;
      default: return;
    }
  }

  /** A later snapshot keeps the model and the wait honest. It states the child's whole state, so the transcript it
   * may carry is never rescanned: the seeded steps and the live ones are the monitor's own. */
  #onSnapshot(child: MonitoredChild, snapshot: SessionSnapshot): void {
    let changed = false;
    const model = modelLabel(snapshot.model);
    if (model && model !== child.model) {
      child.model = model;
      changed = true;
    }
    const provider = providerLabel(snapshot.model);
    if (provider && provider !== child.provider) {
      child.provider = provider;
      changed = true;
    }
    if (child.status !== snapshot.status) {
      child.status = snapshot.status;
      changed = true;
    }
    const costUsd = costOf(snapshot.usage);
    if (costUsd !== undefined && costUsd !== child.costUsd) {
      child.costUsd = costUsd;
      changed = true;
    }
    const waiting = waitingOf(snapshot);
    if (waiting !== child.waiting) {
      child.waiting = waiting;
      changed = true;
    }
    if (changed) this.#changed(child);
  }

  #onEvent(child: MonitoredChild, event: Extract<SessionStreamMessage, { kind: "event" }>["event"]): void {
    if (event.type === "tool_start") {
      child.calls.set(event.id, { name: event.name, ...(event.args !== undefined ? { args: event.args } : {}) });
      this.#putStep(child, buildStep({
        id: event.id,
        name: event.name,
        ...(event.args !== undefined ? { args: event.args } : {}),
        state: "running",
        startedAt: this.#deps.now(),
      }));
      this.#changed(child);
      return;
    }
    if (event.type === "tool_update") {
      const existing = child.steps.find((step) => step.id === event.id);
      if (!existing) {
        // An update for a call the monitor never saw start still names the step the card shows.
        child.calls.set(event.id, { name: event.name });
        this.#putStep(child, buildStep({
          id: event.id,
          name: event.name,
          ...(event.output !== undefined ? { output: event.output } : {}),
          state: "running",
          startedAt: this.#deps.now(),
        }));
        this.#changed(child);
        return;
      }
      // Streaming output is not new for the parent: the preview is kept for the next snapshot that does go out.
      const preview = outputPreview(event.output);
      if (preview === undefined || preview === existing.output) return;
      this.#putStep(child, { ...existing, output: preview });
      return;
    }
    if (event.type === "tool_end") {
      const call = child.calls.get(event.id);
      const existing = child.steps.find((step) => step.id === event.id);
      const startedAt = existing?.startedAt;
      const tookMs = startedAt !== undefined ? Math.max(0, this.#deps.now() - startedAt) : undefined;
      const output = event.output ?? existing?.output;
      child.calls.delete(event.id);
      this.#putStep(child, buildStep({
        id: event.id,
        name: call?.name ?? event.name,
        ...(call?.args !== undefined ? { args: call.args } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(event.failed === true ? { failed: true } : {}),
        state: event.failed === true ? "failed" : "done",
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(tookMs !== undefined ? { tookMs } : {}),
      }));
      this.#changed(child);
      return;
    }
    if (event.type === "question") {
      this.#setWaiting(child, event.question.title.trim() || WAITING_FALLBACK);
      return;
    }
    if (event.type === "settled") {
      this.#setWaiting(child, undefined);
    }
  }

  #onStatus(child: MonitoredChild, status: SessionStatus): void {
    let changed = false;
    if (child.status !== status) {
      child.status = status;
      changed = true;
    }
    // A waiting status without a question card yet still says the child needs its parent's operator.
    const waiting = status === "waiting" ? (child.waiting ?? WAITING_FALLBACK) : undefined;
    if (waiting !== child.waiting) {
      child.waiting = waiting;
      changed = true;
    }
    if (changed) this.#changed(child);
  }

  #onModel(child: MonitoredChild, model: RuntimeModel): void {
    let changed = false;
    const label = modelLabel(model);
    if (label && label !== child.model) {
      child.model = label;
      changed = true;
    }
    const provider = providerLabel(model);
    if (provider && provider !== child.provider) {
      child.provider = provider;
      changed = true;
    }
    if (changed) this.#changed(child);
  }

  /** The child's runtime is gone: nothing it started can still be running, and it is no longer watched. */
  #onClosed(child: MonitoredChild): void {
    const resolved = this.#resolveRunning(child, "failed");
    const wasWaiting = child.waiting !== undefined;
    child.waiting = undefined;
    child.finished = true;
    child.finishedAt = this.#deps.now();
    this.#unsubscribe(child);
    if (resolved || wasWaiting) this.#changed(child);
  }

  #setWaiting(child: MonitoredChild, waiting: string | undefined): void {
    const next = waiting === undefined ? undefined : clipText(waiting, MAX_WAITING_CHARS) || WAITING_FALLBACK;
    if (next === child.waiting) return;
    child.waiting = next;
    this.#changed(child);
  }

  /** A step is appended, or replaces the one with its id in place, and the oldest past the cap leaves. */
  #putStep(child: MonitoredChild, step: SubagentStep): void {
    const index = child.steps.findIndex((existing) => existing.id === step.id);
    const next = index >= 0
      ? child.steps.map((existing, at) => at === index ? step : existing)
      : [...child.steps, step];
    child.steps = capSteps(next);
    const kept = new Set(child.steps.map((existing) => existing.id));
    for (const id of [...child.calls.keys()]) if (!kept.has(id)) child.calls.delete(id);
  }

  /** Closes every step still in flight with the outcome the child ended on, in the finished tense. */
  #resolveRunning(child: MonitoredChild, outcome: "done" | "failed"): boolean {
    let resolved = false;
    const steps = child.steps.map((step) => {
      if (step.state !== "running") return step;
      resolved = true;
      const call = child.calls.get(step.id);
      const tookMs = step.startedAt !== undefined ? Math.max(0, this.#deps.now() - step.startedAt) : undefined;
      return buildStep({
        id: step.id,
        name: call?.name ?? step.tool,
        ...(call?.args !== undefined ? { args: call.args } : {}),
        ...(step.output !== undefined ? { output: step.output } : {}),
        ...(outcome === "failed" ? { failed: true } : {}),
        state: outcome,
        ...(step.startedAt !== undefined ? { startedAt: step.startedAt } : {}),
        ...(tookMs !== undefined ? { tookMs } : {}),
      });
    });
    if (resolved) child.steps = steps;
    return resolved;
  }

  #changed(child: MonitoredChild): void {
    if (this.#disposed) return;
    this.#deps.notify(child.parentId);
  }

  #unsubscribe(child: MonitoredChild): void {
    const unsubscribe = child.unsubscribe;
    child.unsubscribe = () => {};
    unsubscribe();
  }

  #drop(sessionId: string): void {
    const child = this.#children.get(sessionId);
    if (!child) return;
    this.#children.delete(sessionId);
    this.#unsubscribe(child);
  }

  /** Keeps the map small: a finished child past its hour goes, and past the cap the oldest finished child goes. An
   * active child is never evicted for a finished one, and `protectedId` names the child a `finish()` just settled,
   * which cap eviction leaves alone so the card it was settled for keeps its facts. */
  #prune(protectedId?: string): void {
    const now = this.#deps.now();
    for (const [sessionId, child] of [...this.#children]) {
      if (child.finished && child.finishedAt !== undefined && now - child.finishedAt > FINISHED_MONITOR_TTL_MS) {
        this.#drop(sessionId);
      }
    }
    while (this.#children.size > MAX_MONITORED_CHILDREN) {
      let oldest: MonitoredChild | undefined;
      for (const child of this.#children.values()) {
        if (!child.finished || child.sessionId === protectedId) continue;
        if (!oldest || (child.finishedAt ?? 0) < (oldest.finishedAt ?? 0)) oldest = child;
      }
      if (!oldest) return;
      this.#drop(oldest.sessionId);
    }
  }
}
