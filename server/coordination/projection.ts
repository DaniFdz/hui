/**
 * What the shared status dashboard shows, derived from three sources and owned by none of them: the session registry
 * (one row per session a group works on), the gateway's live pending questions (a card the operator can answer right
 * now), and the durable store (`store.ts`: asks raised by a Captain, and what was already answered).
 *
 * Pure on purpose: it reads what it is handed and answers one `CoordinationSnapshot`, so a test proves the merge and
 * the state rules without a gateway, a registry or a session process.
 */
import type {
  AskQuestion, CoordinationCounts, CoordinationSessionRow, CoordinationSessionState, CoordinationSnapshot,
  DurableAsk, GroupCoordinationSummary,
} from "../api/coordination.ts";
import type { SessionGoal } from "../api/sessions.ts";
import type { CoordinationState } from "./store.ts";

/** The session facts a row is built from: the registry record's own fields, and the two live ones a list shows. */
export type CoordinationSessionFacts = {
  id: string;
  title: string;
  group: string;
  autonomous?: boolean;
  archived?: boolean;
  parentId?: string;
  bot?: string;
  /** A run that ended on a failure HUI retries by itself: the session is blocked until it comes back. */
  runFailedAt?: string;
  /** The request that started the work, which a card shows as "You asked". */
  initialPrompt?: string;
  /** The objective the session pursues: its own status is the settled signal for finished work, so a completed goal
   * is what makes a session ready to merge. */
  goal?: SessionGoal;
  /** The progress card HUI's utility model last wrote: its markdown and its steps say what the session waits on. */
  progress?: { markdown: string; steps: readonly { step: string; status: "pending" | "in_progress" | "completed" }[] };
  updatedAt?: string;
};

/** A pending question as `live-sessions` holds it: HUI's own `secret_request` and `ask_user_question` cards, and a
 * runtime's own select, confirm, input and editor questions. */
export type PendingQuestion = {
  id: string;
  method: string;
  title: string;
  message?: string;
  /** A runtime select's choices, as labels. */
  options?: readonly string[];
  /** A questionnaire's questions, each with the options its card draws and how it takes its answer. */
  questions?: readonly {
    header: string; question: string; input?: string; multiSelect?: boolean;
    options: readonly { label: string; description?: string }[];
    /** A slider's range, its step and what its value counts in (`questionnaires.ts`'s own bounds). */
    min?: number; max?: number; step?: number; unit?: string;
    /** A text question's prompt for the field. */
    placeholder?: string;
  }[];
};

/** States in the order the board lists them: what cannot move without the operator first. */
const STATE_ORDER: readonly CoordinationSessionState[] = ["blocked", "executing", "planning", "ready", "merged"];

const firstLine = (text: string | undefined, maximum: number): string | undefined => {
  const line = text?.split("\n").map((each) => each.trim()).find((each) => each.length > 0);
  return line ? line.slice(0, maximum) : undefined;
};

/** The step a session's own progress card says it is on, which is what a waiting card shows as `blocks`. */
function currentStep(progress: CoordinationSessionFacts["progress"]): string | undefined {
  const steps = progress?.steps ?? [];
  return (steps.find((step) => step.status === "in_progress") ?? steps.find((step) => step.status === "pending"))?.step;
}

function askKind(question: PendingQuestion): DurableAsk["kind"] {
  return question.method === "secret" ? "secret" : "question";
}

/** The options a question offers, a recommended one first so the suggested answer is where the eye lands. */
function questionOptions(options: readonly { label: string; description?: string }[] | undefined): DurableAsk["options"] {
  const drawn: DurableAsk["options"] = (options ?? []).map((option, index) => ({
    id: String(index), label: option.label, ...(option.description ? { description: option.description } : {}),
  }));
  return [...drawn].sort((left, right) => Number(right.recommended === true) - Number(left.recommended === true));
}

/** What a slider's own card needs to label and check the number it takes; a question with no bounds carries none. */
function sliderBounds(question: { min?: number; max?: number; step?: number; unit?: string }): Partial<AskQuestion> {
  return {
    ...(question.min === undefined ? {} : { min: question.min }),
    ...(question.max === undefined ? {} : { max: question.max }),
    ...(question.step === undefined ? {} : { step: question.step }),
    ...(question.unit === undefined ? {} : { unit: question.unit }),
  };
}

/** The options a pending question offers, a recommended one first so the suggested answer is where the eye lands. */
function askOptions(question: PendingQuestion): DurableAsk["options"] {
  if (question.method === "questionnaire" && question.questions?.length) return questionOptions(question.questions[0]!.options);
  const options: DurableAsk["options"] = (question.options ?? []).map((label) => ({ id: label, label }));
  return [...options].sort((left, right) => Number(right.recommended === true) - Number(left.recommended === true));
}

/** Every question a questionnaire card draws, each with its own options and the bounds its own field needs;
 * `undefined` for any other ask kind. */
function askQuestions(question: PendingQuestion): DurableAsk["questions"] {
  if (question.method !== "questionnaire" || !question.questions?.length) return undefined;
  return question.questions.map((each) => {
    const input = (each.input ?? "options") as "options" | "slider" | "text";
    return {
      header: each.header,
      question: each.question,
      input,
      ...(each.multiSelect === true ? { multiSelect: true } : {}),
      options: questionOptions(each.options),
      // A slider's own range, step and unit: without them the card draws a bare number box and cannot check what it is
      // given, so it would commit an answer the session's `parseAnswers` then refuses.
      ...(input === "slider" ? sliderBounds(each) : {}),
      ...(input === "text" && each.placeholder !== undefined ? { placeholder: each.placeholder } : {}),
    };
  });
}

/** The question itself: a questionnaire asks its first question, a secret asks for the value it names. */
function askQuestion(question: PendingQuestion): string {
  if (question.method === "questionnaire" && question.questions?.length) return question.questions[0]!.question;
  return question.message || question.title;
}

/**
 * One live pending question as a durable ask. Its id is the question's own, so an answer typed on the dashboard settles
 * the card the chat is showing, and an answer typed in the chat settles the ask the dashboard holds.
 */
export function liveAsk(session: CoordinationSessionFacts, question: PendingQuestion, now = new Date()): DurableAsk {
  const blocks = currentStep(session.progress);
  const why = firstLine(session.progress?.markdown, 400);
  const originRequest = firstLine(session.initialPrompt, 200);
  const questions = askQuestions(question);
  return {
    id: question.id,
    sessionId: session.id,
    sessionTitle: session.title,
    group: session.group,
    kind: askKind(question),
    title: question.title,
    question: askQuestion(question),
    ...(why ? { why } : {}),
    ...(blocks ? { blocks } : {}),
    ...(originRequest ? { originRequest } : {}),
    questionId: question.id,
    options: askOptions(question),
    ...(questions ? { questions } : {}),
    freeText: question.method !== "confirm",
    evidence: [],
    state: "open",
    createdAt: now.toISOString(),
  };
}

/** The ask kinds the board draws today: a card stored with a kind HUI no longer carries (the removed `plan` one) is
 * dead weight doctor removes, and drawing it would put a card with no name in front of the operator. */
const KNOWN_ASK_KINDS: ReadonlySet<string> = new Set(["question", "secret", "decision", "stalled", "failed", "conflict", "report"]);

/** Whether an ask still wants the operator: raised and unanswered, or answered and not yet delivered. */
export const needsOperator = (ask: DurableAsk) => ask.state === "open" || ask.state === "answered";

/** What one session is doing. The operator's board says what cannot move without them first (a blocked row) and what is
 * finished; otherwise a state a Captain or the gateway wrote stands, because switching Autonomous mode on moves the row
 * before anything else knows it changed. A row nobody stated is derived: a completed goal is finished work waiting on its
 * merge, autonomous work executes and everything else plans. */
function coordinationState(
  facts: CoordinationSessionFacts,
  stored: CoordinationSessionRow | undefined,
  blocked: boolean,
): CoordinationSessionState {
  if (blocked) return "blocked";
  if (stored?.state === "merged" || stored?.state === "ready") return stored.state;
  // The session's own goal is the settled signal: a completed goal is finished work awaiting its merge, and a stored
  // row that still says it is executing or planning is what the removal left behind. A paused goal is the supervisor's
  // to settle, not the board's, so it is left out here.
  if (facts.goal?.status === "complete") return "ready";
  if (stored?.state === "executing" || stored?.state === "planning") return stored.state;
  return facts.autonomous ? "executing" : "planning";
}

function sessionRow(
  facts: CoordinationSessionFacts,
  stored: CoordinationSessionRow | undefined,
  groupRevision: number,
  blocked: boolean,
): CoordinationSessionRow {
  return {
    sessionId: facts.id,
    title: facts.title,
    group: facts.group,
    state: coordinationState(facts, stored, blocked),
    ...(stored?.branch ? { branch: stored.branch } : {}),
    ...(stored?.prLabel ? { prLabel: stored.prLabel } : {}),
    ...(stored?.prUrl ? { prUrl: stored.prUrl } : {}),
    dependsOn: [...stored?.dependsOn ?? []],
    files: [...stored?.files ?? []],
    contractRev: stored?.contractRev ?? groupRevision,
    appliedRev: stored?.appliedRev ?? 0,
    supervisorAttempts: stored?.supervisorAttempts ?? 0,
    supervisorBudget: stored?.supervisorBudget ?? 0,
    autoAnsweredCount: stored?.autoAnsweredCount ?? 0,
    ...(stored?.lastSupervisorNote ? { lastSupervisorNote: stored.lastSupervisorNote } : {}),
    ...(stored?.paused ? { paused: true as const } : {}),
    // Who keeps it moving. An Autonomous session is the supervisor's to continue; every other one waits for the operator,
    // which is what a Captain needs to read before it treats a row as someone else's to push.
    driver: facts.autonomous ? "supervisor" as const : "operator" as const,
    updatedAt: facts.updatedAt ?? stored?.updatedAt ?? new Date(0).toISOString(),
  };
}

export function coordinationCounts(asks: readonly DurableAsk[], rows: readonly CoordinationSessionRow[]): CoordinationCounts {
  const waiting = asks.filter(needsOperator);
  return {
    needsYou: waiting.length,
    openQuestions: waiting.filter((ask) => ask.kind === "question" || ask.kind === "secret" || ask.kind === "decision").length,
    inFlight: rows.filter((row) => row.state === "planning" || row.state === "executing").length,
    ready: rows.filter((row) => row.state === "ready").length,
  };
}

/** The asks, the ones that still want the operator first, newest first within each half. */
export function orderAsks(asks: readonly DurableAsk[]): DurableAsk[] {
  const rank = (ask: DurableAsk) => (needsOperator(ask) ? 0 : 1);
  return [...asks].sort((left, right) => rank(left) - rank(right) || right.createdAt.localeCompare(left.createdAt));
}

export function projectCoordination(input: {
  sessions: readonly CoordinationSessionFacts[];
  /** Each session's pending questions, as `liveSessions.questions` answers them. */
  pendingQuestionsBySession: ReadonlyMap<string, readonly PendingQuestion[]>;
  stored: CoordinationState;
  now?: Date;
}): CoordinationSnapshot {
  const now = input.now ?? new Date();
  const visible = input.sessions.filter((session) => !session.archived && !session.parentId && !session.bot);

  const asks = new Map<string, DurableAsk>();
  const bySession = new Map(visible.map((session) => [session.id, session]));
  for (const ask of input.stored.asks) {
    // An archived or deleted session's stored asks stay out of the live board; unarchiving restores them, and doctor clears orphans.
    if (bySession.has(ask.sessionId) && KNOWN_ASK_KINDS.has(ask.kind)) asks.set(ask.id, ask);
  }
  for (const [sessionId, questions] of input.pendingQuestionsBySession) {
    const facts = bySession.get(sessionId);
    if (!facts) continue;
    for (const question of questions) {
      // A question the store already holds keeps what was recorded about it: its state and its answer.
      if (!asks.has(question.id)) asks.set(question.id, liveAsk(facts, question, now));
    }
  }
  const ordered = orderAsks([...asks.values()]);

  const rows: CoordinationSessionRow[] = visible.map((facts) => {
    const storedGroup = input.stored.groups[facts.group];
    const blocked = facts.runFailedAt !== undefined
      || ordered.some((ask) => ask.sessionId === facts.id && needsOperator(ask));
    return sessionRow(facts, storedGroup?.rows[facts.id], storedGroup?.revision ?? 0, blocked);
  });

  const labels = [...new Set(rows.map((row) => row.group))].sort((left, right) => left.localeCompare(right));
  const groups: GroupCoordinationSummary[] = labels.map((label) => {
    const storedGroup = input.stored.groups[label];
    const sessions = rows
      .filter((row) => row.group === label)
      .sort((left, right) => STATE_ORDER.indexOf(left.state) - STATE_ORDER.indexOf(right.state)
        || left.title.localeCompare(right.title));
    return {
      group: label,
      revision: storedGroup?.revision ?? 0,
      sessions,
      revisions: [...storedGroup?.revisions ?? []].sort((left, right) => left.seq - right.seq),
      openAsks: ordered.filter((ask) => ask.group === label && needsOperator(ask)).length,
    };
  });

  return { revision: input.stored.revision, groups, asks: ordered, counts: coordinationCounts(ordered, rows) };
}
