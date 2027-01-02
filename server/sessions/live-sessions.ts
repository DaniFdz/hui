/**
 * The sessions running inside this server process.
 *
 * A session is two things: a record HUI owns, and the runtime that drives it. pi
 * takes 4.5–5.7 seconds to boot, so the two are deliberately decoupled — the
 * runtime starts in the background and the record is answerable at once, with
 * `starting` telling the UI why nothing is happening yet.
 *
 * Exactly one runtime exists per id, so opening a session twice (a second tab,
 * a reload) reuses the one already running. A runtime that dies marks its
 * session `error` and ends its streams; it never takes the server down. One
 * hosted elsewhere that only became unreachable is `reconnecting` (HUI retries
 * by itself) or `disconnected` (it waits for a reconnect); its streams stay open.
 */
import { remoteRuntime } from "../runtimes/remote.ts";
import { workers } from "../workers.ts";
import { createSessionWorktree } from "../git/worktrees.ts";
import { CONTINUE_PROMPT, SUBAGENT_COMPLETION_MARKER } from "../agent-tools/subagent-completion.ts";
import { interruptedRunPrompt } from "./interrupted-run.ts";
import { CONTINUE_AFTER_ERROR_PROMPT, lastOperatorRequest } from "./digest.ts";
import { isBackgroundSession, resolveAutonomousMode, type SessionRecord } from "./sessions.ts";
import type { TaskSuggestion } from "../api/task-suggestions.ts";
import type { ArtifactSummary } from "../api/artifacts.ts";
import type { Watcher } from "../api/watchers.ts";
import type { SecretQuestion } from "../agent-tools/secret-requests.ts";
import type { QuestionnairePrompt } from "../agent-tools/questionnaires.ts";
import type { AutonomousMode, ProgressCard, SessionRecoveryRequest, SessionStatus } from "../api/sessions.ts";
import type { QueuedAttachment } from "../api/session-events.ts";
import type { ModelMetric } from "../api/model-metrics.ts";

/** A question HUI itself asks: a `secret_request` or an `ask_user_question` card. */
export type HuiQuestion = SecretQuestion | QuestionnairePrompt;
import { readSessionGroups, SessionRegistryError, updateRegistry } from "./sessions.ts";
import { piRuntime } from "../runtimes/pi.ts";
import { durableRuntime } from "../runtimes/durable.ts";
import type {
  AgentRuntime,
  PromptAttachment,
  RuntimePromptOptions,
  RuntimePromptResult,
  RuntimeEvent,
  RuntimeCommand,
  RuntimeModel,
  QueuedMessage,
  RuntimeQuestion,
  RuntimeQuestionResponse,
  RuntimeCompaction,
  RuntimeQueue,
  RuntimeRecovery,
  RuntimeRewindTarget,
  RuntimeSession,
  RuntimeUsage,
  TranscriptEntry,
} from "../runtimes/types.ts";
import { RuntimeBusyError, RuntimeOutputError, RuntimeUnreachableError } from "../runtimes/types.ts";
import { recordDiagnosticEvent } from "../observability.ts";
import { localProviders } from "../pi/local-providers.ts";
import { readHuiSettings } from "../hui-settings.ts";
import type { Settings } from "../hui-settings.ts";
import { modelMetrics } from "../model-metrics.ts";
import type { SubagentStep } from "./subagent-steps.ts";

const MAX_AUTOMATIC_RECOVERY_ATTEMPTS = 3;
/** A run that ends on a failure the next attempt can pass is retried by itself:
 * a dropped connection would otherwise wait for the operator to press Continue.
 * The last waits cover an outage of minutes, and a failure still on the record
 * when the gateway starts or the Mac wakes gets a fresh set. */
const AUTO_RESUME_DELAYS = [5_000, 20_000, 60_000, 180_000, 600_000];
/** How long a recorded failure is worth retrying after the gateway restarts. */
export const AUTO_RESUME_MAX_AGE_MS = 12 * 60 * 60_000;
/** Messages a run died on where asking again unchanged can work. Anything else
 * (a bad key, an unknown model, a refused request) only fails the same way. */
const RETRYABLE_FAILURE = /timed? ?out|timeout|connection|disconnect|reconnect|offline|unreachable|fetch failed|socket hang up|ECONNRESET|ECONNREFUSED|network|overload|service unavailable|\b50[0234]\b|\b429\b|rate.?limit/iu;
const MAX_RECENT_MESSAGES = 10_000;
const RECENT_MESSAGES_MS = 60_000;
/** How long `deliver` waits for a boot already in flight before it answers that the session is still starting. */
const DELIVER_BOOT_TIMEOUT_MS = 60_000;
/** How long HUI's own stop of a run waits for that run to report its end before carrying on. */
const STOP_RUN_WAIT_MS = 30_000;

/** Replace runtime-internal attachment locations with opaque gateway URLs. */
export function publicTranscript(id: string, entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  return entries.map((entry) => {
    if (entry.kind !== "message" || !entry.attachments?.some((item) => item.source)) return entry;
    return {
      ...entry,
      attachments: entry.attachments.map(({ source, ...item }) => source
        ? { ...item, url: `/__hui/sessions/${encodeURIComponent(id)}/attachments/${source.message}/${"file" in source ? `files/${source.file}` : source.image}` }
        : item),
    };
  });
}

export type SubagentTaskView = {
  taskId: string;
  sessionId: string;
  parentSessionId: string;
  title: string;
  /** `queued`: a collected child waiting for a free slot (only in memory; saved as `starting`). */
  status: import("./sessions.ts").SubagentStatus | "queued";
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  summary?: string;
  error?: string;
  /** The child's model label: its runtime model name when known, else its `provider/id`. Kept in gateway memory by
   * `subagent-monitor.ts`; absent on a child it does not know. */
  model?: string;
  /** The provider id its runtime reports, for the card's provider mark. */
  provider?: string;
  /** What the child has spent so far in USD; zero is a fact and an unknown cost is absent. */
  costUsd?: number;
  /** The question a waiting child holds, while it waits. */
  waiting?: string;
  /** The child's newest tool calls, oldest first, at most eight: what its Agent Monitor card draws. */
  steps?: readonly SubagentStep[];
};

export type SessionSnapshot = {
  transcript: readonly TranscriptEntry[];
  status: SessionStatus;
  model?: RuntimeModel;
  usage?: RuntimeUsage;
  thinking?: string;
  /** Fast mode; absent when the runtime cannot change speed. */
  fast?: boolean;
  /** Autonomous mode; absent when the session cannot carry it (a bot's chat, a runtime without the mode). */
  autonomous?: boolean;
  /** The mode behind `autonomous`: `autonomous` when it is on, and absent when it is not. */
  autonomousMode?: AutonomousMode;
  queue: RuntimeQueue;
  /** The runtime's questions, then HUI's own pending ones. */
  questions: readonly (RuntimeQuestion | HuiQuestion)[];
  subagents: readonly SubagentTaskView[];
  /** Pending `suggest_task` cards; omitted when there are none. */
  suggestions?: readonly TaskSuggestion[];
  /** Live artifact summaries published by the `artifact` tool; omitted when there are none. */
  artifacts?: readonly ArtifactSummary[];
  /** HUI-run background watchers for this conversation; omitted when none. */
  watchers?: readonly Watcher[];
  /** A running compaction, or one that ended without a summary; kept until the next turn. */
  compaction?: RuntimeCompaction;
  /** Active retry countdown or paused recovery state for this session. */
  recovery?: RuntimeRecovery;
  /** The session's latest measured model request; absent when it has measured none. A snapshot carries it so a page
   * opened mid-run reaches the request its stream already missed. */
  modelMetric?: ModelMetric;
};

/** Provider-level resilience hooks wired by the Durable host in `services.ts`. */
export type SessionRecoveryHooks = {
  markUserAttempt?: (sessionId: string) => void;
  retryNow?: (sessionId: string) => Promise<void>;
  scheduleAutoResume?: (sessionId: string, at?: number) => RuntimeRecovery | undefined;
  cancelAutoResume?: (sessionId: string) => RuntimeRecovery | undefined;
  dismiss?: (sessionId: string) => void;
  clearSession?: (sessionId: string) => void;
};

/** Everything a browser watching one session can receive: pi's events, and the
 * lifecycle pi has no opinion about. */
export type SessionStreamMessage =
  | { kind: "snapshot"; snapshot: SessionSnapshot; transcriptUnchanged?: true }
  | { kind: "transcript"; entries: TranscriptEntry[] }
  | { kind: "event"; event: RuntimeEvent }
  | { kind: "status"; status: SessionStatus }
  | { kind: "model"; model: RuntimeModel }
  | { kind: "thinking"; level: string }
  | { kind: "fast"; fast: boolean }
  | { kind: "autonomous"; autonomous: boolean; mode: AutonomousMode }
  | { kind: "closed" };

/** Lightweight gateway-wide lifecycle update. Detailed transcript/runtime
 * frames stay on the selected session stream; these tagged statuses are what
 * let one browser keep every background session row honest. */
export type SessionStatusUpdate = {
  id: string;
  status: SessionStatus;
  unread?: boolean;
  /** A generated Task progress card the browser should replace its own copy with. */
  progress?: ProgressCard;
};

export type RuntimeTelemetry = {
  active: true;
  pid?: number;
  bootDurationMs?: number;
};

export type RunEnd = {
  id: string;
  failed: boolean;
  prompt?: string;
  runToken?: string;
  reason?: "settled" | "exited";
  autoResumePending?: boolean;
  at?: number;
  /** The operator stopped the run. */
  stopped?: boolean;
  /** HUI (or another agent) cancelled the run rather than the operator stopping it. */
  cancelled?: boolean;
  /** The error that ended a failed run, when it left one. */
  error?: string;
};

type Subscriber = (message: SessionStreamMessage) => void;
type StatusSubscriber = (update: SessionStatusUpdate) => void;

function withOutput(message: string, output: string | undefined): string {
  return output ? `${message} · stderr: ${output}` : message;
}

/** A failure's diagnostic cause: its message plus any runtime process output. */
function failureDetail(error: unknown): string {
  if (error instanceof RuntimeOutputError) return withOutput(error.message, error.output);
  return error instanceof Error ? error.message : String(error);
}

/** The last error entry in a transcript, if any. */
function lastTranscriptError(entries: readonly TranscriptEntry[]): string | undefined {
  return entries.findLast((entry) => entry.kind === "error")?.message;
}

/** HUI's own queued follow-up: what the browser is told about it (`id`, `text`, `mode`), plus the attachments it will
 * send. Those stay whole here — image bytes and a file's path — and only their facts leave the gateway. */
type QueuedFollowUp = Omit<QueuedMessage, "attachments"> & { attachments?: readonly PromptAttachment[] };

type Live = {
  record: SessionRecord;
  /** Changes already made to `record` whose registry writes are still queued.
   * A write that lands before them read the registry without them, so the
   * record it hands back keeps them: an unread mark set or cleared here must
   * not flicker back while its write waits, or a read or a settle that checks
   * it would skip its own write. */
  unsaved: Set<Partial<SessionRecord>>;
  status: SessionStatus;
  /** Set before invoking `runtime.prompt`, closing the gap before the runtime
   * reports `agent_start` or flips its own streaming flag. */
  promptPending: boolean;
  /** Prompts being handed to the runtime. Until it accepts one, the input
   * exists only in this process, so a gateway stop would lose it. */
  submissions: number;
  /** Admission of the prompt currently crossing registry/runtime boundaries; identified followups cannot overtake it. */
  promptAdmission?: Promise<void>;
  /** A forced steer is ending the run: input arriving meanwhile is refused, because Stop withdraws what it would
   * join and the operator would never hear of it. */
  steeringNow?: boolean;
  runtime?: RuntimeSession;
  /** Wall-clock lifecycle timing for the current runtime attempt. */
  bootStartedAt: number;
  bootDurationMs?: number;
  unsubscribe?: () => void;
  unsubscribeExit?: () => void;
  subscribers: Set<Subscriber>;
  revision: number;
  recent: { revision: number; at: number; message: SessionStreamMessage }[];
  recentSince: number;
  /** Detailed browser streams currently presenting this conversation. Internal
   * lifecycle watchers do not count as readers. */
  readers: number;
  /** Replayable projection of the current turn. Replaced by PI's durable
   * transcript at settlement, but kept while streaming so reconnecting clients
   * do not lose deltas that preceded their new SSE connection. */
  transcript: TranscriptEntry[];
  thinking?: string;
  fast?: boolean;
  autonomous?: boolean;
  /** The mode `autonomous` stands for; absent while it is off. */
  autonomousMode?: AutonomousMode;
  queue: RuntimeQueue;
  /** Follow-ups not yet handed to the runtime. Keeping them here is what makes
   * OpenClaw-style edit, remove, and reorder operations truthful. */
  followUps: QueuedFollowUp[];
  questions: Map<string, RuntimeQuestion>;
  compaction?: RuntimeCompaction;
  recovery?: RuntimeRecovery;
  lastPrompt?: { text: string; attachments?: readonly PromptAttachment[] };
  /** When this gateway last handed the session a prompt, whoever sent it: what tells HUI's supervisor that the
   * session was spoken to recently, and that it may not be HUI's turn yet. */
  promptedAt?: number;
  /** Monotonic per-session counter and opaque token identifying the current admitted run. */
  runSeq?: number;
  runToken?: string;
  /** Wall-clock ms of the last runtime event or run start observed on this session. */
  lastActivityAt?: number;
  runOrigin?: string;
  runFailed?: boolean;
  stopped?: boolean;
  turnProducedOutput: boolean;
  fallbackAttempted: boolean;
  /** A model turn began since the last settlement. Commands settle without
   * one and must not re-report a failure that still ends the transcript. */
  turnStarted?: boolean;
  /** Runtime error already logged in this run, so settlement does not log the
   * same failure twice. */
  loggedRunError?: string;
  /** The error a failed run left, kept for the run end after settlement clears `loggedRunError`. */
  runError?: string;
  /** Set when HUI or another agent aborted the run as a cancellation. */
  stopCancelled?: boolean;
  /** Retries already spent on runs that ended on a connection failure. */
  autoResumeAttempts?: number;
  /** The retry waiting for its delay; cleared by anything that takes over. */
  autoResumeTimer?: ReturnType<typeof setTimeout>;
  /** Set before removing this entry so a slow boot cannot resurrect it. */
  closed?: boolean;
  /** A boot reattaching to a runtime hosted elsewhere is in flight. */
  reattaching?: boolean;
  /** Terminal subagent cleanup waits until a browser displaying the child has
   * left, so its final transcript does not turn into a dead stream. */
  releaseWhenUnread?: boolean;
  /** A caller asked for this runtime to be released while it was busy, so it closes as soon as it is idle. */
  releaseRequested?: boolean;
  /** The current runtime attempt, settled once it is ready or has failed. */
  boot?: Promise<void>;
};

export type DeleteToken = symbol;

type DeletionState = {
  committed: boolean;
  pending: Set<DeleteToken>;
};

/** The model and effort the runtime is using right now, stamped onto each transcript row the live stream creates so a
 * mid-turn reconnect snapshot carries the attribution the browser's event rows already have. A row keeps what it was
 * created with when it is updated, even if the model switches mid-call. */
function streamOrigin(live: Live, runtime: RuntimeSession): { model?: string; thinkingLevel?: string } {
  const current = runtime.currentModel?.();
  const model = current ? `${current.provider}/${current.id}` : live.record.model;
  const thinkingLevel = runtime.currentThinking?.() ?? live.thinking;
  return { ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) };
}

/** What a browser needs to draw one queued attachment: its name and kind, plus an image's MIME type. An image's bytes
 * and a file's path stay in the gateway, even though a `queue_update` goes out on every queue change. */
function queuedAttachment(attachment: PromptAttachment): QueuedAttachment {
  return attachment.kind === "image"
    ? { name: attachment.name, kind: "image", mimeType: attachment.mimeType }
    : { name: attachment.name, kind: "file" };
}

/** What a message makes redundant in the replay log: a later snapshot holds all of an earlier one, and a tool's
 * update or end carries its whole output and details so far. */
function replacedBy(message: SessionStreamMessage): ((earlier: SessionStreamMessage) => boolean) | undefined {
  if (message.kind === "snapshot") return (earlier) => earlier.kind === "snapshot";
  if (message.kind !== "event" || (message.event.type !== "tool_update" && message.event.type !== "tool_end")) return undefined;
  const { id, output, details } = message.event;
  return (earlier) => earlier.kind === "event" && earlier.event.type === "tool_update" && earlier.event.id === id
    && (earlier.event.output === undefined || output !== undefined) && (earlier.event.details === undefined || details !== undefined);
}

/** Returns entries consumed between two queue snapshots, preserving both
 * order and duplicate messages. Queue values are not globally unique. */
function removedQueueEntries(previous: readonly string[], next: readonly string[]): string[] {
  const remaining = [...next];
  const removed: string[] = [];
  for (const value of previous) {
    const index = remaining.indexOf(value);
    if (index >= 0) remaining.splice(index, 1);
    else removed.push(value);
  }
  return removed;
}

/** A prompt arriving at a bad moment — the session is booting or already
 * working. The route turns this into a 409 rather than a server error. */
export class SessionBusyError extends Error {}

/** A failure HUI still means to retry: set when a run ended on one, within the
 * window a restart or a wake keeps it. */
export function retryableRunFailure(record: SessionRecord): boolean {
  const at = Date.parse(record.runFailedAt ?? "");
  return Number.isFinite(at) && Date.now() - at <= AUTO_RESUME_MAX_AGE_MS;
}

export class LiveSessions {
  /** In-memory check used at the shutdown boundary, without a registry race. */
  get activeWorkCount(): number {
    return this.#activeWork().length;
  }

  /** Active sessions a gateway restart does not interrupt: their runtime
   * continues the run itself when it reopens, and nothing of theirs is held
   * only in this process (a booting runtime, a prompt being handed over, or
   * follow-ups not yet given to the runtime). */
  get resumableWorkCount(): number {
    return this.#activeWork().filter((live) => live.runtime?.resumesInterruptedRuns === true
      && live.status !== "starting" && live.submissions === 0 && live.followUps.length === 0).length;
  }

  /** A session whose runtime continues an interrupted run itself when it reopens, so nothing has to prompt it. */
  resumesRun(record: SessionRecord): boolean {
    return this.#runtimes.get(record.tool)?.resumesInterruptedRuns === true;
  }

  /** Active work a gateway stop would lose; ordinary stop and update refuse it. */
  get blockingWorkCount(): number {
    return this.activeWorkCount - this.resumableWorkCount;
  }

  #activeWork(): Live[] {
    // A session whose host is unreachable runs there, not in this process;
    // the follow-ups HUI holds for it exist only here.
    return [...this.#live.values()].filter((live) => live.status === "starting"
      || live.status === "running" || live.status === "waiting" || live.followUps.length > 0);
  }
  #live = new Map<string, Live>();
  /** Sessions whose interrupted run the runtime or this manager resumed since it started: restart recovery leaves
   * them to that run instead of double-driving them, even once it has finished. */
  #bootResumed = new Set<string>();
  // Clock-seeded so revisions keep rising across gateway restarts.
  #revisions = Date.now() * 1000;
  #statusSubscribers = new Set<StatusSubscriber>();
  #runEnds = new Set<(end: RunEnd) => void>();
  /** Resolvers waiting for a session's in-flight run to end (`stopRun`), registered before the stop is asked for. */
  #runEndWaiters = new Map<string, Set<() => void>>();
  /** Settle continuations still running: one writes its session's unread mark
   * through `#save`, and a follow-up it drains writes that run's marker. They run
   * on after the runtimes are gone, so a stopped gateway has to wait for them. */
  #settling = new Set<Promise<void>>();
  #autonomy = new Set<(id: string, on: boolean) => void>();
  /** Deleted ids stay tombstoned for this gateway lifetime so a request that
   * read the old row before DELETE committed cannot start it afterwards. */
  #deletions = new Map<string, DeletionState>();
  /** One adapter per tool a record can name. */
  #runtimes = new Map<string, AgentRuntime>();
  #updateRegistry: typeof updateRegistry;
  #readSettings: () => Promise<Settings>;
  #subagentSnapshot: (parentId: string) => readonly SubagentTaskView[] = () => [];
  #suggestionSnapshot: (sessionId: string) => readonly TaskSuggestion[] = () => [];
  #artifactSnapshot: (sessionId: string) => readonly ArtifactSummary[] = () => [];
  #watcherSnapshot: (sessionId: string) => readonly Watcher[] = () => [];
  #huiQuestions: (sessionId: string) => readonly HuiQuestion[] = () => [];
  /** Told when a session's pending question cards may have changed, so a durable ask can follow each card. */
  #questionWatchers = new Set<(id: string, questions: readonly (RuntimeQuestion | HuiQuestion)[]) => void>();
  /** Claims one automatic turn for a session's active goal, or answers nothing when there is none to pursue. */
  #goalContinuation: (sessionId: string) => Promise<string | undefined> = async () => undefined;
  /** Hands a settled conversation to the progress refresher; it never delays the settle. */
  #progressRefresh: (sessionId: string, transcript: readonly TranscriptEntry[]) => void = () => {};
  #aborted: (sessionId: string) => void = () => {};
  #autoResumeDelays: readonly number[];
  #recoveryHooks: SessionRecoveryHooks | undefined;

  setRecoveryHooks(hooks: SessionRecoveryHooks): void {
    this.#recoveryHooks = hooks;
  }

  /** Updates a session's live recovery/pause state and notifies every subscribed browser view. */
  setRecovery(id: string, recovery: RuntimeRecovery | null): void {
    const live = this.#live.get(id);
    if (!live || live.closed) return;
    const next = recovery ?? undefined;
    if (JSON.stringify(live.recovery ?? null) === JSON.stringify(next ?? null)) return;
    live.recovery = next;
    this.#broadcast(live, { kind: "event", event: { type: "recovery", recovery: next ?? null } });
  }

  /** Applies an automatic sticky model switch (used for background subagents/bots when a provider hits quota). */
  async applyAutomaticFallback(id: string, provider: string, modelId: string, fromRef: string, reason: string): Promise<void> {
    const live = this.#live.get(id);
    if (!live || live.closed || !live.runtime?.setModel) return;
    await live.runtime.setModel(provider, modelId);
    const model = live.runtime.currentModel?.();
    if (model) {
      await this.#save(live, { model: `${model.provider}/${model.id}` }, true).catch(() => {});
      this.#broadcast(live, { kind: "model", model });
    }
    this.#broadcast(live, {
      kind: "event",
      event: { type: "notice", level: "warning", message: `Switched to ${provider}/${modelId} after ${fromRef} failed: ${reason}`, recovery: true },
    });
  }

  /** Handles an explicit operator action from the paused/retrying recovery card without polluting context. */
  async handleRecoveryAction(id: string, request: SessionRecoveryRequest): Promise<void> {
    const live = this.#ready(id);
    if (request.action === "dismiss") {
      this.#recoveryHooks?.dismiss?.(id);
      this.setRecovery(id, null);
      return;
    }
    if (request.action === "auto_resume") {
      if (!this.#recoveryHooks?.scheduleAutoResume) throw new Error("Auto-resume is not available for this runtime.");
      const updated = this.#recoveryHooks.scheduleAutoResume(id, request.at);
      if (!updated) throw new Error("That session is not paused for recovery.");
      return;
    }
    if (request.action === "cancel_auto_resume") {
      this.#recoveryHooks?.cancelAutoResume?.(id);
      return;
    }
    if (request.action === "switch") {
      const provider = request.provider.trim();
      const modelId = request.modelId.trim();
      if (!provider || !modelId) throw new Error("A provider and model id are required.");
      if (live.promptPending || live.runtime?.isStreaming) {
        await this.abort(id);
      }
      this.#recoveryHooks?.clearSession?.(id);
      this.setRecovery(id, null);
      await this.setModel(id, provider, modelId);
      await this.continueRun(id);
      return;
    }
    // `retry`: wake an active backoff sleep or resume a paused session immediately via prompt-free continue.
    if (this.#recoveryHooks?.retryNow) {
      await this.#recoveryHooks.retryNow(id);
      return;
    }
    this.setRecovery(id, null);
    await this.continueRun(id);
  }

  /** Injectable so the state machine can be exercised without waiting to boot a
   * real tool. A single runtime stands in for one tool, an array for several. */
  constructor(
    runtimes: AgentRuntime | AgentRuntime[] = [piRuntime, durableRuntime],
    registryUpdater: typeof updateRegistry = updateRegistry,
    settingsReader: () => Promise<Settings> = readHuiSettings,
    autoResumeDelays: readonly number[] = AUTO_RESUME_DELAYS,
  ) {
    this.#updateRegistry = registryUpdater;
    this.#readSettings = settingsReader;
    this.#autoResumeDelays = autoResumeDelays;
    for (const runtime of Array.isArray(runtimes) ? runtimes : [runtimes]) {
      this.#runtimes.set(runtime.id, runtime);
    }
  }

  /** A record must name a registered adapter; an unknown one fails closed. */
  #runtimeFor(record: SessionRecord): AgentRuntime {
    const runtime = this.#runtimes.get(record.tool);
    if (runtime) {
      // The worker's host runs this same adapter; the gateway only proxies it.
      return record.worker ? remoteRuntime(record.tool) : runtime;
    }
    throw new Error(`Unsupported session tool: ${record.tool}`);
  }

  /**
   * Starts a runtime if the session has none, and returns immediately. The boot
   * is the five seconds; holding an HTTP reply for it would make opening a
   * session feel broken, so `starting` carries that news instead.
   */
  ensure(record: SessionRecord, reattach = false): boolean {
    if (this.#isDeleted(record.id)) {
      return false;
    }
    const existing = this.#live.get(record.id);
    // An errored session has no runtime left to protect, so a fresh open
    // retries it. One whose host is unreachable comes back only on `reattach`,
    // once its host is reachable again: an open must not reconnect a worker
    // the user disconnected. Anything else is already being handled.
    if (existing) {
      const unreachable = existing.status === "reconnecting" || existing.status === "disconnected";
      const retry = existing.status === "error" || (reattach && unreachable && !existing.reattaching);
      if (!retry) {
        return true;
      }
      // Preserve listeners across a failed boot. A retry is a state transition
      // on the same live session, not a replacement that silently strands SSE.
      existing.closed = false;
      existing.promptPending = false;
      existing.record = this.#withUnsaved(existing, record);
      existing.bootStartedAt = Date.now();
      existing.bootDurationMs = undefined;
      existing.reattaching = unreachable;
      this.#setStatus(existing, existing.reattaching ? "reconnecting" : "starting");
      existing.boot = this.#boot(existing);
      return true;
    }
    const revision = ++this.#revisions;
    const live: Live = {
      record,
      unsaved: new Set(),
      status: "starting",
      promptPending: false,
      submissions: 0,
      bootStartedAt: Date.now(),
      subscribers: new Set(),
      revision,
      recent: [],
      recentSince: revision,
      readers: 0,
      transcript: [],
      queue: { steering: [], followUp: [] },
      followUps: [],
      questions: new Map(),
      ...(record.runPrompt ? { runOrigin: record.runPrompt } : {}),
      turnProducedOutput: false,
      fallbackAttempted: false,
      ...(record.subagent && record.subagent.status !== "starting" && record.subagent.status !== "running"
        ? { releaseWhenUnread: true }
        : {}),
    };
    this.#live.set(record.id, live);
    this.#publishStatus(live, "starting", false);
    live.boot = this.#boot(live);
    return true;
  }

  /** Settles once the session's runtime is ready or has failed to start. */
  booted(id: string): Promise<void> {
    return this.#live.get(id)?.boot ?? Promise.resolve();
  }

  status(id: string): SessionStatus {
    const live = this.#live.get(id);
    return live ? this.#reported(live) : "idle";
  }

  /** When this gateway last prompted the session, its first message or a follow-up: a session spoken to a moment ago is
   * not one HUI's supervisor talks over. */
  lastPromptAt(id: string): number | undefined {
    return this.#live.get(id)?.promptedAt;
  }

  questions(id: string): readonly (RuntimeQuestion | HuiQuestion)[] {
    return [...(this.#live.get(id)?.questions.values() ?? []), ...this.#huiQuestions(id)];
  }

  subagents(parentId: string): readonly SubagentTaskView[] {
    return this.#subagentSnapshot(parentId);
  }

  setSubagentSnapshotProvider(
    provider: (parentId: string) => readonly SubagentTaskView[],
  ): void {
    this.#subagentSnapshot = provider;
  }

  setTaskSuggestionProvider(provider: (sessionId: string) => readonly TaskSuggestion[]): void {
    this.#suggestionSnapshot = provider;
  }

  setArtifactProvider(provider: (sessionId: string) => readonly ArtifactSummary[]): void {
    this.#artifactSnapshot = provider;
  }

  setWatcherProvider(provider: (sessionId: string) => readonly Watcher[]): void {
    this.#watcherSnapshot = provider;
  }

  /** HUI's own pending questions (`secret_request`, `ask_user_question`): shown and
   * answered like the runtime's, and like them they leave the session waiting. */
  setHuiQuestionProvider(provider: (sessionId: string) => readonly HuiQuestion[]): void {
    this.#huiQuestions = provider;
  }

  /** Watches every session's pending question cards: raised, answered in the chat or dropped with its turn. The
   * gateway's shared status store keeps one durable ask in step with each card, so the dashboard and the chat never
   * disagree about what is still waiting. Returns the unsubscribe. */
  watchQuestionCards(listener: (id: string, questions: readonly (RuntimeQuestion | HuiQuestion)[]) => void): () => void {
    this.#questionWatchers.add(listener);
    return () => { this.#questionWatchers.delete(listener); };
  }

  /** The cards a session shows changed. A listener's failure is the listener's: it never disturbs the session. */
  #publishQuestions(live: Live): void {
    if (this.#questionWatchers.size === 0) return;
    const questions = [...live.questions.values(), ...this.#huiQuestions(live.record.id)];
    for (const listener of this.#questionWatchers) {
      try {
        listener(live.record.id, questions);
      } catch {
        // The session is the source of truth; a watcher that cannot keep up is reported by its own caller.
      }
    }
  }

  /** Every stop (the Stop button, rewind, automations, subagents) passes here. */
  setAbortListener(listener: (sessionId: string) => void): void {
    this.#aborted = listener;
  }

  /** A settled turn asks whether its goal is still active, and queues the next one when it is. */
  setGoalContinuation(claim: (sessionId: string) => Promise<string | undefined>): void {
    this.#goalContinuation = claim;
  }

  /** Every settled turn hands its final transcript to the card generator, whatever ends up reading the card. */
  setProgressRefresh(refresh: (sessionId: string, transcript: readonly TranscriptEntry[]) => void): void {
    this.#progressRefresh = refresh;
  }

  /** Sessions whose turn is going right now: the Task progress refresher asks for these every five minutes. */
  runningIds(): string[] {
    return [...this.#live.values()]
      .filter((live) => !live.closed && live.status === "running")
      .map((live) => live.record.id);
  }

  /** Opaque token identifying the session's current (or most recent) admitted run. */
  runToken(id: string): string | undefined {
    return this.#live.get(id)?.runToken;
  }

  /** Records that this session's interrupted run was resumed by the runtime or by this manager since it started, so
   * restart recovery does not prompt the conversation again while or after that run continues. */
  markBootResumed(sessionId: string): void {
    this.#bootResumed.add(sessionId);
  }

  /** Whether this session's interrupted run was resumed since this manager started; the mark outlives the run, whose
   * registry marker is cleared once it settles. */
  wasBootResumed(sessionId: string): boolean {
    return this.#bootResumed.has(sessionId);
  }

  /** Wall-clock ms of the latest runtime event or run start observed on this session. */
  lastActivityAt(id: string): number | undefined {
    return this.#live.get(id)?.lastActivityAt;
  }

  /** A card written outside the run: open browsers replace the one they hold, as they do a generated title. */
  publishProgress(id: string, progress: ProgressCard): void {
    const live = this.#live.get(id);
    if (!live) return;
    const update: SessionStatusUpdate = { id, status: this.#reported(live), progress };
    for (const subscriber of this.#statusSubscribers) subscriber(update);
  }

  /** Re-emits the session's state after coordination state changes outside the
   * runtime event stream. */
  notifySnapshot(id: string): void {
    const live = this.#live.get(id);
    if (!live) return;
    // A HUI question starts or ends a wait, which the session list shows.
    this.#setStatus(live, this.#reported(live));
    this.#broadcastState(live);
    // ...and it is a card the shared status board keeps, so its watcher hears the change too.
    this.#publishQuestions(live);
  }

  revision(id: string): number | undefined {
    return this.#live.get(id)?.revision;
  }

  replaySince(id: string, revision: number): SessionStreamMessage[] | undefined {
    const live = this.#live.get(id);
    if (!live || revision < live.recentSince || revision > live.revision) return undefined;
    return live.recent.filter((entry) => entry.revision > revision).map((entry) => entry.message);
  }

  /** Whether this gateway currently owns a runtime lifecycle for the id.
   * Registry rows without an opened PI process must not count as live health. */
  isLive(id: string): boolean {
    return this.#live.has(id);
  }

  /** True only while a started adapter still owns its child process. */
  hasRuntime(id: string): boolean {
    return this.#live.get(id)?.runtime !== undefined;
  }

  /** Ephemeral process facts for Sessions. Cold and failed rows are omitted. */
  runtimeTelemetry(): Map<string, RuntimeTelemetry> {
    return new Map([...this.#live.entries()].flatMap(([id, live]) => {
      if (live.status === "error" || live.closed) return [];
      const pid = live.runtime?.processId;
      return [[id, {
        active: true as const,
        ...(pid && pid > 0 ? { pid } : {}),
        ...(live.bootDurationMs !== undefined ? { bootDurationMs: live.bootDurationMs } : {}),
      }]];
    }));
  }

  /**
   * The status the UI should show. `starting`, `error`, `reconnecting` and
   * `disconnected` are lifecycle facts the runtime knows nothing about;
   * otherwise the runtime's own streaming flag decides, because that is
   * exactly what `prompt` refuses on. Reporting idle while a prompt would be
   * refused was a real inconsistency.
   */
  #reported(live: Live): SessionStatus {
    if (["starting", "error", "reconnecting", "disconnected"].includes(live.status)) {
      return live.status;
    }
    if (live.questions.size > 0 || this.#huiQuestions(live.record.id).length > 0) {
      return "waiting";
    }
    return live.promptPending || live.runtime?.isStreaming || this.#compactionBlocks(live) ? "running" : "idle";
  }

  transcript(id: string): TranscriptEntry[] {
    return publicTranscript(id, this.#live.get(id)?.transcript ?? []);
  }

  /** The runtime error a live run logged; cleared at settlement, when the
   * transcript carries the same failure. Views need it only as a fallback. */
  loggedRunError(id: string): string | undefined {
    return this.#live.get(id)?.loggedRunError;
  }

  /** Image bytes for a transcript attachment, from the runtime's history. */
  async attachmentImage(id: string, message: number, image: number): Promise<{ mimeType: string; data: Buffer } | undefined> {
    return this.#live.get(id)?.runtime?.attachmentImage?.(message, image);
  }

  attachmentFile(id: string, message: number, file: number): { name: string; path: string } | undefined {
    return this.#live.get(id)?.runtime?.attachmentFile?.(message, file);
  }

  snapshot(id: string): SessionSnapshot {
    const live = this.#live.get(id);
    // HUI's own measurement, read synchronously: the runtime's event and the snapshot that follows it can never
    // disagree about whether the session has a last request.
    const modelMetric = modelMetrics.latest(id);
    if (!live) {
      return {
        transcript: [],
        status: "idle",
        queue: { steering: [], followUp: [] },
        questions: [],
        subagents: [...this.#subagentSnapshot(id)],
        ...this.#suggestionField(id),
        ...this.#artifactField(id),
        ...this.#watcherField(id),
        ...(modelMetric ? { modelMetric } : {}),
      };
    }
    const model = live.runtime?.currentModel?.();
    const usage = live.runtime?.currentUsage?.();
    return {
      transcript: publicTranscript(id, live.transcript),
      status: this.#reported(live),
      ...(model ? { model } : {}),
      ...(usage ? { usage } : {}),
      ...(live.thinking ? { thinking: live.thinking } : {}),
      ...(live.fast === undefined ? {} : { fast: live.fast }),
      ...(live.autonomous === undefined ? {} : { autonomous: live.autonomous }),
      ...(live.autonomousMode === undefined || live.autonomous !== true ? {} : { autonomousMode: live.autonomousMode }),
      queue: this.#queueSnapshot(live),
      questions: [...live.questions.values(), ...this.#huiQuestions(id)],
      subagents: [...this.#subagentSnapshot(id)],
      ...this.#suggestionField(id),
      ...this.#artifactField(id),
      ...this.#watcherField(id),
      ...(live.compaction ? { compaction: live.compaction } : {}),
      ...(live.recovery ? { recovery: live.recovery } : {}),
      ...(modelMetric ? { modelMetric } : {}),
    };
  }

  #suggestionField(id: string): { suggestions?: readonly TaskSuggestion[] } {
    const suggestions = this.#suggestionSnapshot(id);
    return suggestions.length ? { suggestions: [...suggestions] } : {};
  }

  #artifactField(id: string): { artifacts?: readonly ArtifactSummary[] } {
    const artifacts = this.#artifactSnapshot(id);
    return artifacts.length ? { artifacts: [...artifacts] } : {};
  }

  #watcherField(id: string): { watchers?: readonly Watcher[] } {
    const watchers = this.#watcherSnapshot(id);
    return watchers.length ? { watchers: [...watchers] } : {};
  }

  /** Installs the listener and captures its first paint in one synchronous
   * operation. No runtime callback can interleave between these two steps, so
   * the browser never receives an event older than its initial snapshot. */
  watch(
    id: string,
    subscriber: Subscriber,
    options: { reader?: boolean } = {},
  ): { snapshot: SessionSnapshot; unsubscribe: () => void } {
    const live = this.#live.get(id);
    if (!live) {
      return { snapshot: this.snapshot(id), unsubscribe: () => {} };
    }
    live.subscribers.add(subscriber);
    if (options.reader) {
      live.readers += 1;
      void this.markRead(id).catch(() => {});
    }
    let subscribed = true;
    return {
      snapshot: this.snapshot(id),
      unsubscribe: () => {
        if (!subscribed) return;
        subscribed = false;
        live.subscribers.delete(subscriber);
        if (options.reader) {
          live.readers = Math.max(0, live.readers - 1);
          if (live.readers === 0) this.#closeIfReleased(live);
        }
      },
    };
  }

  /** Installs one listener for every live session and captures a coherent
   * status snapshot synchronously. Missing ids are cold and therefore idle. */
  watchStatuses(
    subscriber: StatusSubscriber,
  ): { statuses: SessionStatusUpdate[]; unsubscribe: () => void } {
    this.#statusSubscribers.add(subscriber);
    return {
      statuses: [...this.#live.values()].map((live) => ({
        id: live.record.id,
        status: this.#reported(live),
        ...(live.record.unread ? { unread: true } : {}),
      })),
      unsubscribe: () => this.#statusSubscribers.delete(subscriber),
    };
  }

  watchRunEnds(listener: (end: RunEnd) => void): void {
    this.#runEnds.add(listener);
  }

  /** Told after a session's Autonomous mode changed and was saved. */
  watchAutonomy(listener: (id: string, on: boolean) => void): void {
    this.#autonomy.add(listener);
  }

  /** Listeners are held even before the runtime exists, so a stream opened
   * during boot misses nothing. */
  subscribe(id: string, subscriber: Subscriber): () => void {
    const live = this.#live.get(id);
    if (!live) {
      return () => {};
    }
    live.subscribers.add(subscriber);
    return () => {
      live.subscribers.delete(subscriber);
    };
  }

  async prompt(
    id: string,
    text: string,
    attachments?: readonly PromptAttachment[],
    recoveryPrompt = text,
    options?: RuntimePromptOptions,
  ): Promise<void> {
    const live = this.#live.get(id);
    if (!live?.runtime) {
      throw this.#unavailable(live);
    }
    this.#cancelAutoResume(live);
    if (this.#holdWhileCompacting(live)) {
      await this.followUp(id, text, attachments, options);
      return;
    }
    if (live.promptPending || live.runtime.isStreaming) {
      throw new SessionBusyError("That session is already working on a prompt.");
    }
    const previousRunStartedAt = live.record.runStartedAt;
    const previousRunPrompt = live.record.runPrompt;
    const previousRecoveryAttempts = live.record.runRecoveryAttempts;
    const runStartedAt = new Date().toISOString();
    let admit!: () => void;
    let refuse!: (error: unknown) => void;
    const admission = new Promise<void>((resolve, reject) => { admit = resolve; refuse = reject; });
    admission.catch(() => {});
    live.promptAdmission = admission;
    live.promptPending = true;
    live.lastPrompt = { text, ...(attachments?.length ? { attachments } : {}) };
    live.promptedAt = Date.now();
    live.runSeq = (live.runSeq ?? 0) + 1;
    live.runToken = `r:${live.runSeq}@${runStartedAt}`;
    live.lastActivityAt = live.promptedAt;
    if (!text.startsWith(SUBAGENT_COMPLETION_MARKER)) live.runOrigin = recoveryPrompt;
    live.stopped = undefined;
    live.stopCancelled = undefined;
    live.runError = undefined;
    // A new run begins: whoever waited for the previous one to end may go on.
    this.#resolveRunWaiters(id);
    if (live.record.runFailedAt !== undefined) {
      live.record = { ...live.record, runFailedAt: undefined };
      void this.#save(live, { runFailedAt: undefined }, true).catch(() => undefined);
    }
    live.turnProducedOutput = false;
    live.fallbackAttempted = false;
    this.#recoveryHooks?.markUserAttempt?.(id);
    if (live.recovery) this.setRecovery(id, null);
    // Every screen on this session gets the prompt before the run is announced: a chat
    // that hears "running" first treats the finished turn above as live and redraws it,
    // and one that never hears the prompt (sent by a routine, a subagent, an automation
    // or another screen) shows its reply as part of that turn. The settle's refresh from
    // PI replaces this row, even when an extension settles before the call returns.
    const prompted: TranscriptEntry = {
      kind: "message",
      role: "user",
      text,
      ...(attachments?.length ? { attachments: attachments.map((item) => ({ name: item.name, kind: item.kind, ...(item.kind === "image" ? { mimeType: item.mimeType } : {}) })) } : {}),
    };
    live.transcript.push(prompted);
    this.#broadcastTranscript(live);
    this.#setStatus(live, "running");
    // A manual start in Settings can still be waiting for the model server. The model request waits for it too;
    // saying so here explains the silence instead of leaving the turn looking stuck.
    const localProvider = live.runtime.currentModel?.()?.provider ?? live.record.model?.split("/")[0];
    if (localProvider && localProviders.isStarting(localProvider)) {
      this.#broadcast(live, {
        kind: "event",
        event: { type: "notice", level: "info", message: `Waiting for ${localProviders.name(localProvider)} to start…` },
      });
    }
    live.submissions += 1;
    try {
      // This write is the recovery boundary. If the gateway or machine dies
      // after PI accepts the prompt, the next process can tell this run did not
      // reach a normal terminal event.
      await this.#save(live, {
        runStartedAt,
        runPrompt: recoveryPrompt,
        runRecoveryAttempts: recoveryPrompt === text ? undefined : previousRecoveryAttempts,
        updatedAt: runStartedAt,
      });
      await live.runtime.prompt(text, attachments, options);
      admit();
    } catch (error) {
      // A runtime whose underlying conversation is busy has not started a run either: callers see the same refusal a
      // busy session raises, so a delivery can queue behind that conversation instead of failing.
      const refusal = error instanceof RuntimeBusyError ? new SessionBusyError(error.message) : error;
      refuse(refusal);
      // A refused prompt never became unfinished work. Restore an older marker
      // when this was itself an attempt to continue an interrupted run.
      await this.#save(live, {
        runStartedAt: previousRunStartedAt,
        runPrompt: previousRunPrompt,
        runRecoveryAttempts: previousRecoveryAttempts,
      }).catch(() => {});
      live.promptPending = false;
      // A prompt the stop refused never became a run, so nothing will report its end.
      if (live.stopped) this.#resolveRunWaiters(id);
      // A refused prompt never joined the conversation.
      const at = live.transcript.lastIndexOf(prompted);
      if (at >= 0) live.transcript.splice(at, 1);
      this.#setStatus(live, this.#reported(live));
      this.#broadcastTranscript(live);
      throw refusal;
    } finally {
      live.submissions -= 1;
      if (live.promptAdmission === admission) live.promptAdmission = undefined;
    }
    // Activity is what orders the sidebar, and the write is one small record on
    // a prompt rather than one per token; a failed save must not fail a prompt
    // the agent already accepted. Registry read-modify-write operations are
    // serialized by `updateRegistry`, so boot and metadata writes cannot lose
    // one another.
    await this.#save(live, { updatedAt: new Date().toISOString() }).catch(() => {});
  }

  /** Resumes a paused or failed run. Runtimes that support prompt-free continuation (Pi Durable) resume directly on
   * the existing context without injecting a synthetic user prompt; legacy PI sessions fall back to restating the
   * interrupted request. */
  async continueInterrupted(id: string, automatic = false): Promise<void> {
    const live = this.#ready(id);
    if (live.recovery?.phase === "paused") {
      await this.handleRecoveryAction(id, { action: "retry" });
      return;
    }
    if (!live.record.runStartedAt && live.runtime?.continueRun && live.transcript.findLast((entry) => entry.kind !== "compaction")?.kind === "error") {
      await this.continueRun(id);
      return;
    }
    let original: string | undefined;
    if (live.record.runStartedAt) {
      original = live.record.runPrompt?.trim() || undefined;
      if (!automatic && live.record.runRecoveryAttempts !== undefined) {
        await this.#save(live, { runRecoveryAttempts: undefined });
      }
    } else if (live.transcript.findLast((entry) => entry.kind !== "compaction")?.kind === "error") {
      original = lastOperatorRequest(live.transcript);
    } else {
      throw new Error("That session has no interrupted run to continue.");
    }
    const message = interruptedRunPrompt(original);
    await this.prompt(id, message, undefined, original || message);
  }

  /** Opening or presenting a conversation acknowledges its latest activity. */
  async markRead(id: string): Promise<SessionRecord> {
    const live = this.#live.get(id);
    if (!live) throw new Error(`Unknown live session: ${id}`);
    if (live.record.unread !== true) return live.record;
    live.record = { ...live.record, unread: undefined };
    this.#publishStatus(live, this.#reported(live), true, false);
    try {
      await this.#save(live, { unread: undefined }, true);
    } catch (error) {
      live.record = { ...live.record, unread: true };
      this.#publishStatus(live, this.#reported(live), true, true);
      throw error;
    }
    return live.record;
  }

  /** Takes a registry write made elsewhere, such as a rename or a hand-set unread mark, into a live session's record. */
  follow(record: SessionRecord): void {
    const live = this.#live.get(record.id);
    if (!live) return;
    const unread = live.record.unread === true;
    live.record = this.#withUnsaved(live, record);
    if ((live.record.unread === true) !== unread) this.#publishStatus(live, this.#reported(live), false, !unread);
  }

  /** The model in use, so a header can render before it asks for the full list. */
  currentModel(id: string): RuntimeModel | undefined {
    return this.#live.get(id)?.runtime?.currentModel?.();
  }

  /** Context and cost the live runtime reports, for the helper monitor's cost reading. */
  currentUsage(id: string): RuntimeUsage | undefined {
    return this.#live.get(id)?.runtime?.currentUsage?.();
  }

  /** Models the session can switch to. Empty when the runtime cannot list. */
  async models(id: string): Promise<readonly RuntimeModel[]> {
    const live = this.#live.get(id);
    if (!live?.runtime) {
      throw this.#unavailable(live);
    }
    return live.runtime.listModels ? await live.runtime.listModels() : [];
  }

  async subagentRoutes(): Promise<Settings["models"]["routes"]> {
    return (await this.#readSettings()).models.routes;
  }

  /** A subagent's own checkout: a fresh worktree off its caller's (on the worker that runs the caller), so parallel
   * workers never share one working tree. The branch gets HUI's configured prefix and the child's title. */
  async subagentWorktree(caller: SessionRecord, title: string): Promise<{ cwd: string; branch: string; rollback: () => Promise<void> }> {
    const { branchPrefix } = await this.#readSettings();
    const options = { sourceDirectory: caller.cwd, title, branchPrefix };
    if (caller.worker) return workers.createWorktree(caller.worker, options);
    const created = await createSessionWorktree(options);
    return { cwd: created.cwd, branch: created.branch, rollback: created.rollback };
  }

  async commands(id: string): Promise<readonly RuntimeCommand[]> {
    const live = this.#live.get(id);
    if (!live?.runtime) throw this.#unavailable(live);
    return live.runtime.listCommands ? await live.runtime.listCommands() : [];
  }

  /** Inspection never boots a cold session or executes extensions implicitly. */
  async inspect(id: string): Promise<import("../runtimes/types.ts").SessionTools> {
    const runtime = this.#live.get(id)?.runtime;
    if (!runtime) return { status: "cold" };
    return runtime.inspect ? await runtime.inspect() : { status: "unsupported" };
  }

  async setModel(id: string, provider: string, modelId: string): Promise<RuntimeModel | undefined> {
    const live = this.#live.get(id);
    if (!live?.runtime) {
      throw this.#unavailable(live);
    }
    if (!live.runtime.setModel) {
      throw new Error(`${live.record.tool} cannot switch models in this build.`);
    }
    const previous = live.runtime.currentModel?.();
    await live.runtime.setModel(provider, modelId);
    const current = live.runtime.currentModel?.() ?? { provider, id: modelId, name: modelId };
    try {
      // Persisted, so reopening the session tomorrow resumes on the same model.
      await this.#save(live, {
        model: `${current.provider}/${current.id}`,
        updatedAt: new Date().toISOString(),
      });
    } catch (persistenceError) {
      if (previous) {
        let rollbackSucceeded = false;
        try {
          await live.runtime.setModel(previous.provider, previous.id);
          const reverted = live.runtime.currentModel?.() ?? previous;
          this.#broadcast(live, { kind: "model", model: reverted });
          rollbackSucceeded = true;
        } catch {}
        if (rollbackSucceeded) throw persistenceError;
      }

      const liveModel = live.runtime.currentModel?.() ?? current;
      const message =
        `PI is using ${liveModel.provider}/${liveModel.id}, but HUI could not persist ` +
        "the change or restore the previous model. Refresh state before retrying.";
      this.#broadcast(live, { kind: "model", model: liveModel });
      this.#broadcast(live, { kind: "event", event: { type: "error", message } });
      throw new SessionRegistryError(message, { cause: persistenceError });
    }
    if (current) {
      this.#broadcast(live, { kind: "model", model: current });
    }
    // The runtime fits the thinking level to the new model; the record keeps the operator's choice.
    const thinking = live.runtime.currentThinking?.();
    if (thinking && thinking !== live.thinking) {
      live.thinking = thinking;
      this.#broadcast(live, { kind: "thinking", level: thinking });
    }
    return current;
  }

  async abort(id: string, options: { keepBrowserTabs?: boolean; cancelled?: boolean } = {}): Promise<void> {
    const live = this.#live.get(id);
    if (!live?.runtime) {
      throw this.#unavailable(live);
    }
    if (!live.runtime.abort) {
      throw new Error(`${live.record.tool} cannot stop a turn in this build.`);
    }
    // Persist the operator's intent before asking the child to stop. A gateway
    // loss during abort must not resurrect work they deliberately cancelled.
    await this.#save(live, {
      runStartedAt: undefined,
      runPrompt: undefined,
      runRecoveryAttempts: undefined,
    });
    live.stopped = true;
    live.stopCancelled = options.cancelled === true;
    this.#recoveryHooks?.dismiss?.(id);
    if (live.recovery) this.setRecovery(id, null);
    await live.runtime.abort();
    // An operator who took a tab stops the run but keeps the tab: the stop that
    // closes it is the ordinary one.
    if (!options.keepBrowserTabs) this.#aborted(id);
    live.promptPending = false;
    this.#setStatus(live, this.#reported(live));
  }

  /**
   * HUI's own stop of a live run: abort it as a cancellation and resolve once that run has ended, so the next message
   * lands on the idle conversation instead of queueing behind the stopped call. The run end carries `cancelled: true`,
   * which wakes nothing (the Factory guard ignores it), so a stop is not a settle. A session with no run in flight
   * resolves at once, and one with nothing streaming and no prompt being accepted (a queued follow-up, a leftover run
   * marker) resolves as soon as the abort has answered. A runtime that never reports its end is waited for at most
   * `STOP_RUN_WAIT_MS`, so a stuck runtime never holds a card's answer or a guard sweep.
   */
  async stopRun(id: string): Promise<void> {
    const live = this.#live.get(id);
    if (!live?.runtime || !this.#runInFlight(live)) return;
    // Only a run that is streaming or accepting a prompt right now has an end to report; anything else (a queued
    // follow-up, a leftover run marker) ends with the abort alone.
    const awaitingRunEnd = live.promptPending || live.runtime.isStreaming === true;
    let ended = false;
    let finish!: () => void;
    const runEnded = new Promise<void>((resolve) => { finish = resolve; });
    const waiters = this.#runEndWaiters.get(id) ?? new Set<() => void>();
    this.#runEndWaiters.set(id, waiters);
    const waiter = (): void => {
      ended = true;
      finish();
    };
    waiters.add(waiter);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      try {
        await this.abort(id, { cancelled: true });
      } catch {
        // The runtime already ended, or cannot be stopped in this build: nothing is left to wait for.
        return;
      }
      // The runtime answers the stop with its own run end; wait for it before handing the conversation on.
      if (awaitingRunEnd && !ended) {
        const limit = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STOP_RUN_WAIT_MS);
          timer.unref?.();
        });
        await Promise.race([runEnded, limit]);
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (waiters.delete(waiter) && waiters.size === 0) this.#runEndWaiters.delete(id);
    }
  }

  async clear(id: string): Promise<SessionSnapshot> {
    const live = this.#ready(id);
    if (this.#reported(live) !== "idle" || live.followUps.length || live.questions.size) {
      throw new SessionBusyError("Finish or stop active work before clearing the session.");
    }
    if (!live.runtime?.clear) throw new Error(`${live.record.tool} cannot clear sessions in this build.`);

    // Claim the session before awaiting PI so a concurrent prompt cannot land
    // between the idle check and the runtime's new_session command.
    live.promptPending = true;
    this.#setStatus(live, "running");
    let runtimeCleared = false;
    try {
      await live.runtime.clear();
      runtimeCleared = true;
      live.transcript = [...live.runtime.transcript()];
      live.compaction = undefined;
      live.queue = live.runtime.pendingQueue?.() ?? { steering: [], followUp: [] };
      live.followUps = [];
      live.questions = new Map((live.runtime.pendingQuestions?.() ?? []).map((question) => [question.id, question]));
      this.#publishQuestions(live);
      live.lastPrompt = undefined;
      live.turnProducedOutput = false;
      live.fallbackAttempted = false;
      live.thinking = live.runtime.currentThinking?.() ?? live.thinking;
      await this.#save(live, {
        piSessionFile: live.runtime.sessionFile,
        runStartedAt: undefined,
        runPrompt: undefined,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      live.promptPending = false;
      this.#setStatus(live, this.#reported(live));
      if (runtimeCleared) {
        const message = "The live context was cleared, but HUI could not persist the new session identity. Reopening may restore the previous context.";
        this.#broadcast(live, { kind: "event", event: { type: "error", message } });
        this.#broadcastTranscript(live);
        throw new SessionRegistryError(message, { cause: error });
      }
      throw error;
    }
    live.promptPending = false;
    this.#setStatus(live, "idle", false);
    return this.#broadcastTranscript(live);
  }

  async reload(id: string): Promise<void> {
    const live = this.#ready(id);
    if (this.#reported(live) !== "idle" || live.followUps.length || live.questions.size) {
      throw new SessionBusyError("Finish or stop active work before reloading the session.");
    }
    if (!live.runtime?.reload) throw new Error(`${live.record.tool} cannot reload sessions in this build.`);
    // Claim the session so no prompt lands while extensions are being swapped.
    live.promptPending = true;
    this.#setStatus(live, "running");
    try {
      await live.runtime.reload();
    } finally {
      live.promptPending = false;
      this.#setStatus(live, this.#reported(live));
    }
  }

  async rewind(id: string, target: RuntimeRewindTarget, options?: { excludeUserMessage?: boolean }): Promise<void> {
    const live = this.#ready(id);
    if (this.#reported(live) === "running") {
      await this.abort(id);
    }
    if (this.#reported(live) !== "idle" || live.followUps.length || live.questions.size) {
      throw new SessionBusyError("Finish or stop active work before rewinding.");
    }
    if (!live.runtime?.rewind) throw new Error(`${live.record.tool} cannot rewind in this build.`);
    // Reserve the session across the async tree mutation so a concurrent prompt
    // cannot enter after an automatic abort and before PI changes branches.
    live.promptPending = true;
    this.#setStatus(live, "running");
    try {
      await live.runtime.rewind(target, options);
      // Durable rewinds continue in a fork, which has its own resume reference.
      if (live.runtime.sessionFile && live.runtime.sessionFile !== live.record.piSessionFile) {
        await this.#save(live, { piSessionFile: live.runtime.sessionFile });
      }
      live.transcript = [...live.runtime.transcript()];
      live.compaction = undefined;
      live.lastPrompt = undefined;
      live.turnProducedOutput = false;
      live.fallbackAttempted = false;
    } finally {
      live.promptPending = false;
      this.#setStatus(live, this.#reported(live), false);
    }
    this.#broadcastTranscript(live);
  }

  /** Copies the session's history up to `entryId` (its latest settled point when absent) into a new runtime
   * conversation and returns that conversation's resume reference. The session itself is untouched, running or
   * not; registering the copy as a session of its own is the caller's job. */
  async fork(id: string, entryId?: string, options?: { cwd?: string }): Promise<string> {
    const live = this.#ready(id);
    if (!live.runtime?.fork) throw new Error(`${live.record.tool} sessions cannot be forked; only Pi Durable sessions can.`);
    return options ? live.runtime.fork(entryId, options) : live.runtime.fork(entryId);
  }

  async continueRun(id: string): Promise<void> {
    const live = this.#ready(id);
    if (this.#reported(live) !== "idle" || live.followUps.length || live.questions.size) {
      throw new SessionBusyError("Finish or stop active work before continuing.");
    }
    // No prompt-free continuation (Durable): the run goes on through HUI's
    // continuation prompt, which owns the state this branch would set itself.
    if (!live.runtime?.continueRun) {
      await this.prompt(id, CONTINUE_AFTER_ERROR_PROMPT);
      return;
    }
    live.promptPending = true;
    live.lastPrompt = undefined;
    live.turnProducedOutput = false;
    live.fallbackAttempted = false;
    this.#setStatus(live, "running");
    try {
      await live.runtime.continueRun();
    } catch (error) {
      live.promptPending = false;
      this.#setStatus(live, this.#reported(live));
      // A normally completed turn has nothing to resume prompt-free; send an
      // explicit continuation prompt instead of surfacing a dead end.
      if (error instanceof Error && /completed assistant response/u.test(error.message)) {
        await this.prompt(id, CONTINUE_PROMPT);
        return;
      }
      throw error;
    }
  }

  async steer(id: string, text: string, attachments?: readonly PromptAttachment[]): Promise<void> {
    const live = this.#ready(id);
    if (live.steeringNow) throw new SessionBusyError("The steered messages are being sent now. Try again in a moment.");
    if (this.#holdWhileCompacting(live)) {
      await this.followUp(id, text, attachments);
      return;
    }
    // A runtime that compacts beside the conversation (Durable) takes input
    // meanwhile. With no run to steer, the message starts one, through the
    // prompt path so it is recorded and shown like any prompt.
    if (this.#compactingAlongside(live) && !live.promptPending && !live.runtime?.isStreaming) {
      await this.prompt(id, text, attachments);
      return;
    }
    if (!live.runtime?.steer) throw new Error(`${live.record.tool} cannot steer in this build.`);
    await live.runtime.steer(text, attachments);
  }

  /** Delivers the run's queued steers now instead of at its next model call, which a blocking tool call can hold off
   * for minutes. Only Stop gets past that call, so it ends first, and the texts it would withdraw with the run come
   * back as one prompt. A runtime whose Stop keeps its queue refuses: the steers go in with its next run anyway. */
  async steerNow(id: string): Promise<void> {
    const live = this.#ready(id);
    const runtime = live.runtime!;
    if (!runtime.takeSteeringQueue) {
      throw new SessionBusyError("This session's runtime keeps its steered messages through Stop, so they go in with its next prompt.");
    }
    if (live.steeringNow) throw new SessionBusyError("The steered messages are already being sent.");
    live.steeringNow = true;
    try {
      const steered = [...await runtime.takeSteeringQueue()];
      if (!steered.length) throw new SessionBusyError("There are no steered messages to send.");
      // Follow-ups a worker's runtime holds leave with the same Stop, so they go back before the steers go in.
      const followUps = [...(runtime.pendingQueue?.().followUp ?? [])];
      await this.abort(id);
      for (const text of followUps) await runtime.followUp?.(text);
      try {
        await this.prompt(id, steered.join("\n\n"));
      } catch (error) {
        // The run is gone and took the texts with it: they wait in HUI's queue instead of vanishing.
        live.followUps.unshift({ id: crypto.randomUUID(), text: steered.join("\n\n"), mode: "followUp" });
        this.#broadcastQueue(live);
        throw error;
      }
    } finally {
      live.steeringNow = false;
    }
  }

  /** Queues work for after the current run. Returns the id of HUI's queue item, which leaves the queue when HUI sends
   * it; undefined when the runtime queued it itself (a worker's streaming run). */
  async followUp(id: string, text: string, attachments?: readonly PromptAttachment[], options?: RuntimePromptOptions): Promise<string | undefined> {
    const live = this.#ready(id);
    if (live.steeringNow) throw new SessionBusyError("The steered messages are being sent now. Try again in a moment.");
    // HUI removes an editable followup immediately before handing it to the runtime. Its registry write may still be
    // pending, so a newer identified input must wait for actual runtime acceptance rather than treat queue removal as
    // acceptance. A rejected earlier prompt rejects this admission too, without inventing a different ordering.
    if (options && live.promptAdmission) await live.promptAdmission;
    // HUI's queue drains only while this gateway runs; a worker keeps going
    // without it, so a follow-up to a run streaming there queues in its
    // runtime and runs even if the gateway leaves. Like steering, it is then
    // shown but no longer editable. Before the run streams (the prompt is
    // still on its way, a compaction holds the session) or while earlier ones
    // wait in HUI's editable queue, it waits there too, behind them.
    if ((options && this.supportsTrackedPrompts(id)) || (live.record.worker && live.runtime?.followUp && live.runtime.isStreaming && !live.followUps.length)) {
      // An identified routine belongs in the runtime's durable inbox even locally; HUI's editable queue is ephemeral.
      if (!live.runtime?.followUp) throw new Error("The runtime cannot queue a tracked prompt.");
      await live.runtime.followUp(text, attachments, options);
      live.queue = live.runtime.pendingQueue?.() ?? live.queue;
      this.#broadcastQueue(live);
      return undefined;
    }
    const item = crypto.randomUUID();
    live.followUps.push({
      id: item,
      text,
      mode: "followUp",
      ...(attachments?.length ? { attachments: [...attachments] } : {}),
    });
    this.#broadcastQueue(live);
    if (this.#reported(live) === "idle") void this.#drainFollowUp(live);
    return item;
  }

  /**
   * Deliver text to a conversation that may be busy: run it now when the session is idle, queue it behind the run in
   * flight (or the pending admission) otherwise. Resolves `"sent"` or `"queued"`; throws `SessionBusyError` when no
   * runtime can take it. A session a blocking compaction holds is never `prompt`ed: `prompt` would hold the text in
   * the follow-up queue itself, and answering `"sent"` for something actually queued would be a lie, so that text
   * goes through the follow-up path below and answers `"queued"`.
   */
  async deliver(id: string, text: string, options?: RuntimePromptOptions): Promise<"sent" | "queued"> {
    let live = this.#live.get(id);
    if (!live) throw this.#unavailable(live);
    if (live.status === "starting") {
      // A boot in flight is waited out, bounded: once it settles the entry is read again, because a failed boot leaves
      // no runtime and `#unavailable` then names what actually happened (reconnecting, disconnected, or a retryable
      // start).
      await this.#awaitBoot(live);
      live = this.#live.get(id);
    }
    const runtime = live?.runtime;
    if (!live || !runtime) throw this.#unavailable(live);
    if (this.#reported(live) === "idle" && !live.promptPending && !runtime.isStreaming && !this.#holdWhileCompacting(live)) {
      try {
        await this.prompt(id, text, undefined, text, options);
        return "sent";
      } catch (error) {
        // The run was admitted between the status read and the prompt: the follow-up path below queues behind it.
        if (!(error instanceof SessionBusyError)) throw error;
      }
    }
    await this.followUp(id, text, undefined, options);
    return "queued";
  }

  /** Wait for a boot already in flight to settle, bounded. The boot always resolves, so a caller that waited past the
   * deadline hears that the session is still starting instead of waiting on it forever. */
  async #awaitBoot(live: Live): Promise<void> {
    const boot = live.boot;
    if (boot === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), DELIVER_BOOT_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      const settled = await Promise.race([boot.then(() => "booted" as const), deadline]);
      if (settled === "timeout") throw new SessionBusyError("That session is still starting.");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Identified inputs are supported end to end, including receipt lookup and narrowly targeted cancellation. */
  supportsTrackedPrompts(id: string): boolean {
    const runtime = this.#live.get(id)?.runtime;
    return typeof runtime?.waitForTrackedPrompt === "function" && typeof runtime.cancelTrackedPrompt === "function";
  }

  async waitForTrackedPrompt(id: string, requestId: string): Promise<RuntimePromptResult> {
    const runtime = this.#ready(id).runtime;
    if (!runtime?.waitForTrackedPrompt) throw new Error("This runtime cannot recover an identified input.");
    return runtime.waitForTrackedPrompt(requestId);
  }

  async cancelTrackedPrompt(id: string, requestId: string): Promise<void> {
    const runtime = this.#ready(id).runtime;
    if (runtime?.cancelTrackedPrompt) await runtime.cancelTrackedPrompt(requestId);
  }

  /** PI refuses a prompt while it compacts outside a run, and a steer would wait
   * in its queue until some later prompt. Hold either in HUI's follow-up queue,
   * which drains once the compaction ends. Inside a run PI delivers steers. A
   * compaction the runtime runs beside the conversation holds nothing. */
  #holdWhileCompacting(live: Live): boolean {
    return this.#compactionBlocks(live) && !live.runtime?.isStreaming;
  }

  #compacting(live: Live): boolean {
    return live.compaction?.status === "running";
  }

  /** A running compaction that blocks the session (PI's, or Durable's blocking
   * one inside its run): the session is busy and Stop cancels it. */
  #compactionBlocks(live: Live): boolean {
    return live.compaction?.status === "running" && live.compaction.blocking !== false;
  }

  /** A compaction the runtime runs beside the conversation (Durable's manual and
   * background ones): the session stays idle, input is admitted and a run
   * carries on meanwhile. */
  #compactingAlongside(live: Live): boolean {
    return live.compaction?.status === "running" && live.compaction.blocking === false;
  }

  async compact(id: string, instructions?: string): Promise<void> {
    const live = this.#ready(id);
    if (this.#reported(live) !== "idle" || live.followUps.length || live.questions.size) {
      throw new SessionBusyError("Finish or stop active work before compacting the session.");
    }
    if (this.#compacting(live)) throw new SessionBusyError("A compaction is already running.");
    if (!live.runtime?.compact) throw new Error(`${live.record.tool} cannot compact sessions in this build.`);
    // A runtime that compacts beside the conversation (Durable) reports its
    // start while it is called. PI's events arrive later: claim the session
    // until they take over, so nothing lands first.
    const started = live.runtime.compact(instructions);
    if (!this.#compacting(live)) live.compaction = { status: "running", reason: "manual" };
    this.#setStatus(live, this.#reported(live));
    await started;
  }

  /** Cancels a manual compaction the runtime runs beside the conversation. One
   * that blocks the session is cancelled by Stop; a background one is the
   * runtime's own and keeps running. */
  async cancelCompaction(id: string): Promise<void> {
    const live = this.#ready(id);
    if (!this.#compactingAlongside(live) || live.compaction?.background) {
      throw new SessionBusyError("There is no compaction to cancel here.");
    }
    if (!live.runtime?.cancelCompaction) throw new Error(`${live.record.tool} cannot cancel a compaction in this build.`);
    await live.runtime.cancelCompaction();
  }

  editFollowUp(id: string, itemId: string, text: string): void {
    const live = this.#ready(id);
    const index = live.followUps.findIndex((item) => item.id === itemId);
    if (index < 0) throw new Error("That queued message is no longer available.");
    live.followUps[index] = { ...live.followUps[index]!, text };
    this.#broadcastQueue(live);
  }

  removeFollowUp(id: string, itemId: string): void {
    const live = this.#ready(id);
    const index = live.followUps.findIndex((item) => item.id === itemId);
    if (index < 0) throw new Error("That queued message is no longer available.");
    live.followUps.splice(index, 1);
    this.#broadcastQueue(live);
  }

  moveFollowUp(id: string, itemId: string, toIndex: number): void {
    const live = this.#ready(id);
    const fromIndex = live.followUps.findIndex((item) => item.id === itemId);
    if (fromIndex < 0) throw new Error("That queued message is no longer available.");
    const [item] = live.followUps.splice(fromIndex, 1);
    const target = Math.min(Math.max(toIndex, 0), live.followUps.length);
    live.followUps.splice(target, 0, item!);
    this.#broadcastQueue(live);
  }

  async steerFollowUp(id: string, itemId: string): Promise<void> {
    const live = this.#ready(id);
    if (!live.runtime?.steer || !live.runtime.isStreaming) {
      throw new SessionBusyError("That run is no longer available to steer.");
    }
    const index = live.followUps.findIndex((item) => item.id === itemId);
    if (index < 0) throw new Error("That queued message is no longer available.");
    const [item] = live.followUps.splice(index, 1);
    this.#broadcastQueue(live);
    try {
      await live.runtime.steer(item!.text, item!.attachments);
    } catch (error) {
      live.followUps.splice(index, 0, item!);
      this.#broadcastQueue(live);
      throw error;
    }
  }

  currentThinking(id: string): string | undefined {
    return this.#live.get(id)?.thinking;
  }

  isAutonomous(id: string): boolean {
    return this.#live.get(id)?.autonomous === true;
  }

  /** The mode the live session runs in, which its record carries when it is not live. */
  autonomousMode(id: string): AutonomousMode {
    const live = this.#live.get(id);
    return live?.autonomous === true ? live.autonomousMode ?? "off" : "off";
  }

  async setThinking(id: string, level: string): Promise<void> {
    const live = this.#ready(id);
    if (!live.runtime?.setThinking) throw new Error(`${live.record.tool} cannot change thinking in this build.`);
    const previous = live.runtime.currentThinking?.() ?? live.thinking ?? live.record.thinking;
    await live.runtime.setThinking(level);
    live.thinking = live.runtime.currentThinking?.() ?? level;
    try {
      await this.#save(live, { thinking: live.thinking });
    } catch (persistenceError) {
      if (previous) {
        try {
          await live.runtime.setThinking(previous);
          live.thinking = live.runtime.currentThinking?.() ?? previous;
          this.#broadcast(live, { kind: "thinking", level: live.thinking });
          throw persistenceError;
        } catch (rollbackError) {
          if (rollbackError === persistenceError) throw persistenceError;
        }
      }

      live.thinking = live.runtime.currentThinking?.() ?? live.thinking;
      const current = live.thinking ?? level;
      const message =
        `PI is using thinking level ${current}, but HUI could not persist ` +
        "the change or restore the previous level. Refresh state before retrying.";
      this.#broadcast(live, { kind: "thinking", level: current });
      this.#broadcast(live, { kind: "event", event: { type: "error", message } });
      throw new SessionRegistryError(message, { cause: persistenceError });
    }
    this.#broadcast(live, { kind: "thinking", level: live.thinking });
  }

  async setFast(id: string, on: boolean): Promise<boolean> {
    const live = this.#ready(id);
    if (!live.runtime?.setFast) throw new Error(`${live.record.tool} cannot change speed in this build.`);
    const previous = live.runtime.currentFast?.() === true;
    await live.runtime.setFast(on);
    try {
      await this.#save(live, { fast: on || undefined });
    } catch (persistenceError) {
      await live.runtime.setFast(previous).catch(() => undefined);
      throw new SessionRegistryError("HUI could not save the speed, so the session keeps its previous one.", { cause: persistenceError });
    } finally {
      live.fast = live.runtime.currentFast?.() ?? live.fast;
      this.#broadcast(live, { kind: "fast", fast: live.fast === true });
    }
    return live.fast === true;
  }

  /** Saves per-chat MCP connector overrides and applies merged Group → Chat overrides to the live runtime. */
  async setConnectors(id: string, overrides: Record<string, boolean>): Promise<SessionRecord> {
    const clean = Object.keys(overrides).length ? { ...overrides } : undefined;
    let updated: SessionRecord | undefined;
    await updateRegistry((records) => records.map((record) => {
      if (record.id !== id) return record;
      const { connectors: _old, ...rest } = record;
      updated = { ...rest, ...(clean ? { connectors: clean } : {}), updatedAt: new Date().toISOString() };
      return updated;
    }));
    if (!updated) throw new Error(`unknown session: ${id}`);
    const live = this.#live.get(id);
    if (live) {
      live.record = updated;
      if (live.runtime?.setConnectors) {
        await live.runtime.setConnectors(await this.#mergedConnectorOverrides(updated));
      }
    }
    return updated;
  }

  /** Reapplies Group → Chat connector overrides for every live non-bot session in `groupLabel`. */
  async syncGroupConnectors(groupLabel: string): Promise<void> {
    const groups = await readSessionGroups().catch(() => []);
    const group = groups.find((each) => each.label === groupLabel);
    const updates: Promise<void>[] = [];
    for (const live of this.#live.values()) {
      if (live.record.group !== groupLabel || live.record.bot || !live.runtime?.setConnectors) continue;
      const merged = { ...(group?.connectors ?? {}), ...(live.record.connectors ?? {}) };
      updates.push(live.runtime.setConnectors(merged).catch(() => undefined));
    }
    await Promise.all(updates);
  }

  async #mergedConnectorOverrides(record: SessionRecord): Promise<Record<string, boolean>> {
    if (record.bot) return {};
    const group = record.group
      ? (await readSessionGroups().catch(() => [])).find((each) => each.label === record.group)
      : undefined;
    return { ...(group?.connectors ?? {}), ...(record.connectors ?? {}) };
  }

  /** The older toggle: on means `autonomous`, and off clears the mode. */
  async setAutonomous(id: string, on: boolean): Promise<boolean> {
    return (await this.setAutonomousMode(id, on ? "autonomous" : "off")).autonomous;
  }

  /** Applies the mode live, persists it on the record and broadcasts it; every viewer then reads the mode it was
   * switched to. Flipping it on hands the session to its Captain (`server/services.ts`). */
  async setAutonomousMode(id: string, mode: AutonomousMode): Promise<{ autonomous: boolean; mode: AutonomousMode }> {
    const live = this.#ready(id);
    if (live.record.bot || live.record.subagent) throw new Error("A bot's chat or a subagent has no Autonomous mode.");
    if (!live.runtime?.setAutonomousMode && !live.runtime?.setAutonomous) throw new Error(`${live.record.tool} cannot run autonomously in this build.`);
    const on = mode !== "off";
    const previous = live.runtime.currentAutonomous?.() === true;
    const previousMode = live.autonomousMode ?? "off";
    if (live.runtime.setAutonomousMode) await live.runtime.setAutonomousMode(mode);
    else await live.runtime.setAutonomous?.(on);
    try {
      await this.#save(live, { autonomous: on || undefined, autonomousMode: on ? mode : undefined });
    } catch (persistenceError) {
      if (live.runtime.setAutonomousMode) await live.runtime.setAutonomousMode(previousMode).catch(() => undefined);
      else await live.runtime.setAutonomous?.(previous).catch(() => undefined);
      throw new SessionRegistryError("HUI could not save the mode, so the session keeps its previous one.", { cause: persistenceError });
    } finally {
      live.autonomous = live.runtime.currentAutonomous?.() ?? on;
      live.autonomousMode = live.autonomous === true ? mode : undefined;
      this.#broadcast(live, { kind: "autonomous", autonomous: live.autonomous === true, mode: live.autonomousMode ?? "off" });
    }
    if (previous !== (live.autonomous === true)) for (const listener of this.#autonomy) listener(id, live.autonomous === true);
    return { autonomous: live.autonomous === true, mode: live.autonomousMode ?? "off" };
  }

  async respondQuestion(id: string, questionId: string, response: RuntimeQuestionResponse): Promise<void> {
    const live = this.#ready(id);
    const question = live.questions.get(questionId);
    if (!question) throw new Error(`Unknown question: ${questionId}`);
    if (!live.runtime?.respondQuestion) throw new Error(`${live.record.tool} cannot answer questions in this build.`);
    live.questions.delete(questionId);
    try {
      await live.runtime.respondQuestion(questionId, response);
    } catch (error) {
      if (!live.questions.has(questionId)) live.questions.set(questionId, question);
      this.#setStatus(live, this.#reported(live));
      throw error;
    }
    this.#setStatus(live, this.#reported(live));
    this.#broadcastState(live);
    this.#publishQuestions(live);
  }

  async cancelQuestion(id: string, questionId: string): Promise<void> {
    const live = this.#ready(id);
    const question = live.questions.get(questionId);
    if (!question) throw new Error(`Unknown question: ${questionId}`);
    if (!live.runtime?.cancelQuestion) throw new Error(`${live.record.tool} cannot cancel questions in this build.`);
    live.questions.delete(questionId);
    try {
      await live.runtime.cancelQuestion(questionId);
    } catch (error) {
      if (!live.questions.has(questionId)) live.questions.set(questionId, question);
      this.#setStatus(live, this.#reported(live));
      throw error;
    }
    this.#setStatus(live, this.#reported(live));
    this.#broadcastState(live);
    this.#publishQuestions(live);
  }

  /** Why a session without a runtime cannot take a request yet. */
  #unavailable(live: Live | undefined): SessionBusyError {
    const why: Partial<Record<SessionStatus, string>> = {
      reconnecting: "HUI is reconnecting to the machine this session runs on; it keeps running there. Try again once it is back.",
      disconnected: "HUI is disconnected from the machine this session runs on. Reconnect it to continue.",
    };
    return new SessionBusyError((live && why[live.status]) ?? "That session is still starting.");
  }

  /**
   * Boots an idle session's runtime again from `record` (a bot whose chat moved to another directory), keeping its
   * listeners: they see `starting`, then the fresh snapshot. A cold session has nothing to restart.
   */
  async restart(record: SessionRecord): Promise<void> {
    const live = this.#live.get(record.id);
    if (!live) return;
    if (this.#reported(live) !== "idle" || live.followUps.length || live.questions.size) {
      throw new SessionBusyError("Finish or stop active work before restarting the session.");
    }
    live.unsubscribe?.();
    live.unsubscribe = undefined;
    live.unsubscribeExit?.();
    live.unsubscribeExit = undefined;
    live.runtime?.dispose();
    live.runtime = undefined;
    live.record = this.#withUnsaved(live, record);
    live.bootStartedAt = Date.now();
    live.bootDurationMs = undefined;
    this.#setStatus(live, "starting");
    live.boot = this.#boot(live);
    await live.boot;
  }

  /** HUI stopped retrying the host of sessions it was reconnecting to. */
  stopReconnecting(id: string): void {
    const live = this.#live.get(id);
    if (live?.status === "reconnecting" && !live.reattaching) this.#setStatus(live, "disconnected");
  }

  #ready(id: string): Live {
    const live = this.#live.get(id);
    if (!live?.runtime) throw this.#unavailable(live);
    return live;
  }

  /** Stops one session's runtime and forgets it, so deleting a session cannot
   * leave a pi child running with nobody to read it. */
  close(id: string): void {
    const live = this.#live.get(id);
    if (!live) {
      return;
    }
    live.closed = true;
    this.#cancelAutoResume(live);
    live.unsubscribe?.();
    live.unsubscribeExit?.();
    live.runtime?.dispose();
    this.#live.delete(id);
    this.#resolveRunWaiters(id);
  }

  /** Releases a completed background runtime as soon as no browser is actively
   * presenting it. The durable registry row and runtime-owned transcript are
   * intentionally untouched. */
  release(id: string): void {
    const live = this.#live.get(id);
    if (!live) return;
    // Not mid-way through a run or a compaction PI runs after the turn a caller waited for.
    // One the runtime runs beside the conversation (Durable's) outlives this view.
    if (live.readers > 0 || this.#compactionBlocks(live) || this.#runInFlight(live)) {
      live.releaseWhenUnread = true;
      live.releaseRequested = true;
      return;
    }
    this.close(id);
  }

  /** Work still in flight, so a released background runtime must stay open until it ends. Only statuses that carry
   * actual work count: a failed, disconnected or reconnecting session has none, and a runtime that already exited
   * keeps its run marker for crash recovery rather than as live work. A session still booting counts: the runtime is
   * not ours to dispose until its boot has finished. A queue left behind by a stop is not in flight: the stopped run
   * is over, so a released worker with one still closes. */
  #runInFlight(live: Live): boolean {
    const status = this.#reported(live);
    if (status === "starting" || live.promptPending || (live.followUps.length > 0 && live.stopped !== true) || status === "running" || status === "waiting") return true;
    if (!live.runtime) return false;
    return live.runtime.isStreaming === true || live.record.runStartedAt !== undefined;
  }

  /** Wakes everyone waiting for `id`'s run to end, once the run really has. */
  #resolveRunWaiters(id: string): void {
    const waiters = this.#runEndWaiters.get(id);
    if (!waiters) return;
    this.#runEndWaiters.delete(id);
    for (const waiter of [...waiters]) waiter();
  }

  /** Phase one of DELETE: block new opens without disturbing the live runtime
   * or its subscribers while durable registry removal is pending. */
  tombstone(id: string): DeleteToken {
    const token = Symbol(id);
    const state = this.#deletions.get(id) ?? { committed: false, pending: new Set() };
    state.pending.add(token);
    this.#deletions.set(id, state);
    return token;
  }

  /** Phase two after durable removal: tell streams to terminate, then dispose
   * the runtime. The tombstone intentionally remains until explicit reimport. */
  finishDelete(id: string, token: DeleteToken): void {
    const state = this.#deletions.get(id);
    if (!state?.pending.delete(token)) {
      return;
    }
    state.committed = true;
    const live = this.#live.get(id);
    if (!live) {
      return;
    }
    live.closed = true;
    this.#broadcast(live, { kind: "closed" });
    live.subscribers.clear();
    live.unsubscribe?.();
    live.unsubscribeExit?.();
    live.runtime?.dispose();
    this.#live.delete(id);
  }

  /** Durable removal failed, so the existing runtime and streams remain the
   * active owner and new opens may reuse them. */
  rollbackDelete(id: string, token: DeleteToken): void {
    const state = this.#deletions.get(id);
    if (!state?.pending.delete(token)) {
      return;
    }
    if (!state.committed && state.pending.size === 0) {
      this.#deletions.delete(id);
    }
  }

  /** Clears a deletion tombstone only after the registry has durably accepted
   * the same id again. */
  accept(id: string): void {
    this.#deletions.delete(id);
  }

  /** Called when the server closes, so the gateway does not orphan pi children.
   * A settle continuation still running writes its session's unread mark, and the
   * run marker of a follow-up it drains, through `#save` once the runtimes are
   * gone, and a stopped gateway has to speak for its writes, so this waits for
   * the ones this process started before it returns. */
  async disposeAll(): Promise<void> {
    for (const live of this.#live.values()) {
      live.closed = true;
      live.unsubscribe?.();
      live.unsubscribeExit?.();
      live.runtime?.dispose();
    }
    this.#live.clear();
    this.#bootResumed.clear();
    // Re-read: a turn settling while this waits adds another continuation to wait for.
    while (this.#settling.size) await Promise.allSettled([...this.#settling]);
  }

  async #boot(live: Live): Promise<void> {
    let runtime: RuntimeSession | undefined;
    try {
      const adapter = this.#runtimeFor(live.record);
      recordDiagnosticEvent({ area: "runtime", level: "info", action: "boot", summary: `Starting ${live.record.tool} runtime`, sessionId: live.record.id });
      const resume = live.record.piSessionFile;
      runtime = await adapter.start({
        cwd: live.record.cwd,
        ...(resume ? { sessionFile: resume } : {}),
        ...(live.record.title ? { title: live.record.title } : {}),
        ...(live.record.model ? { model: live.record.model } : {}),
        ...(live.record.thinking ? { thinking: live.record.thinking } : {}),
        ...(live.record.worker ? { worker: live.record.worker } : {}),
        ...(live.record.botSkills ? { botSkills: live.record.botSkills } : {}),
        ...(!live.record.bot && live.record.connectors && Object.keys(live.record.connectors).length ? { connectors: live.record.connectors } : {}),
        huiSessionId: live.record.id,
      });
      if (live.record.fast) await runtime.setFast?.(true);
      if (!live.record.bot && live.record.group && runtime.setConnectors) {
        const merged = await this.#mergedConnectorOverrides(live.record);
        if (Object.keys(merged).length) await runtime.setConnectors(merged);
      }
      if (!live.record.bot && !live.record.subagent) {
        const mode = resolveAutonomousMode(live.record);
        if (mode !== "off") {
          // A runtime that knows the mode gets it; an older worker only knows the toggle.
          if (runtime.setAutonomousMode) await runtime.setAutonomousMode(mode).catch(() => undefined);
          else await runtime.setAutonomous?.(true);
        }
      }
      // Deletion or gateway shutdown can happen while a runtime takes several
      // seconds to boot. Never attach or persist a process nobody owns.
      if (live.closed || this.#live.get(live.record.id) !== live) {
        runtime.dispose();
        return;
      }
      live.runtime = runtime;
      live.transcript = [...runtime.transcript()];
      live.revision = ++this.#revisions;
      this.#forgetRecent(live);
      live.thinking = runtime.currentThinking?.();
      // Only a runtime that can change speed reports one.
      live.fast = runtime.setFast ? runtime.currentFast?.() === true : undefined;
      live.autonomous = runtime.setAutonomous && !live.record.bot && !live.record.subagent ? runtime.currentAutonomous?.() === true : undefined;
      live.autonomousMode = live.autonomous === true ? resolveAutonomousMode(live.record) : undefined;
      live.queue = runtime.pendingQueue?.() ?? { steering: [], followUp: [] };
      live.questions = new Map((runtime.pendingQuestions?.() ?? []).map((question) => [question.id, question]));
      this.#publishQuestions(live);
      live.unsubscribe = runtime.subscribe((event) => this.#onEvent(live, runtime!, event));
      live.unsubscribeExit = runtime.onExit?.((unreachable) => this.#onExit(live, runtime!, unreachable));
      if (runtime.sessionFile) {
        // Persisted before the session is reported ready. Announcing `idle`
        // first meant a caller could act on a record that was still being
        // written, and two writers racing on the same temp file failed the
        // rename. "Idle" now means ready and durable.
        await this.#save(live, { piSessionFile: runtime.sessionFile });
      }
      // Saving the runtime identity is asynchronous. It may fail, the process
      // may exit, or DELETE may tombstone this id while the write is pending.
      // None of those states may be overwritten with a later idle broadcast.
      if (
        live.closed ||
        this.#isDeleted(live.record.id) ||
        this.#live.get(live.record.id) !== live ||
        live.runtime !== runtime ||
        live.status === "error"
      ) {
        return;
      }
      // A runtime can report a compaction it resumed after a restart while subscribing.
      const readyStatus = live.questions.size > 0
        ? "waiting"
        : runtime.isStreaming || this.#compactionBlocks(live)
          ? "running"
          : "idle";
      live.bootDurationMs = Math.max(0, Date.now() - live.bootStartedAt);
      // The following snapshot carries the full selected-session state. Only
      // the multiplexed lifecycle stream needs a separate ready transition.
      this.#setStatus(live, readyStatus, false);
      recordDiagnosticEvent({ area: "runtime", level: "info", action: "ready", summary: `${live.record.tool} runtime ready`, sessionId: live.record.id });
      if (live.record.runStartedAt && readyStatus === "idle") {
        // A runtime that resumes its own runs has already finished this one or
        // recorded its interruption; replaying it would repeat the request.
        if (runtime.resumesInterruptedRuns) {
          this.#clearRunMarker(live);
          // It settled on its host while HUI was away: what waits on it (a
          // subagent, an automation) hears that now.
          if (live.reattaching) {
            const failed = live.transcript.at(-1)?.kind === "error";
            live.runFailed = failed;
            live.runError = failed ? lastTranscriptError(live.transcript) : undefined;
            this.#endRun(live, failed, "settled");
            this.#broadcast(live, { kind: "event", event: { type: "settled" } });
          }
        } else await this.#recoverInterrupted(live);
      } else if (readyStatus === "idle" && retryableRunFailure(live.record)) {
        // A run this Mac cut off before HUI stopped: nobody pressed Continue for
        // it, so opening the session retries it now.
        this.#scheduleAutoResume(live);
      }
      // A resumed session only has its history after boot, so the transcript is
      // sent now rather than left empty at connect.
      this.#broadcastTranscript(live);
      // Messages queued here before the runtime was lost (a worker's run that
      // settled while this gateway was away) run now.
      void this.#drainFollowUp(live);
      // A session released while it booted closes now, unless the boot found work to do.
      this.#closeIfReleaseRequested(live);
    } catch (error) {
      // A runtime may exit while its identity is being persisted and the caller
      // may already have started a replacement. Cleanup from the older boot
      // must never detach or dispose that replacement.
      if (runtime && live.runtime !== runtime) {
        runtime.dispose();
        return;
      }
      live.unsubscribe?.();
      live.unsubscribe = undefined;
      live.unsubscribeExit?.();
      live.unsubscribeExit = undefined;
      live.runtime?.dispose();
      live.runtime = undefined;
      if (live.closed || this.#live.get(live.record.id) !== live) {
        return;
      }
      // An unreachable host says nothing about the session, which may be
      // running there: no failure to report, only the status.
      if (error instanceof RuntimeUnreachableError) {
        recordDiagnosticEvent({ area: "runtime", level: "warning", action: "boot_unreachable", summary: "Runtime host unreachable", detail: error.message, sessionId: live.record.id });
        this.#setStatus(live, error.reconnecting ? "reconnecting" : "disconnected");
        return;
      }
      recordDiagnosticEvent({ area: "runtime", level: "error", action: "boot_failed", summary: "Runtime did not start", detail: failureDetail(error), sessionId: live.record.id });
      this.#broadcast(live, {
        kind: "event",
        event: {
          type: "error",
          message: error instanceof Error ? error.message : "The runtime did not start.",
        },
      });
      this.#setStatus(live, "error");
      // A runtime that never started leaves the released session with nothing to keep open.
      this.#closeIfReleaseRequested(live);
    } finally {
      live.reattaching = undefined;
    }
  }

  #onEvent(live: Live, runtime: RuntimeSession, event: RuntimeEvent): void {
    if (live.closed || live.runtime !== runtime) {
      return;
    }
    live.lastActivityAt = Date.now();
    if (event.type === "turn_start" && !live.runToken) {
      live.runSeq = (live.runSeq ?? 0) + 1;
      live.runToken = `r:${live.runSeq}@${live.record.runStartedAt ?? new Date(live.lastActivityAt).toISOString()}`;
    }
    if (event.type === "usage") {
      this.#broadcastState(live);
      return;
    }
    if (event.type === "model_metric") {
      modelMetrics.record(event.metric, live.record.id);
      this.#broadcast(live, { kind: "event", event });
      return;
    }
    if (event.type === "history") {
      // A call's lines written beside the conversation: an idle chat shows them now; a turn's settle does otherwise,
      // since replacing the projection mid-turn would drop what it streamed.
      if (!live.promptPending && !runtime.isStreaming && !live.turnStarted) {
        live.transcript = [...runtime.transcript()];
        this.#broadcastTranscript(live);
      }
      return;
    }
    let refreshed = false;
    if (event.type === "compaction_start") {
      live.compaction = {
        status: "running",
        reason: event.reason,
        ...(event.blocking === false ? { blocking: false as const } : {}),
        ...(event.background ? { background: true as const } : {}),
      };
      this.#setStatus(live, this.#reported(live));
    } else if (event.type === "compaction_end") {
      const alongside = this.#compactingAlongside(live);
      recordDiagnosticEvent({ area: "session", level: event.outcome === "failed" ? "warning" : "info", action: "compaction_end", summary: `Compaction ${event.outcome} (${event.reason})`, ...(event.message ? { detail: event.message } : {}), sessionId: live.record.id });
      void this.#save(live, { updatedAt: new Date().toISOString() }).catch((error) => {
        recordDiagnosticEvent({ area: "session", level: "warning", action: "compaction_activity_failed", summary: "Could not save compaction activity", detail: failureDetail(error), sessionId: live.record.id });
      });
      live.compaction = event.outcome === "done" ? undefined : { status: event.outcome, reason: event.reason, ...(event.message ? { message: event.message } : {}) };
      this.#setStatus(live, this.#reported(live));
      // One that ran beside the conversation (Durable's) ends without a settle:
      // with no turn in flight, show its summary now; a turn's settle does otherwise.
      if (alongside && !live.promptPending && !runtime.isStreaming && !live.turnStarted) {
        live.transcript = [...runtime.transcript()];
        refreshed = true;
      }
      // A compaction PI refused before starting ends without a settle.
      if (this.#reported(live) === "idle") void this.#drainFollowUp(live).then(() => this.#closeIfReleased(live));
    } else if (event.type === "turn_start") {
      recordDiagnosticEvent({ area: "session", level: "info", action: "turn_start", summary: "Agent turn started", sessionId: live.record.id });
      live.turnStarted = true;
      if (live.compaction?.status !== "running") live.compaction = undefined;
      if (live.record.runRecoveryAttempts !== undefined) {
        void this.#save(live, { runRecoveryAttempts: undefined }).catch(() => {});
      }
      this.#setStatus(live, "running");
    } else if (event.type === "settled") {
      recordDiagnosticEvent({ area: "session", level: event.historyRefreshed === false ? "warning" : "info", action: "settled", summary: event.historyRefreshed === false ? "Turn settled without refreshed history" : "Agent turn settled", sessionId: live.record.id });
      live.promptPending = false;
      // PI drops UI requests when their turn ends (Stop aborts a waiting tool).
      // One it no longer holds must not leave the session waiting forever.
      live.questions = new Map((runtime.pendingQuestions?.() ?? []).map((question) => [question.id, question]));
      this.#publishQuestions(live);
      // PI owns durability. Once it settles, replace the replay projection
      // rather than trying to reconcile streamed fragments with JSONL history.
      // If that authoritative refresh failed, retain the complete projected
      // turn until PI can provide a newer durable snapshot.
      if (event.historyRefreshed !== false) {
        live.transcript = [...runtime.transcript()];
        if (live.turnStarted) this.#logRunFailure(live);
      }
      live.runFailed = live.loggedRunError !== undefined || live.transcript.at(-1)?.kind === "error";
      live.runError = live.runFailed ? (live.loggedRunError ?? lastTranscriptError(live.transcript)) : undefined;
      if (live.runFailed) this.#scheduleAutoResume(live);
      else live.autoResumeAttempts = undefined;
      live.turnStarted = undefined;
      live.loggedRunError = undefined;
      if (live.recovery?.phase === "retrying") {
        live.recovery = undefined;
        this.#broadcast(live, { kind: "event", event: { type: "recovery", recovery: null } });
      }
      this.#clearRunMarker(live);
      this.#setStatus(live, this.#reported(live));
      // Tracked through the set async disposeAll waits on, and voided as before
      // so a rejection it ends on is still reported rather than swallowed.
      const settling = this.#routeSettledTurn(live, runtime);
      this.#settling.add(settling);
      void settling.finally(() => this.#settling.delete(settling));
    } else if (event.type === "turn_end") {
      // `settled` is the real end for pi; `turn_end` is kept because the other
      // adapters only emit that. Clear the manager guard only when the adapter
      // agrees it has stopped; pi remains streaming until `agent_end`.
      if (!live.runtime?.isStreaming) {
        live.promptPending = false;
        this.#clearRunMarker(live);
        if (live.readers === 0) this.#setUnread(live, true);
      }
      this.#setStatus(live, this.#reported(live));
    } else if (event.type === "text") {
      live.turnProducedOutput = true;
      if (live.recovery?.phase === "retrying") {
        live.recovery = undefined;
        this.#broadcast(live, { kind: "event", event: { type: "recovery", recovery: null } });
      }
      const origin = streamOrigin(live, runtime);
      const last = live.transcript.at(-1);
      if (last?.kind === "message" && last.role === "assistant") {
        live.transcript[live.transcript.length - 1] = { ...origin, ...last, text: last.text + event.delta };
      } else {
        live.transcript.push({ ...origin, kind: "message", role: "assistant", text: event.delta });
      }
    } else if (event.type === "thinking") {
      live.turnProducedOutput = true;
      if (live.recovery?.phase === "retrying") {
        live.recovery = undefined;
        this.#broadcast(live, { kind: "event", event: { type: "recovery", recovery: null } });
      }
      const origin = streamOrigin(live, runtime);
      const last = live.transcript.at(-1);
      if (last?.kind === "thinking") {
        live.transcript[live.transcript.length - 1] = { ...origin, ...last, text: last.text + event.delta };
      } else {
        live.transcript.push({ ...origin, kind: "thinking", text: event.delta });
      }
    } else if (event.type === "tool_start") {
      live.turnProducedOutput = true;
      if (live.recovery?.phase === "retrying") {
        live.recovery = undefined;
        this.#broadcast(live, { kind: "event", event: { type: "recovery", recovery: null } });
      }
      recordDiagnosticEvent({ area: "runtime", level: "info", action: "tool_start", summary: `Tool started: ${event.name}`, sessionId: live.record.id });
      live.transcript.push({
        ...streamOrigin(live, runtime),
        kind: "tool",
        id: event.id,
        name: event.name,
        ...(event.args !== undefined ? { args: event.args } : {}),
      });
    } else if (event.type === "tool_update" || event.type === "tool_end") {
      const index = live.transcript.findLastIndex((entry) => entry.kind === "tool" && entry.id === event.id);
      if (index >= 0) {
        const prior = live.transcript[index];
        if (prior?.kind === "tool") {
          live.transcript[index] = {
            ...streamOrigin(live, runtime),
            ...prior,
            ...(event.output !== undefined ? { output: event.output } : {}),
            // A codemode script's calls so far, or a tool's result details: what a newly attached view shows.
            ...(event.details !== undefined ? { details: event.details } : {}),
            ...(event.type === "tool_end" && event.failed !== undefined ? { failed: event.failed } : {}),
          };
        }
      }
    } else if (event.type === "queue_update") {
      const delivered = [
        ...removedQueueEntries(live.queue.steering, event.queue.steering),
        ...removedQueueEntries(live.queue.followUp, event.queue.followUp),
      ];
      live.queue = { steering: [...event.queue.steering], followUp: [...event.queue.followUp] };
      // PI removes a queued instruction immediately before processing it. Keep
      // that causal user turn visible during a slow model call and reconnect,
      // rather than waiting for final durable history at settlement.
      for (const text of delivered) {
        live.transcript.push({ kind: "message", role: "user", text });
      }
      if (delivered.length) {
        this.#broadcastTranscript(live);
      }
    } else if (event.type === "question") {
      live.questions.set(event.question.id, event.question);
      this.#setStatus(live, this.#reported(live));
      this.#publishQuestions(live);
    } else if (event.type === "recovery") {
      live.recovery = event.recovery ?? undefined;
    } else if (event.type === "notice") {
      recordDiagnosticEvent({ area: "runtime", level: event.level, action: "notice", summary: `Runtime reported a ${event.level} notice`, detail: event.message, sessionId: live.record.id });
    } else if (event.type === "error") {
      recordDiagnosticEvent({ area: "runtime", level: "error", action: "error", summary: "Runtime reported an error", detail: withOutput(event.message, event.output), sessionId: live.record.id });
      live.loggedRunError = event.message;
      live.transcript.push({ ...streamOrigin(live, runtime), kind: "error", message: event.message });
    }
    this.#broadcast(live, {
      kind: "event",
      event: event.type === "queue_update"
        ? { type: "queue_update", queue: this.#queueSnapshot(live) }
        : event.type === "error"
          // Process output stays in diagnostics; browsers get the message.
          ? { type: "error", message: event.message }
          : event,
    });
    if (refreshed || (event.type === "settled" && event.historyRefreshed !== false)) this.#broadcastTranscript(live);
    else if (event.type === "settled") this.#broadcastState(live);
  }

  async #routeSettledTurn(live: Live, runtime: RuntimeSession): Promise<void> {
    this.#progressRefresh(live.record.id, live.transcript);
    const retried = await this.#retryBackgroundWithFallback(live, runtime).catch(() => false);
    if (!retried) {
      if (live.readers === 0 && !live.recovery) this.#setUnread(live, true);
      await this.#queueGoalContinuation(live);
      // A stop HUI itself asked for (a leader's stuck run, a worker killed by its parent) or a background stop keeps the
      // queue for this settle, so the nudge or brief that follows lands first; an ordinary chat's Stop behaves as it
      // always has and lets its queue go on. A later message reaching the idle conversation always runs.
      const heldQueue = live.stopped === true && (live.stopCancelled === true || isBackgroundSession(live.record));
      const continued = heldQueue ? false : await this.#drainFollowUp(live);
      if (
        // A stopped run announces its stopped end even when messages stay queued behind it (they do not run: a stop is
        // not their turn), so whoever waits on the run hears it end.
        !continued && !live.recovery && this.#reported(live) === "idle" &&
        (live.followUps.length === 0 || live.stopped === true)
      ) this.#endRun(live, live.runFailed === true, "settled");
      // The settled turn is over even when a continuation, a recovery or an open question takes over from it.
      this.#resolveRunWaiters(live.record.id);
      this.#closeIfReleased(live);
    }
  }

  /** An active goal whose turn ended cleanly gets the next one from the queue. A stop, a failed run, a paused
   * recovery, an open question or input already waiting ends the pursuit here: the operator's next message picks it up.
   * HUI's supervisor (not this queue) drives an Autonomous session that stops, so one is left alone here. */
  async #queueGoalContinuation(live: Live): Promise<void> {
    if (live.runFailed || live.stopped || live.recovery?.phase === "paused" || live.questions.size || live.followUps.length || live.record.worker || live.autonomous) return;
    const text = await this.#goalContinuation(live.record.id).catch(() => undefined);
    if (!text || live.closed) return;
    live.followUps.push({ id: crypto.randomUUID(), text, mode: "followUp" });
    this.#broadcastQueue(live);
  }

  #closeIfReleased(live: Live): void {
    if (
      live.releaseWhenUnread && live.readers === 0 && !live.recovery && !this.#runInFlight(live) &&
      this.#live.get(live.record.id) === live
    ) {
      this.close(live.record.id);
    }
  }

  /** Closes a runtime a caller asked to release once it has nothing left to do, when a boot or an exit ended it. */
  #closeIfReleaseRequested(live: Live): void {
    if (live.releaseRequested === true) this.#closeIfReleased(live);
  }

  /** Background sessions (subagents, bots and Factory lane leaders) running on runtimes without Durable's request-level
   * resilience fail over stickily through the ordered fallback list instead of dying or reverting back to the failed
   * model. Interactive sessions never switch models silently; they offer a 1-click switch on the recovery banner
   * instead. */
  async #retryBackgroundWithFallback(live: Live, runtime: RuntimeSession): Promise<boolean> {
    const isBackground = isBackgroundSession(live.record);
    if (
      // A stopped run is not continued on another model: the operator (or HUI) stopped it.
      live.stopped === true ||
      !isBackground || live.closed || live.runtime !== runtime || live.fallbackAttempted || this.#compactionBlocks(live) ||
      live.turnProducedOutput || runtime.isStreaming ||
      live.transcript.at(-1)?.kind !== "error" || !runtime.setModel
    ) return false;
    const routes = (await this.#readSettings()).models;
    const current = runtime.currentModel?.();
    const currentRef = current ? `${current.provider}/${current.id}` : live.record.model ?? "";
    const candidates = [
      ...routes.fallbacks,
      ...(routes.fallback && !routes.fallbacks.includes(routes.fallback) ? [routes.fallback] : []),
      ...(routes.primary && currentRef !== routes.primary ? [routes.primary] : []),
    ];
    const nextRef = candidates.find((ref) => ref && ref !== currentRef && ref.indexOf("/") > 0);
    if (!nextRef) return false;
    const separator = nextRef.indexOf("/");
    live.fallbackAttempted = true;
    this.#broadcast(live, {
      kind: "event",
      event: { type: "notice", level: "warning", message: `Switched to ${nextRef} after ${currentRef || "model"} failed.`, recovery: true },
    });
    try {
      await runtime.setModel(nextRef.slice(0, separator), nextRef.slice(separator + 1));
      const switched = runtime.currentModel?.();
      if (switched) {
        await this.#save(live, { model: `${switched.provider}/${switched.id}` }, true).catch(() => {});
        this.#broadcast(live, { kind: "model", model: switched });
      }
      const thinking = runtime.currentThinking?.();
      if (thinking && thinking !== live.thinking) {
        live.thinking = thinking;
        this.#broadcast(live, { kind: "thinking", level: thinking });
      }
      live.promptPending = true;
      live.turnProducedOutput = false;
      this.#setStatus(live, "running");
      if (runtime.continueRun) {
        await runtime.continueRun();
      } else if (live.lastPrompt) {
        live.submissions += 1;
        try { await runtime.prompt(live.lastPrompt.text, live.lastPrompt.attachments); }
        finally { live.submissions -= 1; }
      } else {
        live.promptPending = false;
        this.#setStatus(live, this.#reported(live));
        return false;
      }
      return true;
    } catch (error) {
      live.promptPending = false;
      this.#setStatus(live, this.#reported(live));
      recordDiagnosticEvent({ area: "session", level: "error", action: "fallback_failed", summary: "Fallback retry failed", detail: failureDetail(error), sessionId: live.record.id });
      this.#broadcast(live, {
        kind: "event",
        event: { type: "error", message: error instanceof Error ? error.message : "The fallback model failed." },
      });
      return false;
    }
  }

  /** PI records a failed model call in its durable transcript instead of
   * emitting a runtime error, so the settled history is where it shows up. */
  #logRunFailure(live: Live): void {
    const last = live.transcript.at(-1);
    if (last?.kind !== "error" || last.message === live.loggedRunError) return;
    recordDiagnosticEvent({ area: "session", level: "error", action: "run_failed", summary: "Agent run ended with an error", detail: last.message, sessionId: live.record.id });
  }

  #onExit(live: Live, runtime: RuntimeSession, unreachable?: RuntimeUnreachableError): void {
    if (live.closed || live.runtime !== runtime) {
      return;
    }
    live.unsubscribe?.();
    live.unsubscribe = undefined;
    live.unsubscribeExit?.();
    live.unsubscribeExit = undefined;
    live.runtime = undefined;
    const midTurn = live.promptPending || live.turnStarted === true;
    live.promptPending = false;
    live.compaction = undefined;
    if (unreachable) {
      recordDiagnosticEvent({ area: "runtime", level: "warning", action: "unreachable", summary: "Lost the connection to the runtime's host", sessionId: live.record.id });
      // Streams stay open: the conversation goes on there and a reattach
      // brings its state back to them.
      this.#setStatus(live, unreachable.reconnecting ? "reconnecting" : "disconnected");
      return;
    }
    recordDiagnosticEvent({ area: "runtime", level: "error", action: "exit", summary: "Runtime process exited", sessionId: live.record.id });
    this.#setStatus(live, "error");
    if (midTurn) {
      live.runError = live.loggedRunError ?? lastTranscriptError(live.transcript);
      this.#endRun(live, true, "exited");
    }
    // The runtime is gone, so no run of it can end later.
    this.#resolveRunWaiters(live.record.id);
    this.#broadcast(live, { kind: "closed" });
    // A released background session whose runtime died has nothing left to wait on.
    this.#closeIfReleaseRequested(live);
    // Kept, not deleted: the session list still has to show that it failed, and
    // a later open replaces it with a fresh runtime.
  }

  #endRun(live: Live, failed: boolean, reason: "settled" | "exited"): void {
    const at = Date.now();
    const runToken = live.runToken ?? `r:0@${live.record.runStartedAt ?? new Date(at).toISOString()}`;
    // Only a failed run names an error: an older error entry in the transcript is not this run's failure.
    const error = failed ? (live.runError ?? live.loggedRunError ?? lastTranscriptError(live.transcript)) : undefined;
    const end: RunEnd = {
      id: live.record.id,
      failed,
      runToken,
      reason,
      autoResumePending: live.autoResumeTimer !== undefined,
      at,
      ...(live.runOrigin !== undefined ? { prompt: live.runOrigin } : {}),
      ...(live.stopped ? { stopped: true } : {}),
      ...(live.stopCancelled ? { cancelled: true } : {}),
      ...(error ? { error } : {}),
    };
    for (const listener of this.#runEnds) listener(end);
    this.#resolveRunWaiters(live.record.id);
  }

  #setStatus(live: Live, status: SessionStatus, session = true): void {
    if (live.status === status) {
      return;
    }
    live.status = status;
    this.#publishStatus(live, status, session);
  }

  #publishStatus(
    live: Live,
    status: SessionStatus,
    session = true,
    unread: boolean | undefined = live.record.unread ? true : undefined,
  ): void {
    if (session) this.#broadcast(live, { kind: "status", status });
    const update = { id: live.record.id, status, ...(unread !== undefined ? { unread } : {}) };
    for (const subscriber of this.#statusSubscribers) subscriber(update);
  }

  /** Retries a run that ended on a failure the next attempt can pass, so a
   * dropped connection recovers without the operator pressing Continue. */
  #scheduleAutoResume(live: Live): void {
    if (live.autoResumeTimer !== undefined) return;
    const last = live.transcript.findLast((entry) => entry.kind !== "compaction");
    const failure = last?.kind === "error" ? last.message : undefined;
    if (live.closed || live.stopped || live.followUps.length > 0) return;
    if (failure !== undefined ? !RETRYABLE_FAILURE.test(failure) : !retryableRunFailure(live.record)) return;
    if (failure !== undefined) this.#markRunFailure(live);
    const attempt = live.autoResumeAttempts ?? 0;
    const delay = this.#autoResumeDelays[attempt];
    if (delay === undefined) {
      recordDiagnosticEvent({ area: "session", level: "warning", action: "auto_resume_exhausted", summary: "Automatic retry of a failed run gave up", detail: failure, sessionId: live.record.id });
      return;
    }
    live.autoResumeAttempts = attempt + 1;
    live.autoResumeTimer = setTimeout(() => {
      live.autoResumeTimer = undefined;
      void this.#autoResume(live, failure);
    }, delay);
    live.autoResumeTimer.unref?.();
  }

  #cancelAutoResume(live: Live): void {
    if (live.autoResumeTimer !== undefined) clearTimeout(live.autoResumeTimer);
    live.autoResumeTimer = undefined;
  }

  async #autoResume(live: Live, failure?: string): Promise<void> {
    const id = live.record.id;
    if (live.closed || this.#live.get(id) !== live || live.status !== "idle") return;
    if (failure !== undefined) {
      const last = live.transcript.findLast((entry) => entry.kind !== "compaction");
      if (last?.kind !== "error" || last.message !== failure) return;
    }
    // The request the failed run was handling, restated the way Continue does it:
    // a failure leaves no error row in a stored transcript, so the session record
    // and the operator's own messages are what is left to go on.
    const original = live.record.runPrompt?.trim() || lastOperatorRequest(live.transcript);
    const message = interruptedRunPrompt(original);
    recordDiagnosticEvent({ area: "session", level: "info", action: "auto_resume", summary: "Retrying a run that ended on a recoverable failure", detail: failure, sessionId: id });
    try {
      await this.prompt(id, message, undefined, original || message);
    } catch (error) {
      recordDiagnosticEvent({ area: "session", level: "warning", action: "auto_resume_failed", summary: "Automatic retry of a failed run did not start", detail: failureDetail(error), sessionId: id });
    }
  }

  async #recoverInterrupted(live: Live): Promise<void> {
    const attempts = live.record.runRecoveryAttempts ?? 0;
    if (!live.record.runStartedAt || attempts >= MAX_AUTOMATIC_RECOVERY_ATTEMPTS) {
      if (live.record.runStartedAt) {
        recordDiagnosticEvent({ area: "session", level: "warning", action: "recovery_exhausted", summary: "Automatic restart recovery exhausted", sessionId: live.record.id });
      }
      return;
    }
    try {
      await this.#save(live, { runRecoveryAttempts: attempts + 1 });
      recordDiagnosticEvent({ area: "session", level: "info", action: "recovery_start", summary: "Continuing interrupted run after gateway restart", sessionId: live.record.id });
      await this.continueInterrupted(live.record.id, true);
    } catch (error) {
      recordDiagnosticEvent({ area: "session", level: "warning", action: "recovery_failed", summary: "Automatic restart recovery did not start", detail: failureDetail(error), sessionId: live.record.id });
      this.#broadcast(live, {
        kind: "event",
        event: {
          type: "error",
          message: error instanceof Error
            ? `Automatic recovery did not start: ${error.message}`
            : "Automatic recovery did not start.",
        },
      });
    }
  }

  #setUnread(live: Live, unread: boolean): void {
    if ((live.record.unread === true) === unread) return;
    const previous = live.record.unread;
    live.record = { ...live.record, unread: unread ? true : undefined };
    this.#publishStatus(live, this.#reported(live));
    void this.#save(live, { unread: unread ? true : undefined }, true).catch((error) => {
      live.record = { ...live.record, unread: previous };
      this.#publishStatus(live, this.#reported(live), true, previous === true);
      this.#broadcast(live, {
        kind: "event",
        event: {
          type: "error",
          message: error instanceof Error
            ? `HUI could not save the unread state: ${error.message}`
            : "HUI could not save the unread state.",
        },
      });
    });
  }

  /** Clear the in-memory marker immediately so the settled session is usable,
   * then durably clear it. A failed write restores recovery eligibility and is
   * surfaced on the stream instead of silently losing crash protection. */
  #clearRunMarker(live: Live): void {
    const runStartedAt = live.record.runStartedAt;
    if (!runStartedAt) return;
    const runPrompt = live.record.runPrompt;
    const runRecoveryAttempts = live.record.runRecoveryAttempts;
    live.record = { ...live.record, runStartedAt: undefined, runPrompt: undefined, runRecoveryAttempts: undefined };
    void this.#save(live, { runStartedAt: undefined, runPrompt: undefined, runRecoveryAttempts: undefined }, true).catch((error) => {
      live.record = { ...live.record, runStartedAt, runPrompt, runRecoveryAttempts };
      this.#broadcast(live, {
        kind: "event",
        event: {
          type: "error",
          message: error instanceof Error
            ? `The run finished, but HUI could not save its recovery state: ${error.message}`
            : "The run finished, but HUI could not save its recovery state.",
        },
      });
    });
  }

  /** Records that the last run ended on a failure worth retrying, so the next
   * gateway start or wake picks it up instead of leaving the session stopped. */
  #markRunFailure(live: Live): void {
    const runFailedAt = new Date().toISOString();
    live.record = { ...live.record, runFailedAt };
    void this.#save(live, { runFailedAt }).catch((error) => {
      live.record = { ...live.record, runFailedAt: undefined };
      recordDiagnosticEvent({ area: "session", level: "warning", action: "run_failure_unsaved", summary: "Could not record a failed run for a later retry", detail: failureDetail(error), sessionId: live.record.id });
    });
  }

  #broadcastState(live: Live): void {
    this.#send(live, { kind: "snapshot", snapshot: this.snapshot(live.record.id), transcriptUnchanged: true });
  }

  #broadcastTranscript(live: Live): SessionSnapshot {
    const snapshot = this.snapshot(live.record.id);
    this.#send(live, { kind: "snapshot", snapshot });
    return snapshot;
  }

  /** A snapshot goes through #broadcastState, or #broadcastTranscript when the transcript changed without an event. */
  #broadcast(live: Live, frame: Exclude<SessionStreamMessage, { kind: "snapshot" }>): void {
    this.#send(live, frame);
  }

  #send(live: Live, message: SessionStreamMessage): void {
    live.revision = ++this.#revisions;
    if (message.kind === "snapshot" && !message.transcriptUnchanged) this.#forgetRecent(live);
    else this.#remember(live, message);
    for (const subscriber of live.subscribers) {
      subscriber(message);
    }
  }

  /** Keeps a message for a page whose open answer is a little older: the log drops what a later message replaces,
   * and what is more than a minute old or beyond its cap. */
  #remember(live: Live, message: SessionStreamMessage): void {
    const replaced = replacedBy(message);
    if (replaced) live.recent = live.recent.filter((entry) => !replaced(entry.message));
    const at = Date.now();
    live.recent.push({ revision: live.revision, at, message: message.kind === "snapshot" ? { ...message, snapshot: { ...message.snapshot, transcript: [] } } : message });
    while (live.recent.length > MAX_RECENT_MESSAGES || live.recent[0]!.at < at - RECENT_MESSAGES_MS) live.recentSince = live.recent.shift()!.revision;
  }

  #forgetRecent(live: Live): void {
    live.recent = [];
    live.recentSince = live.revision;
  }

  #queueSnapshot(live: Live): RuntimeQueue {
    return {
      steering: [...live.queue.steering],
      followUp: [...live.queue.followUp, ...live.followUps.map((item) => item.text)],
      ...(live.followUps.length
        ? {
          items: live.followUps.map(({ id, text, mode, attachments }) => ({
            id, text, mode,
            ...(attachments?.length ? { attachments: attachments.map(queuedAttachment) } : {}),
          })),
        }
        : {}),
    };
  }

  #broadcastQueue(live: Live): void {
    this.#broadcast(live, {
      kind: "event",
      event: { type: "queue_update", queue: this.#queueSnapshot(live) },
    });
  }

  async #drainFollowUp(live: Live): Promise<boolean> {
    if (!live.followUps.length || this.#reported(live) !== "idle") return false;
    const item = live.followUps.shift()!;
    this.#broadcastQueue(live);
    try {
      await this.prompt(live.record.id, item.text, item.attachments);
      return true;
    } catch (error) {
      live.followUps.unshift(item);
      this.#broadcastQueue(live);
      recordDiagnosticEvent({ area: "session", level: "warning", action: "follow_up_failed", summary: "Queued message was not sent", detail: failureDetail(error), sessionId: live.record.id });
      this.#broadcast(live, {
        kind: "event",
        event: {
          type: "error",
          message: error instanceof Error ? error.message : "Could not send the queued message.",
        },
      });
      return false;
    }
  }

  /** Patches the newest record through the registry's serialized mutation
   * queue, preserving metadata written by overlapping HTTP requests. An
   * `optimistic` patch is in `live.record` already and stays there while its
   * write waits behind others (see `Live.unsaved`). */
  async #save(live: Live, patch: Partial<SessionRecord>, optimistic = false): Promise<void> {
    let saved: SessionRecord | undefined;
    if (optimistic) live.unsaved.add(patch);
    try {
      await this.#updateRegistry((sessions) => {
        const next = sessions.map((record) => {
          if (record.id !== live.record.id) {
            return record;
          }
          saved = { ...record, ...patch };
          return saved;
        });
        // `ensure` is public and useful in isolated runtime tests, so it may be
        // given a record not written by the HTTP layer. A closed boot is the one
        // case where appending would resurrect a deliberately deleted row.
        if (!saved && !live.closed && !this.#isDeleted(live.record.id)) {
          saved = { ...live.record, ...patch };
          next.push(saved);
        }
        return next;
      });
    } finally {
      // Not `.finally()` on the promise: that would resume callers a tick later.
      live.unsaved.delete(patch);
    }
    // If the row was deleted while pi booted, do not recreate it.
    if (saved) {
      live.record = this.#withUnsaved(live, saved);
    }
  }

  /** `record` with this process's changes whose writes are still queued. */
  #withUnsaved(live: Live, record: SessionRecord): SessionRecord {
    return live.unsaved.size ? Object.assign({ ...record }, ...live.unsaved) : record;
  }

  #isDeleted(id: string): boolean {
    const state = this.#deletions.get(id);
    return Boolean(state && (state.committed || state.pending.size > 0));
  }
}

/** One gateway per process: sessions outlive the window, so they cannot belong
 * to a plugin instance that gets recreated. */
export const liveSessions = new LiveSessions();
