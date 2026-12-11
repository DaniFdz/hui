/**
 * The ceiling on what one Chief of Staff may start: `create_session` is refused here, before the session exists, so one
 * chief cannot open an unbounded number of leads at full model cost. Children are capped in `agent-tools/subagents.ts`
 * and bot messages in `bots/service.ts`; this is the same shape for the call a chief makes itself.
 *
 * Only work still in flight holds a place: a session starting, running, or stopped on a question it waits for is what
 * costs a model. An `idle` session has finished its turn, and an `error`, `reconnecting` or `disconnected` one is running
 * nothing, so none of them does. The hour bounds the rest, so the two ceilings cap concurrency and rate together rather
 * than the size of a pile the chief has no way to put away.
 *
 * Pure on purpose: it reads the sessions and statuses it is handed and answers the refusal a caller throws, so both
 * counts and the sentence a chief is told are proved without a gateway, a registry file or a session process.
 */
import type { SessionRecord } from "./sessions.ts";
import type { SessionStatus } from "../api/sessions.ts";

/** Sessions one chief may have in flight at once. */
export const CHIEF_WORKING_SESSIONS = 8;
/** Sessions one chief may start in a rolling hour. */
export const CHIEF_SESSIONS_PER_HOUR = 12;
/** The window of the hourly ceiling. */
export const CHIEF_SESSION_HOUR_MS = 3_600_000;
/** The statuses that hold a place: a turn starting, one running, and one stopped on the answer it waits for. */
const IN_FLIGHT = new Set<SessionStatus>(["starting", "running", "waiting"]);

/** The registry facts both ceilings count: which bot started a session, whether it was put away, and when it started. */
type ChiefStartedSession = Pick<SessionRecord, "id" | "createdByBot" | "archived" | "createdAt">;

/** Why one chief may not start another session now, or undefined while both ceilings hold. The working ceiling is read
 * first: it is what the chief has to wait out, however recently it started those sessions. An archived session holds no
 * place, and the hour counts it anyway, so archiving never buys a start back. */
export function chiefCeilingRefusal(
  sessions: readonly ChiefStartedSession[],
  chiefId: string,
  now: number,
  statusOf: (sessionId: string) => SessionStatus,
): string | undefined {
  const started = sessions.filter((session) => session.createdByBot === chiefId);
  const working = started.filter((session) => !session.archived && IN_FLIGHT.has(statusOf(session.id))).length;
  if (working >= CHIEF_WORKING_SESSIONS) {
    return `A Chief of Staff may have ${CHIEF_WORKING_SESSIONS} sessions working at once, and this one has ${working}. Let one finish, reuse a running one, or wait.`;
  }
  const recent = started.filter((session) => now - Date.parse(session.createdAt) < CHIEF_SESSION_HOUR_MS).length;
  if (recent >= CHIEF_SESSIONS_PER_HOUR) {
    return `A Chief of Staff may start ${CHIEF_SESSIONS_PER_HOUR} sessions in an hour, and this one started ${recent} in the last hour. Let one finish, reuse a running one, or wait.`;
  }
  return undefined;
}
