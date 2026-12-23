/**
 * The Software Factory's settle-guardrail state store: `<factory>/guard.json`, one writer at a time, written through a
 * temporary file with mode 0600 and atomic rename. Holds control-plane state that must survive gateway restarts without
 * bumping `factory.json` revisions: per-session nudge episodes, per-attempt node worker engagements, persisted terminal
 * signals and wake delivery markers, per-lane quiet-leader markers, last delivery times, cleared worker assignments
 * and safety-net baselines.
 *
 * Bounded on every write: delivered signals older than 24 h (or beyond 500 records) are pruned, and callers may prune
 * episodes/engagements for terminal lanes or missing sessions.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { FACTORY_GUARD_FILE } from "../paths.ts";

export const FACTORY_GUARD_VERSION = 1 as const;
const MAX_DELIVERED_SIGNALS = 500;
const DELIVERED_SIGNAL_TTL_MS = 24 * 60 * 60_000;

export type GuardRole = "leader" | "node";

export type GuardTerminalKind = "done" | "escalate" | "verdict";

export type GuardSignalKind = "done" | "escalate" | "verdict" | "stalled" | "exited" | "interrupted";

export type GuardTerminalRecord = {
  runToken: string;
  kind: GuardTerminalKind;
  tool: string;
  at: string;
  detail?: Record<string, unknown>;
};

export type GuardSessionState = {
  sessionId: string;
  laneId: string;
  role: GuardRole;
  stageId: string;
  attempt: number;
  settleCount: number;
  nudgeAttemptedAt?: string;
  nudgeDeliveredAt?: string;
  promotedAt?: string;
  terminal?: GuardTerminalRecord;
  lastHandledRunToken?: string;
  /** Provider error from the run that ended most recently in this episode, shown on the leader's stalled card. */
  lastRunError?: string;
  /** When the safety net last woke the leader about this node worker's quiet stretch, and the activity value it saw. */
  quietNotifiedAt?: string;
  quietNotifiedActivityAt?: number;
  updatedAt: string;
};

export type GuardSignalDelivery = {
  messageId: string;
  deliveredAt?: string;
  attempts: number;
  lastError?: string;
  cardId?: string;
};

export type GuardSignal = {
  id: string;
  laneId: string;
  sessionId: string;
  stageId: string;
  attempt: number;
  runToken?: string;
  kind: GuardSignalKind;
  detail: Record<string, unknown>;
  createdAt: string;
  target: { type: "leader"; sessionId: string } | { type: "operator" };
  delivery?: GuardSignalDelivery;
};

export type GuardWorkerEngagement = {
  at: string;
  via: "spawn" | "send";
};

export type GuardLaneEngagement = {
  stageId: string;
  attempt: number;
  workers: Record<string, GuardWorkerEngagement>;
};

export type GuardLaneState = {
  lastActivityAt: number;
  lastSafetyWakeAt?: number;
  lastSafetyCardAt?: number;
  /** When the guard last delivered a message to this lane's leader, so a leader that is waiting on its own guard message
   * is not counted as stuck. */
  lastDeliveredAt?: number;
  /** The stage, attempt and quiet-stretch value of the one stop-and-redeliver nudge the safety net gave a stuck leader. */
  quietLeaderNudgeStageId?: string;
  quietLeaderNudgeAttempt?: number;
  quietLeaderNudgeQuietAt?: number;
  quietLeaderNudgedAt?: string;
  /** The stage, attempt and quiet-stretch value of the deduped `Lane stalled` card raised after that nudge. */
  quietLeaderCardStageId?: string;
  quietLeaderCardAttempt?: number;
  quietLeaderCardQuietAt?: number;
  quietLeaderCardAt?: string;
  /** Worker assignments this lane already cleared (a stage it left or an adjusted attempt). A session listed here has
   * spent its assignment: a late settle from it wakes nobody. */
  clearedSessions?: Record<string, { stageId: string; attempt: number; at: string }>;
};

export type FactoryGuardDocument = {
  version: typeof FACTORY_GUARD_VERSION;
  sessions: Record<string, GuardSessionState>;
  signals: Record<string, GuardSignal>;
  engagements: Record<string, GuardLaneEngagement>;
  lanes: Record<string, GuardLaneState>;
};

export type GuardClassification =
  | { kind: "ok" }
  | { kind: "unreadable"; reason: string }
  | { kind: "unknown-version"; version: unknown };

export function emptyFactoryGuardDocument(): FactoryGuardDocument {
  return {
    version: FACTORY_GUARD_VERSION,
    sessions: {},
    signals: {},
    engagements: {},
    lanes: {},
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Classify raw `guard.json` text without throwing, mirroring `classifyFactoryLedger` for `hui doctor`. */
export function classifyFactoryGuard(source: string): GuardClassification {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    return { kind: "unreadable", reason: `is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!isRecord(parsed)) return { kind: "unreadable", reason: "must be a JSON object" };
  if (parsed["version"] !== FACTORY_GUARD_VERSION) {
    return { kind: "unknown-version", version: parsed["version"] };
  }
  return { kind: "ok" };
}

/** Parse validated `guard.json` text into a normalized `FactoryGuardDocument`. */
export function parseFactoryGuard(source: string): FactoryGuardDocument {
  const classification = classifyFactoryGuard(source);
  if (classification.kind === "unreadable") {
    throw new Error(`Factory guard state ${classification.reason}`);
  }
  if (classification.kind === "unknown-version") {
    throw new Error(`Unsupported Factory guard state version: ${JSON.stringify(classification.version)}`);
  }
  const raw = JSON.parse(source) as Record<string, unknown>;
  const sessions = isRecord(raw["sessions"]) ? (raw["sessions"] as Record<string, GuardSessionState>) : {};
  const signals = isRecord(raw["signals"]) ? (raw["signals"] as Record<string, GuardSignal>) : {};
  const engagements = isRecord(raw["engagements"]) ? (raw["engagements"] as Record<string, GuardLaneEngagement>) : {};
  const lanes = isRecord(raw["lanes"]) ? (raw["lanes"] as Record<string, GuardLaneState>) : {};
  return {
    version: FACTORY_GUARD_VERSION,
    sessions: { ...sessions },
    signals: { ...signals },
    engagements: { ...engagements },
    lanes: { ...lanes },
  };
}

function pruneDeliveredSignals(doc: FactoryGuardDocument, nowMs: number): void {
  const delivered: Array<[string, number]> = [];
  for (const [id, signal] of Object.entries(doc.signals)) {
    const deliveredAt = signal.delivery?.deliveredAt;
    if (!deliveredAt) continue;
    const ms = Date.parse(deliveredAt);
    if (Number.isFinite(ms) && nowMs - ms > DELIVERED_SIGNAL_TTL_MS) {
      delete doc.signals[id];
    } else {
      delivered.push([id, Number.isFinite(ms) ? ms : 0]);
    }
  }
  if (delivered.length > MAX_DELIVERED_SIGNALS) {
    delivered.sort((a, b) => a[1] - b[1]);
    const excess = delivered.length - MAX_DELIVERED_SIGNALS;
    for (let i = 0; i < excess; i += 1) {
      delete doc.signals[delivered[i]![0]];
    }
  }
}

export type FactoryGuardStoreOptions = {
  file?: string;
  now?: () => Date;
};

/** Serialized, atomic persistence for `<factory>/guard.json`. */
export class FactoryGuardStore {
  readonly file: string;
  readonly #now: () => Date;
  #queue: Promise<unknown> = Promise.resolve();
  #cached: FactoryGuardDocument | undefined;

  constructor(options: FactoryGuardStoreOptions = {}) {
    this.file = options.file ?? FACTORY_GUARD_FILE;
    this.#now = options.now ?? (() => new Date());
  }

  async read(): Promise<FactoryGuardDocument> {
    if (this.#cached) return structuredClone(this.#cached);
    const loaded = await this.#loadFromDisk();
    this.#cached = loaded;
    return structuredClone(loaded);
  }

  async update<T>(mutate: (doc: FactoryGuardDocument) => T | Promise<T>): Promise<T> {
    const run = this.#queue.then(async () => {
      const current = this.#cached ? structuredClone(this.#cached) : await this.#loadFromDisk();
      const result = await mutate(current);
      pruneDeliveredSignals(current, this.#now().getTime());
      await this.#writeToDisk(current);
      this.#cached = current;
      return result;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Drop episodes, engagements, signals and baselines for lanes outside `activeLaneIds`. */
  async prune(activeLaneIds: ReadonlySet<string>, existingSessionIds?: ReadonlySet<string>): Promise<void> {
    await this.update((doc) => {
      for (const [sessionId, entry] of Object.entries(doc.sessions)) {
        if (!activeLaneIds.has(entry.laneId) || (existingSessionIds && !existingSessionIds.has(sessionId))) {
          delete doc.sessions[sessionId];
        }
      }
      for (const [signalId, signal] of Object.entries(doc.signals)) {
        if (!activeLaneIds.has(signal.laneId)) {
          delete doc.signals[signalId];
        }
      }
      for (const laneId of Object.keys(doc.engagements)) {
        if (!activeLaneIds.has(laneId)) {
          delete doc.engagements[laneId];
        }
      }
      for (const laneId of Object.keys(doc.lanes)) {
        if (!activeLaneIds.has(laneId)) {
          delete doc.lanes[laneId];
        }
      }
    });
  }

  async #loadFromDisk(): Promise<FactoryGuardDocument> {
    let source: string;
    try {
      source = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyFactoryGuardDocument();
      throw error;
    }
    const classification = classifyFactoryGuard(source);
    if (classification.kind === "ok") return parseFactoryGuard(source);
    // Preserve corrupt / unknown-version guard file aside before starting fresh, mirroring FactoryStore.
    const stamp = this.#now().toISOString().replace(/[:.]/g, "-");
    await rename(this.file, `${this.file}.corrupt-${stamp}`).catch(() => undefined);
    return emptyFactoryGuardDocument();
  }

  async #writeToDisk(doc: FactoryGuardDocument): Promise<void> {
    const dir = dirname(this.file);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.${process.pid}-${randomUUID()}.tmp`;
    const body = `${JSON.stringify(doc, null, 2)}\n`;
    try {
      await writeFile(temp, body, { encoding: "utf8", mode: 0o600 });
      await rename(temp, this.file);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}
