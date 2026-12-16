/**
 * Owns the Dashboard page: the poll that runs while the page shows and the document is visible (it stops itself once the
 * page is gone, however the app left it), each machine's last read or error, the samples its chart draws for this
 * gateway's host and every worker (`history` on open and when the chart changes, then one sample per poll), which
 * machines the chart and cards show, the metric and window it draws, and which tab of the page is in front.
 *
 * It also reads the gateway's shared status board on the same cycle and with the same discipline as the machine reads:
 * one read in flight, and a snapshot is assigned only when its `revision` moved, so an idle board redraws nothing. The
 * board's asks are the operator's decisions: the controller owns which ask the page has open (`?ask=<id>` names one), the
 * option and the words typed on each question of each card, and the answers and dismissals it sends. An answer carries
 * one request id per ask and answer, so a resend after a failure is the same decision rather than a second one, and both
 * a settled answer and a dismissal read the board again instead of waiting for the next poll. A card the gateway
 * delivered the answer to is not pulled out from under its own fold: it stays on the board, confirming itself, until the
 * fold has played, and that read is what removes it: a read that would land during the fold waits for it, whether it has
 * not started yet or is already on its way. A window that asked for less motion gets the card gone at once.
 *
 * A card answers every question it draws: a live questionnaire carries one per question, and any other ask is the one
 * question it always was. A questionnaire is stepped through one question at a time, as the chat's own card is, and the
 * controller holds the step each card is on beside its drafts, cleared with them once the answer is delivered. A card
 * that has one of them still blank sends nothing and says which one it waits on, wherever it was stepped to, and a
 * card the gateway answered but could not deliver keeps its drafts, so the operator retries what they chose. A question
 * that takes one answer takes it one way, as the chat's own card does: the operator's words give up the option it
 * picked, and a pick gives up the words, so a live questionnaire never sends two answers to one question while a
 * question that takes several keeps both. A card the board raised itself keeps its `optionId` and its `text` together,
 * because that is one answer its own session is told, not two.
 *
 * The session counts and lanes come from the session list the app already holds, narrowed by the filters the operator
 * sets, which survive leaving the page and back. So do the rows the operator opened: a row's own status stays open when
 * they leave the Dashboard and come back, unlike a lane, which folds once the page is gone. It also answers a waiting
 * session and resumes a stopped one, one action at a time per session, keeping the last action's error until the
 * operator dismisses it or the next action starts. A successful action keeps its session blocked until the session list
 * shows the change it asked for, because the row that was clicked lives until the next list frame; a failure frees it at
 * once. The session list itself still arrives on the app's own stream.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import { answerAsk, dismissAsk, fetchCoordination } from "../api/coordination.ts";
import type { AskAnswerRequest, AskAnswerResponse, CoordinationSnapshot, DurableAsk } from "../api/coordination.ts";
import { loadHostMetrics, loadHostMetricsHistory } from "../api/control-surfaces.ts";
import type { HostMetrics } from "../api/schema/host.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";
import { answerQuestion, resumeSession } from "../api/sessions.ts";
import { loadWorkerMetrics, loadWorkerMetricsHistory, type WorkerMetrics } from "../api/workers.ts";
import {
  DASHBOARD_ROWS, EMPTY_FILTERS, askAnswerEntries, askCardQuestions, askDrafts, askNeedsOperator, askStep, storedAskDrafts,
  summarizeSessions, unansweredAskQuestion, type AskDraft, type SessionFilters,
} from "../lib/dashboard.ts";
import { CHART_WINDOWS, type ChartMetric, type ChartWindow } from "../lib/metric-chart.ts";
import { prefersReducedMotion } from "../lib/motion.ts";

export const DASHBOARD_POLL_MS = 5_000;
export const DASHBOARD_HISTORY_MS = 30 * 60_000;
/** How long a delivered card stays for its fold before the board is read again and removes it. It outlasts the card's
 * own 300ms fold, so the card is never cut off mid-animation. */
export const ASK_RESOLVED_HOLD_MS = 340;
/** This gateway's machine, named the way a session's worker is. */
export const GATEWAY_MACHINE = "gateway";
/** A read further apart than this from the last one left a gap the chart cannot fill from its samples. */
const GAP_MS = 30_000;

/** The page's views: the work in flight, the live agent & bot tree, and the machines that run it. */
export type DashboardTab = "work" | "tree" | "host";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What answering a waiting session sends: a chosen value or a confirmation. */
type AnswerChoice = { value: string } | { confirmed: boolean };

/** A host's samples, plus any this browser read after the one it reported. */
function joined(history: readonly HostMetrics[], known: readonly HostMetrics[]): readonly HostMetrics[] {
  const byTime = new Map(history.map((sample) => [sample.sampledAt, sample] as const));
  for (const sample of known) if (!byTime.has(sample.sampledAt)) byTime.set(sample.sampledAt, sample);
  return [...byTime.values()].sort((one, other) => Date.parse(one.sampledAt) - Date.parse(other.sampledAt));
}

const unchanged = (previous: readonly WorkerMetrics[], next: readonly WorkerMetrics[]) =>
  previous.length === next.length && previous.every((worker, index) => {
    const other = next[index];
    return other !== undefined && worker.id === other.id && worker.name === other.name && worker.state === other.state
      && worker.error === other.error && worker.metrics?.sampledAt === other.metrics?.sampledAt;
  });

/** One decision's request id, kept with the answer it was sent for: the same answer resends it, another gets its own. */
type AskRequest = { requestId: string; answer: string };

/** A request id the gateway can deduplicate on. It is only an identifier, so the platform's own is enough. */
const requestId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class DashboardController implements ReactiveController {
  metrics: HostMetrics | undefined;
  error = "";
  workers: readonly WorkerMetrics[] = [];
  workersError = "";
  chartMetric: ChartMetric = "cpu";
  chartWindow: ChartWindow = CHART_WINDOWS[0];
  /** Which view of the page is in front. */
  tab: DashboardTab = "work";
  /** The Tree view shows finished branches too, rather than folding them behind `Show N finished`. */
  treeShowFinished = false;
  /** Machines whose cards and line the operator hid; a new worker shows until it is hidden too. */
  hiddenMachines: ReadonlySet<string> = new Set();
  /** Each machine's samples, this gateway's under `GATEWAY_MACHINE`. */
  samples: ReadonlyMap<string, readonly HostMetrics[]> = new Map();
  /** The instant the pointer (or the keyboard) is on in the chart, or none. */
  chartHover: number | null = null;
  /** Expanded lane keys; a lane stays open only while it has more than `DASHBOARD_ROWS` rows. */
  expandedLists: ReadonlySet<string> = new Set();
  /** Session ids whose row shows its own status. It survives leaving the page and back, so a row the operator opened is
   * still open when they return. */
  expandedRows: ReadonlySet<string> = new Set();
  /** What narrows the lanes; it survives leaving the page and back, and a reload clears it. */
  filters: SessionFilters = EMPTY_FILTERS;
  /** Sessions with an action in flight, so a second click asks the gateway nothing. A session stays here after a
   * successful request until the list shows its outcome. */
  busy: ReadonlySet<string> = new Set();
  /** The last action's failure, shown until the operator dismisses it or the next action starts. */
  actionError = "";
  /** The gateway's shared status board, as of its last read; `undefined` until one arrived. */
  board: CoordinationSnapshot | undefined;
  /** Why the last read of the board failed, kept until one succeeds. */
  boardError = "";
  /** The ask a link named (`/dashboard?ask=<id>`), which the page opens and marks. */
  focusedAskId: string | null = null;
  /** Asks whose context block is open. The first open ask opens by itself, and a link names its own. */
  expandedAskIds: ReadonlySet<string> = new Set();
  /** What the operator picked and typed on each card, one draft per question it draws, by ask id. */
  askDraftsByAsk: ReadonlyMap<string, readonly AskDraft[]> = new Map();
  /** Which of its questions each card is showing, by ask id: a questionnaire draws one question at a time. */
  askStepByAsk: ReadonlyMap<string, number> = new Map();
  /** Why the last attempt to send one card asked nothing, by ask id: the question still waiting for its answer. */
  askErrorByAsk: ReadonlyMap<string, string> = new Map();
  /** Asks with an answer or a dismissal in flight, so a card cannot send twice. */
  busyAskIds: ReadonlySet<string> = new Set();
  /** Delivered asks still on the board for their fold, with the words each card confirms itself with: the card says so,
   * then the board is read again and the card goes. */
  resolvingAskIds: ReadonlyMap<string, string> = new Map();
  readonly #host: Pick<ReactiveControllerHost, "requestUpdate">;
  readonly #shown: () => boolean;
  readonly #groups: () => readonly SessionGroup[];
  readonly #load: () => Promise<HostMetrics>;
  readonly #loadWorkers: () => Promise<readonly WorkerMetrics[]>;
  readonly #loadHistory: (minutes: number) => Promise<readonly HostMetrics[]>;
  readonly #loadWorkerHistory: (minutes: number, ids: readonly string[]) => Promise<ReadonlyMap<string, readonly HostMetrics[]>>;
  readonly #answer: (id: string, questionId: string, answer: AnswerChoice) => Promise<void>;
  readonly #resume: (id: string) => Promise<void>;
  readonly #loadBoard: () => Promise<CoordinationSnapshot>;
  readonly #answerAsk: (id: string, body: AskAnswerRequest) => Promise<AskAnswerResponse>;
  readonly #dismissAsk: (id: string) => Promise<AskAnswerResponse>;
  /** The session list and filters the lanes were last folded against. */
  #folded: { groups: readonly SessionGroup[]; filters: SessionFilters } | undefined;
  /** What each successfully acted-on session must no longer show before it is free again: the question it answered,
   * or the status and failed run its resume started from. A session missing from the list is freed too. */
  #awaiting = new Map<string, (session: SessionView | undefined) => boolean>();
  /** One request id per ask and answer, so a resend of the same decision is not a second one. */
  #requests = new Map<string, AskRequest>();
  /** Whether the first open ask has already been opened by itself, which happens once per visit. */
  #seeded = false;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** One fold per resolving card, cleared with it. */
  readonly #resolveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** One read in flight per machine list, so a worker that is slow to answer never holds back this gateway's own
   * cards or the next poll of them. */
  #pendingHost: Promise<void> | undefined;
  #pendingWorkers: Promise<void> | undefined;
  #pendingHistory: Promise<void> | undefined;
  #pendingBoard: Promise<void> | undefined;

  constructor(
    host: Pick<ReactiveControllerHost, "requestUpdate" | "addController">, shown: () => boolean, groups: () => readonly SessionGroup[],
    load: () => Promise<HostMetrics> = loadHostMetrics, loadWorkers: () => Promise<readonly WorkerMetrics[]> = loadWorkerMetrics,
    loadHistory: (minutes: number) => Promise<readonly HostMetrics[]> = loadHostMetricsHistory,
    loadWorkerHistory: (minutes: number, ids: readonly string[]) => Promise<ReadonlyMap<string, readonly HostMetrics[]>> = loadWorkerMetricsHistory,
    answer: (id: string, questionId: string, answer: AnswerChoice) => Promise<void> = answerQuestion,
    resume: (id: string) => Promise<void> = resumeSession,
    loadBoard: () => Promise<CoordinationSnapshot> = () => fetchCoordination(),
    answerDurable: (id: string, body: AskAnswerRequest) => Promise<AskAnswerResponse> = answerAsk,
    dismissDurable: (id: string) => Promise<AskAnswerResponse> = dismissAsk,
  ) {
    this.#host = host;
    this.#shown = shown;
    this.#groups = groups;
    this.#load = load;
    this.#loadWorkers = loadWorkers;
    this.#loadHistory = loadHistory;
    this.#loadWorkerHistory = loadWorkerHistory;
    this.#answer = answer;
    this.#resume = resume;
    this.#loadBoard = loadBoard;
    this.#answerAsk = answerDurable;
    this.#dismissAsk = dismissDurable;
    host.addController(this);
  }

  hostDisconnected(): void {
    this.stop();
  }

  hostUpdate(): void {
    this.#release();
    if (!this.expandedLists.size) return;
    if (!this.#shown()) {
      this.expandedLists = new Set();
      this.#folded = undefined;
      return;
    }
    const groups = this.#groups();
    const filters = this.filters;
    if (this.#folded?.groups === groups && this.#folded.filters === filters) return;
    this.#folded = { groups, filters };
    const sizes = new Map<string, number>(summarizeSessions(groups, filters, this.asks).lanes.map((lane) => [lane.key, lane.rows.length]));
    const kept = [...this.expandedLists].filter((key) => (sizes.get(key) ?? 0) > DASHBOARD_ROWS);
    if (kept.length < this.expandedLists.size) this.expandedLists = new Set(kept);
  }

  /** Every ask the board holds that still wants the operator. */
  get asks(): readonly DurableAsk[] {
    return (this.board?.asks ?? []).filter(askNeedsOperator);
  }

  /** What the sidebar's Dashboard entry counts: the decisions waiting on the operator. The board knows about a plan
   * nobody's status shows, and the session list knows about a question the last board read has not seen yet, so the
   * larger of the two is what HUI says, and neither can hide the other. */
  get needsYouCount(): number {
    const waiting = this.#groups().reduce((count, group) => count + group.sessions.filter((session) =>
      !session.archived && !session.parentId && session.status === "waiting").length, 0);
    return Math.max(this.board?.counts.needsYou ?? 0, waiting);
  }

  setTab = (tab: DashboardTab): void => {
    if (tab === this.tab) return;
    this.tab = tab;
    this.#host.requestUpdate();
  };

  /** Opens an ask the address named: the page shows its work and the card's context, and marks the card. */
  focusAsk(askId: string | null): void {
    const previous = this.focusedAskId;
    const focused = askId?.trim() ? askId.trim() : null;
    this.focusedAskId = focused;
    this.tab = "work";
    const next = new Set(this.expandedAskIds);
    if (previous && previous !== focused) next.delete(previous);
    if (focused) next.add(focused);
    this.expandedAskIds = next;
    this.#host.requestUpdate();
  }

  toggleAskContext = (id: string): void => {
    const next = new Set(this.expandedAskIds);
    if (!next.delete(id)) next.add(id);
    this.expandedAskIds = next;
    this.#host.requestUpdate();
  };

  /** Picks one option on one question of a card. A question that takes one option sets it — a radio has no unchecked
   * state, so clicking it again keeps it — and, where one answer is all the question takes, gives up the words it held;
   * a question that takes several toggles the option it names and keeps them. */
  selectAskOption = (id: string, questionIndex: number, optionId: string): void => {
    const { several, oneAnswer } = this.#questionShape(id, questionIndex);
    this.#writeDraft(id, questionIndex, (current) => ({
      ...current,
      selected: several
        ? (current.selected.includes(optionId) ? current.selected.filter((each) => each !== optionId) : [...current.selected, optionId])
        : [optionId],
      ...(oneAnswer ? { text: "" } : {}),
    }));
  };

  /** The operator's own words on one question of a card. The page redraws with them because **Send Answer** turns on
   * with the first character typed; the field itself is written back with `live`, so the caret stays where it was.
   * Words on a question that takes one answer replace the option it picked, as the chat's own card does, so the card
   * never sends two answers to one question; a question that takes several keeps both. */
  setAskText = (id: string, questionIndex: number, text: string): void => {
    const { oneAnswer } = this.#questionShape(id, questionIndex);
    this.#writeDraft(id, questionIndex, (current) => ({ ...current, text, ...(oneAnswer && text.trim() ? { selected: [] } : {}) }));
  };

  /** Which of its questions one card is showing, held inside the questions it draws: a card nobody stepped is on its
   * first, and a board that drops a question never leaves the card past its last one. */
  askStepOf(ask: DurableAsk): number {
    return askStep(ask, this.askStepByAsk);
  }

  /** Steps one card to one of its questions. **Next** never waits for an answer, so the operator can walk past a blank
   * question and come back to it; the card names it when they press **Send Answer**. */
  setAskStep = (id: string, step: number): void => {
    const next = new Map(this.askStepByAsk);
    next.set(id, step);
    this.askStepByAsk = next;
    this.#host.requestUpdate();
  };

  /**
   * What one question of a card holds on its own. A live questionnaire sends one `answers` entry per question, and the
   * session refuses a question that takes one answer both a pick and words (`"Scope" takes one answer.`), so such a
   * question holds one or the other. A card the board raised itself sends its `optionId` and its `text` together, which
   * is the answer its own session is told and its own card records, so it keeps both.
   */
  #questionShape(id: string, questionIndex: number): { several: boolean; oneAnswer: boolean } {
    const ask = this.asks.find((each) => each.id === id);
    const question = ask ? askCardQuestions(ask)[questionIndex] : undefined;
    const several = question?.multiSelect === true;
    return { several, oneAnswer: Boolean(ask?.questions?.length) && !several };
  }

  /** Writes one question's draft, padding the card's drafts up to it, and clears whatever the card last complained
   * about: the operator is answering it. */
  #writeDraft(id: string, questionIndex: number, write: (current: AskDraft) => AskDraft): void {
    const held = this.askDraftsByAsk.get(id) ?? [];
    const index = Math.max(0, questionIndex);
    const drafts = Array.from({ length: Math.max(held.length, index + 1) }, (_, at) => held[at] ?? { selected: [], text: "" });
    drafts[index] = write(drafts[index]!);
    this.askDraftsByAsk = new Map(this.askDraftsByAsk).set(id, drafts);
    this.#setAskError(id, "");
    this.#host.requestUpdate();
  }

  /** Keeps a card's own complaint, or clears it, redrawing only when it says something new. */
  #setAskError(id: string, failure: string): void {
    if ((this.askErrorByAsk.get(id) ?? "") === failure) return;
    const next = new Map(this.askErrorByAsk);
    if (failure) next.set(id, failure);
    else next.delete(id);
    this.askErrorByAsk = next;
  }

  toggleList = (key: string): void => {
    const next = new Set(this.expandedLists);
    if (!next.delete(key)) next.add(key);
    this.expandedLists = next;
    this.#host.requestUpdate();
  };

  /** Shows or folds the Tree view's finished branches. A filter or search hides the toggle and draws them all. */
  toggleTreeShowFinished = (): void => {
    this.treeShowFinished = !this.treeShowFinished;
    this.#host.requestUpdate();
  };

  /** Opens or folds one session row's own status. Nothing else folds it, and leaving the page keeps it as it is. */
  toggleRow = (id: string): void => {
    const next = new Set(this.expandedRows);
    if (!next.delete(id)) next.add(id);
    this.expandedRows = next;
    this.#host.requestUpdate();
  };

  /** Narrows the lanes by a patch of the filters; a choice that no longer exists stays set and matches nothing. */
  setFilters = (patch: Partial<SessionFilters>): void => {
    this.filters = { ...this.filters, ...patch };
    this.#host.requestUpdate();
  };

  clearFilters = (): void => {
    this.filters = EMPTY_FILTERS;
    this.#host.requestUpdate();
  };

  dismissActionError = (): void => {
    if (!this.actionError) return;
    this.actionError = "";
    this.#host.requestUpdate();
  };

  /** Answers a waiting session's own question route; another click asks nothing while its answer is in flight and until
   * the list shows the question gone, so the row still on screen cannot answer twice. */
  answer = (session: SessionView, question: NonNullable<SessionView["question"]>, answer: AnswerChoice): void => {
    const id = session.id;
    const questionId = question.id;
    void this.#act(id, () => this.#answer(id, questionId, answer), (current) => current?.question?.id !== questionId);
  };

  /** Resumes a stopped session; another click asks nothing until the list shows its status or failed run changed, so
   * the row still on screen cannot resume twice. */
  resume = (session: SessionView): void => {
    const { id, status, runFailed } = session;
    void this.#act(id, () => this.#resume(id), (current) =>
      current === undefined || current.status !== status || current.runFailed !== runFailed);
  };

  /** Answers one ask with what the card holds: one answer per question it draws, the option picked, the operator's own
   * words, or the yes or no a question that asks one takes. A question still waiting sends nothing and says which one,
   * and a card already sending asks nothing again. */
  answerDurableAsk = (ask: DurableAsk, confirmed?: boolean): void => {
    if (confirmed === undefined) {
      const missing = unansweredAskQuestion(ask, this.askDraftsByAsk);
      if (missing) {
        // The card names the first question that holds it, in its own order, rather than sending half an answer.
        this.#setAskError(ask.id, `Answer “${missing.header || missing.question}”, or cancel.`);
        this.#host.requestUpdate();
        return;
      }
      this.#setAskError(ask.id, "");
    }
    const body = this.#answerBody(ask, confirmed);
    if (!body) return;
    void this.#actOnAsk(ask, () => this.#answerAsk(ask.id, body), "Answer sent");
  };

  /** Takes one ask off the board. */
  dismissDurableAsk = (ask: DurableAsk): void => {
    void this.#actOnAsk(ask, () => this.#dismissAsk(ask.id), "Dismissed");
  };

  /** What sending this card would ask, or nothing when it holds no answer yet. A crossed `confirmed` is the answer to a
   * question that asks yes or no, which is what a runtime's own confirm question is: it offers no option and takes no
   * words, so the card's two buttons are its whole answer. A live questionnaire sends one entry per question it draws,
   * and every other ask keeps the one option, the words, or the confirmation it always sent. */
  #answerBody(ask: DurableAsk, confirmed?: boolean): AskAnswerRequest | undefined {
    if (confirmed !== undefined) return { requestId: this.#requestId(ask.id, JSON.stringify({ confirmed })), confirmed };
    const digest = ask.planDigest ? { expectedPlanDigest: ask.planDigest } : {};
    if (ask.questions?.length) {
      const answer = { answers: askAnswerEntries(ask, this.askDraftsByAsk), ...digest };
      return { requestId: this.#requestId(ask.id, JSON.stringify(answer)), ...answer };
    }
    const [draft] = askDrafts(ask, this.askDraftsByAsk);
    const option = ask.options.find((choice) => draft?.selected.includes(choice.id));
    const text = (draft?.text ?? "").trim();
    const answer: Omit<AskAnswerRequest, "requestId"> = {
      ...(option ? { optionId: option.id } : {}),
      ...(text ? { text } : {}),
      ...digest,
    };
    if (!option && !text) return undefined;
    return { requestId: this.#requestId(ask.id, JSON.stringify(answer)), ...answer };
  }

  /** The request id for one ask and one answer: the same answer resends the id it was given, so a retry after a failure
   * is the decision already recorded rather than a second, different one. */
  #requestId(askId: string, answer: string): string {
    const known = this.#requests.get(askId);
    if (known?.answer === answer) return known.requestId;
    const next = { requestId: requestId(), answer };
    this.#requests.set(askId, next);
    return next.requestId;
  }

  /** Sends one ask's answer or dismissal: marks the card busy, then settles it with the request's answer or its error,
   * reading the board again the moment it settled — or, for a delivered card, once its fold has played — so the lane
   * shows what the gateway now holds. A card the gateway has
   * not delivered the answer to keeps the operator's drafts and the request id it sent, because that decision is still
   * theirs to retry; a delivered one clears them, since the decision is the gateway's now. */
  async #actOnAsk(ask: DurableAsk, request: () => Promise<AskAnswerResponse>, words: string): Promise<void> {
    if (this.busyAskIds.has(ask.id)) return;
    // A newer action on the same card ends the fold the last one left, so its timer never outlives the answer it was for.
    this.#releaseResolving(ask.id, false);
    this.busyAskIds = new Set(this.busyAskIds).add(ask.id);
    this.actionError = "";
    this.#host.requestUpdate();
    let settled: AskAnswerResponse;
    try {
      settled = await request();
    } catch (error) {
      this.actionError = message(error);
      const free = new Set(this.busyAskIds);
      free.delete(ask.id);
      this.busyAskIds = free;
      this.#host.requestUpdate();
      return;
    }
    const free = new Set(this.busyAskIds);
    free.delete(ask.id);
    this.busyAskIds = free;
    if (settled.ask.state === "delivered") {
      this.#requests.delete(ask.id);
      const drafts = new Map(this.askDraftsByAsk);
      drafts.delete(ask.id);
      this.askDraftsByAsk = drafts;
      // The card is done with: a later card of the same id opens on its first question, as a new one does.
      const steps = new Map(this.askStepByAsk);
      steps.delete(ask.id);
      this.askStepByAsk = steps;
      // The card confirms itself where it is, and the board is read again only once that fold has played: the removal
      // is what the fold ends with. A window that asked for less motion has no fold to wait for.
      if (this.#holdResolving(ask.id, words)) {
        this.#host.requestUpdate();
        return;
      }
    }
    this.#host.requestUpdate();
    this.#refreshBoard();
  }

  /** Keeps a delivered card resolving for its fold, and reads the board again when it ends. False when this window
   * asked for less motion: the card then goes at once, exactly as it always did. */
  #holdResolving(id: string, words: string): boolean {
    if (prefersReducedMotion()) return false;
    this.resolvingAskIds = new Map(this.resolvingAskIds).set(id, words);
    this.#resolveTimers.set(id, setTimeout(() => this.#releaseResolving(id, true), ASK_RESOLVED_HOLD_MS));
    return true;
  }

  /** Ends one card's fold, and reads the board again unless the caller is tearing the page down. */
  #releaseResolving(id: string, redraw: boolean): void {
    const timer = this.#resolveTimers.get(id);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.#resolveTimers.delete(id);
    const kept = new Map(this.resolvingAskIds);
    kept.delete(id);
    this.resolvingAskIds = kept;
    this.#host.requestUpdate();
    if (redraw) this.#refreshBoard();
  }

  /** Runs one action for a session: marks it busy, then settles it with the request's answer or its error. A request
   * that succeeded keeps the session busy until `changed` sees the list catch up; a failure frees it at once, so the
   * operator can try again. */
  async #act(id: string, request: () => Promise<void>, changed: (session: SessionView | undefined) => boolean): Promise<void> {
    if (this.busy.has(id)) return;
    this.busy = new Set(this.busy).add(id);
    this.actionError = "";
    this.#host.requestUpdate();
    try {
      await request();
    } catch (error) {
      this.actionError = message(error);
      this.#free(id);
      this.#host.requestUpdate();
      return;
    }
    this.#awaiting.set(id, changed);
    this.#host.requestUpdate();
  }

  /** Frees a session now: its request failed, so there is nothing to wait for. */
  #free(id: string): void {
    this.#awaiting.delete(id);
    if (!this.busy.has(id)) return;
    const busy = new Set(this.busy);
    busy.delete(id);
    this.busy = busy;
  }

  /** Frees every session a successful action left blocked once the list shows the change it asked for, including one
   * that left the list. No timer guesses: the list itself says whether the row still shows the action's subject. */
  #release(): void {
    if (!this.#awaiting.size) return;
    const sessions = new Map<string, SessionView>();
    for (const group of this.#groups()) for (const session of group.sessions) sessions.set(session.id, session);
    const busy = new Set(this.busy);
    let freed = false;
    for (const [id, changed] of this.#awaiting) {
      if (!changed(sessions.get(id))) continue;
      this.#awaiting.delete(id);
      freed = busy.delete(id) || freed;
    }
    if (freed) this.busy = busy;
  }

  /** Whether the machine's cards and line show: this gateway's, a worker's, or one the operator can chart. */
  shows(machine: string): boolean {
    return !this.hiddenMachines.has(machine);
  }

  toggleMachine = (machine: string): void => {
    const next = new Set(this.hiddenMachines);
    if (!next.delete(machine)) next.add(machine);
    this.hiddenMachines = next;
    this.#host.requestUpdate();
    void this.#readHistory();
  };

  setChartHover = (at: number | null): void => {
    if (at === this.chartHover) return;
    this.chartHover = at;
    this.#host.requestUpdate();
  };

  setChartMetric = (metric: ChartMetric): void => {
    if (metric === this.chartMetric) return;
    this.chartMetric = metric;
    this.#host.requestUpdate();
  };

  setChartWindow = (minutes: ChartWindow): void => {
    if (minutes === this.chartWindow) return;
    this.chartWindow = minutes;
    this.#host.requestUpdate();
    void this.#readHistory();
  };

  start(): void {
    if (this.#timer !== undefined) return;
    this.refresh();
    void this.#readHistory();
    this.#timer = setInterval(() => {
      if (!this.#shown()) this.stop();
      else if (!document.hidden) this.refresh();
    }, DASHBOARD_POLL_MS);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    for (const timer of this.#resolveTimers.values()) clearTimeout(timer);
    this.#resolveTimers.clear();
    if (this.resolvingAskIds.size) this.resolvingAskIds = new Map();
  }

  refresh = (): void => {
    this.#pendingHost ??= this.#readHost().finally(() => { this.#pendingHost = undefined; });
    this.#pendingWorkers ??= this.#readWorkers().finally(() => { this.#pendingWorkers = undefined; });
    this.#beginBoardRead();
  };

  /** Reads the board again the moment the read in flight answered, which is what an answer or a dismissal asks for: the
   * next poll must not be what shows the decision settled. */
  #refreshBoard(): void {
    const pending = this.#pendingBoard;
    if (!pending) {
      this.#beginBoardRead();
      return;
    }
    void pending.then(() => this.#beginBoardRead());
  }

  #beginBoardRead(): void {
    // A card confirming itself is still on the board, so a poll that read now would take it away before its fold has
    // played: the read waits for it, and `#releaseResolving` asks for the one that removes it.
    if (this.#pendingBoard || this.resolvingAskIds.size) return;
    this.#pendingBoard = this.#readCoordination().finally(() => { this.#pendingBoard = undefined; });
  }

  async #readHost(): Promise<void> {
    await this.#load().then((metrics) => {
      const gap = this.#keep(GATEWAY_MACHINE, metrics);
      if (this.#applyHost(metrics)) this.#host.requestUpdate();
      if (gap) void this.#readHistory();
    }, (error: unknown) => {
      if (this.#failHost(message(error))) this.#host.requestUpdate();
    });
  }

  async #readWorkers(): Promise<void> {
    await this.#loadWorkers().then((workers) => {
      const known = new Set(this.workers.map((worker) => worker.id));
      const gap = workers.reduce((seen, worker) => this.#keep(worker.id, worker.metrics) || seen, false);
      // A worker that reported for the first time has a line to fill from its host.
      const arrived = workers.some((worker) => worker.metrics && this.shows(worker.id) && !known.has(worker.id));
      if (this.#applyWorkers(workers)) this.#host.requestUpdate();
      if (gap || arrived) void this.#readHistory();
    }, (error: unknown) => {
      if (this.#failWorkers(message(error))) this.#host.requestUpdate();
    });
  }

  /** Reads the status board: a snapshot the page already holds redraws nothing, because `revision` is the store's write
   * counter and an unchanged board is the same board. */
  async #readCoordination(): Promise<void> {
    await this.#loadBoard().then((board) => {
      if (this.#applyBoard(board)) this.#host.requestUpdate();
    }, (error: unknown) => {
      const failure = message(error);
      if (failure === this.boardError) return;
      this.boardError = failure;
      this.#host.requestUpdate();
    });
  }

  /** Reads the visible machines' samples again, after the page opens, a window or a machine changes, or a poll found
   * a gap. A call while one is in flight waits for it and reads once more, so a machine that just appeared is asked
   * for its own samples too. */
  #readHistory(): Promise<void> {
    const queued = (this.#pendingHistory ?? Promise.resolve()).then(() => this.#fetchHistory());
    const tracked = queued.finally(() => { if (this.#pendingHistory === tracked) this.#pendingHistory = undefined; });
    this.#pendingHistory = tracked;
    return tracked;
  }

  async #fetchHistory(): Promise<void> {
    const minutes = this.chartWindow;
    const host = this.shows(GATEWAY_MACHINE) ? this.#loadHistory(minutes).catch(() => undefined) : undefined;
    const ids = this.workers.filter((worker) => worker.metrics && this.shows(worker.id)).map((worker) => worker.id);
    const workers = ids.length ? this.#loadWorkerHistory(minutes, ids).catch(() => undefined) : undefined;
    const [hostSamples, workerSamples] = await Promise.all([host, workers]);
    // A slower answer for another window is dropped: the chart shows what it asked for.
    if (minutes !== this.chartWindow) return;
    const samples = new Map(this.samples);
    if (hostSamples) samples.set(GATEWAY_MACHINE, joined(hostSamples, this.samples.get(GATEWAY_MACHINE) ?? []));
    for (const [id, history] of workerSamples ?? []) samples.set(id, joined(history, this.samples.get(id) ?? []));
    for (const id of samples.keys()) {
      if (id !== GATEWAY_MACHINE && !this.workers.some((worker) => worker.id === id)) samples.delete(id);
    }
    this.samples = samples;
    this.#host.requestUpdate();
  }

  /** Adds a poll's sample to its machine's line, and says whether it left a gap. */
  #keep(machine: string, metrics: HostMetrics | undefined): boolean {
    if (!metrics || !this.shows(machine)) return false;
    const known = this.samples.get(machine) ?? [];
    if (known.at(-1)?.sampledAt === metrics.sampledAt) return false;
    const last = known.at(-1);
    const gap = last === undefined ? false : Date.parse(metrics.sampledAt) - Date.parse(last.sampledAt) > GAP_MS;
    const cutoff = Date.parse(metrics.sampledAt) - DASHBOARD_HISTORY_MS;
    const samples = new Map(this.samples);
    samples.set(machine, [...known, metrics].filter((sample) => Date.parse(sample.sampledAt) >= cutoff));
    this.samples = samples;
    return gap;
  }

  #failHost(failure: string): boolean {
    if (failure === this.error) return false;
    this.error = failure;
    return true;
  }

  #failWorkers(failure: string): boolean {
    if (failure === this.workersError) return false;
    this.workersError = failure;
    return true;
  }

  #applyHost(metrics: HostMetrics): boolean {
    if (!this.error && metrics.sampledAt === this.metrics?.sampledAt) return false;
    this.metrics = metrics;
    this.error = "";
    return true;
  }

  #applyWorkers(workers: readonly WorkerMetrics[]): boolean {
    const changed = Boolean(this.workersError) || !unchanged(this.workers, workers);
    this.workersError = "";
    if (!changed) return false;
    this.workers = workers;
    return true;
  }

  /** Assigns the board only when its revision moved, and opens the first ask that still wants the operator once, so the
   * page never shows a decision folded away the moment it arrives. Every read also hands back the answer the board says
   * was given, for a card this page holds no draft for: a reload, or a card whose delivery failed, draws what the
   * operator chose. A draft the operator already has is never overwritten. */
  #applyBoard(board: CoordinationSnapshot): boolean {
    // A card confirming itself is on the board this page holds, and a read that left before the answer settled lacks it:
    // applying that one would cut the fold short. The fold's own read applies the board that removes it.
    if (this.resolvingAskIds.size) return false;
    const changed = Boolean(this.boardError) || board.revision !== this.board?.revision;
    this.boardError = "";
    const seeded = this.#seedAskDrafts(board.asks);
    if (!changed) return seeded;
    this.board = board;
    if (!this.#seeded) {
      this.#seeded = true;
      const first = board.asks.find(askNeedsOperator);
      if (first) this.expandedAskIds = new Set(this.expandedAskIds).add(first.id);
    }
    return true;
  }

  /** Draws each card's recorded answer back as picked, once: an ask the operator already has a draft for keeps it. */
  #seedAskDrafts(asks: readonly DurableAsk[]): boolean {
    let seeded: Map<string, readonly AskDraft[]> | undefined;
    for (const ask of asks) {
      if (!askNeedsOperator(ask) || this.askDraftsByAsk.has(ask.id)) continue;
      const stored = storedAskDrafts(ask);
      if (!stored) continue;
      seeded ??= new Map(this.askDraftsByAsk);
      seeded.set(ask.id, stored);
    }
    if (!seeded) return false;
    this.askDraftsByAsk = seeded;
    return true;
  }
}
