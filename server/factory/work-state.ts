/**
 * Shared work-state facts for the Software Factory: the one rule that says whether a session record and its live
 * status still count as work on an attempt. The settle guard's tree liveness and the engine's worker checks through
 * the gateway's sessions port both read it, so they cannot drift.
 *
 * A live starting/running/waiting status, an interrupted run marker not in error, or a subagent record still
 * `starting`/`running` while its runtime reports idle all count. A node assignment engaged after the session's last
 * finished task also counts before its prompt starts, for at most `FACTORY_WORKER_START_GRACE_MS`: the window between
 * `sessions_send` (or a queued/manual launch) and the runtime entering its run. A terminal newer than the assignment
 * means the worker reported for it, a task that settled with `endedAt` after the assignment is over, and an assignment
 * older than the grace limit is not evidence of work (a failed send leaves no run behind). A session that is no longer
 * in the registry is never at work, even inside the grace: a spawn records its session before engaging it, so a missing
 * record was deleted rather than waiting for its start.
 */
import type { SessionStatus } from "../api/sessions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { FactoryGuardDocument } from "./guard-store.ts";

const ACTIVE_SESSION_STATUSES: ReadonlySet<SessionStatus> = new Set<SessionStatus>(["starting", "running", "waiting"]);

/** How long an engaged node assignment may sit before its prompt starts and still count as work. */
export const FACTORY_WORKER_START_GRACE_MS = 60_000;

export type SessionWorkRecord = Pick<SessionRecord, "runStartedAt" | "subagent">;

/** Whether a session's live status, run marker or subagent task state says it is still at work. */
export function sessionRecordAtWork(record: SessionWorkRecord | undefined, status: SessionStatus): boolean {
  if (record === undefined) return false;
  if (ACTIVE_SESSION_STATUSES.has(status)) return true;
  if (record?.runStartedAt && status !== "error" && status !== "disconnected") return true;
  if (!record?.subagent || status !== "idle") return false;
  return record.subagent.status === "starting" || record.subagent.status === "running";
}

/** Whether the guard engaged a node assignment whose own run has not settled yet, after the session's last task ended. */
export function nodeAssignmentAwaitingStart(
  record: Pick<SessionRecord, "subagent"> | undefined,
  doc: FactoryGuardDocument,
  sessionId: string,
  nowMs: number = Date.now(),
): boolean {
  if (record === undefined) return false;
  const episode = doc.sessions[sessionId];
  if (!episode || episode.role !== "node") return false;
  if (episode.nudgeAttemptedAt !== undefined || episode.promotedAt !== undefined || episode.settleCount > 0) return false;
  const engagement = doc.engagements[episode.laneId];
  if (!engagement || engagement.stageId !== episode.stageId || engagement.attempt !== episode.attempt) return false;
  const assignment = engagement.workers[sessionId];
  if (!assignment) return false;
  const assigned = Date.parse(assignment.at);
  if (!Number.isFinite(assigned) || nowMs - assigned >= FACTORY_WORKER_START_GRACE_MS) return false;
  if (episode.terminal !== undefined) {
    const terminalAt = Date.parse(episode.terminal.at);
    if (!Number.isFinite(terminalAt) || terminalAt >= assigned) return false;
  }
  const subagent = record?.subagent;
  if (subagent !== undefined) {
    // A task that already ended (or a settled legacy record without endedAt) belongs to the earlier task; only a task
    // that finished before this assignment leaves the new one about to start.
    if (subagent.status !== "starting" && subagent.status !== "running" && subagent.endedAt === undefined) return false;
    if (subagent.endedAt !== undefined) {
      const ended = Date.parse(subagent.endedAt);
      if (!Number.isFinite(ended) || assigned <= ended) return false;
    }
  }
  return true;
}

/** Whether a session is still at work on an attempt, reading the same rule everywhere the Factory asks. */
export function sessionAtWork(input: {
  sessionId: string;
  status: SessionStatus;
  record?: SessionWorkRecord;
  doc?: FactoryGuardDocument;
  now?: number;
}): boolean {
  if (input.record === undefined) return false;
  if (sessionRecordAtWork(input.record, input.status)) return true;
  return input.status === "idle"
    && input.doc !== undefined
    && nodeAssignmentAwaitingStart(input.record, input.doc, input.sessionId, input.now);
}
