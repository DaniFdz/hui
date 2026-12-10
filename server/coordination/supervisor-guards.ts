/**
 * HUI's supervisor, tier 0: the free decision. Every number the supervisor obeys lives here, and so does the one
 * function that says whether a stopped session is HUI's to continue at all — no model, no transcript, no turn.
 *
 * Pure on purpose: it reads the facts `supervisor.ts` gathered and answers one `StopDecision`, so every gate that keeps
 * the supervisor out of a session (the operator's own, a question, a running watcher, a plan awaiting approval, a
 * chat somebody is typing in) is proved here without a registry, a runtime or a model.
 *
 * The rule the tier protects: a hard-blocked question (a credential, a plan, a merge, a deploy, a product decision)
 * never leaves `/dashboard`, and neither does a questionnaire only the operator can fill in. The gateway answers a
 * technical question itself; it never decides one that belongs to the operator.
 */
import type { SessionGoalStatus, SessionStatus } from "../api/sessions.ts";
import { interruptedRunPrompt } from "../sessions/interrupted-run.ts";

/** How many continuations in a row a session may be given without producing anything before it waits for the operator. */
export const MAX_STALL_CONTINUATIONS = 5;
/** How many continuations one session may be given over its whole life, so an Autonomous session never spends forever. */
export const MAX_SESSION_CONTINUATIONS = 20;
/** How many continuations in a row that changed nothing before the supervisor escalates instead of trying again. */
export const NO_PROGRESS_ESCALATE_STREAK = 2;
/** How long after the operator's last message the supervisor leaves a session alone. */
export const OPERATOR_COOLDOWN_MS = 60_000;
/** How many sessions the supervisor may judge and continue at once. */
export const MAX_CONCURRENT_AUTO_TURNS = 4;
/** The fallback sweep: a run end is the usual trigger, and this catches everything it missed. */
export const SUPERVISOR_SWEEP_MS = 2 * 60_000;
/** An unsent composer draft older than this is abandoned: the operator moved on, so the supervisor may go on too. */
export const COMPOSER_DRAFT_TTL_MS = 10 * 60_000;
/** A question the gateway will not answer by itself: it stays on the dashboard for the operator. */
const HARD_QUESTION_METHODS = new Set(["secret"]);
/** Ask kinds that are the operator's alone, whatever their words: a credential and a plan awaiting approval. */
const HARD_ASK_KINDS = new Set(["secret", "plan"]);
/** Words that put a decision out of the gateway's reach, whatever a session calls it. */
const HARD_QUESTION_WORDS = /\b(?:merge|deploy|delete|force[- ]?push|publish|production|credentials?|billing|drop\s+table|rm\s+-rf)\b/iu;
/** Indicators that the decision is the operator's taste or product call, not a technical one. */
const PREFERENCE_WORDS = /\b(?:ux|ui\s+preference|product\s+decision|which\s+design|which\s+approach\s+do\s+you\s+prefer|owner\s+approval)\b/iu;

/** A pending question as the gateway holds it, `live-sessions`' own cards and a runtime's alike. */
export type GuardQuestion = {
  id: string;
  method?: string;
  kind?: string;
  title?: string;
  message?: string;
  question?: string;
  /** A runtime select's choices, as labels. */
  options?: readonly (string | { label: string })[];
  /** A questionnaire's questions, each with the options its card draws. */
  questions?: readonly { header: string; question: string; options?: readonly (string | { label: string })[] }[];
};

const label = (option: string | { label: string }): string => (typeof option === "string" ? option : option.label);

/** Everything the question says, in one line, for the word checks: a title, its text and every option it offers. */
function questionText(question: GuardQuestion): string {
  return [
    question.title, question.message, question.question,
    ...(question.options ?? []).map(label),
    ...(question.questions ?? []).flatMap((each) => [each.header, each.question, ...(each.options ?? []).map(label)]),
  ].filter((part): part is string => typeof part === "string" && part.trim().length > 0).join("\n");
}

/**
 * Whether this question is the operator's and nobody else's: a credential, a plan's approval, anything irreversible or
 * outward-facing, and the taste or product calls a session may never make for them. A hard-blocked question is never
 * answered by the gateway, never continued past, and always stays on `/dashboard`.
 */
export function isHardBlockedQuestion(question: GuardQuestion): boolean {
  if (question.method !== undefined && HARD_QUESTION_METHODS.has(question.method)) return true;
  if (question.kind !== undefined && HARD_ASK_KINDS.has(question.kind)) return true;
  const text = questionText(question);
  return HARD_QUESTION_WORDS.test(text) || PREFERENCE_WORDS.test(text);
}

/**
 * Whether this question is a card only the operator fills in: a questionnaire with more than one question, or one whose
 * question offers no option to pick — a slider's number or a long text. The gateway composes one answer entry for a
 * questionnaire it answers itself, and that answer names an option, so the session's `parseAnswers` wants one entry per
 * question and a slider's or a text's own answer where there is no option: its own attempt would be refused after the
 * fact, and that refusal is written onto the operator's open card. It is the operator's from the start, so it is left
 * where they already look, like a hard-blocked question.
 */
export function isOperatorOnlyQuestion(question: GuardQuestion): boolean {
  const questions = question.questions ?? [];
  if (questions.length > 1) return true;
  return questions.length === 1 && (questions[0]!.options ?? []).length === 0;
}

/** Why the supervisor leaves a session alone; every one of them is a decision somebody else already made. */
/** Why tier 0 left a session alone. `group-off` is the one the group's own Supervisor setting decides, before any rule
 * reads the session. */
export type StopSkip =
  | "not-autonomous" | "planning" | "paused" | "archived" | "bot-chat" | "subagent" | "goal-settled"
  | "active-turn" | "queued" | "watcher-running" | "subagent-working" | "hard-question" | "composer-draft"
  | "operator-cooldown" | "unchanged" | "group-off";

/** What the supervisor does with a stopped session, decided without a model. */
export type StopDecision =
  /** Nothing to do, and why: the reason names the one fact that settled it. */
  | { kind: "skip"; skip: StopSkip }
  /** A technical question waits for an answer the gateway may give itself (tier 1 confirms). */
  | { kind: "triage-question"; question: GuardQuestion }
  /** The session ran out of room: the operator has to look before it goes on. */
  | { kind: "escalate"; cause: EscalationCause; reason: string }
  /** A run HUI lost or had to retry: resume it mechanically, with no model in the loop. */
  | { kind: "resume"; prompt: string; retry: boolean }
  /** Stopped, finished or not, with no question and no failure: tier 1 reads the digest and decides. */
  | { kind: "triage-stop" };

export type EscalationCause = "no-progress" | "stalls" | "budget";

/** The facts `classifyStop` reads, as `supervisor.ts` gathers them from the registry, the runtime and the store. */
export type StopFacts = {
  /** The session's own state: what the registry and the runtime say about it. */
  autonomous: boolean;
  archived: boolean;
  botChat: boolean;
  subagent: boolean;
  /** Its row says `planning`: a plan waits for approval, which is the operator's. */
  planning: boolean;
  /** The supervisor was paused for it, by the operator or by its own escalation. */
  paused: boolean;
  goalStatus?: SessionGoalStatus;
  status: SessionStatus;
  /** Messages queued in the session's chat, which continue it once the turn ends. */
  queued: number;
  runningWatchers: number;
  workingSubagents: number;
  /** What the supervisor's own asks say: a hard-blocked question keeps it away until the operator answers. */
  openHardQuestions: number;
  /** When the operator last typed an unsent draft in this session's composer, if one is still there. */
  composerDraftAt?: number;
  /** When the operator last spoke in this session, from its transcript. */
  lastOperatorAt?: number;
  /** The stop facts this continuation would be about, and the ones the last continuation was about. */
  fingerprint: string;
  lastFingerprint?: string;
  /** The session's own work as a hash, and the one its last continuation left behind. */
  artifactHash: string;
  lastArtifactHash?: string;
  /** Continuations since the session's last progress, the session's whole life, and the no-progress streak. */
  stallAttempts: number;
  totalContinuations: number;
  noProgressStreak: number;
  /** A run the gateway lost mid-turn (`runStartedAt` with no turn going), and one it is retrying after a failure. */
  interrupted: boolean;
  retryableFailure: boolean;
  /** The request that run was handling, wrapped by `interruptedRunPrompt`; undefined for a first failure. */
  resumePrompt?: string;
  /** The technical question the session is stopped on, when there is one. */
  question?: GuardQuestion;
  /** The session's group sets Supervisor Off: HUI leaves every session of it alone, whatever the rules would say. */
  groupSupervisorOff: boolean;
};

const WORKING = new Set(["starting", "running", "reconnecting", "disconnected"]);

/** Whether a turn of this session is going, or its host is out of reach: nothing may be prompted into either. HUI
 * queues a follow-up behind a running turn instead, and a session it cannot reach takes no prompt at all. */
const activeTurn = (status: SessionStatus): boolean => WORKING.has(status);

/**
 * One stopped session, decided for free. The skips come first and in the order that spends the least: the session's own
 * state, then what HUI itself is doing in it, then the operator, and last the fingerprint that says the facts have not
 * moved since the last continuation.
 */
export function classifyStop(facts: StopFacts, now = Date.now()): StopDecision {
  const skip = (reason: StopSkip): StopDecision => ({ kind: "skip", skip: reason });
  if (!facts.autonomous) return skip("not-autonomous");
  // Before any rule reads the session: a group whose own Supervisor setting is Off is one HUI never drives.
  if (facts.groupSupervisorOff) return skip("group-off");
  if (facts.planning) return skip("planning");
  if (facts.paused) return skip("paused");
  if (facts.archived) return skip("archived");
  if (facts.botChat) return skip("bot-chat");
  if (facts.subagent) return skip("subagent");
  // A finished goal is the one fact that settles a session: its goal is complete, or the operator paused it.
  if (facts.goalStatus === "complete" || facts.goalStatus === "paused") return skip("goal-settled");
  if (activeTurn(facts.status)) return skip("active-turn");
  if (facts.queued > 0) return skip("queued");
  if (facts.runningWatchers > 0) return skip("watcher-running");
  if (facts.workingSubagents > 0) return skip("subagent-working");
  if (facts.openHardQuestions > 0) return skip("hard-question");
  if (facts.composerDraftAt !== undefined && now - facts.composerDraftAt < COMPOSER_DRAFT_TTL_MS) return skip("composer-draft");
  if (facts.lastOperatorAt !== undefined && now - facts.lastOperatorAt < OPERATOR_COOLDOWN_MS) return skip("operator-cooldown");

  // A technical question first: it is why the session stopped, and answering it is what moves the work. A card only the
  // operator fills in is theirs, so the session waits exactly where a hard-blocked one leaves it rather than having the
  // gateway's answer refused onto that card.
  if (facts.question && isOperatorOnlyQuestion(facts.question)) return skip("hard-question");
  if (facts.question && !isHardBlockedQuestion(facts.question)) return { kind: "triage-question", question: facts.question };

  if (facts.noProgressStreak >= NO_PROGRESS_ESCALATE_STREAK) {
    return { kind: "escalate", cause: "no-progress", reason: `${facts.noProgressStreak} continuations in a row changed nothing` };
  }
  if (facts.stallAttempts >= MAX_STALL_CONTINUATIONS) {
    return { kind: "escalate", cause: "stalls", reason: `${facts.stallAttempts} continuations without finishing the work` };
  }
  if (facts.totalContinuations >= MAX_SESSION_CONTINUATIONS) {
    return { kind: "escalate", cause: "budget", reason: `the session used all ${MAX_SESSION_CONTINUATIONS} of its continuations` };
  }

  if (facts.interrupted || facts.retryableFailure) {
    return {
      kind: "resume",
      prompt: interruptedRunPrompt(facts.interrupted ? facts.resumePrompt : undefined),
      retry: !facts.interrupted,
    };
  }

  // Two continuations from here would repeat the same facts: somebody already answered this stop.
  if (facts.lastFingerprint !== undefined && facts.lastFingerprint === facts.fingerprint) return skip("unchanged");

  return { kind: "triage-stop" };
}

/**
 * The progress counters after one continuation. The first observation is the baseline, so a session that starts with
 * nothing known never begins on a streak; a continuation that left the same work behind is one more in the streak.
 */
export function progressAfterContinuation(
  state: { noProgressStreak: number; lastArtifactHash?: string },
  artifactHash: string,
): { noProgressStreak: number; lastArtifactHash: string } {
  if (state.lastArtifactHash === undefined) return { noProgressStreak: 0, lastArtifactHash: artifactHash };
  return state.lastArtifactHash === artifactHash
    ? { noProgressStreak: state.noProgressStreak + 1, lastArtifactHash: artifactHash }
    : { noProgressStreak: 0, lastArtifactHash: artifactHash };
}
