/**
 * Owns the Software Factory page's state: the Control Room's snapshot (`GET /__hui/factory/state`) and the poll behind
 * it, the project filter, the Archive search over the closed lanes, the selected lane and its detail, answering
 * Decision Inbox cards, the operator's controls on a lane, pending drafts (reviewing one into the confirmation dialog
 * and dismissing one), follow-ups, the outcome aggregate the Control Room's Outcomes section draws, the Send to Factory
 * flow of an ordinary session, General Chief, the Agent Crew and project memory of the sidebar, and the pipelines,
 * worker pools and worker selection of the settings it reads.
 *
 * Dormancy. The whole controller is behind two gates: `enabled()` (Settings → Labs holds `labs.factory`) and `shown()`
 * (the Factory page is in front). While either is false, `start`, `refresh` and every action issue no request at all and
 * no timer is left running, so a Factory nobody turned on or nobody is looking at costs nothing.
 *
 * Polling. One read is in flight at a time and the next timer is scheduled only after the previous read settles, so a
 * gateway that is slow to answer is never asked twice and a reader on a phone over a slow link is never queued behind
 * itself. A snapshot is assigned — and the host asked to redraw — only when its `revision` or its content changed; an
 * unchanged poll redraws nothing. The lane in front rides that same poll: its detail is read again only when the
 * snapshot's revision moved, while the liveness its summary carries (`working`, `lastActivityAt`, `waitingOn`) is
 * merged into it and its worker sessions are read on every poll — a worker a leader spawns moves no revision — each
 * on its own abort controller so an answer for a lane the operator left is dropped, and a list that did not change
 * redraws nothing. A full lane merged from an action, an answer or a lane detail read bumps a lane-state generation,
 * so a poll or detail read that started before it cannot overwrite the fresher lane with older liveness. A failed
 * read keeps the last snapshot with `stateError` until one succeeds, and still schedules the next poll while the
 * controller stays enabled and shown; a failed worker read keeps the workers last known. `stop()` and
 * `hostDisconnected()` clear the timer and abort the reads in flight, whose rejections are then ignored rather than
 * reported as errors. The outcome aggregate rides the same rhythm: it is read once per ledger revision, project filter
 * and loaded flag, so an unchanged poll asks nothing for it and a filter change asks once.
 *
 * Actions. One action at a time per lane (`busyLaneIds`) and per card (`busyDecisionIds`, `answeringIds`), each
 * action's failure kept in `actionError` and its outcome in `actionNotice`. Answering a card whose option names a
 * GitHub step reports in the same banner that the approval is the lane's to perform and what GitHub reports for the
 * pull request, or why GitHub could not be read. A `worktree-risk` refusal of an answer reloads the lane's cards and focuses the guard
 * card the refusal raised, saying in the notice that the card below decides what happens to the work; every other
 * failure stays the alert. Closing a lane is asked for in one dialog
 * the controller owns (`closeDialog`, `closePending`): it names the lane before anything is sent, keeps the worktree
 * guard's refusal up when the guard is what refused (`closeWorktreeRisk`), writing it as the readable lines
 * `worktreeRiskLines` composes and offering the forced close there. The Quick Task form's launch keeps its own refusal
 * (`quickTaskError`) and its in-flight flag (`quickTaskPending`), so a lane that could not start says why once, in the
 * form, and the page's action banner never repeats it. Every write the gateway answers with lane or card records is
 * merged into the lists the poll fills, so the page never shows a stale lane while waiting for the next read.
 *
 * Dismissing a follow-up keeps it on the Follow-ups card (`followupDismissedId`) dimmed in the slot it was dismissed
 * from, until the operator moves to another follow-up or reads the Control Room again: the card draws one follow-up at
 * a time, so dropping it at once collapsed the card under the cursor and shifted every section under it. The card's own
 * dimmed state is that action's answer, so discarding it raises no banner of its own.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import {
  answerFactoryDecision, assignFactoryFollowup, closeFactoryLane, closeWorktreeRisk, compileFactoryDraftSpec,
  createFactoryLane, dismissFactoryDraft, dismissFactoryFollowup, ensureFactoryChief, fetchFactoryCrew,
  fetchFactoryDraft, fetchFactoryLane, fetchFactoryLaneWorkers, fetchFactoryMemory, fetchFactoryOutcomes,
  fetchFactoryPipelines,
  fetchFactoryState, fetchFactoryWorkerPools, pauseFactoryLane, promoteFactoryFollowup, resumeFactoryLane,
  saveFactoryWorkerPools, selectFactoryWorker, steerFactoryLane, takeoverFactoryLane,
  type FactoryAnswerOptions,
} from "../api/factory.ts";
import { GatewayHttpError } from "../api/gateway-error.ts";
import type {
  FactoryAnswerDecisionRequest, FactoryAnswerDecisionResponse, FactoryArtifact, FactoryAssignFollowupRequest, FactoryChiefResponse,
  FactoryCloseLaneResponse, FactoryCounts, FactoryCreateLaneRequest, FactoryCrewResponse,
  FactoryDecision, FactoryDecisionActionOutcome, FactoryDecisionAnswerEntry, FactoryDraftResponse, FactoryDraftSummary, FactoryFollowup, FactoryFollowupAssignResponse,
  FactoryFollowupResponse, FactoryLane, FactoryLaneCreateResponse, FactoryLaneResponse, FactoryLaneSteerResponse,
  FactoryLaneSuggestion, FactoryLaneSummary, FactoryLaneTakeoverResponse, FactoryLaneWorker, FactoryOutcomesResponse, FactoryPipelineInfo,
  FactoryProjectMemoryResponse,
  FactoryStateResponse, FactoryWorkerPool, FactoryWorkerSelection,
} from "../api/schema/factory.ts";
import { answerDecisionPayload, laneSummaryOf, worktreeRiskLines } from "../lib/factory/control-room.ts";
import type { FactoryCloseDialogState } from "../components/factory-close-dialog.ts";
import type { FactoryPipelineQuery } from "../lib/factory/pipeline-query.ts";
import {
  EMPTY_SEND_FORM, formFromDraft, formFromDraftSpec, laneRequestFromSendForm, sendFailedNotice, sendLaunchedNotice,
  undoSendForm, updateSendForm, validateSendForm,
  type SendForm, type SendNotice, type SendPhase,
} from "../lib/factory/send-to-factory.ts";

export const FACTORY_POLL_MS = 5_000;

/** The sidebar's two views: General Chief with Agent Crew, and 1-Prompt Quick Task. */
export type FactorySidebarView = "chief" | "quick";

/** What answering one card offers: the structured answers, the option picked, words, or any of them. */
export type DecisionAnswer = { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] };

/** Every request the controller makes, injectable so a test drives the real state machine with no gateway. */
export type FactoryControllerDeps = {
  fetchState: (signal?: AbortSignal) => Promise<FactoryStateResponse>;
  fetchLane: (id: string, signal?: AbortSignal) => Promise<FactoryLaneResponse>;
  createLane: (request: FactoryCreateLaneRequest) => Promise<FactoryLaneCreateResponse>;
  closeLane: (id: string, request?: { force?: boolean }) => Promise<FactoryCloseLaneResponse>;
  pauseLane: (id: string) => Promise<FactoryLaneResponse>;
  resumeLane: (id: string) => Promise<FactoryLaneResponse>;
  steerLane: (id: string, request: { text: string }) => Promise<FactoryLaneSteerResponse>;
  takeoverLane: (id: string, request?: { sessionId?: string }) => Promise<FactoryLaneTakeoverResponse>;
  /** The worker sessions a lane still has at work: the node subagents its leader spawned. */
  fetchLaneWorkers: (id: string, signal?: AbortSignal) => Promise<{ workers: FactoryLaneWorker[] }>;
  answerDecision: (id: string, request: FactoryAnswerDecisionRequest, options?: FactoryAnswerOptions) => Promise<FactoryAnswerDecisionResponse>;
  compileDraftSpec: (request: { sessionId: string }) => Promise<{ title: string; spec: string; group?: string }>;
  fetchDraft: (id: string, signal?: AbortSignal) => Promise<FactoryDraftResponse>;
  dismissDraft: (id: string) => Promise<FactoryDraftResponse>;
  promoteFollowup: (id: string) => Promise<FactoryFollowupResponse>;
  dismissFollowup: (id: string) => Promise<FactoryFollowupResponse>;
  assignFollowup: (id: string, request?: FactoryAssignFollowupRequest) => Promise<FactoryFollowupAssignResponse>;
  fetchPipelines: (query?: { cwd?: string; group?: string }, signal?: AbortSignal) => Promise<{ pipelines: FactoryPipelineInfo[] }>;
  fetchPools: (signal?: AbortSignal) => Promise<{ pools: FactoryWorkerPool[] }>;
  savePools: (request: { pools: FactoryWorkerPool[] }) => Promise<{ pools: FactoryWorkerPool[] }>;
  selectWorker: (request?: { pool?: string; pipeline?: string; group?: string; cwd?: string }) => Promise<FactoryWorkerSelection>;
  ensureChief: () => Promise<FactoryChiefResponse>;
  fetchCrew: (signal?: AbortSignal) => Promise<FactoryCrewResponse>;
  fetchMemory: (repo: string, signal?: AbortSignal) => Promise<FactoryProjectMemoryResponse>;
  /** The outcome aggregate over the ledger the Control Room's Outcomes section draws; `group` narrows it. */
  fetchOutcomes: (group?: string, signal?: AbortSignal) => Promise<FactoryOutcomesResponse>;
};

const MESSAGE = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether a read stopped because the controller aborted it, which is not a failure to show the operator. */
const aborted = (signal: AbortSignal, error: unknown): boolean =>
  signal.aborted || (error instanceof DOMException && error.name === "AbortError");

/** Whether two worker-session lists say the same thing, so a poll that answered the workers already shown redraws
 * nothing. */
function sameWorkers(one: readonly FactoryLaneWorker[], other: readonly FactoryLaneWorker[]): boolean {
  if (one.length !== other.length) return false;
  return one.every((worker, index) => {
    const each = other[index];
    return each !== undefined && worker.id === each.id && worker.title === each.title &&
      worker.status === each.status && worker.updatedAt === each.updatedAt;
  });
}

/** A request id the gateway can deduplicate an answer on; an identifier only, so the platform's own is enough. */
const requestId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `factory-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** One card's request id, kept with the answer it was sent for: the same answer resends it, another gets its own. */
type AnswerRequest = { key: string; requestId: string };

export type FactoryNewLanePrefill = {
  title?: string;
  spec?: string;
  group?: string;
  cwd?: string;
  /** The pending suggestion the modal was opened from: the lane request names it, so its card leaves the session. */
  suggestion?: FactoryLaneSuggestion;
};

const FACTORY_SIDEBAR_WIDTH_KEY = "hui.factory.sidebarWidth";

function readSidebarWidth(): number {
  try {
    const raw = globalThis.localStorage?.getItem(FACTORY_SIDEBAR_WIDTH_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    if (Number.isFinite(parsed) && parsed >= 300 && parsed <= 680) return parsed;
  } catch {
    // Ignore storage access errors in private/test environments.
  }
  return 400;
}

export class FactoryController implements ReactiveController {
  revision = 0;
  lanes: readonly FactoryLaneSummary[] = [];
  decisions: readonly FactoryDecision[] = [];
  followups: readonly FactoryFollowup[] = [];
  followupIndex = 0;
  followupCopiedId = "";
  /** The follow-up the operator just dismissed, which the Follow-ups card keeps in its slot (dimmed) until the operator
   * moves to another follow-up or reads the Control Room again: dropping it at once collapsed the card under their
   * cursor and shifted every section below it. */
  followupDismissedId = "";
  drafts: readonly FactoryDraftSummary[] = [];
  counts: FactoryCounts | undefined;
  stateLoaded = false;
  stateError = "";
  groupFilter = "";
  /** The Control Room's Archive search: what the operator typed to narrow the closed lanes. */
  archiveQuery = "";
  selectedLaneId: string | null = null;
  /** The decision a `/factory?lane=<id>&decision=<id>` address named: its Review Center card is selected and scrolled to
   * once its lane is in front. Null when no address named one. */
  focusedDecisionId: string | null = null;
  /** The pending draft a `/factory?draft=<id>` address named: its Control Room row is marked and scrolled to. */
  focusedDraftId: string | null = null;
  lane: FactoryLane | undefined;
  laneDecisions: readonly FactoryDecision[] = [];
  laneArtifacts: readonly FactoryArtifact[] = [];
  laneLoading = false;
  laneError = "";
  /** The worker sessions the lane in front still has at work, as its takeover controls name them. */
  laneWorkers: readonly FactoryLaneWorker[] = [];
  /** Floating Chief of Staff popover state (starts collapsed to the bottom-right bubble). */
  sidebarCollapsed = true;
  chiefFullscreen = false;
  sidebarWidth = readSidebarWidth();
  sidebarView: FactorySidebarView = "chief";
  /** New Agent Lane modal state, usable both from the Factory main page and from any session's Followup card. */
  newLaneOpen = false;
  newLaneLaunching = false;
  newLaneError = "";
  newLanePrefill: FactoryNewLanePrefill | undefined;
  /** The Quick Task form's own worktree choice: a lane gets one unless the operator turned it off. */
  quickTaskWorktree = true;
  /** The Quick Task form's own launch refusal, said once in the form instead of in the page's action banner. */
  quickTaskError = "";
  /** A Quick Task launch is in flight: the form's controls rest and a second submit is ignored. */
  quickTaskPending = false;
  chief: FactoryChiefResponse | undefined;
  chiefLoading = false;
  chiefError = "";
  crew: FactoryCrewResponse | undefined;
  crewError = "";
  /** The Factory's outcomes over the lanes the ledger retains, as the Control Room's Outcomes section draws them. */
  outcomes: FactoryOutcomesResponse | undefined;
  outcomesError = "";
  memory: FactoryProjectMemoryResponse | undefined;
  memoryRepo = "";
  memoryLoading = false;
  memoryError = "";
  pipelines: readonly FactoryPipelineInfo[] = [];
  pipelinesError = "";
  /** The pipeline names each read answered, keyed by the repository it named (`""` for the global layers): what one
   * group's own layer resolves, so a group is never offered a pipeline only another repository carries. */
  pipelineLayers: Readonly<Record<string, readonly string[]>> = {};
  /** The sentence each refused pipeline read answered, keyed by the repository it named (`""` for the global layers):
   * one group's unparseable file never hides the pipelines every other layer still resolves. */
  pipelineErrors: Readonly<Record<string, string>> = {};
  pools: readonly FactoryWorkerPool[] = [];
  poolsError = "";
  poolsSaving = false;
  poolsNotice = "";
  selectionCheck: FactoryWorkerSelection | undefined;
  selectionError = "";
  busyLaneIds: ReadonlySet<string> = new Set();
  busyDecisionIds: ReadonlySet<string> = new Set();
  answeringIds: ReadonlySet<string> = new Set();
  busyFollowupIds: ReadonlySet<string> = new Set();
  busyDraftIds: ReadonlySet<string> = new Set();
  actionError = "";
  actionNotice = "";
  /** Send to Factory, for one ordinary session: the phase, the confirmable form and the notice it left. */
  sendPhase: SendPhase = "idle";
  sendError = "";
  /** A launch of the confirmed form is in flight: the dialog's own controls rest until it answers. */
  sendPending = false;
  sendDraft: SendForm = EMPTY_SEND_FORM;
  sendNotice: SendNotice | undefined;
  /** The Close lane confirmation the Control Room's Finished list and the Task View both open: which lane it names and,
   * once the worktree guard refused a close, the lines composed from what it would lose. */
  closeDialog: FactoryCloseDialogState | undefined;
  /** A close is in flight: the confirmation's actions rest and a dismiss is ignored until it settles. */
  closePending = false;

  readonly #host: Pick<ReactiveControllerHost, "requestUpdate">;
  readonly #shown: () => boolean;
  readonly #enabled: () => boolean;
  readonly #deps: FactoryControllerDeps;
  /** The snapshot's last applied digest, so an unchanged poll assigns nothing and redraws nothing. */
  #stateDigest = "";
  /** The reads in flight, aborted by `stop`: a new controller is made for the next start. */
  #abort = new AbortController();
  #laneAbort: AbortController | undefined;
  /** The worker-session read in flight for the lane in front: its own controller, aborted when the operator moves to
   * another lane or the controller stops, so a stale answer never names another lane's workers. */
  #workersAbort: AbortController | undefined;
  /** The worker-session read in flight and the lane it asks for, so a lane detail read and a state poll for the same
   * lane share one read instead of aborting each other. */
  #workersInFlight: { id: string; promise: Promise<void> } | undefined;
  /** Bumped whenever a full lane is merged from an action/answer or a lane detail read resolves, so a poll or detail
   * read that started before it cannot overwrite the fresher lane with older liveness. */
  #laneGeneration = 0;
  #pendingState: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #started = false;
  /** One request id per card and answer. */
  #answerRequests = new Map<string, AnswerRequest>();
  /** Counts pipeline reads, so an answer overtaken by a later read is dropped instead of overwriting it. */
  #pipelineRead = 0;
  /** The session Send to Factory drafts from, and the step that failed, so Retry re-runs that step. */
  #sendSessionId: string | undefined;
  #sendFailedStep: "compile" | "launch" | undefined;
  #sendLaunching = false;
  #sendFromDraft = false;
  /** Ownership token for the send form: every start or end bumps it so an earlier in-flight call cannot clobber it. */
  #sendToken = 0;
  /** What the outcome aggregate was last read for (`loaded|revision|group`), so an unchanged poll asks nothing. */
  #outcomesKey = "";
  /** Counts outcome reads, so an answer overtaken by a later read is dropped instead of overwriting it. */
  #outcomesRead = 0;

  constructor(
    host: Pick<ReactiveControllerHost, "requestUpdate" | "addController">,
    shown: () => boolean,
    enabled: () => boolean,
    deps: Partial<FactoryControllerDeps> = {},
  ) {
    this.#host = host;
    this.#shown = shown;
    this.#enabled = enabled;
    this.#deps = {
      fetchState: fetchFactoryState,
      fetchLane: fetchFactoryLane,
      createLane: createFactoryLane,
      closeLane: closeFactoryLane,
      pauseLane: pauseFactoryLane,
      resumeLane: resumeFactoryLane,
      steerLane: steerFactoryLane,
      takeoverLane: takeoverFactoryLane,
      fetchLaneWorkers: fetchFactoryLaneWorkers,
      answerDecision: answerFactoryDecision,
      compileDraftSpec: compileFactoryDraftSpec,
      fetchDraft: fetchFactoryDraft,
      dismissDraft: dismissFactoryDraft,
      promoteFollowup: promoteFactoryFollowup,
      dismissFollowup: dismissFactoryFollowup,
      assignFollowup: assignFactoryFollowup,
      fetchPipelines: fetchFactoryPipelines,
      fetchPools: fetchFactoryWorkerPools,
      savePools: saveFactoryWorkerPools,
      selectWorker: selectFactoryWorker,
      ensureChief: ensureFactoryChief,
      fetchCrew: fetchFactoryCrew,
      fetchMemory: fetchFactoryMemory,
      fetchOutcomes: fetchFactoryOutcomes,
      ...deps,
    };
    host.addController(this);
  }

  /** The factory is live only while Labs holds it on and the page is in front. */
  get active(): boolean {
    return this.#enabled() && this.#shown();
  }

  hostDisconnected(): void {
    this.stop();
  }

  // ---- Control Room state -----------------------------------------------------------------------------------------

  start(): void {
    if (!this.active || this.#started) return;
    this.#started = true;
    void this.#readState();
  }

  /** Reads the snapshot now; the poll's next timer still waits for this read to settle. */
  refresh = (): void => {
    // A read the operator asked for is the Control Room as it stands: a dismissed follow-up leaves the card now.
    this.followupDismissedId = "";
    void this.#readState();
  };

  stop(): void {
    this.#started = false;
    this.followupDismissedId = "";
    this.#clearTimer();
    this.#abort.abort();
    this.#abort = new AbortController();
    this.#laneAbort?.abort();
    this.#laneAbort = undefined;
    this.#workersAbort?.abort();
    this.#workersAbort = undefined;
    this.#workersInFlight = undefined;
    this.#pendingState = undefined;
    // An outcome read aborted by the stop is no read at all: the next start asks for the aggregate again instead of
    // treating the key the aborted read claimed as this ledger revision's answer.
    this.#outcomesKey = "";
    this.laneLoading = false;
    this.memoryLoading = false;
  }

  setGroupFilter = (group: string): void => {
    if (group === this.groupFilter) return;
    this.groupFilter = group;
    this.followupDismissedId = "";
    this.#host.requestUpdate();
    // The Outcomes section narrows with the filter now instead of on the next poll.
    this.#readOutcomes();
  };

  /** The Archive section's search box: the query is the view's own state and nothing is fetched for it. */
  setArchiveQuery = (query: string): void => {
    if (query === this.archiveQuery) return;
    this.archiveQuery = query;
    this.#host.requestUpdate();
  };

  /** Opens one lane's detail, or closes it with `null`; a read already on its way for another lane is dropped. */
  selectLane = (id: string | null): void => {
    const next = id?.trim() ? id.trim() : null;
    this.selectedLaneId = next;
    this.followupDismissedId = "";
    this.#laneAbort?.abort();
    this.#laneAbort = undefined;
    this.#workersAbort?.abort();
    this.#workersAbort = undefined;
    this.#workersInFlight = undefined;
    this.lane = undefined;
    this.laneDecisions = [];
    this.laneArtifacts = [];
    this.laneWorkers = [];
    this.laneError = "";
    this.laneLoading = false;
    this.#host.requestUpdate();
    if (next && this.active) void this.#readLane(next);
  };

  /** Focus one decision card (a deep link names it); null clears the focus. */
  setDecisionFocus = (id: string | null): void => {
    const next = id?.trim() ? id.trim() : null;
    if (this.focusedDecisionId === next) return;
    this.focusedDecisionId = next;
    this.#host.requestUpdate();
  };

  /** The draft a deep link's row was scrolled to: a later poll must not pull the operator back to it. */
  #appliedDraftFocus: string | null = null;

  /** Focus one pending draft row on the Control Room (a deep link names it); null clears the focus. */
  setDraftFocus = (id: string | null): void => {
    const next = id?.trim() ? id.trim() : null;
    if (this.focusedDraftId === next) return;
    this.focusedDraftId = next;
    this.#appliedDraftFocus = null;
    this.#host.requestUpdate();
    this.#scrollToFocusedDraft();
  };

  /** Scrolls the focused pending draft row into view once it is rendered, and once only: a row that is not there yet (or
   * a draft that is gone) scrolls nothing, and a later state change does not pull the view back. */
  #scrollToFocusedDraft(): void {
    const id = this.focusedDraftId;
    if (!id || this.#appliedDraftFocus === id) return;
    queueMicrotask(() => {
      const root = (this.#host as { renderRoot?: ParentNode }).renderRoot;
      const row = root && [...root.querySelectorAll<HTMLElement>('[data-testid="factory-draft"]')].find((element) => element.getAttribute("data-draft-id") === id);
      if (!row) return;
      this.#appliedDraftFocus = id;
      row.scrollIntoView?.({ block: "nearest" });
    });
  }

  dismissActionError = (): void => {
    if (!this.actionError) return;
    this.actionError = "";
    this.#host.requestUpdate();
  };

  dismissActionNotice = (): void => {
    if (!this.actionNotice) return;
    this.actionNotice = "";
    this.#host.requestUpdate();
  };

  // ---- Decision Inbox ---------------------------------------------------------------------------------------------

  /** Answers one card in place; the same answer resent reuses its request id, so a retry is the same decision. The
   * optional `keepalive` rides the Decisions card's teardown flush through to the write and is allowed while the
   * controller is inactive (a flush triggered as the page goes away), still guarded by `busyDecisionIds`. */
  answerDecision = async (id: string, answer: DecisionAnswer, options?: FactoryAnswerOptions): Promise<void> => {
    if ((!this.active && options?.keepalive !== true) || this.busyDecisionIds.has(id)) return;
    const payload = answerDecisionPayload(answer.optionId, answer.text, answer.answers);
    if (!payload) {
      this.actionError = "Pick an option or type an answer.";
      this.#host.requestUpdate();
      return;
    }
    const request = this.#answerRequestId(id, payload);
    const decisionLaneId = this.decisions.find((decision) => decision.id === id)?.laneId
      ?? this.laneDecisions.find((decision) => decision.id === id)?.laneId;
    const knownDecisions = new Set(
      [...this.decisions, ...this.laneDecisions].filter((decision) => decision.laneId === decisionLaneId).map((decision) => decision.id),
    );
    this.busyDecisionIds = new Set(this.busyDecisionIds).add(id);
    this.answeringIds = new Set(this.answeringIds).add(id);
    this.actionError = "";
    this.actionNotice = "";
    this.#host.requestUpdate();
    try {
      const response = await this.#deps.answerDecision(id, { ...payload, requestId: request }, options);
      this.#answerRequests.delete(id);
      this.#mergeDecision(response.decision);
      this.#mergeLane(response.lane);
      if (response.action !== undefined) this.#noteAnswerAction(response.action);
    } catch (error) {
      // A worktree-risk refusal is not a dead end: the guard left the answered card open and raised the card that
      // decides whether the checkout's work is discarded. Reload the lane's cards, select that new card and say in
      // the page's notice where the decision went; every other failure (or a reload that brings no second card) keeps
      // the gateway's sentence as the alert.
      if (closeWorktreeRisk(error) !== undefined && await this.#revealWorktreeRiskCard(id, decisionLaneId, knownDecisions)) {
        this.actionError = "";
      } else {
        this.actionError = MESSAGE(error);
      }
    } finally {
      const busy = new Set(this.busyDecisionIds);
      busy.delete(id);
      this.busyDecisionIds = busy;
      const answering = new Set(this.answeringIds);
      answering.delete(id);
      this.answeringIds = answering;
      this.#host.requestUpdate();
    }
  };

  /**
   * After the worktree guard refused an answer on a lane, read the lane's cards again and focus the new guard card
   * that refusal raised. Answers true when one is there and the page's notice replaces the red alert; a read that
   * fails or brings no new card leaves the refusal to be shown as the alert.
   */
  async #revealWorktreeRiskCard(decisionId: string, laneId: string | undefined, known: ReadonlySet<string>): Promise<boolean> {
    if (laneId === undefined) return false;
    let response: FactoryLaneResponse;
    try {
      response = await this.#deps.fetchLane(laneId);
    } catch {
      return false;
    }
    this.#mergeLane(response.lane);
    if (this.selectedLaneId === laneId) {
      this.laneDecisions = response.decisions;
      this.laneArtifacts = response.artifacts;
      this.laneError = "";
    }
    for (const decision of response.decisions) this.#mergeDecision(decision);
    const raised = response.decisions.find((decision) =>
      decision.status === "open" && decision.id !== decisionId && !known.has(decision.id));
    if (raised === undefined) return false;
    this.focusedDecisionId = raised.id;
    this.actionNotice = "The lane still holds work; the card below decides what happens to it.";
    return true;
  }

  /**
   * Says in the page's one action message what an answered card's GitHub step is now: the operator approved merging
   * or marking the pull request ready, the lane's agent performs it with the repository's own procedure (the gateway
   * writes nothing to GitHub), and GitHub reports this state, or could not be read. A pull request GitHub reports
   * closed has nothing left to perform, so the notice says that instead. A failed read is the operator's alert,
   * because the answer is recorded and the lane still has the step.
   */
  #noteAnswerAction(action: FactoryDecisionActionOutcome): void {
    const pull = action.pullRequest ?? "the pull request";
    const phrase = action.action === "merge" ? "merging" : "marking ready for review";
    if (action.ok) {
      if (action.merged !== true && action.state === "CLOSED") {
        const step = action.action === "merge" ? "merge" : "mark ready";
        this.actionNotice = `Approved ${phrase} ${pull}, but GitHub reports it CLOSED: there is nothing to ${step}. Reopen it or ask through the Leader.`;
        return;
      }
      const observed = action.merged === true
        ? `GitHub already reports it ${action.state ?? "MERGED"}.`
        : `GitHub reports it ${action.state ?? "OPEN"}${action.draft === true ? " (still a draft)" : ""}.`;
      this.actionNotice = `Approved ${phrase} ${pull}; the lane performs it with the repository's own procedure. ${observed}`;
      return;
    }
    const step = action.action === "merge" ? "merge" : "mark-ready";
    this.actionError = `The lane has the approved ${step} of ${pull}, but GitHub could not be read: ${action.error ?? "unknown error"}`;
  }

  // ---- Lane controls ----------------------------------------------------------------------------------------------

  pauseLane = async (id: string): Promise<void> => {
    await this.#laneAction(id, async () => {
      this.#applyLaneResponse(await this.#deps.pauseLane(id));
    });
  };

  resumeLane = async (id: string): Promise<void> => {
    await this.#laneAction(id, async () => {
      this.#applyLaneResponse(await this.#deps.resumeLane(id));
    });
  };

  /**
   * Asks before closing: opens the one Close lane confirmation for a lane, naming it and saying what closing does.
   * Nothing is sent until the operator answers it, and a close already in flight is left to settle first. The lane is
   * read off the open Task View first, then the list, so a lane opened by address still names itself; a lane neither
   * holds says so in the page's alert instead.
   */
  requestCloseLane = (id: string): void => {
    if (this.closePending) return;
    const lane = this.lane?.id === id ? this.lane : this.lanes.find((each) => each.id === id);
    this.actionError = "";
    this.actionNotice = "";
    if (!lane) {
      this.actionError = "That lane is no longer in the ledger.";
      this.#host.requestUpdate();
      return;
    }
    this.closeDialog = { laneId: id, title: lane.title };
    this.#host.requestUpdate();
  };

  /** Drops the confirmation; a close in flight keeps it up until it settles. */
  dismissCloseDialog = (): void => {
    if (this.closePending || !this.closeDialog) return;
    this.closeDialog = undefined;
    this.#host.requestUpdate();
  };

  /**
   * Answers the close confirmation: closes the lane the dialog names, merging the closed lane and leaving the notice a
   * close leaves. A worktree guard that refused the close (409 `worktree-risk`) keeps the dialog up with the readable
   * lines composed from its risks and the checkout inspection, beside the gateway's sentence, where the forced close
   * is offered and the page's alert stays quiet; any other refusal closes the dialog and reports the gateway's sentence
   * as every other lane action does. The dialog is only written while it still names the lane this close answered, so
   * an answer for a lane the operator left cannot reopen or overwrite another lane's dialog.
   */
  confirmCloseLane = async (force = false): Promise<void> => {
    const dialog = this.closeDialog;
    if (!dialog || this.closePending) return;
    this.closePending = true;
    // Writes only the dialog this close answered: another lane's dialog is none of this close's business.
    const writeDialog = (next: FactoryCloseDialogState | undefined): void => {
      if (this.closeDialog?.laneId === dialog.laneId) this.closeDialog = next;
    };
    try {
      await this.#laneAction(dialog.laneId, async () => {
        try {
          // A plain close sends the empty body the gateway reads; only the forced one names its flag.
          this.#applyClosedLane(await this.#deps.closeLane(dialog.laneId, force ? { force: true } : {}));
          writeDialog(undefined);
        } catch (error) {
          const refusal = closeWorktreeRisk(error);
          if (refusal) {
            writeDialog({ ...dialog, riskLines: worktreeRiskLines(refusal.risks, refusal.worktree), error: MESSAGE(error) });
            return;
          }
          writeDialog(undefined);
          throw error;
        }
      });
    } finally {
      this.closePending = false;
      this.#host.requestUpdate();
    }
  };

  /** One steer into the lane's leader: answers whether the gateway took it, so the view keeps the operator's text when
   * it did not. The failure itself is kept in `actionError`, the action's one message. */
  steerLane = async (id: string, text: string): Promise<boolean> => {
    if (!this.active) return false;
    const words = text.trim();
    if (!words) {
      this.actionError = "Type a message for the lane leader.";
      this.#host.requestUpdate();
      return false;
    }
    const steered = await this.#laneAction(id, async () => {
      const response = await this.#deps.steerLane(id, { text: words });
      this.#mergeLane(response.lane);
      this.actionNotice = response.queued === true
        ? "Message queued. It reaches the leader when its turn ends."
        : "Message sent.";
      return true;
    });
    return steered === true;
  };

  /** Opens the lane's leader as an ordinary session and pauses the lane, or opens the worker session the caller names
   * the same way; the navigation target, or nothing on failure. */
  takeoverLane = (id: string, sessionId?: string): Promise<FactoryLaneTakeoverResponse | undefined> =>
    this.#laneAction(id, async () => {
      const response = await this.#deps.takeoverLane(id, sessionId === undefined ? {} : { sessionId });
      this.#mergeLane(response.lane);
      return response;
    });

  /** Creates a lane from a confirmed spec or the New Agent Lane modal, refreshes the snapshot, and answers the gateway's reply. */
  createLane = async (request: FactoryCreateLaneRequest): Promise<FactoryLaneCreateResponse | undefined> => {
    if (!this.#enabled() || this.newLaneLaunching || this.quickTaskPending) return undefined;
    this.actionError = "";
    this.actionNotice = "";
    this.newLaneLaunching = true;
    this.quickTaskPending = true;
    this.newLaneError = "";
    this.quickTaskError = "";
    this.#host.requestUpdate();
    try {
      const response = await this.#deps.createLane(request);
      this.#mergeLane(response.lane);
      for (const decision of response.decisions) this.#mergeDecision(decision);
      this.actionNotice = response.lane.status === "queued"
        ? `Lane queued: ${response.lane.title}`
        : `Lane started: ${response.lane.title}`;
      this.newLaneOpen = false;
      this.newLanePrefill = undefined;
      if (this.active) void this.#readState();
      return response;
    } catch (error) {
      const message = MESSAGE(error);
      this.newLaneError = message;
      this.quickTaskError = message;
      return undefined;
    } finally {
      this.newLaneLaunching = false;
      this.quickTaskPending = false;
      this.#host.requestUpdate();
    }
  };

  /** Drops the form's refusal the moment the operator tries the launch again. */
  clearQuickTaskError = (): void => {
    if (!this.quickTaskError && !this.newLaneError) return;
    this.quickTaskError = "";
    this.newLaneError = "";
    this.#host.requestUpdate();
  };

  setFollowupIndex = (index: number): void => {
    const next = Math.max(0, Math.trunc(index));
    if (next === this.followupIndex) return;
    this.followupIndex = next;
    // Moving to another follow-up lets the dismissed one leave the card.
    this.followupDismissedId = "";
    this.#host.requestUpdate();
  };

  markFollowupCopied = (id: string): void => {
    this.followupCopiedId = id;
    this.#host.requestUpdate();
    setTimeout(() => {
      if (this.followupCopiedId === id) {
        this.followupCopiedId = "";
        this.#host.requestUpdate();
      }
    }, 1800);
  };

  openNewLane = (prefill?: FactoryNewLanePrefill): void => {
    if (!this.#enabled()) return;
    this.newLanePrefill = prefill;
    this.newLaneError = "";
    this.quickTaskError = "";
    this.newLaneOpen = true;
    this.#host.requestUpdate();
  };

  closeNewLane = (): void => {
    if (this.newLaneLaunching) return;
    this.newLaneOpen = false;
    this.newLaneError = "";
    this.quickTaskError = "";
    this.newLanePrefill = undefined;
    this.#host.requestUpdate();
  };

  setSidebarWidth = (widthPx: number): void => {
    const clamped = Math.max(300, Math.min(680, Math.round(widthPx)));
    if (clamped === this.sidebarWidth) return;
    this.sidebarWidth = clamped;
    try {
      globalThis.localStorage?.setItem(FACTORY_SIDEBAR_WIDTH_KEY, String(clamped));
    } catch {
      // Ignore storage failures.
    }
    this.#host.requestUpdate();
  };

  // ---- Follow-ups -------------------------------------------------------------------------------------------------

  promoteFollowup = (id: string): Promise<void> =>
    this.#followupAction(id, async () => {
      const response = await this.#deps.promoteFollowup(id);
      this.#mergeFollowup(response.followup);
      this.actionNotice = "Follow-up promoted.";
    });

  dismissFollowup = (id: string): Promise<void> =>
    this.#followupAction(id, async () => {
      const response = await this.#deps.dismissFollowup(id);
      this.#mergeFollowup(response.followup);
      // The card keeps the dismissed follow-up in its slot, dimmed, so nothing the operator is looking at moves: it is
      // its own answer, and a page-level notice would push every section down by its own height.
      this.followupDismissedId = id;
    });

  /** Hands one follow-up to a lane, or starts one from it; the snapshot is read again for the new lane's counts. */
  assignFollowup = (id: string, request: FactoryAssignFollowupRequest = {}): Promise<void> =>
    this.#followupAction(id, async () => {
      const response = await this.#deps.assignFollowup(id, request);
      this.#mergeFollowup(response.followup);
      if (response.lane) this.#mergeLane(response.lane);
      this.actionNotice = "Follow-up assigned.";
      void this.#readState();
    });

  // ---- Pending drafts ---------------------------------------------------------------------------------------------

  /** Fetches one pending draft and opens the Send to Factory confirmation dialog prefilled from it. */
  reviewDraft = async (id: string): Promise<void> => {
    if (!this.active || this.busyDraftIds.has(id)) return;
    const token = ++this.#sendToken;
    if (this.sendPhase === "drafting") this.sendPhase = "idle";
    this.busyDraftIds = new Set(this.busyDraftIds).add(id);
    this.actionError = "";
    this.#host.requestUpdate();
    try {
      const { draft } = await this.#deps.fetchDraft(id);
      if (token !== this.#sendToken) return;
      if (draft.status !== "pending") {
        this.actionError = draft.status === "claimed" ? "That draft was already claimed." : "That draft was dismissed.";
        void this.#readState();
        return;
      }
      this.sendDraft = formFromDraft(draft);
      this.sendError = "";
      this.sendNotice = undefined;
      this.sendPhase = "ready";
      this.#sendSessionId = undefined;
      this.#sendFailedStep = undefined;
      this.#sendFromDraft = true;
    } catch (error) {
      if (token !== this.#sendToken) return;
      this.actionError = MESSAGE(error);
    } finally {
      const busy = new Set(this.busyDraftIds);
      busy.delete(id);
      this.busyDraftIds = busy;
      this.#host.requestUpdate();
    }
  };

  /** Dismisses one pending draft the operator does not want and removes it from the list. */
  dismissDraft = async (id: string): Promise<void> => {
    if (!this.active || this.busyDraftIds.has(id)) return;
    this.busyDraftIds = new Set(this.busyDraftIds).add(id);
    this.actionError = "";
    this.#host.requestUpdate();
    try {
      await this.#deps.dismissDraft(id);
      this.drafts = this.drafts.filter((draft) => draft.id !== id);
      this.actionNotice = "Draft dismissed.";
    } catch (error) {
      this.actionError = MESSAGE(error);
    } finally {
      const busy = new Set(this.busyDraftIds);
      busy.delete(id);
      this.busyDraftIds = busy;
      this.#host.requestUpdate();
    }
  };

  // ---- Send to Factory --------------------------------------------------------------------------------------------

  /** Compiles the session's transcript into a draft spec and fills the confirmation form with it. */
  sendToFactory = async (sessionId: string): Promise<void> => {
    if (!this.#enabled()) return;
    const token = ++this.#sendToken;
    this.#sendSessionId = sessionId;
    this.#sendFailedStep = undefined;
    this.#sendFromDraft = false;
    this.sendPhase = "drafting";
    this.sendError = "";
    this.sendNotice = undefined;
    this.#host.requestUpdate();
    try {
      const spec = await this.#deps.compileDraftSpec({ sessionId });
      if (token !== this.#sendToken) return;
      this.sendDraft = formFromDraftSpec(spec);
      this.sendPhase = "ready";
    } catch (error) {
      if (token !== this.#sendToken) return;
      const failure = MESSAGE(error);
      this.#sendFailedStep = "compile";
      this.sendError = failure;
      this.sendPhase = "failed";
      this.sendNotice = sendFailedNotice(failure);
    }
    this.#host.requestUpdate();
  };

  updateSendDraft = (patch: Partial<SendForm>): void => {
    this.sendDraft = updateSendForm(this.sendDraft, patch);
    this.sendError = "";
    this.#host.requestUpdate();
  };

  /** Launches the confirmed form as a lane; the phase becomes `launched` with its notice, or `failed` with the refusal. */
  launchSendDraft = async (): Promise<FactoryLaneCreateResponse | undefined> => {
    if (!this.#enabled() || this.#sendLaunching) return undefined;
    const check = validateSendForm(this.sendDraft);
    if (!check.ok) {
      this.sendError = check.error;
      this.#host.requestUpdate();
      return undefined;
    }
    const token = this.#sendToken;
    this.#sendLaunching = true;
    this.sendPending = true;
    this.sendError = "";
    this.sendNotice = undefined;
    this.#host.requestUpdate();
    try {
      const response = await this.#deps.createLane(laneRequestFromSendForm(this.sendDraft));
      const launched = sendLaunchedNotice(response.lane.title, response.lane.status === "queued" ? "queued" : "running");
      this.#mergeLane(response.lane);
      for (const decision of response.decisions) this.#mergeDecision(decision);
      if (response.draft?.status === "claimed") {
        this.drafts = this.drafts.filter((draft) => draft.id !== response.draft!.id);
      }
      if (token !== this.#sendToken) {
        void this.#readState();
        return response;
      }
      if (this.#sendFromDraft) {
        this.actionNotice = launched.message;
        this.sendPhase = "idle";
        this.sendDraft = EMPTY_SEND_FORM;
        this.sendNotice = undefined;
        this.sendError = "";
        this.#sendFromDraft = false;
        this.#sendSessionId = undefined;
        this.#sendFailedStep = undefined;
      } else {
        this.#sendFailedStep = undefined;
        this.sendPhase = "launched";
        this.sendNotice = launched;
      }
      void this.#readState();
      return response;
    } catch (error) {
      if (token !== this.#sendToken) return undefined;
      const failure = MESSAGE(error);
      this.#sendFailedStep = "launch";
      this.sendError = failure;
      if (this.#sendFromDraft) {
        this.sendPhase = "ready";
        this.sendNotice = undefined;
      } else {
        this.sendPhase = "failed";
        this.sendNotice = sendFailedNotice(failure);
      }
      return undefined;
    } finally {
      this.#sendLaunching = false;
      this.sendPending = false;
      this.#host.requestUpdate();
    }
  };

  /** Re-runs the step a failed send stopped at: the compile when no spec arrived, the launch when the lane did not start. */
  retrySend = async (): Promise<void> => {
    if (!this.#enabled() || this.sendPhase !== "failed" || this.#sendLaunching) return;
    if (this.#sendFailedStep === "compile" && this.#sendSessionId) {
      await this.sendToFactory(this.#sendSessionId);
      return;
    }
    await this.launchSendDraft();
  };

  /** Puts the form back in `ready` as the operator had it; a draft a launch claimed is no longer claimed by the resend. */
  undoSendNotice = (): void => {
    if (!this.sendNotice) return;
    this.#sendToken += 1;
    const notice = this.sendNotice;
    this.sendDraft = undoSendForm(this.sendDraft, notice);
    this.sendNotice = undefined;
    this.sendError = "";
    this.sendPhase = "ready";
    this.#sendFromDraft = false;
    this.#host.requestUpdate();
  };

  dismissSendNotice = (): void => {
    this.#sendToken += 1;
    if (this.sendPhase === "idle" && !this.sendNotice && !this.sendError) return;
    this.sendNotice = undefined;
    this.sendError = "";
    this.sendDraft = EMPTY_SEND_FORM;
    this.sendPhase = "idle";
    this.#sendSessionId = undefined;
    this.#sendFailedStep = undefined;
    this.#sendFromDraft = false;
    this.#host.requestUpdate();
  };

  // ---- General Chief, Agent Crew and project memory ---------------------------------------------------------------

  /** Ensures General Chief's conversation exists and holds the bounded digest it reads. */
  openChief = async (): Promise<void> => {
    if (!this.active || this.chiefLoading) return;
    this.chiefLoading = true;
    this.chiefError = "";
    this.#host.requestUpdate();
    try {
      this.chief = await this.#deps.ensureChief();
    } catch (error) {
      this.chiefError = MESSAGE(error);
    }
    this.chiefLoading = false;
    this.#host.requestUpdate();
  };

  loadCrew = async (): Promise<void> => {
    if (!this.active) return;
    const signal = this.#abort.signal;
    try {
      const crew = await this.#deps.fetchCrew(signal);
      if (signal.aborted) return;
      this.crew = crew;
      this.crewError = "";
    } catch (error) {
      if (aborted(signal, error)) return;
      this.crewError = MESSAGE(error);
    }
    this.#host.requestUpdate();
  };

  /** Reads one repository's memory file; a repository without one clears the file and says so. */
  loadMemory = async (repo: string): Promise<void> => {
    if (!this.active) return;
    const name = repo.trim();
    if (!name) return;
    const signal = this.#abort.signal;
    this.memoryRepo = name;
    this.memoryLoading = true;
    this.memoryError = "";
    this.#host.requestUpdate();
    try {
      const memory = await this.#deps.fetchMemory(name, signal);
      if (signal.aborted || this.memoryRepo !== name) return;
      this.memory = memory;
    } catch (error) {
      if (aborted(signal, error) || this.memoryRepo !== name) return;
      this.memory = undefined;
      this.memoryError = error instanceof GatewayHttpError && error.status === 404
        ? `No project memory yet for ${name}.`
        : MESSAGE(error);
    }
    this.memoryLoading = false;
    this.#host.requestUpdate();
  };

  clearMemory = (): void => {
    if (!this.memory && !this.memoryRepo && !this.memoryError && !this.memoryLoading) return;
    this.memory = undefined;
    this.memoryRepo = "";
    this.memoryError = "";
    this.memoryLoading = false;
    this.#host.requestUpdate();
  };

  toggleSidebar = (): void => {
    this.sidebarCollapsed = !this.sidebarCollapsed;
    if (this.sidebarCollapsed) this.chiefFullscreen = false;
    this.#host.requestUpdate();
  };

  toggleChiefFullscreen = (): void => {
    this.chiefFullscreen = !this.chiefFullscreen;
    this.#host.requestUpdate();
  };

  /** Switches the sidebar's view; the Quick Task form's refusal belongs to the view it was said in. */
  chooseSidebarView = (view: FactorySidebarView): void => {
    if (view === this.sidebarView) return;
    this.sidebarView = view;
    this.quickTaskError = "";
    this.#host.requestUpdate();
  };

  /** The collapsed rail's jump control: shows that view and expands the sidebar in one update. */
  showSidebar = (view: FactorySidebarView): void => {
    if (view === this.sidebarView && !this.sidebarCollapsed) return;
    this.sidebarView = view;
    this.sidebarCollapsed = false;
    this.#host.requestUpdate();
  };

  /** The Quick Task form's worktree choice, held here so a re-render keeps the switch where the operator left it. */
  setQuickTaskWorktree = (checked: boolean): void => {
    if (checked === this.quickTaskWorktree) return;
    this.quickTaskWorktree = checked;
    this.#host.requestUpdate();
  };

  // ---- Pipelines, worker pools and selection ----------------------------------------------------------------------

  loadPipelines = async (query: { cwd?: string; group?: string } = {}): Promise<void> => {
    if (!this.active) return;
    const signal = this.#abort.signal;
    const sequence = ++this.#pipelineRead;
    try {
      const response = await this.#deps.fetchPipelines(query, signal);
      if (signal.aborted || sequence !== this.#pipelineRead) return;
      this.pipelines = response.pipelines;
      this.pipelinesError = "";
      this.pipelineLayers = { [query.cwd ?? ""]: response.pipelines.map((pipeline) => pipeline.name) };
      this.pipelineErrors = {};
    } catch (error) {
      if (aborted(signal, error) || sequence !== this.#pipelineRead) return;
      // A list read for another group or repository is not this read's answer: the picker offers no pipeline it could
      // not resolve. The sentence is recorded under the repository the read named, and only a read with no repository
      // stands in for the list.
      const message = MESSAGE(error);
      this.pipelines = [];
      this.pipelineLayers = {};
      this.pipelineErrors = { [query.cwd ?? ""]: message };
      this.pipelinesError = (query.cwd ?? "") === "" ? message : "";
    }
    this.#host.requestUpdate();
  };

  /**
   * Reads every layer a screen names at once — Settings → Factory asks for the global layers and then each group's own
   * repository — and merges the answers the way the gateway layers its own files: a repository's document replaces the
   * entry of the same name wholesale, and every other entry is kept once. Every read that refused records its first
   * sentence in `pipelineErrors` under the repository it named, so one unparseable `.hui/factory.yaml` is drawn beside
   * the pipelines every layer that answered still lists. `pipelinesError` carries the global read's refusal alone,
   * because the global layers anchor the list: only there is there no list to keep. The newer read always wins: an
   * answer that lands after a later read is dropped.
   */
  loadPipelinesFor = async (queries: readonly FactoryPipelineQuery[]): Promise<void> => {
    if (!this.active) return;
    const signal = this.#abort.signal;
    const sequence = ++this.#pipelineRead;
    const reads = queries.map((query) => this.#deps.fetchPipelines(query, signal).then(
      (response) => ({ ok: true as const, pipelines: response.pipelines }),
      (error: unknown) => ({ ok: false as const, error }),
    ));
    const results = await Promise.all(reads);
    if (signal.aborted || sequence !== this.#pipelineRead) return;
    const merged: FactoryPipelineInfo[] = [];
    const layers: Record<string, readonly string[]> = {};
    const failures: Record<string, string> = {};
    let failure = "";
    for (const [index, result] of results.entries()) {
      const repo = queries[index]?.cwd ?? "";
      if (!result.ok) {
        if (aborted(signal, result.error)) return;
        const sentence = MESSAGE(result.error);
        // The first sentence a repository's read answered is the one that stands for it.
        failures[repo] ??= sentence;
        if (repo === "") failure = sentence;
        continue;
      }
      layers[repo] = [...new Set(result.pipelines.map((pipeline) => pipeline.name))];
      for (const pipeline of result.pipelines) {
        const at = merged.findIndex((each) => each.name === pipeline.name);
        if (at < 0) merged.push(pipeline);
        else if (pipeline.source === "repo") merged[at] = pipeline;
      }
    }
    this.pipelines = merged;
    this.pipelineLayers = layers;
    this.pipelineErrors = failures;
    this.pipelinesError = failure;
    this.#host.requestUpdate();
  };

  loadPools = async (): Promise<void> => {
    if (!this.active) return;
    const signal = this.#abort.signal;
    try {
      const response = await this.#deps.fetchPools(signal);
      if (signal.aborted) return;
      this.pools = response.pools;
      this.poolsError = "";
    } catch (error) {
      if (aborted(signal, error)) return;
      this.poolsError = MESSAGE(error);
    }
    this.#host.requestUpdate();
  };

  /** Writes the pools the operator edited; the list shown is the gateway's normalized answer, never the draft. */
  savePools = async (pools: readonly FactoryWorkerPool[]): Promise<void> => {
    if (!this.active || this.poolsSaving) return;
    this.poolsSaving = true;
    this.poolsNotice = "";
    this.poolsError = "";
    this.#host.requestUpdate();
    try {
      const response = await this.#deps.savePools({ pools: [...pools] });
      this.pools = response.pools;
      this.poolsNotice = "Worker pools saved.";
    } catch (error) {
      this.poolsError = MESSAGE(error);
    }
    this.poolsSaving = false;
    this.#host.requestUpdate();
  };

  /** Asks which worker one lane would run on, and why. */
  checkSelection = async (request: { pool?: string; pipeline?: string; group?: string; cwd?: string } = {}): Promise<void> => {
    if (!this.active) return;
    this.selectionCheck = undefined;
    this.selectionError = "";
    this.#host.requestUpdate();
    try {
      this.selectionCheck = await this.#deps.selectWorker(request);
    } catch (error) {
      this.selectionError = MESSAGE(error);
    }
    this.#host.requestUpdate();
  };

  // ---- Reads ------------------------------------------------------------------------------------------------------

  /** Reads the snapshot; one read in flight, and the next poll is only scheduled once this one settled. */
  #readState(): Promise<void> {
    if (!this.active) return Promise.resolve();
    if (this.#pendingState) return this.#pendingState;
    const signal = this.#abort.signal;
    const laneGeneration = this.#laneGeneration;
    const read = this.#deps.fetchState(signal).then((state) => {
      if (signal.aborted) return;
      this.#applyState(state, laneGeneration);
    }, (error: unknown) => {
      if (aborted(signal, error)) return;
      const failure = MESSAGE(error);
      if (failure === this.stateError) return;
      this.stateError = failure;
      this.#host.requestUpdate();
    }).finally(() => {
      if (this.#pendingState === read) this.#pendingState = undefined;
      this.#scheduleNext();
    });
    this.#pendingState = read;
    return read;
  }

  /** Assigns the snapshot only when it changed; the lane in front rides the same poll. */
  #applyState(state: FactoryStateResponse, laneGeneration: number): void {
    const digest = JSON.stringify(state);
    const revisionMoved = state.revision !== this.revision;
    const changed = digest !== this.#stateDigest || !this.stateLoaded || Boolean(this.stateError);
    this.stateError = "";
    if (changed) {
      this.#stateDigest = digest;
      this.revision = state.revision;
      this.lanes = state.lanes;
      this.decisions = state.decisions;
      this.followups = state.followups;
      this.drafts = state.drafts;
      this.counts = state.counts;
      this.stateLoaded = true;
      this.#host.requestUpdate();
      this.#scrollToFocusedDraft();
    }
    // The outcome aggregate follows the ledger's revision, the project filter and whether a snapshot arrived yet, so
    // an unchanged poll asks nothing for it.
    this.#readOutcomes();
    if (!this.selectedLaneId || !this.active) return;
    // A lane in front is read again when the ledger revision moved, and only then.
    if (revisionMoved) void this.#readLane(this.selectedLaneId);
    // The liveness the poll's own summary carries: a lane whose session tree stopped working goes quiet here, without
    // waiting for a ledger revision the stopping did not move. A full lane merged while the poll was in flight is
    // fresher than this summary, so its liveness is left alone.
    if (laneGeneration === this.#laneGeneration) {
      this.#mergeLaneLiveness(state.lanes.find((each) => each.id === this.selectedLaneId));
    }
    // A worker a leader spawns moves no revision, so the worker sessions are read on every poll beside the snapshot.
    void this.#readLaneWorkers(this.selectedLaneId);
  }

  /**
   * Reads the Factory's outcome aggregate once per ledger revision, project filter and loaded flag: a poll that
   * answered the same three asks nothing, and the answer of a read a later one overtook is dropped rather than
   * overwriting the newer figures. A failed read leaves the key unset and its error beside the last aggregate, so the
   * next poll asks again rather than passing the failure off as current figures.
   */
  #readOutcomes(): void {
    if (!this.active) return;
    const key = `${this.stateLoaded ? "1" : "0"}${this.revision}\u0000${this.groupFilter}`;
    if (key === this.#outcomesKey) return;
    this.#outcomesKey = key;
    const read = ++this.#outcomesRead;
    const signal = this.#abort.signal;
    const group = this.groupFilter === "" ? undefined : this.groupFilter;
    void this.#deps.fetchOutcomes(group, signal).then((outcomes) => {
      if (signal.aborted || read !== this.#outcomesRead) return;
      this.outcomes = outcomes;
      this.outcomesError = "";
      this.#host.requestUpdate();
    }, (error: unknown) => {
      if (aborted(signal, error) || read !== this.#outcomesRead) return;
      this.#outcomesKey = "";
      const failure = MESSAGE(error);
      if (failure === this.outcomesError) return;
      this.outcomesError = failure;
      this.#host.requestUpdate();
    });
  }

  /**
   * Merges the liveness one poll's summary carries into the lane in front — whether anything in its session tree is
   * working, what a running watcher holds it for, and when it last showed activity — so the Task View stops drawing a
   * stage at work, or a watcher that ended, the moment the gateway says so. Nothing is assigned and nothing redrawn
   * when the two already agree, and a summary the gateway answered without those fields leaves the lane's own values
   * alone.
   */
  #mergeLaneLiveness(summary: FactoryLaneSummary | undefined): void {
    const lane = this.lane;
    if (!summary || !lane || summary.id !== lane.id) return;
    const { working, lastActivityAt, waitingOn } = summary;
    // A summary that reports the lane working (or not) also settles what it waits on: a working lane waits on
    // nothing, and one with nothing working waits on its watcher only while the gateway names it.
    const nextWaitingOn = working === true ? undefined : waitingOn;
    const waitingKnown = working !== undefined || waitingOn !== undefined;
    const workingChanged = working !== undefined && working !== lane.working;
    const activityChanged = lastActivityAt !== undefined && lastActivityAt !== lane.lastActivityAt;
    const waitingChanged = waitingKnown && nextWaitingOn !== lane.waitingOn;
    if (!workingChanged && !activityChanged && !waitingChanged) return;
    const merged: FactoryLane = {
      ...lane,
      ...(working === undefined ? {} : { working }),
      ...(lastActivityAt === undefined ? {} : { lastActivityAt }),
    };
    if (waitingChanged) {
      if (nextWaitingOn === undefined) delete merged.waitingOn;
      else merged.waitingOn = nextWaitingOn;
    }
    this.lane = merged;
    this.#host.requestUpdate();
  }

  /** Schedules the next poll once the last read settled, and only while the factory is live. */
  #scheduleNext(): void {
    this.#clearTimer();
    if (!this.#started || !this.active) {
      this.#started = false;
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (!this.#started || !this.active) {
        this.#started = false;
        return;
      }
      void this.#readState();
    }, FACTORY_POLL_MS);
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Reads one lane's detail, dropping a slower answer for a lane the operator already left. */
  #readLane(id: string): Promise<void> {
    this.#laneAbort?.abort();
    const controller = new AbortController();
    this.#laneAbort = controller;
    const signal = controller.signal;
    const laneGeneration = this.#laneGeneration;
    this.laneLoading = true;
    this.laneError = "";
    this.#host.requestUpdate();
    return this.#deps.fetchLane(id, signal).then((response) => {
      if (signal.aborted || this.selectedLaneId !== id) return;
      // A newer full lane (an action answer) already settled what this read started for: keep it instead of letting
      // the older detail overwrite it.
      if (laneGeneration !== this.#laneGeneration) {
        this.laneLoading = false;
        this.#host.requestUpdate();
        return;
      }
      this.lane = response.lane;
      this.#laneGeneration += 1;
      this.laneDecisions = response.decisions;
      this.laneArtifacts = response.artifacts;
      this.laneLoading = false;
      this.laneError = "";
      this.#host.requestUpdate();
      void this.#readLaneWorkers(id);
    }, (error: unknown) => {
      if (signal.aborted || this.selectedLaneId !== id) return;
      this.laneLoading = false;
      this.laneError = MESSAGE(error);
      this.#host.requestUpdate();
    });
  }

  /**
   * Reads the lane's live worker sessions: read beside its detail and again on every poll of the snapshot, since a
   * worker a leader spawns moves no ledger revision. A read that fails keeps the workers last known and leaves the
   * leader's own takeover alone instead of failing the lane, an answer for a lane the operator left is dropped by its
   * own abort controller, and a list that did not change redraws nothing.
   */
  #readLaneWorkers(id: string): Promise<void> {
    if (this.#workersInFlight?.id === id) return this.#workersInFlight.promise;
    this.#workersAbort?.abort();
    const controller = new AbortController();
    this.#workersAbort = controller;
    const signal = controller.signal;
    const entry: { id: string; promise: Promise<void> } = { id, promise: Promise.resolve() };
    entry.promise = this.#deps.fetchLaneWorkers(id, signal).then((response) => {
      if (signal.aborted || this.selectedLaneId !== id) return;
      if (sameWorkers(this.laneWorkers, response.workers)) return;
      this.laneWorkers = response.workers;
      this.#host.requestUpdate();
    }, () => {
      // A failed read keeps the workers last known instead of emptying the row on a gateway hiccup, and leaves the
      // lane's own detail and error alone; the next poll asks again.
    }).finally(() => {
      if (this.#workersInFlight === entry) this.#workersInFlight = undefined;
    });
    this.#workersInFlight = entry;
    return entry.promise;
  }

  // ---- Merges -----------------------------------------------------------------------------------------------------

  /** Merges one full lane into the list and, when it is the lane in front, into the detail. */
  #mergeLane(lane: FactoryLane): void {
    this.#laneGeneration += 1;
    const summary = laneSummaryOf(lane);
    const known = this.lanes.some((each) => each.id === lane.id);
    this.lanes = known ? this.lanes.map((each) => (each.id === lane.id ? summary : each)) : [...this.lanes, summary];
    if (this.selectedLaneId === lane.id) this.lane = lane;
  }

  /** Merges one card into the inbox and, when it belongs to the lane in front, into the lane's own cards. */
  #mergeDecision(decision: FactoryDecision): void {
    const known = this.decisions.some((each) => each.id === decision.id);
    this.decisions = known
      ? this.decisions.map((each) => (each.id === decision.id ? decision : each))
      : [...this.decisions, decision];
    if (decision.laneId !== this.selectedLaneId) return;
    const inLane = this.laneDecisions.some((each) => each.id === decision.id);
    this.laneDecisions = inLane
      ? this.laneDecisions.map((each) => (each.id === decision.id ? decision : each))
      : [...this.laneDecisions, decision];
  }

  /** Merges one follow-up record into the list, keeping the fields the list added that the record does not carry. */
  #mergeFollowup(record: FactoryFollowup): void {
    this.followups = this.followups.map((each) => (each.id === record.id ? { ...each, ...record } : each));
  }

  /** Merges a lane control's answer: the lane, its cards and its artifacts. */
  #applyLaneResponse(response: FactoryLaneResponse): void {
    this.#mergeLane(response.lane);
    if (this.selectedLaneId === response.lane.id) {
      this.laneDecisions = response.decisions;
      this.laneArtifacts = response.artifacts;
      this.laneError = "";
    }
    for (const decision of response.decisions) this.#mergeDecision(decision);
  }

  /** What a settled close leaves: the closed lane merged in, its notice, and a cleanup that left the checkout behind. */
  #applyClosedLane(response: FactoryCloseLaneResponse): void {
    this.#mergeLane(response.lane);
    this.actionNotice = `Closed ${response.lane.title}.`;
    if (response.cleanup && !response.cleanup.removed && response.cleanup.error) {
      this.actionError = response.cleanup.error;
    }
  }

  // ---- Action plumbing --------------------------------------------------------------------------------------------

  /** Runs one action for a lane: refuses a second click while it is in flight, and keeps its failure in `actionError`.
   * Starting it clears the previous action's notice too, so an old one cannot come back when its error is dismissed. */
  async #laneAction<T>(id: string, run: () => Promise<T>): Promise<T | undefined> {
    if (!this.active || this.busyLaneIds.has(id)) return undefined;
    this.busyLaneIds = new Set(this.busyLaneIds).add(id);
    this.actionError = "";
    this.actionNotice = "";
    this.#host.requestUpdate();
    try {
      return await run();
    } catch (error) {
      this.actionError = MESSAGE(error);
      return undefined;
    } finally {
      const busy = new Set(this.busyLaneIds);
      busy.delete(id);
      this.busyLaneIds = busy;
      this.#host.requestUpdate();
    }
  }

  /** Runs one action for a follow-up, one at a time per follow-up, keeping its failure in `actionError` and clearing
   * the previous action's notice as a lane action does. */
  async #followupAction(id: string, run: () => Promise<void>): Promise<void> {
    if (!this.active || this.busyFollowupIds.has(id)) return;
    this.busyFollowupIds = new Set(this.busyFollowupIds).add(id);
    this.actionError = "";
    this.actionNotice = "";
    this.#host.requestUpdate();
    try {
      await run();
    } catch (error) {
      this.actionError = MESSAGE(error);
    } finally {
      const busy = new Set(this.busyFollowupIds);
      busy.delete(id);
      this.busyFollowupIds = busy;
      this.#host.requestUpdate();
    }
  }

  /** The request id for one card and one answer: the same answer resends the id it was given. */
  #answerRequestId(id: string, payload: { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] }): string {
    const key = JSON.stringify(payload);
    const known = this.#answerRequests.get(id);
    if (known?.key === key) return known.requestId;
    const next: AnswerRequest = { key, requestId: requestId() };
    this.#answerRequests.set(id, next);
    return next.requestId;
  }
}
