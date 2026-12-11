/**
 * The ceiling on what one Chief of Staff may start: `create_session` is refused here, before the session exists, so one
 * chief cannot open an unbounded number of leads at full model cost. Children are capped in `agent-tools/subagents.ts`
 * and bot messages in `bots/service.ts`; this is the same shape for the call a chief makes itself.
 *
 * Pure on purpose: it reads the session records it is handed and answers the refusal a caller throws, so both counts and
 * the sentence a chief is told are proved without a gateway, a registry file or a session process.
 */
import type { SessionRecord } from "./sessions.ts";

/** Sessions one chief may have open at once: the ones it started, not archived, whose goal is not complete. */
export const CHIEF_OPEN_SESSIONS = 8;
/** Sessions one chief may start in a rolling hour. */
export const CHIEF_SESSIONS_PER_HOUR = 12;
/** The window of the hourly ceiling. */
export const CHIEF_SESSION_HOUR_MS = 3_600_000;

/** The registry facts both ceilings count: which bot started a session, whether it is closed, and when it started. */
type ChiefStartedSession = Pick<SessionRecord, "createdByBot" | "archived" | "goal" | "createdAt">;

/** Why one chief may not start another session now, or undefined while both ceilings hold. The open ceiling is read
 * first: one it already reached is what it has to wait out, however recently it started those sessions. An archived
 * session and a complete goal free a place; the hour counts them anyway, so archiving never buys a start back. */
export function chiefCeilingRefusal(sessions: readonly ChiefStartedSession[], chiefId: string, now: number): string | undefined {
  const started = sessions.filter((session) => session.createdByBot === chiefId);
  const open = started.filter((session) => !session.archived && session.goal?.status !== "complete").length;
  if (open >= CHIEF_OPEN_SESSIONS) {
    return `A Chief of Staff may have ${CHIEF_OPEN_SESSIONS} sessions open at once, and this one has ${open}. Let one finish, reuse a running one, or wait.`;
  }
  const recent = started.filter((session) => now - Date.parse(session.createdAt) < CHIEF_SESSION_HOUR_MS).length;
  if (recent >= CHIEF_SESSIONS_PER_HOUR) {
    return `A Chief of Staff may start ${CHIEF_SESSIONS_PER_HOUR} sessions in an hour, and this one started ${recent} in the last hour. Let one finish, reuse a running one, or wait.`;
  }
  return undefined;
}
