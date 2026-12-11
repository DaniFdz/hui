/**
 * Which cards on the shared status board the session they ask about has moved on from: a card nobody can answer any
 * more, because the work it asked about is done, restarted or gone.
 *
 * Pure on purpose: it reads the asks the store holds and the facts of each session they name, and answers the ids that
 * no longer need the operator, so the rule is proved without a gateway, a store or a session process. Only an `open`
 * card settles: an `answered` one is an answer still being delivered, and no scan may drop it.
 *
 * The four rules, one per kind of card:
 *
 * - A session the registry no longer has cannot be reached at all, so its card can never be delivered.
 * - A `question` or `secret` card mirrored from a pending question is something the session is showing right now. HUI
 *   sees every pending question of a session it has open, so with nothing waiting there, nothing is waiting on the card
 *   either. A session HUI does not have open keeps its card: its questions are invisible from here.
 * - A `stalled`, `failed` or `conflict` card is raised only after a stop settled, so any later write to the session's
 *   record is that session running again. The supervisor's own question card is a stop card too: it is raised after the
 *   stop settled, so its session reads `idle` rather than waiting on anything, and only a later write settles it.
 * - Every other card — a plan, a decision, a report — gets a grace, because the turn that submits a plan writes the
 *   session's record as it settles, seconds after the card.
 *
 * A timestamp the two sides cannot be compared through is never a guess: an unparseable date keeps the card.
 */
import type { DurableAsk } from "../api/coordination.ts";
import type { SessionStatus } from "../api/sessions.ts";

/** How long a plan, decision or report card waits for the turn that raised it to settle before a later write counts. */
export const PLAN_GRACE_MS = 5 * 60_000;

/** The cards that can mirror a question the session is showing: HUI knows each pending one of a session it has open. */
const QUESTION_KINDS = new Set<DurableAsk["kind"]>(["question", "secret"]);

/**
 * Whether the card mirrors a live pending question, which it does only when it carries that question's own id. A card
 * the supervisor raised is its own: it has no `questionId`, so it is the stop card that follows, not a mirror.
 */
function mirrorsLiveQuestion(ask: DurableAsk): boolean {
  return QUESTION_KINDS.has(ask.kind) && ask.questionId !== undefined;
}

/** The cards raised once a stop settled: after that, any write to the session's record is it running again. */
const SETTLED_STOP_KINDS = new Set<DurableAsk["kind"]>(["stalled", "failed", "conflict"]);

/** What one session the board asks about is doing, as the registry and the gateway state it. */
export type AskSessionFacts = {
  /** The session's own runtime status: `waiting` is the one that means it shows a question right now. */
  status: SessionStatus;
  /** Whether this gateway has the session open, which is the only way its pending questions are visible. */
  live: boolean;
  /** The registry record's last write: the session's own sign of having moved on. */
  updatedAt: string;
};

/** Whether `updatedAt` is later than the card, by at least `grace`. A date that does not parse never moved on. */
function writtenAfter(card: DurableAsk, updatedAt: string, grace: number): boolean {
  const raised = Date.parse(card.createdAt);
  const written = Date.parse(updatedAt);
  if (Number.isNaN(raised) || Number.isNaN(written)) return false;
  return written > raised + grace;
}

/**
 * The grace a card gets before a later write to its session's record settles it: none for a stop's card, nor for a
 * `question` or `secret` card that mirrors nothing, which is the supervisor's own.
 */
function graceFor(ask: DurableAsk): number {
  const stopCard = SETTLED_STOP_KINDS.has(ask.kind) || (QUESTION_KINDS.has(ask.kind) && !mirrorsLiveQuestion(ask));
  return stopCard ? 0 : PLAN_GRACE_MS;
}

/**
 * Whether one card no longer needs the operator. `session` is undefined for a session the registry does not have.
 * A card that is not `open` never settles: an answered one is still being delivered.
 */
export function askMovedOn(ask: DurableAsk, session: AskSessionFacts | undefined): boolean {
  if (ask.state !== "open") return false;
  // Nothing can deliver a card whose session is gone.
  if (!session) return true;
  // The card raised from the question the chat shows settles once that session shows no question.
  if (mirrorsLiveQuestion(ask)) return session.live && session.status !== "waiting";
  return writtenAfter(ask, session.updatedAt, graceFor(ask));
}

/** Every card that no longer needs the operator, in the order the asks are held. */
export function staleAskIds(asks: readonly DurableAsk[], sessions: ReadonlyMap<string, AskSessionFacts>): string[] {
  return asks.filter((ask) => askMovedOn(ask, sessions.get(ask.sessionId))).map((ask) => ask.id);
}
