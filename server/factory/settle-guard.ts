/**
 * Event-driven settle-guardrail, quiet-budget watchdog and long safety net for Software Factory node workers and lane
 * leaders.
 *
 * Uses deterministic, persisted transitions driven by `LiveSessions.watchRunEnds`, `WatcherService.onSettled`,
 * `SubagentService` spawn/send observers, and validated terminal tool calls (`factory_node_done`, `factory_escalate`,
 * and leader verdicts). `FACTORY_IDLE_BUDGET_MS` (15 minutes) bounds how long a running leader or engaged node worker
 * may sit without runtime activity: the safety-net sweep wakes the leader once for a quiet node worker (naming its
 * last tool call), and for a quiet leader it stops HUI's own leader run once per stage attempt and hands it a stuck
 * nudge naming the command HUI stopped, raising one deduped Tier-3 `Lane stalled` card only when the same stage
 * attempt goes quiet a second time, while `FACTORY_SAFETY_NET_MS` (2 hours) still catches a wedged tree with no live
 * session at all.
 *
 * Core invariants:
 * - A leader is legitimately idle while any session in its lane tree is starting/running/waiting (including queued
 *   collected children) or any watcher in its tree is active, except that at the shepherd stage a running shepherd
 *   watcher alone does not suppress the leader's settle nudge; a watcher with another purpose still does, and a
 *   leader is not stuck while a session in its tree is still printing activity or while the guard's own last
 *   message to it is younger than the idle budget: a leader waiting on `agents_wait` for a working worker is
 *   working, not hung. Startup reconciliation evaluates an idle leader only when nothing is active in its tree, so
 *   it never synthesizes a settle for a healthy leader waiting on its shepherd watcher.
 * - A node worker (fresh spawn or `verify` reused via `sessions_send`) that settles without calling a terminal tool
 *   and with nothing active in its own subtree receives exactly one nudge; a second settle wakes the Lane Leader to
 *   inspect the transcript and decide. Worker escalations and stalls never raise an operator card directly unless
 *   the Lane Leader is unreachable.
 * - Each assignment starts a clean episode: a verdict recorded in one run cannot hide the silence that follows it,
 *   and a terminal or settle reported for a stage/attempt the lane has already left wakes nobody. A cleared
 *   assignment's late settle, worker or helper, wakes nobody, and startup reconciliation only delivers signals for
 *   the lane's current stage and attempt.
 * - A run HUI cancelled (a leader or parent stopped it) wakes nobody and marks a worker's assignment spent, so
 *   reconciliation neither nudges that worker nor reopens it; a stopped node worker (timeout or operator Stop) wakes
 *   its leader once as an unexpected exit and is never nudged, while a stopped leader is evaluated as an ordinary
 *   settle.
 * - A genuinely wedged runtime (no runtime events for `FACTORY_SAFETY_NET_MS`) or a leader that double-settles with
 *   nothing active in its tree raises one deduped Tier-3 `Lane stalled` card, carrying the provider error of the run
 *   that ended last when it failed, and never one a clean settle has since cleared.
 */
import { randomUUID } from "node:crypto";

import type { Settings } from "../hui-settings.ts";
import { recordDiagnosticEvent } from "../observability.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { SessionStatus } from "../api/sessions.ts";
import type { Watcher } from "../api/watchers.ts";
import { FACTORY_DIR } from "../paths.ts";
import {
  FactoryGuardStore,
  type FactoryGuardDocument,
  type GuardRole,
  type GuardSessionState,
  type GuardTerminalKind,
} from "./guard-store.ts";
import { attemptOutputDir } from "./leader.ts";
import { SHEPHERD_PURPOSE_PREFIX } from "./pull-request-url.ts";
import { isTerminalLaneStatus, type FactoryLane } from "./state-machine.ts";
import type { FactoryStore } from "./store.ts";
import { sessionAtWork } from "./work-state.ts";

/** How long a running leader or engaged node worker may sit with no runtime activity before the sweep reports it (15 minutes). */
export const FACTORY_IDLE_BUDGET_MS = 15 * 60_000;
/** How long a running lane may sit with no live non-wedged work before the safety-net sweep acts (2 hours). */
export const FACTORY_SAFETY_NET_MS = 2 * 60 * 60_000;
/** How often the safety-net sweep runs while `labs.factory` is on (5 minutes). */
export const FACTORY_SAFETY_NET_SWEEP_MS = 5 * 60_000;
/** Grace window after gateway boot before startup reconciliation evaluates idle sessions (60 seconds). */
export const FACTORY_GUARD_BOOT_GRACE_MS = 60_000;

const STAND_DOWN_LINE = "If you already judged this attempt, end your turn; this message needs no reply.";
const ACTIVE_SESSION_STATUSES = new Set<SessionStatus>(["starting", "running", "waiting"]);
const ACTIVE_WATCHER_STATES = new Set<Watcher["state"]>(["running"]);
const MAX_LINEAGE_DEPTH = 16;

/** A watcher as the guard reads it: its state, and its purpose when the source records one. Production watchers
 * always carry the purpose; test stubs may omit it, and an omitted purpose passes as a shepherd watcher. */
type GuardWatcher = Pick<Watcher, "state"> & { purpose?: string };

export type FactoryGuardTimers = {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

const defaultTimers: FactoryGuardTimers = {
  setInterval: (fn, ms) => {
    const handle = setInterval(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type FactoryGuardEngineBridge = {
  enterLane(laneId: string, options?: { reason?: "start" | "advance" | "loop_back" | "resume" | "decision" | "guard" }): Promise<{ prompted: boolean; error?: string }>;
  /** Gives the lane queue a drain pass (the engine's `kickQueue`), so a slot opened without a ledger event is used. */
  kickQueue?: () => void;
};

export type FactoryGuardDeps = {
  store: FactoryStore;
  guardStore: FactoryGuardStore;
  settings: () => Promise<Pick<Settings, "labs">>;
  registry: () => Promise<readonly SessionRecord[]>;
  deliver: (sessionId: string, text: string) => Promise<unknown>;
  statusOf: (sessionId: string) => SessionStatus;
  lastActivityAt?: (sessionId: string) => number | undefined;
  lastAssistantSnippet?: (sessionId: string) => string | undefined;
  /** The newest tool call of a session, for naming what a quiet session is stuck inside. */
  lastToolOf?: (sessionId: string) => { name: string; detail?: string } | undefined;
  /** HUI's own stop of a live run, resolving once that run has ended; the safety net uses it to release a leader
   * stuck inside a command before handing it the stuck nudge. */
  stopRun?: (sessionId: string) => Promise<void>;
  watchersOf?: (sessionId: string) => readonly GuardWatcher[];
  factoryDir?: string;
  idleBudgetMs?: number;
  safetyNetMs?: number;
  sweepMs?: number;
  bootGraceMs?: number;
  now?: () => Date;
  timers?: FactoryGuardTimers;
};

export type FactoryGuardPort = {
  start(): Promise<void>;
  /** `forShutdown` keeps the preview cache so a completion settling during gateway teardown stays guard-owned. */
  stop(options?: { forShutdown?: boolean }): void;
  isPreviewEnabledSync(): boolean;
  isEngaged(laneId: string, stageId: string, attempt: number, sessionId: string): Promise<boolean>;
  beginAssignment(input: {
    sessionId: string;
    laneId: string;
    role: GuardRole;
    stageId: string;
    attempt: number;
    via: "brief" | "recovery" | "steer" | "decision" | "spawn" | "send";
  }): Promise<void>;
  recordTerminal(input: {
    sessionId: string;
    laneId: string;
    role: GuardRole;
    stageId: string;
    attempt: number;
    runToken: string;
    kind: GuardTerminalKind;
    tool: string;
    detail?: Record<string, unknown>;
    leaderSessionId?: string;
  }): Promise<{ duplicate: boolean; conflict: boolean }>;
  clearLane(laneId: string): Promise<void>;
  clearAttempt(laneId: string, stageId: string, attempt: number): Promise<void>;
  noteActivity(laneId: string): Promise<void>;
  /** The lane's engaged workers for the stage/attempt it last engaged, each with its recorded terminal kind and time
   * when the worker's episode matches that engagement. */
  attemptWork(laneId: string): Promise<{
    stageId: string;
    attempt: number;
    workers: readonly { sessionId: string; terminal?: GuardTerminalKind; terminalAt?: string }[];
  } | undefined>;
  /** Deliver the wake for an engaged worker's recorded `done` or `escalate` report to the lane's leader, even when that
   * signal was already delivered before (resume after pause needs it judged), optionally appending text that must ride
   * with it (an operator's answer). Answers whether it reached the leader. */
  deliverReport(laneId: string, stageId: string, attempt: number, options?: { extra?: string }): Promise<boolean>;
  /** Point every undelivered leader-targeted signal of the lane at a replacement leader conversation. */
  reassignLeader(laneId: string, sessionId: string): Promise<void>;
};

export type FactoryRunEnd = {
  id: string;
  failed: boolean;
  prompt?: string;
  runToken?: string;
  reason?: "settled" | "exited";
  autoResumePending?: boolean;
  at?: number;
  stopped?: boolean;
  cancelled?: boolean;
  error?: string;
};

export type FactorySafetyNetOutcome =
  | { laneId: string; action: "nudged"; prompted: boolean }
  | { laneId: string; action: "escalated"; decisionId: string };

/** Pure bounded nudge message delivered to a node worker on its first unhandled settle. */
export function nodeNudgeText(lane: Pick<FactoryLane, "id" | "title">, stageId: string, attempt: number, outputDir: string): string {
  return [
    `[factory] Your run ended without reporting an outcome for lane ${lane.id} ("${lane.title}"), stage "${stageId}", attempt ${attempt}.`,
    `Nothing else in your tree is running. Continue until your goal is reached, otherwise report back by calling factory_node_done { lane: "${lane.id}", stage: "${stageId}", attempt: ${attempt}, summary } (after writing report.md and state.yaml into ${outputDir}) or factory_escalate (it reaches your Lane Leader, who decides).`,
    "Do not end your turn again without one of those two tools.",
  ].join("\n");
}

/** Pure bounded nudge message delivered to a Lane Leader that settled with nothing running and no verdict. */
export function leaderNudgeText(lane: Pick<FactoryLane, "id" | "title">, stageId: string, attempt: number): string {
  return [
    `[factory] Your run ended while lane ${lane.id} ("${lane.title}") is running at stage "${stageId}", attempt ${attempt}, nothing is running in the lane tree, and no verdict was recorded.`,
    "Continue the current attempt (delegate to a node worker and end your turn) or record a verdict with factory_advance, factory_loop_back or factory_escalate.",
    "Do not end your turn again while the lane is running with nothing in flight.",
  ].join("\n");
}

/** Pure bounded nudge message delivered to a Lane Leader that settled with no verdict while only its shepherd watcher
 * is running. The watcher alone cannot wake it for an ordinary settle, so ending the turn again raises a stalled card. */
export function leaderShepherdNudgeText(lane: Pick<FactoryLane, "id" | "title">, stageId: string, attempt: number): string {
  return [
    `[factory] Your run ended while lane ${lane.id} ("${lane.title}") is running at stage "${stageId}", attempt ${attempt}; only its shepherd watcher is running and no verdict was recorded.`,
    "Continue the shepherd stage or record a verdict with factory_advance, factory_loop_back or factory_escalate.",
    "Do not end your turn again with only the shepherd watcher running: the next settle raises a Lane stalled card for the operator.",
  ].join("\n");
}

/** Pure bounded wake envelope delivered to the Lane Leader after a worker called `factory_node_done`. */
export function nodeDoneWakeText(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  workerTitle: string,
  workerId: string,
  outputDir: string,
  summary?: string,
): string {
  const line = summary ? ` Summary: ${summary}` : "";
  return [
    `[factory] Node worker "${workerTitle}" (${workerId}) finished stage "${stageId}", attempt ${attempt} for lane ${lane.id} ("${lane.title}").${line}`,
    `Read ${outputDir}/report.md and ${outputDir}/state.yaml, judge the evidence, then record factory_advance, factory_loop_back or factory_escalate.`,
    STAND_DOWN_LINE,
  ].join("\n");
}

/** Pure bounded wake envelope delivered to the Lane Leader after a worker called `factory_escalate`. */
export function nodeEscalationWakeText(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  workerTitle: string,
  workerId: string,
  detail: Record<string, unknown>,
): string {
  const title = typeof detail["title"] === "string" ? detail["title"] : "Worker escalation";
  const question = typeof detail["question"] === "string" ? detail["question"] : "";
  const recommendation = typeof detail["recommendation"] === "string" ? detail["recommendation"] : "";
  const requestedTier = detail["requestedTier"] ?? 3;
  const artifactId = typeof detail["escalationId"] === "string" ? detail["escalationId"] : "";
  return [
    `[factory] Node worker "${workerTitle}" (${workerId}) escalated on lane ${lane.id} ("${lane.title}"), stage "${stageId}", attempt ${attempt} (requested tier ${requestedTier}${artifactId ? `, note ${artifactId}` : ""}): ${title}.`,
    ...(question ? [`Question: ${question}`] : []),
    ...(recommendation ? [`Recommendation: ${recommendation}`] : []),
    `Inspect its transcript with sessions_history { sessionKey: "${workerId}" } and decide: steer/re-brief the worker, spawn a fresh node, loop back, or escalate tier 3 to the operator yourself.`,
    STAND_DOWN_LINE,
  ].join("\n");
}

/** Pure bounded wake envelope delivered to the Lane Leader when a worker double-settled without finishing. */
export function nodeStalledWakeText(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  workerTitle: string,
  workerId: string,
  nudgedAt: string | undefined,
  snippet: string | undefined,
): string {
  const trimmed = snippet?.trim().slice(0, 400);
  return [
    `[factory] Node worker "${workerTitle}" (${workerId}) ended its run after one nudge${nudgedAt ? ` (nudged at ${nudgedAt})` : ""} without calling factory_node_done or factory_escalate for lane ${lane.id} ("${lane.title}"), stage "${stageId}", attempt ${attempt}.`,
    ...(trimmed ? [`Last assistant message: ${trimmed}`] : []),
    `Inspect its transcript with sessions_history { sessionKey: "${workerId}" } and decide: re-brief it (sessions_send), spawn a fresh node (sessions_spawn), or record factory_loop_back / factory_escalate.`,
    STAND_DOWN_LINE,
  ].join("\n");
}

/** Pure bounded wake envelope delivered to the Lane Leader when an engaged node worker has been quiet past the idle budget. */
export function quietWorkerWakeText(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  workerTitle: string,
  workerId: string,
  tool: { name: string; detail?: string } | undefined,
  minutes: number,
): string {
  const detail = tool?.detail?.trim().slice(0, 200);
  const toolLine = tool
    ? `Its last tool call was ${tool.name}${detail ? `: ${detail}` : ""}.`
    : "Its last tool call is not available.";
  return [
    `[factory] Node worker "${workerTitle}" (${workerId}) has been quiet for ${minutes} minute${minutes === 1 ? "" : "s"} during lane ${lane.id} ("${lane.title}"), stage "${stageId}", attempt ${attempt}.`,
    toolLine,
    `Inspect its transcript with sessions_history { sessionKey: "${workerId}" } and decide: wait if the command is legitimately long, or stop and replace the worker.`,
    STAND_DOWN_LINE,
  ].join("\n");
}

/**
 * Pure bounded message delivered to the Lane Leader whose own live run HUI just stopped because the command it was
 * waiting on produced no runtime activity past the idle budget. When the attempt's node worker already reported, it
 * points the leader at that report to judge and never asks for the stage to be delegated again.
 */
export function leaderStuckNudgeText(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  tool: { name: string; detail?: string } | undefined,
  minutes: number,
  reported?: { workerTitle: string; workerId: string; kind: "done" | "escalate"; reportPath: string; statePath: string },
): string {
  const detail = tool?.detail?.trim().slice(0, 200);
  const toolLine = tool
    ? `Your last tool call was ${tool.name}${detail ? `: ${detail}` : ""}.`
    : "Your last tool call is not available.";
  const stopped = `[factory] HUI stopped your run in lane ${lane.id} ("${lane.title}"), stage "${stageId}", attempt ${attempt}: the command it was waiting on produced no runtime activity for ${minutes} minute${minutes === 1 ? "" : "s"}.`;
  if (reported) {
    return [
      stopped,
      toolLine,
      `Node worker "${reported.workerTitle}" (${reported.workerId}) already reported for stage "${stageId}", attempt ${attempt}. Read ${reported.reportPath} and ${reported.statePath}, judge the evidence it carries, then record your verdict with factory_advance, factory_loop_back or factory_escalate.`,
    ].join("\n");
  }
  return [
    stopped,
    toolLine,
    `Continue the current attempt: delegate stage "${stageId}" to its node worker, or record a verdict with factory_advance, factory_loop_back or factory_escalate.`,
  ].join("\n");
}

/** Pure bounded wake envelope delivered to the Lane Leader when a worker crashed or was interrupted. */
export function nodeExitedWakeText(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  workerTitle: string,
  workerId: string,
  reason: "exited" | "interrupted",
): string {
  const verb = reason === "interrupted" ? "was interrupted by a gateway restart" : "exited unexpectedly";
  return [
    `[factory] Node worker "${workerTitle}" (${workerId}) ${verb} during lane ${lane.id} ("${lane.title}"), stage "${stageId}", attempt ${attempt}.`,
    `Inspect its transcript with sessions_history { sessionKey: "${workerId}" } and the worktree, then decide: re-brief it, spawn a fresh node, or record factory_loop_back / factory_escalate.`,
    STAND_DOWN_LINE,
  ].join("\n");
}

function currentAttemptOf(lane: FactoryLane, stageId: string): number {
  const runs = lane.stageRuns.filter((run) => run.stageId === stageId);
  return runs.length > 0 ? runs[runs.length - 1]!.attempt : 1;
}

function buildChildrenIndex(records: readonly SessionRecord[]): Map<string, SessionRecord[]> {
  const map = new Map<string, SessionRecord[]>();
  for (const record of records) {
    if (!record.parentId) continue;
    const list = map.get(record.parentId);
    if (list) list.push(record);
    else map.set(record.parentId, [record]);
  }
  return map;
}

function collectSubtree(rootId: string, childrenByParent: ReadonlyMap<string, SessionRecord[]>): SessionRecord[] {
  const visited = new Set<string>([rootId]);
  const out: SessionRecord[] = [];
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= MAX_LINEAGE_DEPTH) continue;
    for (const child of childrenByParent.get(current.id) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      out.push(child);
      queue.push({ id: child.id, depth: current.depth + 1 });
    }
  }
  return out;
}

function hasActiveWatcher(watchersOf: ((id: string) => readonly GuardWatcher[]) | undefined, id: string): boolean {
  if (!watchersOf) return false;
  return watchersOf(id).some((w) => ACTIVE_WATCHER_STATES.has(w.state));
}

function isShepherdStage(lane: Pick<FactoryLane, "pipeline">, stageId: string): boolean {
  const stage = lane.pipeline.stages.find((each) => each.id === stageId);
  return stage ? stage.skill === "factory-shepherd" : stageId === "shepherd";
}

function signalKey(laneId: string, sessionId: string, stageId: string, attempt: number, runToken: string, kind: string): string {
  return `${laneId}:${sessionId}:${stageId}:${attempt}:${runToken}:${kind}`;
}

export class FactoryGuard implements FactoryGuardPort {
  readonly #deps: FactoryGuardDeps;
  readonly #factoryDir: string;
  readonly #idleBudgetMs: number;
  readonly #safetyNetMs: number;
  readonly #sweepMs: number;
  readonly #bootGraceMs: number;
  readonly #now: () => Date;
  readonly #timers: FactoryGuardTimers;
  readonly #laneQueues = new Map<string, Promise<unknown>>();
  #engine: FactoryGuardEngineBridge | undefined;
  #sweepTimer: unknown;
  #bootTimer: unknown;
  #previewEnabledCache = false;

  constructor(deps: FactoryGuardDeps) {
    this.#deps = deps;
    this.#factoryDir = deps.factoryDir ?? FACTORY_DIR;
    this.#idleBudgetMs = deps.idleBudgetMs ?? FACTORY_IDLE_BUDGET_MS;
    this.#safetyNetMs = deps.safetyNetMs ?? FACTORY_SAFETY_NET_MS;
    this.#sweepMs = deps.sweepMs ?? FACTORY_SAFETY_NET_SWEEP_MS;
    this.#bootGraceMs = deps.bootGraceMs ?? FACTORY_GUARD_BOOT_GRACE_MS;
    this.#now = deps.now ?? (() => new Date());
    this.#timers = deps.timers ?? defaultTimers;
  }

  attachEngine(engine: FactoryGuardEngineBridge): void {
    this.#engine = engine;
  }

  isPreviewEnabledSync(): boolean {
    return this.#previewEnabledCache;
  }

  async #previewOn(): Promise<boolean> {
    try {
      const settings = await this.#deps.settings();
      const enabled = settings.labs?.factory === true;
      this.#previewEnabledCache = enabled;
      return enabled;
    } catch {
      return this.#previewEnabledCache;
    }
  }

  async start(): Promise<void> {
    if (!(await this.#previewOn())) return;
    if (this.#bootTimer === undefined) {
      this.#bootTimer = this.#timers.setTimeout(() => {
        this.#bootTimer = undefined;
        void this.reconcile().catch(() => undefined);
      }, this.#bootGraceMs);
    }
    if (this.#sweepTimer === undefined) {
      this.#sweepTimer = this.#timers.setInterval(() => {
        void this.checkSafetyNet().catch(() => undefined);
      }, this.#sweepMs);
    }
  }

  stop(options: { forShutdown?: boolean } = {}): void {
    if (this.#bootTimer !== undefined) {
      this.#timers.clearTimeout(this.#bootTimer);
      this.#bootTimer = undefined;
    }
    if (this.#sweepTimer !== undefined) {
      this.#timers.clearInterval(this.#sweepTimer);
      this.#sweepTimer = undefined;
    }
    // Turning the preview off stops the guard: nothing may keep claiming the guard owns worker completions. A
    // gateway shutdown is not turning the preview off: subagents disposed after this settle as interrupted, and
    // keeping the cache lets the guard still own its Factory node workers' completions. The guard's persisted state
    // decides on the next boot.
    if (options.forShutdown !== true) this.#previewEnabledCache = false;
  }

  #serializeLane<T>(laneId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#laneQueues.get(laneId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.then(() => undefined, () => undefined);
    this.#laneQueues.set(laneId, tail);
    void tail.finally(() => {
      if (this.#laneQueues.get(laneId) === tail) this.#laneQueues.delete(laneId);
    });
    return next;
  }

  async isEngaged(laneId: string, stageId: string, attempt: number, sessionId: string): Promise<boolean> {
    const doc = await this.#deps.guardStore.read();
    const engagement = doc.engagements[laneId];
    if (!engagement) return false;
    return engagement.stageId === stageId && engagement.attempt === attempt && Boolean(engagement.workers[sessionId]);
  }

  async beginAssignment(input: {
    sessionId: string;
    laneId: string;
    role: GuardRole;
    stageId: string;
    attempt: number;
    via: "brief" | "recovery" | "steer" | "decision" | "spawn" | "send";
  }): Promise<void> {
    await this.#serializeLane(input.laneId, async () => {
      const nowIso = this.#now().toISOString();
      const nowMs = this.#now().getTime();
      await this.#deps.guardStore.update((doc) => {
        // A new assignment starts a clean episode: terminal verdicts, handled tokens, nudges and promotion markers
        // belong to the previous assignment and must not hide this one's silence.
        doc.sessions[input.sessionId] = {
          sessionId: input.sessionId,
          laneId: input.laneId,
          role: input.role,
          stageId: input.stageId,
          attempt: input.attempt,
          settleCount: 0,
          updatedAt: nowIso,
        };
        if (input.role === "node" && (input.via === "spawn" || input.via === "send")) {
          const prev = doc.engagements[input.laneId];
          if (!prev || prev.stageId !== input.stageId || prev.attempt !== input.attempt) {
            doc.engagements[input.laneId] = {
              stageId: input.stageId,
              attempt: input.attempt,
              workers: { [input.sessionId]: { at: nowIso, via: input.via } },
            };
          } else {
            prev.workers[input.sessionId] = { at: nowIso, via: input.via };
          }
        }
        // A fresh assignment makes the session live again: any cleared marker for it no longer applies.
        const cleared = doc.lanes[input.laneId]?.clearedSessions;
        if (cleared && cleared[input.sessionId]) {
          const { [input.sessionId]: _revived, ...rest } = cleared;
          doc.lanes[input.laneId] = { ...doc.lanes[input.laneId], lastActivityAt: nowMs, clearedSessions: rest };
        } else {
          doc.lanes[input.laneId] = { ...doc.lanes[input.laneId], lastActivityAt: nowMs };
        }
      });
    });
  }

  /** Observer invoked by `SubagentService.#spawn` and `#send` before launching/delivering to the target. */
  async onFactoryWork(input: { callerSessionId: string; targetSessionId: string; via: "spawn" | "send" }): Promise<void> {
    if (!(await this.#previewOn())) return;
    const records = await this.#deps.registry();
    const caller = records.find((r) => r.id === input.callerSessionId);
    const laneId = caller?.factoryLane;
    if (!laneId) return;
    const target = records.find((r) => r.id === input.targetSessionId);
    if (!target || target.archived) return;
    // Direct child of the lane leader only (fresh spawn or reused verify worker).
    if (target.parentId !== caller.id) return;
    const state = await this.#deps.store.read();
    const lane = state.lanes.find((l) => l.id === laneId);
    if (!lane || lane.status !== "running" || !lane.currentStageId) return;
    const stageId = lane.currentStageId;
    const attempt = currentAttemptOf(lane, stageId);
    await this.beginAssignment({
      sessionId: target.id,
      laneId: lane.id,
      role: "node",
      stageId,
      attempt,
      via: input.via,
    });
  }

  /** Persist a terminal tool call (and for node workers, a durable leader-wake signal) before the tool answers. */
  async recordTerminal(input: {
    sessionId: string;
    laneId: string;
    role: GuardRole;
    stageId: string;
    attempt: number;
    runToken: string;
    kind: GuardTerminalKind;
    tool: string;
    detail?: Record<string, unknown>;
    leaderSessionId?: string;
  }): Promise<{ duplicate: boolean; conflict: boolean }> {
    return this.#serializeLane(input.laneId, async () => {
      const nowIso = this.#now().toISOString();
      const nowMs = this.#now().getTime();
      return this.#deps.guardStore.update((doc) => {
        const existing = doc.sessions[input.sessionId];
        if (existing?.terminal && existing.terminal.runToken === input.runToken) {
          if (existing.terminal.kind === input.kind) {
            return { duplicate: true, conflict: false };
          }
          return { duplicate: false, conflict: true };
        }
        doc.sessions[input.sessionId] = {
          ...(existing ?? {
            sessionId: input.sessionId,
            laneId: input.laneId,
            role: input.role,
            stageId: input.stageId,
            attempt: input.attempt,
            settleCount: 0,
          }),
          stageId: input.stageId,
          attempt: input.attempt,
          terminal: {
            runToken: input.runToken,
            kind: input.kind,
            tool: input.tool,
            at: nowIso,
            ...(input.detail ? { detail: input.detail } : {}),
          },
          updatedAt: nowIso,
        };
        if (input.role === "node" && input.leaderSessionId && (input.kind === "done" || input.kind === "escalate")) {
          const id = signalKey(input.laneId, input.sessionId, input.stageId, input.attempt, input.runToken, input.kind);
          if (!doc.signals[id]) {
            doc.signals[id] = {
              id,
              laneId: input.laneId,
              sessionId: input.sessionId,
              stageId: input.stageId,
              attempt: input.attempt,
              runToken: input.runToken,
              kind: input.kind,
              detail: input.detail ?? {},
              createdAt: nowIso,
              target: { type: "leader", sessionId: input.leaderSessionId },
            };
          }
        }
        doc.lanes[input.laneId] = { ...doc.lanes[input.laneId], lastActivityAt: nowMs };
        return { duplicate: false, conflict: false };
      });
    });
  }

  async clearLane(laneId: string): Promise<void> {
    await this.#serializeLane(laneId, async () => {
      await this.#deps.guardStore.update((doc) => {
        for (const [sid, s] of Object.entries(doc.sessions)) {
          if (s.laneId === laneId) delete doc.sessions[sid];
        }
        for (const [id, sig] of Object.entries(doc.signals)) {
          if (sig.laneId === laneId) delete doc.signals[id];
        }
        delete doc.engagements[laneId];
        delete doc.lanes[laneId];
      });
    });
  }

  async clearAttempt(laneId: string, stageId: string, attempt: number): Promise<void> {
    await this.#serializeLane(laneId, async () => {
      const nowIso = this.#now().toISOString();
      await this.#deps.guardStore.update((doc) => {
        const eng = doc.engagements[laneId];
        const cleared: Array<{ sessionId: string; stageId: string; attempt: number; at: string }> = [];
        for (const [sid, s] of Object.entries(doc.sessions)) {
          if (s.laneId === laneId && s.role === "node" && s.stageId === stageId && s.attempt === attempt) {
            cleared.push({ sessionId: sid, stageId: s.stageId, attempt: s.attempt, at: nowIso });
            delete doc.sessions[sid];
          }
        }
        if (eng && eng.stageId === stageId && eng.attempt === attempt) {
          for (const sid of Object.keys(eng.workers)) {
            if (!cleared.some((entry) => entry.sessionId === sid)) cleared.push({ sessionId: sid, stageId, attempt, at: nowIso });
          }
          delete doc.engagements[laneId];
        }
        // The stage and attempt's undelivered signals belong to the assignment that just ended: they are dropped so
        // reconciliation can never wake the leader for a report of a stage the lane has left.
        for (const [id, signal] of Object.entries(doc.signals)) {
          if (signal.laneId === laneId && signal.stageId === stageId && signal.attempt === attempt) delete doc.signals[id];
        }
        if (cleared.length > 0) {
          const marked = { ...(doc.lanes[laneId]?.clearedSessions ?? {}) };
          for (const entry of cleared) marked[entry.sessionId] = { stageId: entry.stageId, attempt: entry.attempt, at: entry.at };
          doc.lanes[laneId] = { ...(doc.lanes[laneId] ?? { lastActivityAt: this.#now().getTime() }), clearedSessions: marked };
        }
      });
    });
  }

  async noteActivity(laneId: string): Promise<void> {
    await this.#serializeLane(laneId, async () => {
      const nowMs = this.#now().getTime();
      await this.#deps.guardStore.update((doc) => {
        doc.lanes[laneId] = { ...doc.lanes[laneId], lastActivityAt: nowMs };
      });
    });
  }

  async attemptWork(laneId: string): Promise<{
    stageId: string;
    attempt: number;
    workers: readonly { sessionId: string; terminal?: GuardTerminalKind; terminalAt?: string }[];
  } | undefined> {
    const doc = await this.#deps.guardStore.read();
    const engagement = doc.engagements[laneId];
    if (!engagement) return undefined;
    const workers = Object.keys(engagement.workers).map((sessionId) => {
      const episode = doc.sessions[sessionId];
      const matched = episode && episode.stageId === engagement.stageId && episode.attempt === engagement.attempt
        ? episode.terminal
        : undefined;
      return {
        sessionId,
        ...(matched !== undefined ? { terminal: matched.kind, terminalAt: matched.at } : {}),
      };
    });
    return { stageId: engagement.stageId, attempt: engagement.attempt, workers };
  }

  async deliverReport(laneId: string, stageId: string, attempt: number, options: { extra?: string } = {}): Promise<boolean> {
    const chosen = await this.#serializeLane(laneId, async () => {
      const doc = await this.#deps.guardStore.read();
      const engagement = doc.engagements[laneId];
      if (!engagement || engagement.stageId !== stageId || engagement.attempt !== attempt) return undefined;
      let found: { workerId: string; terminal: NonNullable<GuardSessionState["terminal"]> } | undefined;
      for (const workerId of Object.keys(engagement.workers)) {
        const episode = doc.sessions[workerId];
        if (!episode || episode.stageId !== stageId || episode.attempt !== attempt) continue;
        const terminal = episode.terminal;
        if (!terminal || (terminal.kind !== "done" && terminal.kind !== "escalate")) continue;
        if (!found || terminal.at > found.terminal.at) found = { workerId, terminal };
      }
      if (!found) return undefined;
      const picked = found;
      const state = await this.#deps.store.read();
      const lane = state.lanes.find((l) => l.id === laneId);
      if (!lane || lane.leaderSessionId === undefined) return undefined;
      const sigId = signalKey(laneId, picked.workerId, stageId, attempt, picked.terminal.runToken, picked.terminal.kind);
      const nowIso = this.#now().toISOString();
      const leaderSessionId = lane.leaderSessionId;
      await this.#deps.guardStore.update((d) => {
        const existing = d.signals[sigId];
        if (!existing) {
          d.signals[sigId] = {
            id: sigId,
            laneId,
            sessionId: picked.workerId,
            stageId,
            attempt,
            runToken: picked.terminal.runToken,
            kind: picked.terminal.kind,
            detail: picked.terminal.detail ?? {},
            createdAt: nowIso,
            target: { type: "leader", sessionId: leaderSessionId },
          };
        } else if (existing.target.type === "leader" && existing.target.sessionId !== leaderSessionId) {
          existing.target = { type: "leader", sessionId: leaderSessionId };
        }
      });
      const records = await this.#deps.registry();
      const workerTitle = records.find((r) => r.id === picked.workerId)?.title || picked.workerId;
      return { sigId, lane, workerTitle };
    });
    if (!chosen) return false;
    return this.#deliverSignal(chosen.sigId, chosen.lane, chosen.workerTitle, {
      redeliver: true,
      ...(options.extra !== undefined ? { extra: options.extra } : {}),
    });
  }

  async reassignLeader(laneId: string, sessionId: string): Promise<void> {
    await this.#serializeLane(laneId, async () => {
      await this.#deps.guardStore.update((doc) => {
        for (const signal of Object.values(doc.signals)) {
          if (signal.laneId !== laneId || signal.delivery?.deliveredAt) continue;
          if (signal.target.type !== "leader") continue;
          signal.target = { type: "leader", sessionId };
        }
      });
    });
  }

  /** Whether `sessionId` has active descendant work other than watchers (descendant at work by the shared rule, or a
   * run that has not ended). Used to keep shepherd watcher-only active work from masking a running worker or helper. */
  #hasActiveDescendantWork(
    sessionId: string,
    childrenByParent: ReadonlyMap<string, SessionRecord[]>,
    doc: FactoryGuardDocument,
    wedgedCutoffMs?: number,
  ): boolean {
    for (const child of collectSubtree(sessionId, childrenByParent)) {
      const status = this.#deps.statusOf(child.id);
      if (!sessionAtWork({ sessionId: child.id, status, record: child, doc, now: this.#now().getTime() })) continue;
      if (wedgedCutoffMs !== undefined && this.#isWedged(child.id, wedgedCutoffMs)) continue;
      return true;
    }
    return false;
  }

  /** Whether every active watcher on `sessionId` or a descendant is a Factory shepherd watcher: its purpose starts
   * with `SHEPHERD_PURPOSE_PREFIX`, or it carries no purpose (production watchers always carry one; test stubs may
   * omit it). Any active watcher with another explicit purpose is ordinary work, not a shepherd wait. */
  #hasOnlyShepherdWatchers(sessionId: string, childrenByParent: ReadonlyMap<string, SessionRecord[]>): boolean {
    const watchersOf = this.#deps.watchersOf;
    if (!watchersOf) return true;
    for (const id of [sessionId, ...collectSubtree(sessionId, childrenByParent).map((child) => child.id)]) {
      for (const watcher of watchersOf(id)) {
        if (!ACTIVE_WATCHER_STATES.has(watcher.state)) continue;
        if (watcher.purpose !== undefined && !watcher.purpose.startsWith(SHEPHERD_PURPOSE_PREFIX)) return false;
      }
    }
    return true;
  }

  /** Whether `sessionId` has any active work below it (descendant at work by the shared rule, or an active watcher). */
  #hasActiveWork(
    sessionId: string,
    childrenByParent: ReadonlyMap<string, SessionRecord[]>,
    doc: FactoryGuardDocument,
    wedgedCutoffMs?: number,
  ): boolean {
    if (hasActiveWatcher(this.#deps.watchersOf, sessionId)) return true;
    const descendants = collectSubtree(sessionId, childrenByParent);
    for (const child of descendants) {
      if (hasActiveWatcher(this.#deps.watchersOf, child.id)) return true;
      const status = this.#deps.statusOf(child.id);
      if (!sessionAtWork({ sessionId: child.id, status, record: child, doc, now: this.#now().getTime() })) continue;
      if (wedgedCutoffMs !== undefined && this.#isWedged(child.id, wedgedCutoffMs)) continue;
      return true;
    }
    return false;
  }

  #isWedged(sessionId: string, wedgedCutoffMs: number): boolean {
    const last = this.#deps.lastActivityAt?.(sessionId);
    return last !== undefined && last < wedgedCutoffMs;
  }

  /**
   * The newest moment this lane's leader counted as working: its own activity, the activity of any session in its tree
   * that is still running (a leader waiting on `agents_wait` for a worker that is printing), and the guard's own last
   * delivery to it — persisted on the lane and on the lane leader's signals, so a restart does not forget one. Undefined
   * when the leader has no recorded activity at all.
   */
  #leaderQuietSince(
    leaderId: string,
    laneId: string,
    childrenByParent: ReadonlyMap<string, SessionRecord[]>,
    doc: FactoryGuardDocument,
  ): number | undefined {
    const own = this.#deps.lastActivityAt?.(leaderId);
    if (own === undefined) return undefined;
    let since = own;
    for (const child of collectSubtree(leaderId, childrenByParent)) {
      if (this.#deps.statusOf(child.id) !== "running") continue;
      const last = this.#deps.lastActivityAt?.(child.id);
      if (last !== undefined && last > since) since = last;
    }
    const delivered = doc.lanes[laneId]?.lastDeliveredAt;
    if (delivered !== undefined && delivered > since) since = delivered;
    for (const signal of Object.values(doc.signals)) {
      if (signal.laneId !== laneId || signal.target.type !== "leader" || signal.target.sessionId !== leaderId) continue;
      const at = signal.delivery?.deliveredAt;
      if (at === undefined) continue;
      const ms = Date.parse(at);
      if (Number.isFinite(ms) && ms > since) since = ms;
    }
    return since;
  }

  /** Persists that the guard just delivered a message to this lane's leader, which restarts the leader's quiet clock. */
  async #recordLeaderDelivery(laneId: string): Promise<void> {
    const at = this.#now().getTime();
    await this.#deps.guardStore.update((d) => {
      d.lanes[laneId] = { ...(d.lanes[laneId] ?? { lastActivityAt: at }), lastDeliveredAt: at };
    });
  }

  /**
   * The node worker that already reported for this lane's stage and attempt, with the evidence paths to read: taken from
   * the persisted terminal signal or episode detail, and from the attempt's output directory when it carries none.
   */
  #reportedWorkerOf(
    laneId: string,
    stageId: string,
    attempt: number,
    doc: FactoryGuardDocument,
    records: readonly SessionRecord[],
  ): { workerTitle: string; workerId: string; kind: "done" | "escalate"; reportPath: string; statePath: string } | undefined {
    const signals = Object.values(doc.signals)
      .filter((s) => s.laneId === laneId && s.stageId === stageId && s.attempt === attempt && (s.kind === "done" || s.kind === "escalate"))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const signal = signals[0];
    const terminalEpisode = signal
      ? undefined
      : Object.values(doc.sessions).find((s) =>
        s.laneId === laneId && s.role === "node" && s.stageId === stageId && s.attempt === attempt &&
        (s.terminal?.kind === "done" || s.terminal?.kind === "escalate"));
    const kind = signal?.kind ?? terminalEpisode?.terminal?.kind;
    if (kind !== "done" && kind !== "escalate") return undefined;
    const workerId = signal?.sessionId ?? terminalEpisode!.sessionId;
    const detail = signal?.detail ?? terminalEpisode?.terminal?.detail ?? {};
    const outputDir = attemptOutputDir(this.#factoryDir, laneId, stageId, attempt);
    const reportPath = typeof detail["reportPath"] === "string" && detail["reportPath"].trim() !== ""
      ? detail["reportPath"]
      : `${outputDir}/report.md`;
    const statePath = typeof detail["statePath"] === "string" && detail["statePath"].trim() !== ""
      ? detail["statePath"]
      : `${outputDir}/state.yaml`;
    return { workerTitle: records.find((r) => r.id === workerId)?.title || workerId, workerId, kind, reportPath, statePath };
  }

  /**
   * A run HUI cancelled (its own stop of a stuck leader, or a leader or parent stopping a worker) wakes nobody. A
   * node worker's episode is marked handled and promoted, so reconciliation neither nudges the stopped worker nor
   * reopens it; a lane leader's episode is left exactly as it was, since a stop is not one of its settles and must not
   * spend its ordinary settle nudge.
   */
  async #markCancelledRunHandled(end: FactoryRunEnd): Promise<void> {
    const records = await this.#deps.registry();
    const byId = new Map(records.map((r) => [r.id, r]));
    const record = byId.get(end.id);
    if (!record) return;
    const existing = (await this.#deps.guardStore.read()).sessions[record.id];
    if (existing?.role === "leader") return;
    const parent = record.parentId ? byId.get(record.parentId) : undefined;
    const laneId = existing?.laneId ?? parent?.factoryLane;
    if (laneId === undefined) return;
    const state = await this.#deps.store.read();
    const lane = state.lanes.find((l) => l.id === laneId);
    if (!lane || lane.status !== "running" || !lane.currentStageId) return;
    const stageId = lane.currentStageId;
    const attempt = currentAttemptOf(lane, stageId);
    const nowIso = this.#now().toISOString();
    const runToken = end.runToken ?? `r:0@${new Date(end.at ?? this.#now().getTime()).toISOString()}`;
    await this.#deps.guardStore.update((d) => {
      const episode = d.sessions[record.id];
      const eng = d.engagements[laneId];
      const engaged = eng !== undefined && eng.stageId === stageId && eng.attempt === attempt && Boolean(eng.workers[record.id]);
      if (!episode && !engaged) return;
      d.sessions[record.id] = {
        ...(episode ?? { sessionId: record.id, laneId, role: "node", stageId, attempt, settleCount: 0 }),
        settleCount: Math.max(1, episode?.settleCount ?? 0),
        promotedAt: episode?.promotedAt ?? nowIso,
        lastHandledRunToken: runToken,
        updatedAt: nowIso,
      };
    });
  }

  /** Primary event hook: fired by `LiveSessions.watchRunEnds`. */
  async onRunEnd(end: FactoryRunEnd): Promise<void> {
    // A run HUI cancelled (a leader or parent stopped it) wakes nobody, and its worker episode is marked handled so no
    // later reconcile nudges or reopens it.
    if (end.cancelled === true) {
      if (await this.#previewOn()) await this.#markCancelledRunHandled(end);
      return;
    }
    if (end.autoResumePending) return;
    if (!(await this.#previewOn())) return;
    const records = await this.#deps.registry();
    const byId = new Map(records.map((r) => [r.id, r]));
    const record = byId.get(end.id);
    if (!record) return;

    const state = await this.#deps.store.read();
    const doc = await this.#deps.guardStore.read();

    const runToken = end.runToken ?? `r:0@${new Date(end.at ?? this.#now().getTime()).toISOString()}`;
    const reason = end.reason ?? "settled";

    // 1. Direct leader match
    if (record.factoryLane) {
      const lane = state.lanes.find((l) => l.id === record.factoryLane && l.leaderSessionId === record.id);
      if (lane) {
        // A stopped leader (timeout or operator Stop) is evaluated as an ordinary settle, not as an immediate exit.
        const leaderReason: "settled" | "exited" = end.stopped === true ? "settled" : reason;
        await this.#serializeLane(lane.id, () =>
          this.#evaluateLeader(lane.id, record.id, runToken, leaderReason, {
            failed: end.failed === true,
            ...(end.failed === true && end.error !== undefined ? { error: end.error } : {}),
          }));
      }
      return;
    }

    // 2. Direct node worker match (engaged for the lane's current attempt or existing node episode)
    if (record.parentId) {
      const parent = byId.get(record.parentId);
      if (parent?.factoryLane) {
        const lane = state.lanes.find((l) => l.id === parent.factoryLane && l.leaderSessionId === parent.id);
        if (lane && lane.status === "running" && lane.currentStageId) {
          const attempt = currentAttemptOf(lane, lane.currentStageId);
          const eng = doc.engagements[lane.id];
          const engaged = eng?.stageId === lane.currentStageId && eng.attempt === attempt && Boolean(eng.workers[record.id]);
          const hasEpisode = doc.sessions[record.id]?.laneId === lane.id;
          if (engaged || hasEpisode) {
            // A stopped node worker (timeout or operator Stop, not cancelled) is an unexpected exit: wake its leader.
            const nodeReason: "settled" | "exited" = end.stopped === true ? "exited" : reason;
            await this.#serializeLane(lane.id, () => this.#evaluateNode(lane.id, record.id, runToken, nodeReason));
            return;
          }
          // The lane already cleared this worker's assignment (a stage it left, an adjusted attempt): its late settle
          // belongs to work nobody waits on, so it wakes no one.
          if (doc.lanes[lane.id]?.clearedSessions?.[record.id]) return;
        }
      }
    }

    // 3. Non-guarded descendant (e.g. a worker's helper subagent) → re-evaluate nearest guarded ancestor if idle.
    await this.#reevaluateNearestGuardedAncestor(record, byId, state.lanes, doc);
  }

  /** Event hook: fired when any watcher settles (`WatcherService.onSettled`). */
  async onWatcherSettled(sessionId: string): Promise<void> {
    if (!(await this.#previewOn())) return;
    const records = await this.#deps.registry();
    const byId = new Map(records.map((r) => [r.id, r]));
    const record = byId.get(sessionId);
    if (!record) return;
    const state = await this.#deps.store.read();
    const doc = await this.#deps.guardStore.read();

    if (record.factoryLane) {
      const lane = state.lanes.find((l) => l.id === record.factoryLane && l.leaderSessionId === record.id);
      if (lane && lane.status === "running" && !ACTIVE_SESSION_STATUSES.has(this.#deps.statusOf(record.id))) {
        await this.#serializeLane(lane.id, () => this.#evaluateLeader(lane.id, record.id, `watcher:${this.#now().toISOString()}`, "settled"));
      }
      return;
    }
    await this.#reevaluateNearestGuardedAncestor(record, byId, state.lanes, doc);
  }

  async #reevaluateNearestGuardedAncestor(
    start: SessionRecord,
    byId: ReadonlyMap<string, SessionRecord>,
    lanes: readonly FactoryLane[],
    doc: FactoryGuardDocument,
  ): Promise<void> {
    let cursor: SessionRecord | undefined = start;
    let steps = 0;
    while (cursor && steps < MAX_LINEAGE_DEPTH) {
      steps += 1;
      const pid = cursor.parentId;
      if (!pid) return;
      const ancestor = byId.get(pid);
      if (!ancestor) return;
      if (ancestor.factoryLane) {
        const lane = lanes.find((l) => l.id === ancestor.factoryLane && l.leaderSessionId === ancestor.id);
        // A worker of this lane whose assignment the lane already cleared (a stage left, an attempt adjusted) belongs
        // to nobody: its late settle, or a helper's, never re-evaluates the leader.
        const cleared = lane ? doc.lanes[lane.id]?.clearedSessions : undefined;
        if (lane && cleared && (cleared[cursor.id] || cleared[start.id])) return;
        if (lane && lane.status === "running" && !ACTIVE_SESSION_STATUSES.has(this.#deps.statusOf(ancestor.id))) {
          await this.#serializeLane(lane.id, () => this.#evaluateLeader(lane.id, ancestor.id, `descendant:${this.#now().toISOString()}`, "settled"));
        }
        return;
      }
      const parentOfAncestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
      if (parentOfAncestor?.factoryLane) {
        const lane = lanes.find((l) => l.id === parentOfAncestor.factoryLane && l.leaderSessionId === parentOfAncestor.id);
        if (lane && lane.status === "running" && lane.currentStageId) {
          const attempt = currentAttemptOf(lane, lane.currentStageId);
          const eng = doc.engagements[lane.id];
          const engaged = eng?.stageId === lane.currentStageId && eng.attempt === attempt && Boolean(eng.workers[ancestor.id]);
          if (engaged && !ACTIVE_SESSION_STATUSES.has(this.#deps.statusOf(ancestor.id))) {
            await this.#serializeLane(lane.id, () => this.#evaluateNode(lane.id, ancestor.id, `descendant:${this.#now().toISOString()}`, "settled"));
            return;
          }
        }
      }
      cursor = ancestor;
    }
  }

  async #evaluateNode(laneId: string, workerId: string, runToken: string, reason: "settled" | "exited"): Promise<void> {
    const state = await this.#deps.store.read();
    const lane = state.lanes.find((l) => l.id === laneId);
    if (!lane || lane.status !== "running" || !lane.currentStageId) return;
    const laneStageId = lane.currentStageId;
    const laneAttempt = currentAttemptOf(lane, laneStageId);
    const records = await this.#deps.registry();
    const worker = records.find((r) => r.id === workerId);
    const workerTitle = worker?.title || workerId;
    const childrenByParent = buildChildrenIndex(records);

    const doc = await this.#deps.guardStore.read();
    const episode = doc.sessions[workerId];
    if (episode && episode.lastHandledRunToken === runToken) return;

    const nowIso = this.#now().toISOString();
    const nowMs = this.#now().getTime();

    // 0. Assignment-scoped handling: a finish or settle belongs to the stage and attempt the worker's episode was
    // assigned to (falling back to the lane's current stage/attempt only when no episode exists). When the lane has
    // already left that stage/attempt, mark the token handled and wake nobody; this guard also covers stale settles
    // so an old assignment can never nudge a worker or its leader.
    const stageId = episode?.stageId ?? laneStageId;
    const attempt = episode?.attempt ?? laneAttempt;
    if (episode && (stageId !== laneStageId || attempt !== laneAttempt)) {
      await this.#deps.guardStore.update((d) => {
        const s = d.sessions[workerId];
        if (s) {
          s.lastHandledRunToken = runToken;
          s.updatedAt = nowIso;
        }
      });
      return;
    }

    // 1. Terminal signal check FIRST (even if the worker exited right after calling factory_node_done/factory_escalate).
    // A recorded `done`/`escalate` terminal settles this assignment whichever token asks: a new assignment starts a
    // clean episode, so the terminal belongs to the current one. Synthetic tokens (`reconcile:`, `descendant:`) must
    // neither nudge a worker that already reported nor create a second signal under their own token — the persisted
    // signal keeps the reporting run's token as its id, key and runToken, and an already-delivered signal is a no-op.
    if (episode?.terminal && (episode.terminal.kind === "done" || episode.terminal.kind === "escalate")) {
      const kind = episode.terminal.kind;
      const reportedRunToken = episode.terminal.runToken;
      const sigId = signalKey(lane.id, workerId, stageId, attempt, reportedRunToken, kind);
      await this.#deps.guardStore.update((d) => {
        const s = d.sessions[workerId];
        if (s) {
          s.lastHandledRunToken = runToken;
          s.updatedAt = nowIso;
        }
        if (!d.signals[sigId] && lane.leaderSessionId) {
          d.signals[sigId] = {
            id: sigId,
            laneId: lane.id,
            sessionId: workerId,
            stageId,
            attempt,
            runToken: reportedRunToken,
            kind,
            detail: episode.terminal!.detail ?? {},
            createdAt: nowIso,
            target: { type: "leader", sessionId: lane.leaderSessionId },
          };
        }
        d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
      });
      await this.#deliverSignal(sigId, lane, workerTitle);
      return;
    }

    // 2. Crashed/exited runtime → wake leader immediately (never nudge a dead runtime).
    if (reason === "exited") {
      const sigId = signalKey(lane.id, workerId, stageId, attempt, runToken, "exited");
      await this.#deps.guardStore.update((d) => {
        const existing = d.sessions[workerId];
        d.sessions[workerId] = {
          ...(existing ?? {
            sessionId: workerId,
            laneId: lane.id,
            role: "node",
            stageId,
            attempt,
            settleCount: 1,
          }),
          // A stopped or crashed worker has spent its assignment: no later nudge, and reconciliation (which evaluates
          // every engaged worker that is not active) never reopens it.
          settleCount: Math.max(1, existing?.settleCount ?? 0),
          promotedAt: existing?.promotedAt ?? nowIso,
          lastHandledRunToken: runToken,
          updatedAt: nowIso,
        };
        if (!d.signals[sigId] && lane.leaderSessionId) {
          d.signals[sigId] = {
            id: sigId,
            laneId: lane.id,
            sessionId: workerId,
            stageId,
            attempt,
            runToken,
            kind: "exited",
            detail: {},
            createdAt: nowIso,
            target: { type: "leader", sessionId: lane.leaderSessionId },
          };
        }
        d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
      });
      await this.#deliverSignal(sigId, lane, workerTitle);
      return;
    }

    // 3. Legitimately idle while worker's own helpers or watchers run.
    if (this.#hasActiveWork(workerId, childrenByParent, doc)) {
      await this.#deps.guardStore.update((d) => {
        d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
      });
      return;
    }

    const currentEpisode: GuardSessionState = (episode && episode.stageId === stageId && episode.attempt === attempt)
      ? episode
      : {
          sessionId: workerId,
          laneId: lane.id,
          role: "node",
          stageId,
          attempt,
          settleCount: 0,
          updatedAt: nowIso,
        };

    // 4. First unhandled settle → persist nudge intent, deliver 1 nudge.
    if (currentEpisode.settleCount === 0 && !currentEpisode.nudgeAttemptedAt) {
      await this.#deps.guardStore.update((d) => {
        d.sessions[workerId] = {
          ...currentEpisode,
          settleCount: 1,
          nudgeAttemptedAt: nowIso,
          lastHandledRunToken: runToken,
          updatedAt: nowIso,
        };
        d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
      });
      const outputDir = attemptOutputDir(this.#factoryDir, lane.id, stageId, attempt);
      const delivered = await this.#deps.deliver(workerId, nodeNudgeText(lane, stageId, attempt, outputDir)).then(() => true, () => false);
      if (delivered) {
        recordDiagnosticEvent({ area: "session", level: "info", action: "factory_guard_nudge", summary: `Nudged Factory node ${workerTitle}`, sessionId: workerId });
        await this.#deps.guardStore.update((d) => {
          const s = d.sessions[workerId];
          if (s) s.nudgeDeliveredAt = this.#now().toISOString();
        });
        return;
      }
      // Delivery failed → fall through to leader promotion immediately.
    }

    // 5. Second settle (or failed nudge) → wake the Lane Leader once (never raise an operator card directly).
    if (currentEpisode.promotedAt) {
      await this.#deps.guardStore.update((d) => {
        const s = d.sessions[workerId];
        if (s) s.lastHandledRunToken = runToken;
      });
      return;
    }

    const snippet = this.#deps.lastAssistantSnippet?.(workerId);
    const sigId = signalKey(lane.id, workerId, stageId, attempt, runToken, "stalled");
    await this.#deps.guardStore.update((d) => {
      d.sessions[workerId] = {
        ...(d.sessions[workerId] ?? currentEpisode),
        settleCount: Math.max(1, (d.sessions[workerId]?.settleCount ?? currentEpisode.settleCount) + 1),
        promotedAt: nowIso,
        lastHandledRunToken: runToken,
        updatedAt: nowIso,
      };
      if (!d.signals[sigId] && lane.leaderSessionId) {
        d.signals[sigId] = {
          id: sigId,
          laneId: lane.id,
          sessionId: workerId,
          stageId,
          attempt,
          runToken,
          kind: "stalled",
          detail: {
            nudgedAt: d.sessions[workerId]!.nudgeAttemptedAt,
            ...(snippet ? { snippet: snippet.slice(0, 400) } : {}),
          },
          createdAt: nowIso,
          target: { type: "leader", sessionId: lane.leaderSessionId },
        };
      }
      d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
    });
    recordDiagnosticEvent({ area: "session", level: "warning", action: "factory_guard_promote", summary: `Promoted stalled Factory node ${workerTitle} to leader`, sessionId: workerId });
    await this.#deliverSignal(sigId, lane, workerTitle);
  }

  async #evaluateLeader(
    laneId: string,
    leaderId: string,
    runToken: string,
    reason: "settled" | "exited",
    runEnd?: { failed: boolean; error?: string },
  ): Promise<void> {
    const state = await this.#deps.store.read();
    const lane = state.lanes.find((l) => l.id === laneId);
    if (!lane || lane.status !== "running" || !lane.currentStageId) return;
    const stageId = lane.currentStageId;
    const attempt = currentAttemptOf(lane, stageId);
    const records = await this.#deps.registry();
    const childrenByParent = buildChildrenIndex(records);

    const doc = await this.#deps.guardStore.read();
    let episode = doc.sessions[leaderId];
    const nowIso = this.#now().toISOString();
    const nowMs = this.#now().getTime();

    // Record the provider error of a failed run before any early return, so a stalled card can name it, and clear it
    // on a clean settle of this assignment so an earlier run's error never appears on a later card.
    const runError = runEnd?.failed === true ? runEnd.error?.trim() : undefined;
    if (runEnd?.failed === false || (runError !== undefined && runError !== "")) {
      const bounded = runError !== undefined && runError !== "" ? runError.slice(0, 600) : undefined;
      await this.#deps.guardStore.update((d) => {
        const existing = d.sessions[leaderId];
        const sameAssignment = existing !== undefined && existing.stageId === stageId && existing.attempt === attempt;
        if (bounded === undefined) {
          if (!sameAssignment || existing.lastRunError === undefined) return;
          const { lastRunError: _dropped, ...rest } = existing;
          d.sessions[leaderId] = { ...rest, updatedAt: nowIso };
          return;
        }
        const base: GuardSessionState = sameAssignment
          ? existing
          : { sessionId: leaderId, laneId: lane.id, role: "leader", stageId, attempt, settleCount: 0, updatedAt: nowIso };
        d.sessions[leaderId] = { ...base, lastRunError: bounded, updatedAt: nowIso };
      });
      episode = (await this.#deps.guardStore.read()).sessions[leaderId];
    }

    if (episode && episode.lastHandledRunToken === runToken) return;

    // 1. Leader runtime crashed mid-run → Tier-3 card immediately.
    if (reason === "exited") {
      await this.#deps.guardStore.update((d) => {
        d.sessions[leaderId] = {
          ...(d.sessions[leaderId] ?? {
            sessionId: leaderId,
            laneId: lane.id,
            role: "leader",
            stageId,
            attempt,
            settleCount: 1,
          }),
          promotedAt: nowIso,
          lastHandledRunToken: runToken,
          updatedAt: nowIso,
        };
      });
      await this.#raiseWedgedLeaderCard(lane, stageId, `Lane leader session ${leaderId} exited unexpectedly during stage "${stageId}", attempt ${attempt}.`);
      return;
    }

    // 2. Leader committed a verdict in this run.
    if (episode?.terminal && episode.terminal.runToken === runToken && episode.terminal.kind === "verdict") {
      await this.#deps.guardStore.update((d) => {
        const s = d.sessions[leaderId];
        if (s) {
          s.lastHandledRunToken = runToken;
          s.updatedAt = nowIso;
        }
        d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
      });
      // If the lane is still running with nothing active (e.g. next stage brief failed to deliver), retry re-entry once.
      if (!this.#hasActiveWork(leaderId, childrenByParent, doc) && !ACTIVE_SESSION_STATUSES.has(this.#deps.statusOf(leaderId))) {
        const moved = episode.stageId !== stageId || episode.attempt !== attempt;
        if (moved && this.#engine) {
          const entry = await this.#engine.enterLane(lane.id, { reason: "guard" }).catch(() => ({ prompted: false }));
          if (!entry.prompted) {
            await this.#raiseWedgedLeaderCard(lane, stageId, `Lane "${lane.title}" moved to stage "${stageId}", attempt ${attempt}, but the next brief could not be delivered to leader ${leaderId}.`);
          }
        }
      }
      return;
    }

    // 3. Legitimately idle while worker, helper, Arena candidate, or shepherd watcher is running. At the shepherd
    // stage only a running shepherd watcher is the stage's normal state and cannot wake the leader for a settled
    // turn, so a leader that ended with no verdict and no open decision still gets its ordinary settle nudge; an
    // active watcher with another purpose (an ordinary wait, e.g. for CI) remains active work and suppresses it.
    const activeWork = this.#hasActiveWork(leaderId, childrenByParent, doc);
    const shepherdWatcherOnly = activeWork &&
      isShepherdStage(lane, stageId) &&
      !state.decisions.some((decision) => decision.laneId === lane.id && decision.status === "open") &&
      !this.#hasActiveDescendantWork(leaderId, childrenByParent, doc) &&
      this.#hasOnlyShepherdWatchers(leaderId, childrenByParent);
    if (activeWork && !shepherdWatcherOnly) {
      await this.#deps.guardStore.update((d) => {
        d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
      });
      return;
    }

    const currentEpisode: GuardSessionState = (episode && episode.stageId === stageId && episode.attempt === attempt)
      ? episode
      : {
          sessionId: leaderId,
          laneId: lane.id,
          role: "leader",
          stageId,
          attempt,
          settleCount: 0,
          updatedAt: nowIso,
        };

    // 4. First unhandled settle → 1 leader nudge.
    if (currentEpisode.settleCount === 0 && !currentEpisode.nudgeAttemptedAt) {
      await this.#deps.guardStore.update((d) => {
        d.sessions[leaderId] = {
          ...currentEpisode,
          settleCount: 1,
          nudgeAttemptedAt: nowIso,
          lastHandledRunToken: runToken,
          updatedAt: nowIso,
        };
        d.lanes[lane.id] = { ...d.lanes[lane.id], lastActivityAt: nowMs };
      });
      const nudge = shepherdWatcherOnly
        ? leaderShepherdNudgeText(lane, stageId, attempt)
        : leaderNudgeText(lane, stageId, attempt);
      const delivered = await this.#deps.deliver(leaderId, nudge).then(() => true, () => false);
      if (delivered) {
        recordDiagnosticEvent({ area: "session", level: "info", action: "factory_guard_nudge", summary: `Nudged idle Factory leader for lane ${lane.id}`, sessionId: leaderId });
        await this.#recordLeaderDelivery(lane.id);
        await this.#deps.guardStore.update((d) => {
          const s = d.sessions[leaderId];
          if (s) s.nudgeDeliveredAt = this.#now().toISOString();
        });
        return;
      }
    }

    // 5. Second settle (or failed nudge) → deduped Tier-3 card.
    if (currentEpisode.promotedAt) {
      await this.#deps.guardStore.update((d) => {
        const s = d.sessions[leaderId];
        if (s) s.lastHandledRunToken = runToken;
      });
      return;
    }

    await this.#deps.guardStore.update((d) => {
      d.sessions[leaderId] = {
        ...(d.sessions[leaderId] ?? currentEpisode),
        settleCount: Math.max(1, (d.sessions[leaderId]?.settleCount ?? currentEpisode.settleCount) + 1),
        promotedAt: nowIso,
        lastHandledRunToken: runToken,
        updatedAt: nowIso,
      };
    });
    const lastRunError = currentEpisode.lastRunError?.trim().slice(0, 600);
    await this.#raiseWedgedLeaderCard(
      lane,
      stageId,
      `Lane "${lane.title}" leader settled twice at stage "${stageId}", attempt ${attempt}, ${shepherdWatcherOnly
        ? "with only its shepherd watcher running"
        : "with no active worker or watcher"} and no verdict recorded.${lastRunError ? `\n\nThe leader's last run ended with: ${lastRunError}` : ""}`,
    );
  }

  async #deliverSignal(
    sigId: string,
    lane: FactoryLane,
    workerTitle: string,
    options: { redeliver?: boolean; extra?: string } = {},
  ): Promise<boolean> {
    const doc = await this.#deps.guardStore.read();
    const signal = doc.signals[sigId];
    if (!signal) return false;
    if (signal.delivery?.deliveredAt && !options.redeliver) return false;
    if (signal.target.type !== "leader") return false;

    const outputDir = attemptOutputDir(this.#factoryDir, lane.id, signal.stageId, signal.attempt);
    let text: string;
    switch (signal.kind) {
      case "done":
        text = nodeDoneWakeText(
          lane,
          signal.stageId,
          signal.attempt,
          workerTitle,
          signal.sessionId,
          outputDir,
          typeof signal.detail["summary"] === "string" ? signal.detail["summary"] : undefined,
        );
        break;
      case "escalate":
        text = nodeEscalationWakeText(lane, signal.stageId, signal.attempt, workerTitle, signal.sessionId, signal.detail);
        break;
      case "stalled":
        text = nodeStalledWakeText(
          lane,
          signal.stageId,
          signal.attempt,
          workerTitle,
          signal.sessionId,
          typeof signal.detail["nudgedAt"] === "string" ? signal.detail["nudgedAt"] : undefined,
          typeof signal.detail["snippet"] === "string" ? signal.detail["snippet"] : undefined,
        );
        break;
      case "exited":
      case "interrupted":
        text = nodeExitedWakeText(lane, signal.stageId, signal.attempt, workerTitle, signal.sessionId, signal.kind);
        break;
      default:
        return false;
    }

    if (options.extra !== undefined && options.extra !== "") text = `${text}\n\n${options.extra}`;
    const messageId = signal.delivery?.messageId ?? randomUUID();
    const attempts = (signal.delivery?.attempts ?? 0) + 1;
    try {
      await this.#deps.deliver(signal.target.sessionId, text);
      recordDiagnosticEvent({ area: "session", level: "info", action: "factory_guard_wake", summary: `Woke leader for ${signal.kind} on lane ${lane.id}`, sessionId: signal.target.sessionId });
      await this.#deps.guardStore.update((d) => {
        const s = d.signals[sigId];
        if (s) {
          s.delivery = { messageId, attempts, deliveredAt: this.#now().toISOString() };
        }
        // A leader that has just been woken is not stuck: its quiet clock restarts at this delivery.
        const deliveredMs = this.#now().getTime();
        d.lanes[lane.id] = { ...(d.lanes[lane.id] ?? { lastActivityAt: deliveredMs }), lastDeliveredAt: deliveredMs };
      });
      return true;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await this.#deps.guardStore.update((d) => {
        const s = d.signals[sigId];
        if (s) s.delivery = { messageId, attempts, lastError: errMsg };
      });
      // Unreachable leader fallback: promote to one deduped Tier-3 card so a worker escalation/finish is never lost.
      const headline = signal.kind === "escalate"
        ? "Worker escalation could not reach the Lane Leader"
        : "Lane stalled";
      const detail = `Lane "${lane.title}" node worker "${workerTitle}" (${signal.sessionId}) reported "${signal.kind}" at stage "${signal.stageId}", attempt ${signal.attempt}, but the Lane Leader could not be reached (${errMsg}).`;
      const cardId = await this.#raiseTier3Card(lane, signal.stageId, headline, detail);
      if (cardId) {
        await this.#deps.guardStore.update((d) => {
          const s = d.signals[sigId];
          if (s) s.delivery = { messageId, attempts, deliveredAt: this.#now().toISOString(), cardId, lastError: errMsg };
        });
      }
      return false;
    }
  }

  async #raiseWedgedLeaderCard(lane: FactoryLane, stageId: string, detail: string): Promise<string | undefined> {
    return this.#raiseTier3Card(lane, stageId, "Lane stalled", detail);
  }

  async #raiseTier3Card(lane: FactoryLane, stageId: string, headline: string, detail: string): Promise<string | undefined> {
    const fresh = await this.#deps.store.read();
    const currentLane = fresh.lanes.find((l) => l.id === lane.id);
    if (!currentLane || currentLane.status !== "running") return undefined;
    const already = fresh.decisions.find((d) => d.laneId === lane.id && d.status === "open" && d.impact.headline === headline);
    if (already) return already.id;
    const decision = await this.#deps.store.raiseDecision({
      laneId: lane.id,
      stageId,
      kind: "escalation",
      priority: 10,
      impact: { headline, detail },
      options: [
        { id: "retry", label: "Retry the stage", recommended: true, description: "Re-enter the leader with the current stage's brief." },
        { id: "abort", label: "Close the lane", description: "Stop the lane and dismiss its open cards." },
      ],
      whatChanged: detail,
      whyBlocked: "The Lane Leader could not be reached or recorded no progress, so the lane is waiting on the operator.",
      recommendation: "Inspect the leader's conversation, then retry the stage.",
      freeText: true,
    }).catch(() => undefined);
    if (decision) {
      recordDiagnosticEvent({ area: "session", level: "warning", action: "factory_guard_card", summary: `Raised Tier-3 card "${headline}" for lane ${lane.id}`, sessionId: lane.leaderSessionId });
    }
    return decision?.id;
  }

  /** Startup reconciliation: deliver undelivered signals, wake for interrupted workers, and evaluate idle sessions. */
  async reconcile(): Promise<void> {
    if (!(await this.#previewOn())) return;
    const state = await this.#deps.store.read();
    const records = await this.#deps.registry();
    const childrenByParent = buildChildrenIndex(records);
    const activeLaneIds = new Set(state.lanes.filter((l) => !isTerminalLaneStatus(l.status)).map((l) => l.id));
    const existingSessionIds = new Set(records.map((r) => r.id));
    await this.#deps.guardStore.prune(activeLaneIds, existingSessionIds);

    const doc = await this.#deps.guardStore.read();
    const byId = new Map(records.map((r) => [r.id, r]));

    for (const lane of state.lanes) {
      if (lane.status !== "running" || !lane.currentStageId) continue;
      await this.#serializeLane(lane.id, async () => {
        // 1. Deliver any undelivered persisted signals for this lane that belong to its current stage and attempt: a
        // report for a stage the lane has left wakes nobody.
        const stageId = lane.currentStageId!;
        const attempt = currentAttemptOf(lane, stageId);
        const pending = Object.values(doc.signals).filter((s) =>
          s.laneId === lane.id && !s.delivery?.deliveredAt && s.stageId === stageId && s.attempt === attempt);
        for (const sig of pending) {
          const workerTitle = byId.get(sig.sessionId)?.title || sig.sessionId;
          await this.#deliverSignal(sig.id, lane, workerTitle);
        }

        const eng = doc.engagements[lane.id];
        const workers = eng && eng.stageId === stageId && eng.attempt === attempt ? Object.keys(eng.workers) : [];

        // 2. Engaged workers interrupted on boot or sitting idle.
        for (const workerId of workers) {
          const rec = byId.get(workerId);
          if (!rec) continue;
          if (rec.subagent?.status === "interrupted") {
            const sigId = signalKey(lane.id, workerId, stageId, attempt, "reconcile-interrupted", "interrupted");
            await this.#deps.guardStore.update((d) => {
              if (!d.signals[sigId] && lane.leaderSessionId) {
                d.signals[sigId] = {
                  id: sigId,
                  laneId: lane.id,
                  sessionId: workerId,
                  stageId,
                  attempt,
                  kind: "interrupted",
                  detail: {},
                  createdAt: this.#now().toISOString(),
                  target: { type: "leader", sessionId: lane.leaderSessionId },
                };
              }
            });
            await this.#deliverSignal(sigId, lane, rec.title || workerId);
            continue;
          }
          if (!ACTIVE_SESSION_STATUSES.has(this.#deps.statusOf(workerId))) {
            await this.#evaluateNode(lane.id, workerId, `reconcile:${this.#now().toISOString()}`, "settled");
          }
        }

        // 3. Idle leader with nothing active in its tree.
        if (
          lane.leaderSessionId &&
          !ACTIVE_SESSION_STATUSES.has(this.#deps.statusOf(lane.leaderSessionId)) &&
          !this.#hasActiveWork(lane.leaderSessionId, childrenByParent, doc)
        ) {
          await this.#evaluateLeader(lane.id, lane.leaderSessionId, `reconcile:${this.#now().toISOString()}`, "settled");
        }
      });
    }
  }

  /** Long safety-net sweep: quiet-budget watchdogs for sessions stuck in a call, plus the 2-hour wedged-tree fallback. */
  async checkSafetyNet(): Promise<FactorySafetyNetOutcome[]> {
    if (!(await this.#previewOn())) return [];
    this.#engine?.kickQueue?.();
    const state = await this.#deps.store.read();
    const records = await this.#deps.registry();
    const childrenByParent = buildChildrenIndex(records);
    const doc = await this.#deps.guardStore.read();
    const nowMs = this.#now().getTime();
    const wedgedCutoffMs = nowMs - this.#safetyNetMs;
    const idleCutoffMs = nowMs - this.#idleBudgetMs;
    const outcomes: FactorySafetyNetOutcome[] = [];

    for (const lane of state.lanes) {
      if (lane.status !== "running" || !lane.currentStageId || !lane.leaderSessionId) continue;
      const leaderId = lane.leaderSessionId;
      const stageId = lane.currentStageId;
      const attempt = currentAttemptOf(lane, stageId);

      // 1. Quiet engaged node workers: a running worker silent past the idle budget gets its leader woken once per
      // quiet stretch (keyed to the observed activity value). Nothing is killed and no operator card is raised.
      const eng = doc.engagements[lane.id];
      const engagedWorkers = eng && eng.stageId === stageId && eng.attempt === attempt ? Object.keys(eng.workers) : [];
      for (const workerId of engagedWorkers) {
        if (this.#deps.statusOf(workerId) !== "running") continue;
        const last = this.#deps.lastActivityAt?.(workerId);
        if (last === undefined || last > idleCutoffMs) continue;
        const episode = doc.sessions[workerId];
        if (episode && episode.quietNotifiedActivityAt === last) continue;
        const workerTitle = records.find((r) => r.id === workerId)?.title || workerId;
        const tool = this.#deps.lastToolOf?.(workerId);
        const minutes = Math.max(1, Math.round((nowMs - last) / 60_000));
        const prompted = await this.#deps.deliver(leaderId, quietWorkerWakeText(lane, stageId, attempt, workerTitle, workerId, tool, minutes)).then(() => true, () => false);
        if (prompted) {
          const notifiedAt = this.#now().toISOString();
          await this.#deps.guardStore.update((d) => {
            const existing = d.sessions[workerId];
            const base: GuardSessionState = existing && existing.stageId === stageId && existing.attempt === attempt
              ? existing
              : { sessionId: workerId, laneId: lane.id, role: "node", stageId, attempt, settleCount: 0, updatedAt: notifiedAt };
            d.sessions[workerId] = { ...base, quietNotifiedAt: notifiedAt, quietNotifiedActivityAt: last, updatedAt: notifiedAt };
            // The leader has just heard from the guard about this worker, so its own quiet clock restarts here.
            d.lanes[lane.id] = { ...(d.lanes[lane.id] ?? { lastActivityAt: nowMs }), lastDeliveredAt: nowMs };
          });
          recordDiagnosticEvent({ area: "session", level: "warning", action: "factory_guard_quiet_worker", summary: `Woke leader for quiet Factory node ${workerTitle}`, sessionId: workerId });
          outcomes.push({ laneId: lane.id, action: "nudged", prompted });
        }
      }

      // 2. Quiet running leader: silent past the idle budget with no activity in its tree and no message from the
      // guard in that window. A leader waiting on `agents_wait` for a talking worker is working, not stuck.
      if (this.#deps.statusOf(leaderId) === "running") {
        // Re-read: the quiet-worker wake above may have just told the leader something.
        const fresh = await this.#deps.guardStore.read();
        const quietLane = fresh.lanes[lane.id];
        const quietSince = this.#leaderQuietSince(leaderId, lane.id, childrenByParent, fresh);
        if (quietSince !== undefined && quietSince <= idleCutoffMs) {
          const minutes = Math.max(1, Math.round((nowMs - quietSince) / 60_000));
          const tool = this.#deps.lastToolOf?.(leaderId);
          const nudgedHere = quietLane?.quietLeaderNudgeStageId === stageId && quietLane?.quietLeaderNudgeAttempt === attempt;
          const cardedHere = quietLane?.quietLeaderCardStageId === stageId && quietLane?.quietLeaderCardAttempt === attempt &&
            quietLane?.quietLeaderCardQuietAt === quietSince;
          let raiseCard = nudgedHere;
          if (!nudgedHere) {
            // First quiet stretch for this stage and attempt: stop HUI's own leader run (never its workers), then hand
            // the leader the stuck nudge naming what was stopped. No operator card yet.
            await this.#deps.guardStore.update((d) => {
              d.lanes[lane.id] = {
                ...(d.lanes[lane.id] ?? { lastActivityAt: quietSince }),
                quietLeaderNudgeStageId: stageId,
                quietLeaderNudgeAttempt: attempt,
                quietLeaderNudgeQuietAt: quietSince,
                quietLeaderNudgedAt: this.#now().toISOString(),
              };
            });
            await this.#deps.stopRun?.(leaderId).catch(() => undefined);
            const reported = this.#reportedWorkerOf(lane.id, stageId, attempt, fresh, records);
            const delivered = await this.#deps.deliver(leaderId, leaderStuckNudgeText(lane, stageId, attempt, tool, minutes, reported))
              .then(() => true, () => false);
            if (delivered) {
              await this.#recordLeaderDelivery(lane.id);
              recordDiagnosticEvent({ area: "session", level: "warning", action: "factory_guard_stuck_nudge", summary: `Stopped and nudged a stuck Factory leader for lane ${lane.id}`, sessionId: leaderId });
              outcomes.push({ laneId: lane.id, action: "nudged", prompted: true });
              continue;
            }
            // The leader could not be reached at all: the operator hears about it now, not a stretch later.
            raiseCard = true;
          }
          if (raiseCard && !cardedHere) {
            const toolDetail = tool?.detail?.trim().slice(0, 200);
            const toolLine = tool ? ` Its last tool call was ${tool.name}${toolDetail ? `: ${toolDetail}` : ""}.` : "";
            const decisionId = await this.#raiseWedgedLeaderCard(
              lane,
              stageId,
              `Lane "${lane.title}" leader session ${leaderId} has been quiet for ${minutes} minute${minutes === 1 ? "" : "s"} at stage "${stageId}", attempt ${attempt} (idle budget).${toolLine}`,
            );
            if (decisionId) {
              const notifiedAt = this.#now().toISOString();
              await this.#deps.guardStore.update((d) => {
                d.lanes[lane.id] = {
                  ...(d.lanes[lane.id] ?? { lastActivityAt: quietSince }),
                  quietLeaderCardStageId: stageId,
                  quietLeaderCardAttempt: attempt,
                  quietLeaderCardQuietAt: quietSince,
                  quietLeaderCardAt: notifiedAt,
                };
              });
              outcomes.push({ laneId: lane.id, action: "escalated", decisionId });
            }
          }
          continue;
        }
      }

      const leaderStatus = this.#deps.statusOf(leaderId);
      const leaderLive = ACTIVE_SESSION_STATUSES.has(leaderStatus) && !this.#isWedged(leaderId, wedgedCutoffMs);
      const treeLive = leaderLive || this.#hasActiveWork(leaderId, childrenByParent, doc, wedgedCutoffMs);
      if (treeLive) {
        await this.#deps.guardStore.update((d) => {
          d.lanes[lane.id] = { ...(d.lanes[lane.id] ?? { lastActivityAt: nowMs }), lastActivityAt: nowMs };
        });
        continue;
      }

      const updatedMs = Date.parse(lane.updatedAt);
      const createdMs = Date.parse(lane.createdAt);
      const storedActivity = doc.lanes[lane.id]?.lastActivityAt ?? 0;
      const baseline = Math.max(
        Number.isFinite(updatedMs) ? updatedMs : 0,
        Number.isFinite(createdMs) ? createdMs : 0,
        storedActivity,
      );
      if (nowMs - baseline < this.#safetyNetMs) continue;

      const laneState = doc.lanes[lane.id];

      if (!laneState?.lastSafetyWakeAt || laneState.lastSafetyWakeAt < baseline) {
        const prompted = await this.#deps.deliver(leaderId, leaderNudgeText(lane, stageId, attempt)).then(() => true, () => false);
        await this.#deps.guardStore.update((d) => {
          d.lanes[lane.id] = {
            ...(d.lanes[lane.id] ?? { lastActivityAt: baseline }),
            lastSafetyWakeAt: nowMs,
            ...(prompted ? { lastDeliveredAt: nowMs } : {}),
          };
        });
        recordDiagnosticEvent({ area: "session", level: "warning", action: "factory_guard_safety_net", summary: `Safety-net nudge for lane ${lane.id}`, sessionId: leaderId });
        outcomes.push({ laneId: lane.id, action: "nudged", prompted });
        continue;
      }

      if (nowMs - laneState.lastSafetyWakeAt < this.#safetyNetMs) continue;
      const decisionId = await this.#raiseWedgedLeaderCard(
        lane,
        stageId,
        `Lane "${lane.title}" had no live non-wedged activity for ${Math.round((nowMs - baseline) / 60_000)} minutes at stage "${stageId}", attempt ${attempt} (safety net).`,
      );
      if (decisionId) {
        await this.#deps.guardStore.update((d) => {
          d.lanes[lane.id] = { ...(d.lanes[lane.id] ?? { lastActivityAt: baseline }), lastSafetyCardAt: nowMs };
        });
        outcomes.push({ laneId: lane.id, action: "escalated", decisionId });
      }
    }
    return outcomes;
  }
}
