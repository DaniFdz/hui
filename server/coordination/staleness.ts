/**
 * Which cards on the shared status board the session they ask about has moved on from: a card nobody can answer any
 * more, because the question it mirrors is gone or the work it asked about ran on without it.
 *
 * Pure on purpose: it reads the asks the store holds and the facts of each session they name, and answers the ids that
 * no longer need the operator, so the rule is proved without a gateway, a store or a session process. Only an `open`
 * card settles: an `answered` one is an answer still being delivered, and no scan may drop it.
 *
 * The two rules, one per kind of card:
 *
 * - A `question` or `secret` card carrying the `questionId` of the pending question it mirrors settles once that
 *   session shows no such question. The question list is exact in both directions: a session showing that id waits on
 *   nothing else, and one showing no such id has gone past it — answered in its chat, dropped with its turn, or gone
 *   with the gateway that asked it. A session HUI has not opened shows no question at all, so its card settles too: the
 *   question is on no screen and on no route, and the card is what the board would otherwise hold for good.
 * - Every other card is about a session that has to write its way past it: a stop's card, the supervisor's own question
 *   card, a plan, a decision, a report. `sessions.json` moves a record's `updatedAt` only when the session is prompted,
 *   changes model, or ends a compaction — never when a turn raises a card — so a record written after the card is the
 *   session running again, and no write at all keeps the card the operator's to read. No grace is needed or wanted: the
 *   write that would falsely settle a fresh plan card does not exist.
 *
 * A timestamp the two sides cannot be compared through is never a guess: an unparseable date keeps the card.
 */
import type { DurableAsk } from "../api/coordination.ts";

/** The cards that can mirror a question: `kind` plus a `questionId` is what HUI's own question routes write. */
const QUESTION_KINDS = new Set<DurableAsk["kind"]>(["question", "secret"]);

/**
 * Whether the card mirrors a pending question, which it does only when it carries that question's own id. A card the
 * supervisor raised is its own: it has no `questionId`, so it is the stop card that follows, not a mirror.
 */
function mirrorsQuestion(ask: DurableAsk): boolean {
  return QUESTION_KINDS.has(ask.kind) && ask.questionId !== undefined;
}

/** What one session the board asks about is doing, as the registry and this gateway state it. */
export type AskSessionFacts = {
  /** The ids of the pending questions the session shows right now: none for a session HUI does not have open. */
  shownQuestionIds: readonly string[];
  /** The registry record's last write: the session's own sign of having moved on. */
  updatedAt: string;
};

/** Whether the record was written after the card. A date that does not parse never means "moved on". */
function writtenAfter(card: DurableAsk, updatedAt: string): boolean {
  const raised = Date.parse(card.createdAt);
  const written = Date.parse(updatedAt);
  if (Number.isNaN(raised) || Number.isNaN(written)) return false;
  return written > raised;
}

/**
 * Whether one card no longer needs the operator. `session` is undefined for a session the registry does not have.
 * A card that is not `open` never settles: an answered one is still being delivered.
 */
export function askMovedOn(ask: DurableAsk, session: AskSessionFacts | undefined): boolean {
  if (ask.state !== "open") return false;
  // Nothing can deliver a card whose session is gone.
  if (!session) return true;
  // The card raised from the question the chat shows settles once that session shows no such question.
  if (mirrorsQuestion(ask)) return !session.shownQuestionIds.includes(ask.questionId!);
  return writtenAfter(ask, session.updatedAt);
}

/** Every card that no longer needs the operator, in the order the asks are held. */
export function staleAskIds(asks: readonly DurableAsk[], sessions: ReadonlyMap<string, AskSessionFacts>): string[] {
  return asks.filter((ask) => askMovedOn(ask, sessions.get(ask.sessionId))).map((ask) => ask.id);
}
