/**
 * `ConversationController` owns the open conversation outside `hui-app.ts`: the session on screen, its transcript,
 * subagents, opening and connection state, with the request that opens it and the event stream that keeps it current;
 * the models it can switch to and the one it runs on, its context usage, thinking level, fast and Autonomous modes, with the
 * requests that change them and the once-per-selection model list request; the pending question with the focus it
 * returns to; the live compaction; and the copied-message mark. The shell reads its props and receives the stream's
 * frames that belong to the composer, the task suggestions and the sidebar.
 */
import type { LitElement, ReactiveController, ReactiveControllerHost } from "lit";
import { loadModels, openSession, setSessionAutonomous, setSessionFast, setSessionModel, setSessionThinking, subscribeSession, type AutonomousMode, type RuntimeCompaction, type RuntimeEvent, type RuntimeModel, type RuntimeQuestion, type RuntimeRecovery, type RuntimeUsage, type SessionConnection, type SessionStatus, type SessionStreamSnapshot, type SessionView, type SubagentTaskView, type TranscriptItem } from "../api/sessions.ts";
import { loadSessionModelMetric } from "../api/model-metrics.ts";
import type { ModelMetric } from "../api/schema/model-metrics.ts";
import { isGatewayUnavailable, GatewayHttpError } from "../api/request.ts";
import { OutdatedBuildError } from "../api/offline.ts";
import { forgetConversation, readSavedConversation, saveConversation, type SavedConversation } from "../lib/session/offline-store.ts";
import { writeClipboardText } from "../lib/clipboard.ts";
import { composerEditorFor } from "../lib/composer/editor.ts";
import { announceTurnEnd } from "../lib/session/turn-end.ts";
import { emptySessionPresentation, isCurrentSessionRequest, isSelectedSession, modelRequestMarkerAfterFailure, shouldRequestModels, streamingAfterEvent, streamingForStatus } from "../lib/session/ui-state.ts";
import { FINISHED_BATCH_VISIBLE_MS, isSubagentActive } from "../lib/subagent-activity.ts";
import { recordArtifactSummaries } from "../lib/artifacts-store.ts";
import { keepSentPreviews, normalizeTranscript, reduceTranscript } from "../lib/transcript-state.ts";
import type { HomeProps } from "../views/home.ts";

type ConversationDeps = {
  showError: (message: string) => void;
  refreshSessions: () => Promise<void>;
  paneCreating: () => boolean;
  paneCreationFailed: () => boolean;
  resetSession: () => void;
  connectionLost: () => void;
  adoptSnapshot: (snapshot: SessionStreamSnapshot) => void;
  adoptEvent: (event: RuntimeEvent) => void;
  statusChanged: (id: string, status: SessionStatus, interrupted: SessionView["interrupted"]) => void;
  flushLaunchPrompt: () => void;
};

type ConversationHost = ReactiveControllerHost & Pick<LitElement, "renderRoot">;

/** How long the gateway has to start answering each open attempt. A retry is given a longer window: a runtime
 * still booting is what the one before it usually ran into. */
const OPEN_HEADER_TIMEOUTS_MS = [5_000, 10_000, 20_000] as const;
/** How long the browser waits before each retry after a failed or unanswered open. */
const OPEN_RETRY_DELAYS_MS = [10_000, 30_000] as const;
/** A stalled gateway usually answers the next attempt, so navigating retries before asking for an error. */
const OPEN_ATTEMPTS = OPEN_HEADER_TIMEOUTS_MS.length;

/** A refusal stays refused; a request the gateway never answered may pass on the next attempt. A saved copy needs
 * no retry: it is already on screen and its stream owns the reconnection. */
function openFailureMayPass(error: unknown): boolean {
  if (error instanceof GatewayHttpError) return [502, 503, 504].includes(error.status);
  return isTimeoutFailure(error);
}

function isTimeoutFailure(error: unknown): boolean {
  if (error instanceof DOMException) return error.name === "TimeoutError";
  return error instanceof Error && error.cause !== undefined && error.cause !== error && isTimeoutFailure(error.cause);
}

/** Resolves after `ms`, or at once when the view was cancelled. */
function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

export class ConversationController implements ReactiveController {
  selected: SessionView | undefined;
  transcript: readonly TranscriptItem[] = [];
  subagents: readonly SubagentTaskView[] = [];
  opening = false;
  /** Why the selected session's open request failed; its view offers a retry. */
  openError = "";
  streaming = false;
  /** When a turn this page watched begin started, for its activity trail's live clock: absent while nothing runs, and
   * for a session that was already running when it opened, so a settled, idle or merely reopened row never reads the
   * wall clock. */
  turnStartedAt: number | undefined;
  /** `sessionId\0errorKey` of run errors the operator dismissed this page load. */
  dismissedRunErrors: ReadonlySet<string> = new Set();
  stopping = false;
  connection: SessionConnection = "live";
  /** Empty while the stream is live; otherwise a muted line saying why. */
  connectionNote = "";
  savedCopy: Pick<SavedConversation, "savedAt" | "truncated"> | undefined;
  copiedId = "";
  /** Models the open session can switch to, and the one it is running on. */
  models: readonly RuntimeModel[] = [];
  currentModel: RuntimeModel | undefined;
  usage: RuntimeUsage | undefined;
  /** HUI's latest completed model request for this session; absent before one completes. */
  modelMetric: ModelMetric | undefined;
  thinking = "medium";
  /** Fast mode; undefined while the runtime cannot change speed. */
  fast: boolean | undefined;
  /** The Autonomous mode the session runs in; undefined while it cannot carry one. */
  autonomousMode: AutonomousMode | undefined;
  question: RuntimeQuestion | undefined;
  compaction: RuntimeCompaction | undefined;
  recovery: RuntimeRecovery | undefined;
  readonly #host: ConversationHost;
  readonly #deps: ConversationDeps;
  /** Session whose model list has already been requested for this selection. */
  #modelsRequestedFor = "";
  #questionReturnFocus: HTMLElement | undefined;
  /** Ends the current event stream; replaced on every session switch. */
  #streamStop: (() => void) | undefined;
  /** Monotonic ownership token for open responses from the selected session. */
  #openRequestToken = 0;
  /** Increments when an event supersedes a pending metric read. */
  #metricGeneration = 0;
  /** The `at` of the sample a model switch hid: a snapshot or a read at or below it measured the model the session
   * has left, so it stays hidden until a request on the new one completes. The floor lives in this view and never
   * outlives it: `open()` resets it, so a reopened session adopts the store's sample again. */
  #metricHiddenAt = Number.NEGATIVE_INFINITY;
  #readAbort: AbortController | undefined;
  #subagentExpiryTimer: number | undefined;
  #frameUpdate: number | undefined;
  #copyTimer: number | undefined;
  #disconnected = false;

  constructor(host: ConversationHost, deps: ConversationDeps) {
    this.#host = host;
    this.#deps = deps;
    host.addController(this);
  }

  /** The one place the composer lock and its trail clock move together: the lock follows every frame that declares it,
   * and the clock is dropped the moment the turn settles. Nothing starts a clock here: a status frame or an open of a
   * session that was already running says a turn is live, never when it began, so its trail measures what it can instead
   * of counting from this page's load. Only `started` — a turn this page watched begin — stamps one. */
  #setStreaming(next: boolean, started = false): void {
    this.streaming = next;
    if (!next) {
      this.turnStartedAt = undefined;
      return;
    }
    if (started && this.turnStartedAt === undefined) this.turnStartedAt = Date.now();
  }

  /** The composer's way in: it reports the lock a submission settles on, and whether that submission starts a turn.
   * A send that starts one stamps the trail's clock once; a refused send drops it again through the same call. */
  setStreaming(next: boolean, options: { started?: boolean } = {}): void {
    this.#setStreaming(next, options.started === true);
  }

  hostConnected(): void {
    this.#disconnected = false;
  }

  hostDisconnected(): void {
    this.#disconnected = true;
    this.#openRequestToken += 1;
    this.#cancelRead();
    this.#streamStop?.();
    this.#streamStop = undefined;
    this.turnStartedAt = undefined;
    this.#clearSubagentExpiry();
    window.clearTimeout(this.#copyTimer);
    this.#copyTimer = undefined;
    this.opening = false;
    this.copiedId = "";
  }

  get streamOpen(): boolean {
    return this.#streamStop !== undefined;
  }

  /** Background rows use the lightweight status stream. A detailed stream is
   * also the server's read receipt, so it must exist only while chat is shown. */
  suspend(): void {
    this.#openRequestToken += 1;
    this.#cancelRead();
    this.#streamStop?.();
    this.#streamStop = undefined;
    this.opening = false;
    // No conversation is on screen: its lock and the clock that belongs to it go with it, so nothing off screen keeps
    // redrawing for a turn it no longer owns.
    this.#setStreaming(false);
    this.#host.requestUpdate();
  }

  clear(): void {
    // Invalidates an open response even if it resolves after the selection is
    // cleared and before another session is chosen.
    this.#openRequestToken += 1;
    this.#cancelRead();
    this.#streamStop?.();
    this.#streamStop = undefined;
    this.selected = undefined;
    const empty = emptySessionPresentation();
    this.transcript = empty.transcript;
    this.subagents = [];
    this.#clearSubagentExpiry();
    this.opening = empty.opening;
    this.openError = "";
    this.#setStreaming(empty.streaming);
    this.connectionNote = empty.connectionNote;
    this.savedCopy = undefined;
    this.resetModels();
    this.compaction = undefined;
    this.recovery = undefined;
    this.stopping = false;
    this.dropQuestion();
    this.connection = "live";
  }

  #cancelRead(): void {
    this.#readAbort?.abort();
    this.#readAbort = undefined;
  }

  /** Opens (starting a runtime if needed) and begins streaming. */
  async open(id: string): Promise<void> {
    const requestToken = ++this.#openRequestToken;
    this.#cancelRead();
    this.#streamStop?.();
    this.#streamStop = undefined;
    this.opening = true;
    this.openError = "";
    this.#setStreaming(false);
    this.transcript = [];
    this.subagents = [];
    this.connectionNote = "";
    this.savedCopy = undefined;
    this.connection = "reconnecting";
    this.resetModels();
    this.compaction = undefined;
    this.recovery = undefined;
    this.#deps.resetSession();
    this.#host.requestUpdate();
    // Nothing to open until the gateway has created the worktree session.
    if (this.#deps.paneCreating() || this.#deps.paneCreationFailed()) {
      if (this.#deps.paneCreationFailed() && this.selected) this.selected = { ...this.selected, status: "error" };
      this.opening = false;
      return;
    }
    const abort = new AbortController();
    this.#readAbort = abort;
    let settled = false;
    const saved = readSavedConversation(id);
    void saved.then((copy) => {
      if (!settled && copy && isCurrentSessionRequest(id, this.selected?.id, requestToken, this.#openRequestToken)) this.#showSaved(copy);
    });
    try {
      const opened = await this.#openWithRetry(id, abort.signal, () =>
        isCurrentSessionRequest(id, this.selected?.id, requestToken, this.#openRequestToken));
      settled = true;
      if (!isCurrentSessionRequest(id, this.selected?.id, requestToken, this.#openRequestToken)) return;
      this.savedCopy = undefined;
      this.connectionNote = "";
      this.selected = opened.session;
      this.applySnapshot(opened.snapshot, true);
      this.thinking = opened.snapshot.thinking ?? opened.session.thinking ?? "medium";
      this.#setStreaming(streamingForStatus(opened.session.status));
      this.connection = "live";
      this.#startStream(id, opened.revision);
      this.requestModelsWhenReady(id, opened.session.status);
    } catch (error) {
      settled = true;
      this.connectionNote = "";
      const copy = await readSavedConversation(id);
      if (isCurrentSessionRequest(id, this.selected?.id, requestToken, this.#openRequestToken)) {
        if (error instanceof OutdatedBuildError) {
          if (copy) this.#showSaved(copy);
          this.connection = "outdated";
          this.connectionNote = error.message;
        } else if (copy && isGatewayUnavailable(error)) {
          this.#showSaved(copy);
          this.#startStream(id);
        } else {
          this.savedCopy = undefined;
          this.transcript = [];
          this.connection = "stopped";
          this.openError = error instanceof Error ? error.message : "Could not open that session.";
        }
      }
    } finally {
      if (this.#readAbort === abort) this.#readAbort = undefined;
      if (isCurrentSessionRequest(id, this.selected?.id, requestToken, this.#openRequestToken)) {
        this.opening = false;
        this.#host.requestUpdate();
        this.#deps.flushLaunchPrompt();
      }
    }
  }

  /** Opens the session, retrying an answer the gateway never gave or a transient server failure. A refusal, a
   * cancelled view or a session that is no longer selected stops at once. */
  async #openWithRetry(
    id: string,
    signal: AbortSignal,
    current: () => boolean,
  ): Promise<Awaited<ReturnType<typeof openSession>>> {
    for (let attempt = 1; ; attempt += 1) {
      const headerTimeoutMs = OPEN_HEADER_TIMEOUTS_MS[attempt - 1] ?? OPEN_HEADER_TIMEOUTS_MS.at(-1)!;
      try {
        return await openSession(id, signal, headerTimeoutMs);
      } catch (error) {
        if (signal.aborted || !current() || attempt >= OPEN_ATTEMPTS || this.savedCopy || !openFailureMayPass(error)) throw error;
        const delay = OPEN_RETRY_DELAYS_MS[attempt - 1] ?? OPEN_RETRY_DELAYS_MS.at(-1)!;
        this.connectionNote = `HUI did not answer. Trying again in ${Math.round(delay / 1_000)} seconds…`;
        this.#host.requestUpdate();
        await waitForRetry(delay, signal);
        // A cached copy that arrived during the wait is already on screen; its stream owns the reconnection.
        if (signal.aborted || !current() || this.savedCopy) throw error;
        // The next attempt is in flight: the skeleton's own "Loading the conversation…" says so again.
        this.connectionNote = "";
        this.#host.requestUpdate();
      }
    }
  }

  #showSaved(copy: SavedConversation): void {
    this.selected = copy.session;
    this.transcript = normalizeTranscript(copy.transcript);
    this.savedCopy = { savedAt: copy.savedAt, truncated: copy.truncated };
    this.connection = "saved";
    this.connectionNote = "Reconnecting; your draft stays on this device.";
    this.opening = false;
    this.#setStreaming(false);
    this.question = undefined;
    this.#host.requestUpdate();
  }

  forgetSaved = async (): Promise<void> => {
    await forgetConversation();
    if (this.savedCopy) this.transcript = [];
    this.savedCopy = undefined;
    this.connectionNote = "Saved conversations removed from this device. Your draft is unchanged.";
    this.#host.requestUpdate();
    await this.#deps.refreshSessions();
  };

  /** The one rule for every carrier of the session's last request: the sample the page holds only ever moves forward,
   * so a snapshot that repeats an old measurement never undoes a newer one and a model switch's floor keeps the
   * previous model's sample gone. Answers whether it moved the sample it holds. */
  #adoptMetric(metric: ModelMetric | undefined): boolean {
    if (!metric || metric.at <= this.#metricHiddenAt) return false;
    if (this.modelMetric && metric.at <= this.modelMetric.at) return false;
    this.modelMetric = metric;
    return true;
  }

  #loadMetric(id: string): Promise<void> {
    const generation = ++this.#metricGeneration;
    return loadSessionModelMetric(id)
      .then(({ metric }) => {
        if (generation !== this.#metricGeneration || this.selected?.id !== id) return;
        if (this.#adoptMetric(metric)) this.#host.requestUpdate();
      })
      .catch(() => {
        // Metrics are a convenience: an unavailable history never blocks the conversation.
      });
  }

  #startStream(id: string, heldRevision?: number): void {
    // An older attempt may have installed a stream while a newer open request
    // was pending. Replacing it is an ownership transfer, so close it first.
    this.#streamStop?.();
    void this.#loadMetric(id);
    const requestToken = this.#openRequestToken;
    const current = () => isCurrentSessionRequest(id, this.selected?.id, requestToken, this.#openRequestToken);
    this.#streamStop = subscribeSession(id, {
      onSnapshot: (snapshot) => {
        if (current()) this.applySnapshot(snapshot);
      },
      onTranscript: (entries) => {
        if (current()) {
          this.transcript = normalizeTranscript(entries);
          if (this.selected) void saveConversation(this.selected, entries);
          this.#host.requestUpdate();
        }
      },
      onEvent: (event) => {
        if (current()) {
          this.#applyEvent(event);
        }
      },
      onStatus: (status) => {
        if (current()) {
          this.#setStatus(status);
        }
      },
      onModel: (model) => {
        if (current()) {
          this.currentModel = model;
          this.#host.requestUpdate();
        }
      },
      onThinking: (level) => {
        if (current()) {
          this.thinking = level;
          this.#host.requestUpdate();
        }
      },
      onFast: (fast) => {
        if (current()) {
          this.fast = fast;
          this.#host.requestUpdate();
        }
      },
      onAutonomous: (mode) => {
        if (current()) {
          this.autonomousMode = mode;
          this.#host.requestUpdate();
        }
      },
      onConnection: (state, detail) => {
        if (!current()) {
          return;
        }
        this.connection = state === "reconnecting" && this.savedCopy ? "saved" : state;
        if (state !== "live") {
          this.#deps.connectionLost();
          this.dropQuestion();
        }
        if (state === "live") this.savedCopy = undefined;
        this.connectionNote = state === "live" ? "" : detail || (this.savedCopy ? "Reconnecting; your draft stays on this device." : "Reconnecting…");
        if (state === "stopped" || state === "outdated") {
          this.#setStreaming(false);
          if (state === "stopped" && this.savedCopy) {
            this.savedCopy = undefined;
            this.transcript = [];
          }
        }
        this.#host.requestUpdate();
      },
    }, heldRevision);
  }

  applySnapshot(snapshot: SessionStreamSnapshot, initial = false): void {
    if (snapshot.transcript) {
      if (this.selected) void saveConversation(this.selected, snapshot.transcript);
      this.transcript = keepSentPreviews(normalizeTranscript(snapshot.transcript, {
        streaming: streamingForStatus(snapshot.status),
      }), this.transcript);
    }
    const previousTasks = this.subagents.map((task) => `${task.sessionId}:${task.status}:${task.updatedAt}`).join("|");
    this.subagents = snapshot.subagents ?? [];
    this.#scheduleSubagentExpiry();
    const nextTasks = this.subagents.map((task) => `${task.sessionId}:${task.status}:${task.updatedAt}`).join("|");
    this.#deps.adoptSnapshot(snapshot);
    if (!initial && previousTasks !== nextTasks) void this.#deps.refreshSessions();
    this.adoptSnapshot(snapshot);
    this.#setStatus(snapshot.status);
  }

  #requestFrameUpdate(): void {
    if (this.#frameUpdate !== undefined) return;
    const update = () => { this.#frameUpdate = undefined; this.#host.requestUpdate(); };
    this.#frameUpdate = requestAnimationFrame(update);
  }

  #clearSubagentExpiry(): void {
    if (this.#subagentExpiryTimer !== undefined) window.clearTimeout(this.#subagentExpiryTimer);
    this.#subagentExpiryTimer = undefined;
  }

  /** OpenClaw keeps a finished batch of subagents visible for a while. Schedule
   * the render that removes it even if the session stays idle. */
  #scheduleSubagentExpiry(): void {
    this.#clearSubagentExpiry();
    const now = Date.now();
    const nextExpiry = this.subagents
      .filter((task) => !isSubagentActive(task.status))
      .map((task) => Date.parse(task.endedAt ?? task.updatedAt) + FINISHED_BATCH_VISIBLE_MS)
      .filter((expiry) => Number.isFinite(expiry) && expiry > now)
      .sort((a, b) => a - b)[0];
    if (nextExpiry === undefined) return;
    this.#subagentExpiryTimer = window.setTimeout(() => {
      this.#subagentExpiryTimer = undefined;
      this.#host.requestUpdate();
      this.#scheduleSubagentExpiry();
    }, nextExpiry - now + 16);
  }

  #applyEvent(event: RuntimeEvent): void {
    this.#deps.adoptEvent(event);
    if (event.type === "question") {
      // Another one waits for the snapshot after the open one is answered.
      if (!this.question) this.showQuestion(event.question);
      return;
    }
    if (event.type === "thinking_level") {
      this.thinking = event.level;
      this.#host.requestUpdate();
      return;
    }
    if (event.type === "model_metric") {
      this.#metricGeneration++;
      this.modelMetric = event.metric;
      this.#host.requestUpdate();
      return;
    }
    // Views of what the agent may have changed (the Files view) refresh once its turn is over.
    if (event.type === "settled" && this.selected) announceTurnEnd(this.selected.id);
    switch (event.type) {
      case "text":
      case "thinking":
      case "tool_start":
      case "tool_update":
      case "tool_end":
      case "error":
        // The rows this event writes are attributed to the model and effort in use as it arrives.
        this.transcript = reduceTranscript(this.transcript, event, {
          ...(this.currentModel ? { model: `${this.currentModel.provider}/${this.currentModel.id}` } : {}),
          ...(this.thinking ? { thinkingLevel: this.thinking } : {}),
        });
        break;
      case "turn_start":
        // The one frame that reports a turn beginning on this page: it stamps the trail's clock.
        this.#setStreaming(streamingAfterEvent(this.streaming, event.type), true);
        if (this.compaction?.status !== "running") this.compaction = undefined;
        break;
      case "compaction_start":
        this.compaction = {
          status: "running",
          reason: event.reason,
          ...(event.blocking === false ? { blocking: false as const } : {}),
          ...(event.background ? { background: true as const } : {}),
        };
        break;
      case "compaction_end":
        // A written summary arrives with the refreshed history as a marker.
        this.compaction = event.outcome === "done" ? undefined
          : { status: event.outcome, reason: event.reason, ...(event.message ? { message: event.message } : {}) };
        break;
      case "recovery":
        this.recovery = event.recovery ?? undefined;
        break;
      case "turn_end":
        // pi emits turn_end before agent_end. The following status frame is
        // authoritative; unlocking here would accept a prompt PI still rejects.
        this.#setStreaming(streamingAfterEvent(this.streaming, event.type));
        break;
      case "settled":
        // `settled` explains why the next status may become idle, but the
        // status SSE remains the single authority that unlocks the composer.
        this.#setStreaming(streamingAfterEvent(this.streaming, event.type));
        break;
    }
    if (event.type === "text" || event.type === "thinking" || event.type === "tool_update") this.#requestFrameUpdate();
    else this.#host.requestUpdate();
  }

  #setStatus(status: SessionStatus): void {
    if (!this.selected) {
      return;
    }
    const id = this.selected.id;
    const interrupted = status === "running" || status === "waiting"
      ? undefined
      : this.selected.interrupted;
    this.selected = { ...this.selected, status, interrupted };
    // The stream is the source of truth for a resumed or reconnected session,
    // so the composer lock follows the status rather than only turn events.
    this.#setStreaming(streamingForStatus(status));
    if (status !== "running" && status !== "waiting") this.stopping = false;
    this.#host.requestUpdate();
    this.requestModelsWhenReady(id, status);
    this.#deps.statusChanged(id, status, interrupted);
  }

  copy = (text: string, id: string): Promise<boolean> => {
    return writeClipboardText(text).then((copied) => {
      if (!copied) throw new Error("Clipboard write failed");
      if (this.#disconnected) return true;
      this.copiedId = id;
      this.#host.requestUpdate();
      if (this.#copyTimer !== undefined) window.clearTimeout(this.#copyTimer);
      this.#copyTimer = window.setTimeout(() => {
        this.copiedId = "";
        this.#host.requestUpdate();
      }, 1_500);
      return true;
    }).catch(() => {
      this.#deps.showError("Could not copy to the clipboard.");
      return false;
    });
  };

  select(session: SessionView | undefined): void {
    this.selected = session;
    this.#host.requestUpdate();
  }

  resetModels(): void {
    this.models = [];
    this.currentModel = undefined;
    this.usage = undefined;
    this.modelMetric = undefined;
    this.#metricHiddenAt = Number.NEGATIVE_INFINITY;
    this.#metricGeneration++;
    this.#modelsRequestedFor = "";
  }

  adoptSnapshot(snapshot: SessionStreamSnapshot): void {
    // The open question stays while it is pending, whatever else arrives meanwhile.
    const question = snapshot.questions.find(({ id }) => id === this.question?.id) ?? snapshot.questions[0];
    if (question) this.showQuestion(question);
    else if (this.question) {
      this.question = undefined;
      this.restoreQuestionFocus();
    }
    if (this.selected) recordArtifactSummaries(this.selected.id, snapshot.artifacts);
    if (snapshot.model) this.currentModel = snapshot.model;
    this.usage = snapshot.usage;
    this.compaction = snapshot.compaction;
    this.recovery = snapshot.recovery;
    // A snapshot is another carrier of the last request, never a newer one: it only moves the sample forward.
    this.#adoptMetric(snapshot.modelMetric);
    if (snapshot.thinking) this.thinking = snapshot.thinking;
    this.fast = snapshot.fast;
    this.autonomousMode = snapshot.autonomousMode ?? (snapshot.autonomous === undefined ? undefined : snapshot.autonomous ? "autonomous" : "off");
    this.#host.requestUpdate();
  }

  showQuestion(question: RuntimeQuestion): void {
    // Every snapshot re-sends the open question: keep it, and the operator's focus in it.
    if (this.question?.id === question.id) return;
    // What had focus before the card opened is the fallback; the composer is where the answer returns to, and the rich
    // editor is not a textarea, so it is reached through its own control rather than a selector over the DOM.
    if (!this.question) {
      this.#questionReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    }
    this.question = question;
    this.#host.requestUpdate();
  }

  restoreQuestionFocus(): void {
    const target = this.#questionReturnFocus;
    this.#questionReturnFocus = undefined;
    void this.#host.updateComplete.then(() => {
      const host = this.#host.renderRoot.querySelector?.("[data-composer-editor]");
      const editor = host instanceof HTMLElement ? composerEditorFor(host) : undefined;
      if (editor) {
        editor.focus();
        return;
      }
      if (target?.isConnected) target.focus();
    });
  }

  dropQuestion(): void {
    this.question = undefined;
    this.#questionReturnFocus = undefined;
    this.#host.requestUpdate();
  }

  /**
   * Models are listed only for the session on screen, and only once it has a
   * runtime: asking a tool that has not booted returns nothing useful.
   */
  requestModelsWhenReady(id: string, status: SessionStatus): void {
    if (!shouldRequestModels(id, status, this.#modelsRequestedFor)) {
      return;
    }
    // Claim this session before the request starts. Repeated idle frames are
    // common during reconnects and must not fan out duplicate requests.
    this.#modelsRequestedFor = id;
    void loadModels(id)
      .then((models) => {
        if (this.selected?.id === id) {
          this.models = models;
          this.#host.requestUpdate();
        }
      })
      .catch(() => {
        // A transient failure can retry on a later ready status/reconnect, but
        // a late failure from a deselected session cannot touch the new gate.
        this.#modelsRequestedFor = modelRequestMarkerAfterFailure(
          this.#modelsRequestedFor,
          id,
          this.selected?.id,
        );
      });
  }

  #selectModel = (provider: string, modelId: string) => {
    const session = this.selected;
    if (!session || this.connection !== "live") return;
    void setSessionModel(session.id, provider, modelId)
      .then((model) => {
        if (!isSelectedSession(session.id, this.selected?.id)) {
          return;
        }
        if (model) {
          this.currentModel = model;
          // The last request was measured on the model the session just left: hide it until a request on this one
          // completes, and keep a snapshot still carrying it from bringing it back. The floor holds only while this
          // view does, so reopening the session resets it and adopts the store's sample again.
          if (this.modelMetric) this.#metricHiddenAt = Math.max(this.#metricHiddenAt, this.modelMetric.at);
          this.modelMetric = undefined;
          this.#metricGeneration++;
          this.#host.requestUpdate();
        }
        // The record now carries the choice, so the sidebar reflects it too.
        return this.#deps.refreshSessions();
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.selected?.id)) {
          return;
        }
        this.#deps.showError(error instanceof Error ? error.message : "Could not switch model.");
      });
  };

  #selectThinking = (level: string) => {
    const session = this.selected;
    if (!session || this.connection !== "live") return;
    void setSessionThinking(session.id, level)
      .then((authoritative) => {
        if (isSelectedSession(session.id, this.selected?.id)) {
          this.thinking = authoritative;
          this.#host.requestUpdate();
        }
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.selected?.id)) return;
        // The backend broadcasts either the compensated level or the live
        // divergent level. Never overwrite that authoritative SSE state with
        // this request's stale optimistic value.
        this.#deps.showError(error instanceof Error ? error.message : "Could not switch thinking level.");
      });
  };

  #selectFast = (fast: boolean) => {
    const session = this.selected;
    if (!session || this.connection !== "live") return;
    void setSessionFast(session.id, fast)
      .then((authoritative) => {
        if (isSelectedSession(session.id, this.selected?.id)) {
          this.fast = authoritative;
          this.#host.requestUpdate();
        }
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.selected?.id)) return;
        // The gateway broadcasts the speed the session kept.
        this.#deps.showError(error instanceof Error ? error.message : "Could not change the speed.");
      });
  };

  #selectAutonomous = (mode: AutonomousMode) => {
    const session = this.selected;
    if (!session || this.streaming || this.connection !== "live") return;
    void setSessionAutonomous(session.id, mode)
      .then((authoritative) => {
        if (isSelectedSession(session.id, this.selected?.id)) {
          this.autonomousMode = authoritative;
          this.#host.requestUpdate();
        }
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.selected?.id)) return;
        // The gateway broadcasts the mode the session kept.
        this.#deps.showError(error instanceof Error ? error.message : "Could not change the mode.");
      });
  };

  props(): Pick<HomeProps, "thinking" | "fast" | "autonomousMode" | "models" | "currentModel" | "usage" | "modelMetric" | "onSelectModel" | "onSelectThinking" | "onSelectFast" | "onSelectAutonomous"> {
    return {
      thinking: this.thinking,
      ...(this.fast === undefined ? {} : { fast: this.fast }),
      ...(this.autonomousMode === undefined ? {} : { autonomousMode: this.autonomousMode }),
      models: this.models,
      currentModel: this.currentModel,
      usage: this.usage,
      modelMetric: this.modelMetric,
      onSelectModel: this.#selectModel,
      onSelectThinking: this.#selectThinking,
      onSelectFast: this.#selectFast,
      onSelectAutonomous: this.#selectAutonomous,
    };
  }
}
