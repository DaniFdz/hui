/** Published payloads of the shared status dashboard: one row per session a group works on, the durable asks a chief
 * or a session raises for the operator, and the answers the dashboard sends back. The store that keeps them is
 * `server/coordination/`; the routes are `server/routes/coordination.ts`. */
import { Type, type Static } from "typebox";

export const AskKind = Type.Union([
  Type.Literal("question"), Type.Literal("plan"), Type.Literal("secret"), Type.Literal("decision"),
  Type.Literal("stalled"), Type.Literal("failed"), Type.Literal("conflict"), Type.Literal("report"),
], { $id: "AskKind" });
export type AskKind = Static<typeof AskKind>;

export const AskState = Type.Union([
  Type.Literal("open"), Type.Literal("answered"), Type.Literal("delivered"), Type.Literal("dismissed"),
  Type.Literal("expired"),
], { $id: "AskState" });
export type AskState = Static<typeof AskState>;

/** One choice a card draws; `recommended` sorts it first, so the suggested answer is where the eye lands. */
export const AskOption = Type.Object({
  id: Type.String(), label: Type.String(), description: Type.Optional(Type.String()),
  consequence: Type.Optional(Type.String()), recommended: Type.Optional(Type.Boolean()),
}, { $id: "AskOption" });
export type AskOption = Static<typeof AskOption>;

/** One fact behind an ask: a test that passed, a file that conflicts, a pull request that is waiting. */
export const AskEvidence = Type.Object({
  label: Type.String(), detail: Type.Optional(Type.String()), href: Type.Optional(Type.String()),
}, { $id: "AskEvidence" });
export type AskEvidence = Static<typeof AskEvidence>;

/** One question's answer from a questionnaire card: the labels it chose and words of its own. */
export const AskAnswer = Type.Object({
  selected: Type.Optional(Type.Array(Type.String())),
  custom: Type.Optional(Type.String()),
}, { $id: "AskAnswer", additionalProperties: true });
export type AskAnswer = Static<typeof AskAnswer>;

/** One question a card draws: its own options and its own words box, with what a slider or a text box needs to check
 * and label the answer it takes. */
export const AskQuestion = Type.Object({
  header: Type.String(),
  question: Type.String(),
  input: Type.Union([Type.Literal("options"), Type.Literal("slider"), Type.Literal("text")]),
  multiSelect: Type.Optional(Type.Boolean()),
  options: Type.Array(AskOption),
  /** The lowest value a slider takes: a card that draws one checks its answer against it. */
  min: Type.Optional(Type.Number()),
  /** The highest value a slider takes. */
  max: Type.Optional(Type.Number()),
  /** How far one move of a slider goes. */
  step: Type.Optional(Type.Number()),
  /** What a slider's value counts in, as its card labels it (€, hours). */
  unit: Type.Optional(Type.String()),
  /** What a text box's field holds itself out for. */
  placeholder: Type.Optional(Type.String()),
}, { $id: "AskQuestion" });
export type AskQuestion = Static<typeof AskQuestion>;

/**
 * One thing the operator must decide, kept by the gateway rather than by a browser or a session's process: a question
 * a chat asked, a plan waiting for approval, a stall, a failure. `id` is also the pending question's id when the ask
 * came from a live question, so answering it in the chat and answering it on the dashboard settle one card.
 */
export const DurableAsk = Type.Object({
  id: Type.String(),
  sessionId: Type.String(),
  sessionTitle: Type.String(),
  group: Type.String(),
  kind: AskKind,
  title: Type.String(),
  question: Type.String(),
  /** Why the session cannot go on without the answer. */
  why: Type.Optional(Type.String()),
  /** What the session is waiting on, in the card's own words. */
  blocks: Type.Optional(Type.String()),
  /** The request that started the work this ask is about ("You asked"). */
  originRequest: Type.Optional(Type.String()),
  planMarkdown: Type.Optional(Type.String()),
  /** The plan's digest when the ask was raised: an answer that names another one is stale. */
  planDigest: Type.Optional(Type.String()),
  /** The live pending question this ask mirrors, when there is one. */
  questionId: Type.Optional(Type.String()),
  prLabel: Type.Optional(Type.String()),
  prUrl: Type.Optional(Type.String()),
  options: Type.Array(AskOption),
  /** Every question the card draws, when the live question is a questionnaire; `question`, `options` and `freeText`
   * stay the first question's, which the lane row and every other ask kind read. */
  questions: Type.Optional(Type.Array(AskQuestion)),
  /** The card also takes an answer typed by the operator. */
  freeText: Type.Boolean(),
  evidence: Type.Array(AskEvidence),
  state: AskState,
  createdAt: Type.String(),
  answeredAt: Type.Optional(Type.String()),
  deliveredAt: Type.Optional(Type.String()),
  answeredBy: Type.Optional(Type.String()),
  /** The client request that recorded the answer: a resend of it is answered with the first outcome. */
  requestId: Type.Optional(Type.String()),
  answerText: Type.Optional(Type.String()),
  answerOptionId: Type.Optional(Type.String()),
  /** The per-question answer as committed, so a card whose delivery failed draws the operator's answer back. */
  answerAnswers: Type.Optional(Type.Array(AskAnswer)),
  /** Why the answer was committed but not delivered to the session: the card stays open until it lands. */
  deliveryError: Type.Optional(Type.String()),
  /** What a repeated raise of the same question would carry: two asks with one fingerprint are one ask. */
  fingerprint: Type.Optional(Type.String()),
}, { $id: "DurableAsk" });
export type DurableAsk = Static<typeof DurableAsk>;

export const CoordinationSessionState = Type.Union([
  Type.Literal("planning"), Type.Literal("executing"), Type.Literal("blocked"), Type.Literal("ready"),
  Type.Literal("merged"),
], { $id: "CoordinationSessionState" });
export type CoordinationSessionState = Static<typeof CoordinationSessionState>;

/** One session as the status board shows it: what it is doing, what it waits on, and what a chief or HUI's supervisor
 * knows about it. */
export const CoordinationSessionRow = Type.Object({
  sessionId: Type.String(),
  title: Type.String(),
  group: Type.String(),
  state: CoordinationSessionState,
  planSummary: Type.Optional(Type.String()),
  planDigest: Type.Optional(Type.String()),
  branch: Type.Optional(Type.String()),
  prLabel: Type.Optional(Type.String()),
  prUrl: Type.Optional(Type.String()),
  /** Sessions whose work this one builds on. */
  dependsOn: Type.Array(Type.String()),
  /** The files a chief reserved for it, so two sessions never edit one file. */
  files: Type.Array(Type.String()),
  /** The contract revision the plan was written against, and the one applied. */
  contractRev: Type.Number(),
  appliedRev: Type.Number(),
  /** Continuations the supervisor sent since this session last made progress, and the cap it works against. */
  supervisorAttempts: Type.Number(),
  supervisorBudget: Type.Number(),
  autoAnsweredCount: Type.Number(),
  lastSupervisorNote: Type.Optional(Type.String()),
  /** Every continuation the supervisor sent this session over the session's whole life (`MAX_SESSION_CONTINUATIONS`). */
  totalContinuations: Type.Optional(Type.Number()),
  /** How many continuations in a row changed nothing (`NO_PROGRESS_ESCALATE_STREAK` is the cap). */
  noProgressStreak: Type.Optional(Type.Number()),
  /** The stop facts the last continuation was about: the same facts again are never continued twice. */
  lastFingerprint: Type.Optional(Type.String()),
  /** A hash of what the session produced at its last continuation, so a continuation that changed nothing shows up. */
  lastArtifactHash: Type.Optional(Type.String()),
  /** The supervisor stopped driving this session: the operator paused it, or it escalated and waits for them. */
  paused: Type.Optional(Type.Boolean()),
  /** Who keeps this work moving: HUI's supervisor continues an Autonomous session that stops, and every other session
   * waits for the operator. Derived from the session's own mode, so a chief reading the board never has to guess whose
   * move a row is, handed off or kept. */
  driver: Type.Union([Type.Literal("supervisor"), Type.Literal("operator")]),
  updatedAt: Type.String(),
}, { $id: "CoordinationSessionRow" });
export type CoordinationSessionRow = Static<typeof CoordinationSessionRow>;

/** One change to what the group must deliver, in the order the operator or the chief stated it. */
export const RequirementRevision = Type.Object({
  seq: Type.Number(),
  statement: Type.String(),
  /** Why the change was made, when its author gave a reason; the statement itself is kept verbatim. */
  note: Type.Optional(Type.String()),
  by: Type.Union([Type.Literal("operator"), Type.Literal("chief")]),
  at: Type.String(),
  affectedSessionIds: Type.Array(Type.String()),
}, { $id: "RequirementRevision" });
export type RequirementRevision = Static<typeof RequirementRevision>;

export const GroupCoordinationSummary = Type.Object({
  group: Type.String(),
  /** The group's requirement revision: what its sessions' plans were written against. */
  revision: Type.Number(),
  sessions: Type.Array(CoordinationSessionRow),
  revisions: Type.Array(RequirementRevision),
  openAsks: Type.Number(),
}, { $id: "GroupCoordinationSummary" });
export type GroupCoordinationSummary = Static<typeof GroupCoordinationSummary>;

/** The five numbers the dashboard's header shows. */
export const CoordinationCounts = Type.Object({
  needsYou: Type.Number(), openPlans: Type.Number(), openQuestions: Type.Number(), inFlight: Type.Number(),
  ready: Type.Number(),
}, { $id: "CoordinationCounts" });
export type CoordinationCounts = Static<typeof CoordinationCounts>;

export const CoordinationSnapshot = Type.Object({
  revision: Type.Number(),
  groups: Type.Array(GroupCoordinationSummary),
  asks: Type.Array(DurableAsk),
  counts: CoordinationCounts,
}, { $id: "CoordinationSnapshot" });
export type CoordinationSnapshot = Static<typeof CoordinationSnapshot>;

export const AskListResponse = Type.Object({
  revision: Type.Number(), asks: Type.Array(DurableAsk), counts: CoordinationCounts,
}, { $id: "AskListResponse" });
export type AskListResponse = Static<typeof AskListResponse>;

/** An answer: a chosen option, typed text, a questionnaire's per-question answers, or a confirmation. */
export const AskAnswerRequest = Type.Object({
  optionId: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  /** One entry per question the card draws, index-aligned with its `questions`; `AskAnswer` is permissive on purpose. */
  answers: Type.Optional(Type.Array(AskAnswer)),
  confirmed: Type.Optional(Type.Boolean()),
  /** The plan digest the operator saw: an answer that names another one never reaches the session. */
  expectedPlanDigest: Type.Optional(Type.String()),
  requestId: Type.String(),
}, { $id: "AskAnswerRequest" });
export type AskAnswerRequest = Static<typeof AskAnswerRequest>;

export const AskAnswerResponse = Type.Object({ ask: DurableAsk }, { $id: "AskAnswerResponse" });
export type AskAnswerResponse = Static<typeof AskAnswerResponse>;

export const CoordinationError = Type.Object({ error: Type.String() }, { $id: "CoordinationError" });
export type CoordinationError = Static<typeof CoordinationError>;

/** What the operator tells HUI's supervisor about one session: stop driving it, drive it again, or drive it now. */
export const SupervisorAction = Type.Union([
  Type.Literal("pause"), Type.Literal("resume"), Type.Literal("continue-now"),
], { $id: "SupervisorAction" });
export type SupervisorAction = Static<typeof SupervisorAction>;

export const SupervisorControl = Type.Object({ action: SupervisorAction }, { $id: "SupervisorControl" });
export type SupervisorControl = Static<typeof SupervisorControl>;

/** The session's row as the supervisor left it: `paused`, what it noted, and what it has counted. */
export const SupervisorControlResponse = Type.Object({ row: CoordinationSessionRow }, { $id: "SupervisorControlResponse" });
export type SupervisorControlResponse = Static<typeof SupervisorControlResponse>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/coordination", response: CoordinationSnapshot },
  { method: "GET", path: "/__hui/asks", response: AskListResponse },
  { method: "POST", path: "/__hui/asks/:id/answer", request: AskAnswerRequest, response: AskAnswerResponse },
  { method: "POST", path: "/__hui/asks/:id/dismiss", response: AskAnswerResponse },
  { method: "POST", path: "/__hui/coordination/sessions/:id/supervisor", request: SupervisorControl, response: SupervisorControlResponse },
];
