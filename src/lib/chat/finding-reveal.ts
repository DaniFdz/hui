/**
 * The suggestion card a Run status finding click asked to reveal in the session that recorded it. The Findings feed
 * belongs to the session the operator is reading, while the card is drawn by whichever `<hui-app>` shows the session
 * the finding names — a split pane's own retained app, possibly already mounted and hidden. A click on another
 * session's finding leaves the reveal here, keyed by that session's id; the app that shows that session settles it
 * once its snapshot carries the suggestion. Bounded in size and age, so a card that never arrives cannot linger.
 */

/** How many sessions a reveal may wait for at once: the oldest is forgotten first. */
export const FINDING_REVEAL_LIMIT = 8;

/** How long a reveal waits for its session's suggestion before it is dropped. */
export const FINDING_REVEAL_TTL_MS = 60_000;

export type FindingReveal = { sessionId: string; suggestionId: string; at: number };

const pending = new Map<string, FindingReveal>();

/** Asks the app showing `sessionId` to open the suggestion card `suggestionId` once it holds it; a newer request for
 * the same session replaces the one waiting. */
export function requestFindingReveal(sessionId: string, suggestionId: string, now = Date.now()): void {
  pending.delete(sessionId);
  pending.set(sessionId, { sessionId, suggestionId, at: now });
  while (pending.size > FINDING_REVEAL_LIMIT) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

/** The reveal waiting for `sessionId`, if any; one past the wait is dropped unread. */
export function pendingFindingReveal(sessionId: string, now = Date.now()): FindingReveal | undefined {
  const reveal = pending.get(sessionId);
  if (!reveal) return undefined;
  if (now - reveal.at > FINDING_REVEAL_TTL_MS) {
    pending.delete(sessionId);
    return undefined;
  }
  return reveal;
}

/** The card a reveal named is open: nothing waits for `sessionId` any more. */
export function settleFindingReveal(sessionId: string, suggestionId: string): void {
  if (pending.get(sessionId)?.suggestionId === suggestionId) pending.delete(sessionId);
}
