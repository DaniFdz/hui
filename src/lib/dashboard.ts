/**
 * The Dashboard's projection of the two things it draws, from state the app already holds: the sessions in the registry,
 * and the durable asks the gateway's status board holds. One projection, three lanes, each naming what the operator can
 * do next. `Needs you` holds every ask still waiting on a decision and every stopped session no ask speaks for — a
 * session whose runtime went away (`error`, `disconnected`) or whose last turn failed (it settles idle with a live
 * runtime, so the row can resume it). `In flight` holds the ones at work, and `Ready & Parked` the ones whose answer
 * nobody must give: an idle session, an unread answer, a session idle in Done and anything a chief recorded as ready.
 * A lane keeps its rows in the order the operator should take them: the longest wait first, because a decision that has
 * waited is the one to answer; `In flight` leads with the newest, because that is where the work is. An ask comes before
 * a stopped session in `Needs you`: one can be answered here, the other only opened.
 *
 * Filters narrow the lanes without reordering them, by group, status, worker, Kanban stage and a text query. A session
 * answers every dimension; an ask carries a group and text and no status, worker or stage, so one is dropped as soon as
 * any of those three narrows the board. A choice's count is what picking it would show — the rows that pass the other
 * filters, its own dimension left out — and the choices themselves always come from every session in flight and every
 * ask, so they do not vanish while the operator filters.
 *
 * `coordinationRowBySession` reads the board's own row for a session, which is where a chief's metadata lives: what the
 * session is doing, what it depends on, how many contract revisions it still owes, and how the supervisor spent its
 * budget. A row that names a session the registry no longer lists is the caller's to ignore. Subagents count on their
 * parent and archived sessions are not sessions here.
 *
 * One decision's card is read here too, so the controller and the view agree on what it draws: the questions it answers
 * (`askCardQuestions`), the drafts index-aligned with them (`askDrafts`), whether each of them is answered yet
 * (`askQuestionAnswered`, `unansweredAskQuestion`), what sending the card would answer (`askAnswerEntries`), and what the
 * gateway already holds as answered (`storedAskDrafts`).
 */
import type { AskAnswer, AskOption, CoordinationSessionRow, CoordinationSnapshot, DurableAsk } from "../api/schema/coordination.ts";
import type { SessionGroup, SessionStage, SessionStatus, SessionView } from "../api/schema/sessions.ts";
import { SESSION_STAGE_LABELS, isSessionStage } from "./kanban.ts";
import { sessionGroupLabel } from "./session/sessions.ts";

export const DASHBOARD_STATUS_LABELS: Readonly<Record<SessionStatus, string>> = {
  waiting: "Needs input",
  error: "Error",
  disconnected: "Disconnected",
  reconnecting: "Reconnecting",
  running: "Running",
  starting: "Starting",
  idle: "Idle",
};

/** The rows a lane draws before its Show all button. */
export const DASHBOARD_ROWS = 3;

/** The worker value of a session running on this gateway, which has no worker record. */
export const LOCAL_WORKER = "local";

/** What a lane says the operator can do, in lane order. */
export type SessionLaneKey = "needs-you" | "flight" | "ready";

/** One thing a lane draws: a decision waiting on the operator, or a session. */
export type DashboardRow =
  | { kind: "ask"; ask: DurableAsk }
  | { kind: "session"; session: SessionView };

export type SessionLane = { key: SessionLaneKey; label: string; rows: readonly DashboardRow[] };

const LANES: readonly { key: SessionLaneKey; label: string }[] = [
  { key: "needs-you", label: "Needs you" },
  { key: "flight", label: "In flight" },
  { key: "ready", label: "Ready & Parked" },
];

/** The lane a session is drawn in. A pending question is the ask the board holds, so its session is named by that card
 * and is not drawn twice; a session that is only stopped, or only waiting for a question no ask speaks for yet, is. */
export function laneOf(session: SessionView): SessionLaneKey {
  switch (session.status) {
    case "running":
    case "starting":
    case "reconnecting": return "flight";
    case "waiting":
    case "error":
    case "disconnected": return "needs-you";
    case "idle": return session.runFailed ? "needs-you" : "ready";
  }
}

/** Whether an ask still wants the operator: raised and unanswered, or answered and not yet delivered. The gateway's own
 * rule (`server/coordination/projection.ts`), so the lane draws exactly the cards its counts name. */
export function askNeedsOperator(ask: DurableAsk): boolean {
  return ask.state === "open" || ask.state === "answered";
}

/** What narrows the lanes. An empty value is no filter on that dimension. */
export type SessionFilters = { group: string; status: SessionStatus | ""; worker: string; stage: SessionStage | ""; query: string };

export const EMPTY_FILTERS: SessionFilters = { group: "", status: "", worker: "", stage: "", query: "" };

/** One value a filter offers, with how many rows in flight carry it. */
export type FilterOption = { value: string; label: string; count: number };
export type FilterOptions = { groups: FilterOption[]; statuses: FilterOption[]; workers: FilterOption[]; stages: FilterOption[] };

export type SessionSummary = {
  /** Top-level sessions in flight, before filtering. */
  total: number;
  /** Top-level sessions in flight that pass the filters. */
  matched: number;
  /** Every ask that still wants the operator and passes the filters. */
  asks: number;
  /** Over the matched sessions. */
  statuses: Record<SessionStatus, number>;
  /** Over the matched sessions. */
  stages: Record<SessionStage, number>;
  /** Always all three, in lane order. */
  lanes: SessionLane[];
  subagents: ReadonlyMap<string, { total: number; active: number }>;
};

const sessionText = (session: SessionView) => `${session.title} ${session.displayCwd} ${session.group}`;
/** What an ask's text query reads: the card's own words on every question it draws, the session it belongs to and its
 * group. A questionnaire's later questions are as much the card's words as its first one's. */
const askText = (ask: DurableAsk) => `${ask.title} ${ask.question} ${ask.sessionTitle} ${ask.group} ${askQuestionsText(ask)}`;

/** Every question's header, question and option labels, as one line the query reads. */
const askQuestionsText = (ask: DurableAsk) => askCardQuestions(ask)
  .flatMap((question) => [question.header, question.question, ...question.options.map((option) => option.label)])
  .join(" ");

const readTime = (value: string): number | undefined => {
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
};

/** Which of the five dimensions a session passes, each on its own, so a filter's choice can be counted with the other
 * dimensions applied and its own left out. `query` is already trimmed and lowercased. */
function passesDimensions(session: SessionView, filters: SessionFilters, query: string): Record<keyof SessionFilters, boolean> {
  return {
    group: !filters.group || session.group === filters.group,
    status: !filters.status || session.status === filters.status,
    worker: !filters.worker || (session.worker?.id ?? LOCAL_WORKER) === filters.worker,
    stage: !filters.stage || (isSessionStage(session.stage) && session.stage === filters.stage),
    query: !query || sessionText(session).toLocaleLowerCase().includes(query),
  };
}

function matches(session: SessionView, filters: SessionFilters, query: string): boolean {
  const passed = passesDimensions(session, filters, query);
  return passed.group && passed.status && passed.stage && passed.worker && passed.query;
}

/** Whether a session passes every dimension of the filters. Archived sessions, subagents and asks are the caller's to
 * leave out: this only reads the dimensions. */
export function matchesFilters(session: SessionView, filters: SessionFilters): boolean {
  return matches(session, filters, filters.query.trim().toLocaleLowerCase());
}

/** The dimensions an ask carries on its own: its group and its text. It has no status, worker or stage, so a filter on
 * one of those three leaves it out, and `except` names the dimension a count leaves out. */
function askPasses(ask: DurableAsk, filters: SessionFilters, query: string, except?: keyof SessionFilters): boolean {
  const passed = {
    group: !filters.group || ask.group === filters.group,
    status: !filters.status,
    worker: !filters.worker,
    stage: !filters.stage,
    query: !query || askText(ask).toLocaleLowerCase().includes(query),
  };
  return (Object.keys(passed) as (keyof SessionFilters)[])
    .every((dimension) => dimension === except || passed[dimension]);
}

/** Whether an ask passes the filters: the same dimensions a session is narrowed by, read on what an ask carries. */
export function askMatchesFilters(ask: DurableAsk, filters: SessionFilters): boolean {
  return askPasses(ask, filters, filters.query.trim().toLocaleLowerCase());
}

/** Whether a session is in flight: a top-level session that is not archived. A session idle in Done is one of them:
 * it is finished with its work, which is what `Ready & Parked` says. */
function inFlight(session: SessionView): boolean {
  return !session.archived && !session.parentId;
}

/** Longest wait first; a time HUI cannot read sorts last. */
const longestWaitFirst = (a: DashboardRow, b: DashboardRow) => {
  const first = readTime(a.kind === "ask" ? a.ask.createdAt : a.session.updatedAt);
  const second = readTime(b.kind === "ask" ? b.ask.createdAt : b.session.updatedAt);
  if (first === undefined) return second === undefined ? 0 : 1;
  if (second === undefined) return -1;
  return first - second;
};

/** Newest first; a time HUI cannot read sorts last. */
const newestFirst = (a: DashboardRow, b: DashboardRow) => {
  const first = readTime(a.kind === "ask" ? a.ask.createdAt : a.session.updatedAt);
  const second = readTime(b.kind === "ask" ? b.ask.createdAt : b.session.updatedAt);
  if (first === undefined) return second === undefined ? 0 : 1;
  if (second === undefined) return -1;
  return second - first;
};

const emptyStatuses = (): Record<SessionStatus, number> => ({ waiting: 0, error: 0, disconnected: 0, reconnecting: 0, running: 0, starting: 0, idle: 0 });
const emptyStages = (): Record<SessionStage, number> => ({ investigation: 0, implementation: 0, testing: 0, done: 0 });

export function summarizeSessions(
  groups: readonly SessionGroup[],
  filters: SessionFilters = EMPTY_FILTERS,
  asks: readonly DurableAsk[] = [],
): SessionSummary {
  const statuses = emptyStatuses();
  const stages = emptyStages();
  const subagents = new Map<string, { total: number; active: number }>();
  const buckets: Record<SessionLaneKey, DashboardRow[]> = { "needs-you": [], flight: [], ready: [] };
  const query = filters.query.trim().toLocaleLowerCase();
  const waiting = asks.filter(askNeedsOperator);
  const asked = new Set(waiting.map((ask) => ask.sessionId));
  let total = 0;
  let matched = 0;
  // One pass over the list: each session is filtered once and dropped into its lane, never refiltered per lane.
  for (const group of groups) {
    for (const session of group.sessions) {
      if (session.archived) continue;
      if (session.parentId) {
        const count = subagents.get(session.parentId) ?? { total: 0, active: 0 };
        subagents.set(session.parentId, { total: count.total + 1, active: count.active + (session.status === "idle" ? 0 : 1) });
        continue;
      }
      total += 1;
      if (!matches(session, filters, query)) continue;
      matched += 1;
      statuses[session.status] += 1;
      if (isSessionStage(session.stage)) stages[session.stage] += 1;
      const lane = laneOf(session);
      // The card speaks for the session: one decision is answered once, and its row would repeat it.
      if (lane === "needs-you" && asked.has(session.id)) continue;
      buckets[lane].push({ kind: "session", session });
    }
  }
  const asking = waiting.filter((ask) => askPasses(ask, filters, query));
  buckets["needs-you"].push(...asking.map((ask): DashboardRow => ({ kind: "ask", ask })));
  return {
    total,
    matched,
    asks: asking.length,
    statuses,
    stages,
    lanes: LANES.map(({ key, label }) => ({
      key,
      label,
      // An ask leads the lane it is in: it can be answered here, a stopped session can only be opened.
      rows: key === "needs-you"
        ? [...buckets[key].filter((row) => row.kind === "ask").sort(longestWaitFirst), ...buckets[key].filter((row) => row.kind === "session").sort(longestWaitFirst)]
        : buckets[key].sort(key === "flight" ? newestFirst : longestWaitFirst),
    })),
    subagents,
  };
}

const byCountThenLabel = (a: FilterOption, b: FilterOption) => b.count - a.count || a.label.localeCompare(b.label);

/** The values the operator can filter by. The choices always come from every session in flight and every ask that needs
 * the operator, so a value never disappears while another filter is active, and a choice is only offered when it can
 * narrow: an ungrouped session has no group option because the empty value already means every group. Each count is what
 * picking that choice would show: the rows that pass every other dimension, its own left out, so a picker never promises
 * rows it would not draw. A status, worker or stage count is the sessions' alone, because an ask carries none of them. */
export function filterOptions(
  groups: readonly SessionGroup[],
  filters: SessionFilters = EMPTY_FILTERS,
  asks: readonly DurableAsk[] = [],
): FilterOptions {
  const groupCounts = new Map<string, number>();
  const statusCounts = new Map<SessionStatus, number>();
  const stageCounts = new Map<SessionStage, number>();
  const workerCounts = new Map<string, { name: string; count: number }>();
  const query = filters.query.trim().toLocaleLowerCase();
  const bump = <K>(counts: Map<K, number>, value: K, passed: boolean) => counts.set(value, (counts.get(value) ?? 0) + (passed ? 1 : 0));
  for (const group of groups) {
    for (const session of group.sessions) {
      if (!inFlight(session)) continue;
      const passed = passesDimensions(session, filters, query);
      if (session.group) bump(groupCounts, session.group, passed.status && passed.stage && passed.worker && passed.query);
      bump(statusCounts, session.status, passed.group && passed.stage && passed.worker && passed.query);
      if (isSessionStage(session.stage)) bump(stageCounts, session.stage, passed.group && passed.status && passed.worker && passed.query);
      const worker = session.worker?.id ?? LOCAL_WORKER;
      const known = workerCounts.get(worker);
      workerCounts.set(worker, {
        name: known?.name ?? session.worker?.name ?? "This gateway",
        count: (known?.count ?? 0) + (passed.group && passed.status && passed.stage && passed.query ? 1 : 0),
      });
    }
  }
  // An ask is a row of the board too: it adds to the group counts, and to nothing else.
  for (const ask of asks) {
    if (!askNeedsOperator(ask)) continue;
    if (ask.group) bump(groupCounts, ask.group, askPasses(ask, filters, query, "group"));
  }
  return {
    groups: [...groupCounts].map(([value, count]) => ({ value, label: sessionGroupLabel(value), count })).sort(byCountThenLabel),
    statuses: [...statusCounts].map(([value, count]) => ({ value, label: DASHBOARD_STATUS_LABELS[value], count })).sort(byCountThenLabel),
    workers: [...workerCounts].map(([value, { name, count }]) => ({ value, label: name, count })).sort(byCountThenLabel),
    stages: [...stageCounts].map(([value, count]) => ({ value, label: SESSION_STAGE_LABELS[value], count })).sort(byCountThenLabel),
  };
}

/** Each session's row on the status board, by session id: what a chief recorded about it. A row lives in one group, so
 * one index covers the whole snapshot. */
export function coordinationRowBySession(snapshot: CoordinationSnapshot | undefined): ReadonlyMap<string, CoordinationSessionRow> {
  const rows = new Map<string, CoordinationSessionRow>();
  for (const group of snapshot?.groups ?? []) for (const row of group.sessions) rows.set(row.sessionId, row);
  return rows;
}

/** How many of a group's requirement revisions a session has not taken on yet, which is what its `Δ` chip says. */
export function pendingRevisions(row: CoordinationSessionRow): number {
  return Math.max(0, row.contractRev - row.appliedRev);
}

/** One question a card draws: its own words, how it takes an answer, the options it offers, and what its own field needs
 * to draw and to check what it is given — a slider's range, step and unit, and a long text's placeholder. */
export type AskCardQuestion = {
  header: string;
  question: string;
  input: "options" | "slider" | "text";
  multiSelect: boolean;
  options: readonly AskOption[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  placeholder?: string;
};

/** What the operator put on one question so far: the option ids it picked and the words it typed. */
export type AskDraft = { selected: readonly string[]; text: string };

const emptyDraft = (): AskDraft => ({ selected: [], text: "" });

/**
 * The questions a card draws, in the order it draws them: every question a live questionnaire carries, or the one
 * question every other ask kind is — its own text and its own options, which the projection kept for it.
 */
export function askCardQuestions(ask: DurableAsk): AskCardQuestion[] {
  const questions = ask.questions ?? [];
  if (questions.length) {
    return questions.map((question) => ({
      header: question.header,
      question: question.question,
      input: question.input,
      multiSelect: question.multiSelect === true,
      options: question.options,
      // A slider's own range and the unit it counts in, and a long text's prompt: each field draws what it was given.
      ...(question.min === undefined ? {} : { min: question.min }),
      ...(question.max === undefined ? {} : { max: question.max }),
      ...(question.step === undefined ? {} : { step: question.step }),
      ...(question.unit === undefined ? {} : { unit: question.unit }),
      ...(question.placeholder === undefined ? {} : { placeholder: question.placeholder }),
    }));
  }
  return [{ header: "", question: ask.question, input: "options", multiSelect: false, options: ask.options }];
}

/** What the operator has on each question of one card, index-aligned with `askCardQuestions`: a question it has not
 * touched yet is an empty draft, so the view never draws a hole where a question should be. */
export function askDrafts(ask: DurableAsk, drafts: ReadonlyMap<string, readonly AskDraft[]>): AskDraft[] {
  const held = drafts.get(ask.id) ?? [];
  return askCardQuestions(ask).map((_, index) => held[index] ?? emptyDraft());
}

/** Whether one question holds an answer: a pick or words for an options question, words for a text one, and words that
 * are a number its own range takes for a slider. */
export function askQuestionAnswered(question: AskCardQuestion, draft: AskDraft | undefined): boolean {
  if (!draft) return false;
  const words = draft.text.trim();
  switch (question.input) {
    case "options": return draft.selected.length > 0 || words.length > 0;
    case "text": return words.length > 0;
    case "slider": return words.length > 0 && sliderTakes(question, Number(words));
  }
}

/**
 * Whether a number is one the question's own range takes: inside it, and on one of its steps. This is the check the
 * session makes before it answers (`questionnaires.ts`'s own bounds, with the same tolerance), so a number it would
 * refuse is one the card does not count as an answer — the card names that question instead of committing a refusal. A
 * card handed no range checks none: its question said nothing to check.
 */
function sliderTakes(question: AskCardQuestion, value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (question.min !== undefined && value < question.min) return false;
  if (question.max !== undefined && value > question.max) return false;
  if (question.step === undefined) return true;
  if (!(question.step > 0)) return false;
  const min = question.min ?? 0;
  return Math.abs(Math.round((value - min) / question.step) * question.step + min - value) <= 1e-9;
}

/** The first question of a card that is still waiting for the operator, in the order the card draws them: what a card
 * with one question filled in and another blank names instead of sending a half answer. */
export function unansweredAskQuestion(
  ask: DurableAsk,
  drafts: ReadonlyMap<string, readonly AskDraft[]>,
): AskCardQuestion | undefined {
  const held = askDrafts(ask, drafts);
  return askCardQuestions(ask).find((question, index) => !askQuestionAnswered(question, held[index]));
}

/** What sending a card would answer: one entry per question it draws, in that order, each with the labels it picked and
 * the words typed for it. A question left blank is an empty entry, because the session reads answers by position. */
export function askAnswerEntries(ask: DurableAsk, drafts: ReadonlyMap<string, readonly AskDraft[]>): AskAnswer[] {
  const held = askDrafts(ask, drafts);
  return askCardQuestions(ask).map((question, index) => {
    const draft = held[index] ?? emptyDraft();
    const words = draft.text.trim();
    return {
      // The answer names the label the operator saw, never the id this browser happens to hold.
      selected: draft.selected.flatMap((id) => {
        const option = question.options.find((each) => each.id === id);
        return option ? [option.label] : [];
      }),
      ...(words ? { custom: words } : {}),
    };
  });
}

/** What the gateway already holds as answered on this card, as drafts index-aligned with `askCardQuestions`, so a reload
 * or a redraw draws the operator's answer back as picked; `undefined` when the ask holds no answer at all. A card
 * answered before HUI kept one entry per question holds a single option, and one answer in its own words: `answerText`
 * repeats that option's label first, so the words beyond it are what the operator typed. */
export function storedAskDrafts(ask: DurableAsk): AskDraft[] | undefined {
  const questions = askCardQuestions(ask);
  const answers = ask.answerAnswers ?? [];
  if (answers.length) {
    return questions.map((question, index) => {
      const answer = answers[index];
      return {
        // The committed answer carries labels, so each one is matched back to the option it names.
        selected: (answer?.selected ?? []).flatMap((label) => {
          const option = question.options.find((each) => each.label === label);
          return option ? [option.id] : [];
        }),
        text: answer?.custom ?? "",
      };
    });
  }
  const option = ask.answerOptionId === undefined
    ? undefined
    : ask.options.find((each) => each.id === ask.answerOptionId);
  const recorded = ask.answerText ?? "";
  const words = option ? wordsBeyondLabel(recorded, option.label) : recorded;
  if (!option && !words) return undefined;
  return questions.map((_, index) => index === 0
    ? { selected: option ? [option.id] : [], text: words }
    : emptyDraft());
}

/** The words an answer typed beside the option it picked: the recorded text repeats that option's label first, separated
 * from the operator's own words by a blank line, so what follows the label is theirs. A text no longer than the label
 * is the label alone, and leaves no words. */
function wordsBeyondLabel(answerText: string, label: string): string {
  const prefix = `${label}\n\n`;
  return answerText.length > prefix.length && answerText.startsWith(prefix) ? answerText.slice(prefix.length) : "";
}
