/**
 * `/__hui/coordination` and `/__hui/asks…`: the shared status board, and the operator's answer to one card.
 *
 * An answer is committed to the store before anything is delivered (`store.ts`), so a session that cannot be reached
 * leaves the card answered-but-open with the reason on it rather than losing the decision. Delivery is dual-mode: a
 * session still holding the pending question settles it in-process, and anything else (a gateway that restarted, a plan
 * nobody is blocked on, an escalated ask) receives one prompt naming the ask.
 *
 * `POST /__hui/coordination/sessions/:id/supervisor` is the operator's hand on HUI's supervisor for one session:
 * pause it, resume it, or continue it now.
 */
import {
  AskAnswerResponse, AskListResponse, CoordinationError, CoordinationSnapshot, type AskAnswer, type AskAnswerRequest,
  type AskQuestion, type DurableAsk, type CoordinationSessionRow, type SupervisorAction, SupervisorControlResponse,
} from "../api/coordination.ts";
export { routeSchemas } from "../api/coordination.ts";
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import { coordinationCounts, orderAsks, projectCoordination, type CoordinationSessionFacts, type PendingQuestion } from "../coordination/projection.ts";
import { CoordinationConflictError, CoordinationNotFoundError, type CoordinationStore } from "../coordination/store.ts";

const COORDINATION = /^\/__hui\/coordination$/u;
const ASKS = /^\/__hui\/asks$/u;
const ONE_ASK = /^\/__hui\/asks\/([^/]+?)(?:\/([^/]+))?$/u;
const SUPERVISOR = /^\/__hui\/coordination\/sessions\/([^/]+?)\/supervisor$/u;
const ACTIONS = new Set<string>(["pause", "resume", "continue-now"]);

/** The prompt a session receives when it no longer holds the question: the ask, then the answer. */
export function answerPrompt(ask: DurableAsk, answer: string): string {
  return `[hui: answer ${ask.id}] ${ask.title}\n\n${answer}`;
}

/** What a plan card's answer means for the session: approval starts the work, rejection sends the plan back, and any
 * other words are the operator saying something else. Autonomy is not part of the answer: the session's own mode decides
 * whether HUI's supervisor continues it, which the board reports as the row's `driver`. */
export type PlanAnswer = "approve" | "reject";

/** A plan card's answer, as the session reads it. Rejection carries the operator's words when they gave any. */
export function planApprovalPrompt(answer: PlanAnswer, words?: string): string {
  if (answer === "reject") {
    return `[hui: plan rejected] ${words ?? "Rework the plan and submit it again."}`;
  }
  return words ? `[hui: plan approved] Execute the approved plan.\n\n${words}` : "[hui: plan approved] Execute the approved plan.";
}

/** The plan answer this request means, if it is one: an approval starts work, a rejection sends it back, and anything
 * else the operator types is only words. `approve-handoff` is read as `approve`, so a card raised before this answer set
 * changed still settles the way its reader expects. */
function planAnswer(ask: DurableAsk, request: AskAnswerRequest): PlanAnswer | undefined {
  if (ask.kind !== "plan") return undefined;
  if (request.optionId === "approve" || request.optionId === "approve-handoff") return "approve";
  if (request.optionId === "reject" || request.optionId === "changes") return "reject";
  return undefined;
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** The answer in words, for the session that receives it and for the card that stays on the board. */
function answerText(ask: DurableAsk, request: AskAnswerRequest): string {
  // A questionnaire card answers each question it draws, so the session reads one line per question with its answer.
  if (request.answers && ask.questions?.length) return answersText(ask.questions, request.answers);
  const option = request.optionId ? ask.options.find((each) => each.id === request.optionId) : undefined;
  return [option?.label ?? text(request.optionId), text(request.text), typeof request.confirmed === "boolean" ? (request.confirmed ? "Yes" : "No") : undefined]
    .filter((part): part is string => part !== undefined)
    .join("\n\n");
}

/** One line per answered question: its header, then the labels it chose and the words typed for it. A question the card
 * drew and the operator left alone is left out. */
function answersText(questions: readonly AskQuestion[], answers: readonly AskAnswer[]): string {
  return questions.flatMap((question, index): string[] => {
    const answer = answers[index];
    const parts = [...answer?.selected ?? [], text(answer?.custom) ?? ""].filter((part) => part.length > 0);
    return parts.length ? [`${question.header}: ${parts.join(", ")}`] : [];
  }).join("\n");
}

/**
 * What the live question's own route takes for this answer. A questionnaire wants one answer per question, a secret
 * wants the typed value, and a yes-or-no wants a boolean; anything else is handed the chosen label or the typed text.
 */
function questionBody(ask: DurableAsk, question: PendingQuestion, request: AskAnswerRequest): Record<string, unknown> {
  const option = request.optionId ? ask.options.find((each) => each.id === request.optionId) : undefined;
  const custom = text(request.text);
  if (question.method === "questionnaire") {
    if (request.answers?.length) return { answers: request.answers };
    const selected = option ? [option.label] : [];
    return { answers: [{ selected, ...(custom ? { custom } : {}) }] };
  }
  if (question.method === "secret") return { value: request.text ?? "" };
  if (question.method === "confirm") return { confirmed: request.confirmed === true };
  return { value: option?.label ?? text(request.optionId) ?? custom ?? "" };
}

/** The questionnaire answers a card sends: one entry per question, its `selected` labels and its `custom` words. A
 * malformed entry is refused here, where the message can name it, rather than committed and refused by the session. */
function parseAnswersField(raw: unknown): AskAnswer[] | string {
  if (!Array.isArray(raw)) return "answers must be an array, with one entry per question the card draws.";
  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return `answers[${index}] must be an object.`;
    const selected = (entry as Record<string, unknown>)["selected"];
    if (selected !== undefined && (!Array.isArray(selected) || selected.some((label) => typeof label !== "string"))) {
      return `answers[${index}].selected must be a list of the labels it chose.`;
    }
    const custom = (entry as Record<string, unknown>)["custom"];
    if (custom !== undefined && typeof custom !== "string") return `answers[${index}].custom must be text.`;
  }
  return raw as AskAnswer[];
}

function parseAnswer(body: unknown): AskAnswerRequest | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "An answer is required.";
  const raw = body as Record<string, unknown>;
  const requestId = text(raw["requestId"]);
  if (!requestId) return "An answer needs a requestId, so a resend of it is not answered twice.";
  if (raw["optionId"] === undefined && raw["text"] === undefined && raw["answers"] === undefined && raw["confirmed"] === undefined) {
    return "A chosen option, typed text, questionnaire answers or a confirmation is required.";
  }
  const answers = raw["answers"] === undefined ? undefined : parseAnswersField(raw["answers"]);
  if (typeof answers === "string") return answers;
  return {
    ...(text(raw["optionId"]) ? { optionId: text(raw["optionId"]) } : {}),
    ...(typeof raw["text"] === "string" ? { text: raw["text"] } : {}),
    ...(answers === undefined ? {} : { answers }),
    ...(typeof raw["confirmed"] === "boolean" ? { confirmed: raw["confirmed"] } : {}),
    ...(text(raw["expectedPlanDigest"]) ? { expectedPlanDigest: text(raw["expectedPlanDigest"]) } : {}),
    requestId,
  };
}

const failure = (error: unknown, fallback: string): JsonResult => reply(CoordinationError, { error: error instanceof Error ? error.message : fallback },
  error instanceof CoordinationNotFoundError ? 404 : error instanceof CoordinationConflictError ? 409 : 400);

export type CoordinationRouteDeps = {
  store: CoordinationStore;
  /** Every session the board may draw, as the registry holds it. */
  readSessions: () => Promise<readonly CoordinationSessionFacts[]>;
  /** The pending questions a session is showing right now. */
  questions: (sessionId: string) => readonly PendingQuestion[];
  /** Settle the live question this ask mirrors, with the body the session's own question route takes. */
  answerQuestion: (sessionId: string, questionId: string, body: Record<string, unknown>) => Promise<void>;
  /** Hand the answer to a session that no longer holds the question. */
  prompt: (sessionId: string, prompt: string) => Promise<unknown>;
  /** The operator's hand on HUI's supervisor for one session: pause, resume, or continue it now. */
  supervisor: (sessionId: string, action: SupervisorAction) => Promise<CoordinationSessionRow>;
  /** An approved plan is more than a message: `approve-handoff` makes the session an Autonomous PR lead under its
   * group's chief, and both approvals start the implementation. The gateway owns the registry and the shared status, so
   * it writes them before the answer is delivered; a write that fails leaves the card open with the reason on it. */
  onPlanAnswer?: (sessionId: string, answer: PlanAnswer) => Promise<void>;
  now?: () => Date;
};

export function createCoordinationRoutes(deps: CoordinationRouteDeps) {
  const { store } = deps;

  async function snapshot() {
    const sessions = await deps.readSessions();
    const pending = new Map(sessions.map((session) => [session.id, deps.questions(session.id)]));
    return projectCoordination({ sessions, pendingQuestionsBySession: pending, stored: await store.read(), now: (deps.now ?? (() => new Date()))() });
  }

  /**
   * The operator's (or a chief's) answer, committed before anything is delivered and then handed to the session. A plan
   * approval first changes what the session is, so the message it receives is true when it arrives.
   */
  async function applyAnswer(id: string, request: AskAnswerRequest): Promise<DurableAsk> {
    const ask = (await store.read()).asks.find((each) => each.id === id);
    if (!ask) throw new CoordinationNotFoundError(`unknown ask: ${id}`);
    const live = deps.questions(ask.sessionId).find((question) => question.id === (ask.questionId ?? ask.id));
    // Write-before-deliver: the decision is kept even when the session cannot be reached.
    const committed = await store.recordAnswer(id, {
      ...(request.optionId === undefined ? {} : { optionId: request.optionId }),
      ...(request.expectedPlanDigest === undefined ? {} : { expectedPlanDigest: request.expectedPlanDigest }),
      ...(request.answers === undefined ? {} : { answers: request.answers }),
      requestId: request.requestId,
      text: answerText(ask, request),
      answeredBy: "operator",
    });
    if (committed.state === "delivered") return committed;
    const verdict = planAnswer(committed, request);
    if (verdict) return deliverPlanApproval(committed, verdict, text(request.text));
    return live ? answerInProcess(committed, live, request) : promptSession(committed, answerText(ask, request));
  }

  /** A plan's answer: the session's own record and its row on the board first, then the one message it reads. An approval
   * starts the work; a rejection sends the plan back with the operator's words. */
  async function deliverPlanApproval(ask: DurableAsk, verdict: PlanAnswer, words?: string): Promise<DurableAsk> {
    try {
      await deps.onPlanAnswer?.(ask.sessionId, verdict);
      await deps.prompt(ask.sessionId, planApprovalPrompt(verdict, words));
    } catch (error) {
      return store.markDeliveryError(ask.id, error instanceof Error ? error.message : "HUI could not reach that session.");
    }
    return store.markDelivered(ask.id);
  }

  async function answerInProcess(ask: DurableAsk, question: PendingQuestion, request: AskAnswerRequest): Promise<DurableAsk> {
    try {
      await deps.answerQuestion(ask.sessionId, question.id, questionBody(ask, question, request));
    } catch (error) {
      return store.markDeliveryError(ask.id, error instanceof Error ? error.message : "The session refused the answer.");
    }
    return store.markDelivered(ask.id);
  }

  async function promptSession(ask: DurableAsk, answer: string): Promise<DurableAsk> {
    try {
      await deps.prompt(ask.sessionId, answerPrompt(ask, answer));
    } catch (error) {
      return store.markDeliveryError(ask.id, error instanceof Error ? error.message : "HUI could not reach that session.");
    }
    return store.markDelivered(ask.id);
  }

  async function control(sessionId: string, body: unknown): Promise<JsonResult> {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return reply(CoordinationError, { error: "An action is required: pause, resume or continue-now." }, 400);
    }
    const action = (body as Record<string, unknown>)["action"];
    if (typeof action !== "string" || !ACTIONS.has(action)) {
      return reply(CoordinationError, { error: "An action is required: pause, resume or continue-now." }, 400);
    }
    try {
      return reply(SupervisorControlResponse, { row: await deps.supervisor(sessionId, action as SupervisorAction) });
    } catch (error) {
      return failure(error, "The supervisor could not change this session.");
    }
  }

  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    const { path } = request;
    if (COORDINATION.test(path)) {
      if (request.method !== "GET") return reply(CoordinationError, { error: "method not allowed" }, 405);
      return reply(CoordinationSnapshot, await snapshot());
    }
    if (ASKS.test(path)) {
      if (request.method !== "GET") return reply(CoordinationError, { error: "method not allowed" }, 405);
      const projected = await snapshot();
      return reply(AskListResponse, { revision: projected.revision, asks: orderAsks(projected.asks), counts: coordinationCounts(projected.asks, projected.groups.flatMap((group) => group.sessions)) });
    }
    const supervised = SUPERVISOR.exec(path);
    if (supervised) {
      if (request.method !== "POST") return reply(CoordinationError, { error: "method not allowed" }, 405);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return reply(CoordinationError, { error: "An action is required: pause, resume or continue-now." }, 400);
      }
      return control(decodeURIComponent(supervised[1] ?? ""), body);
    }
    const one = ONE_ASK.exec(path);
    if (!one) return undefined;
    const id = decodeURIComponent(one[1] ?? "");
    const verb = one[2] ?? "";
    if (request.method !== "POST" || (verb !== "answer" && verb !== "dismiss")) {
      return reply(CoordinationError, { error: "method not allowed" }, 405);
    }
    if (verb === "answer") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return reply(CoordinationError, { error: "Invalid answer body." }, 400);
      }
      const parsed = parseAnswer(body);
      if (typeof parsed === "string") return reply(CoordinationError, { error: parsed }, 400);
      try {
        return reply(AskAnswerResponse, { ask: await applyAnswer(id, parsed) });
      } catch (error) {
        return failure(error, "The answer could not be recorded.");
      }
    }
    if (verb === "dismiss") {
      try {
        return reply(AskAnswerResponse, { ask: await store.dismissAsk(id) });
      } catch (error) {
        return failure(error, "The ask could not be dismissed.");
      }
    }
    return undefined;
  }

  return { handle, snapshot, answer: applyAnswer };
}
