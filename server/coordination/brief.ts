/**
 * The `## Coordination` prompt section every chief and every Autonomous session carries on each request: one short view
 * of what its group is doing, what still needs the operator, and which requirement revisions are in flight.
 *
 * Pure on purpose. It reads the snapshot `projection.ts` built and says it in bounded text, so the section can be
 * proven without a gateway, a store or a model: a conversation whose transcript was compacted away still knows what its
 * group is doing, because this is composed again for every request rather than remembered in the conversation.
 */
import type { AskKind, CoordinationSessionRow, CoordinationSnapshot } from "../api/coordination.ts";

/** The section never grows past this: a long-running group compacts its own status instead of the prompt. */
export const COORDINATION_BRIEF_LIMIT = 2_048;

/** Whose view this is: a chief sees the whole group, a session sees itself and what applies to it. */
export type CoordinationBriefContext = {
  group: string;
  sessionId: string;
  isChief: boolean;
};

/** The states a row is shown in, spelled the way the dashboard's columns are. */
const STATE_WORD: Record<CoordinationSessionRow["state"], string> = {
  planning: "planning",
  executing: "executing",
  blocked: "blocked",
  ready: "ready",
  merged: "merged",
};

/** The ask kinds a line names, short enough to sit inside a card's title. */
const KIND_WORD: Record<AskKind, string> = {
  question: "question", plan: "plan", secret: "credential", decision: "decision", stalled: "stalled",
  failed: "failed", conflict: "conflict", report: "report",
};

const oneLine = (text: string, maximum: number): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= maximum ? line : `${line.slice(0, maximum - 1).trimEnd()}…`;
};

/** Whether an ask still wants the operator: raised and unanswered, or answered and not delivered yet. */
const needsOperator = (state: string) => state === "open" || state === "answered";

/** One session's row, with what it waits on, who keeps it moving and what it has not applied. `driver` is said only in the
 * chief's lines: a session reading its own row does not need to be told whose it is. */
function rowLine(row: CoordinationSessionRow, revisions: readonly { seq: number; statement: string }[], driver = false): string {
  const parts = [`- ${STATE_WORD[row.state]}: ${oneLine(row.title, 80)}`];
  if (row.planSummary) parts.push(`plan: ${oneLine(row.planSummary, 120)}`);
  if (driver) parts.push(row.driver === "supervisor" ? (row.paused ? "supervisor · paused" : "supervisor") : "you drive it");
  if (row.prUrl) parts.push(row.prUrl.replace(/^https:\/\/github\.com\//u, ""));
  if (row.dependsOn.length) parts.push(`after ${row.dependsOn.length} session${row.dependsOn.length === 1 ? "" : "s"}`);
  if (row.files.length) parts.push(`${row.files.length} file${row.files.length === 1 ? "" : "s"} reserved`);
  const pending = revisions.filter((revision) => revision.seq > row.appliedRev);
  if (pending.length) parts.push(`Δ${pending.length} revision${pending.length === 1 ? "" : "s"} pending`);
  return parts.join(" · ");
}

/** The lines a chief reads: every session in its group, then what it must answer, then the revisions in flight. */
function chiefLines(snapshot: CoordinationSnapshot, group: string): string[] {
  const summary = snapshot.groups.find((each) => each.group === group);
  const lines: string[] = [];
  if (!summary) return ["Your group has no sessions on the board yet."];
  const counts = summary.sessions.reduce<Record<string, number>>((tally, row) => {
    tally[STATE_WORD[row.state]] = (tally[STATE_WORD[row.state]] ?? 0) + 1;
    return tally;
  }, {});
  const total = Object.entries(counts).map(([state, count]) => `${count} ${state}`).join(", ");
  lines.push(`Group «${group}», requirement revision r${summary.revision}: ${summary.sessions.length ? total : "no sessions"}.`);
  // A handed-off row and a kept one both sit here; `driver` is what says whose move each is.
  for (const row of summary.sessions) lines.push(rowLine(row, summary.revisions, true));
  const waiting = snapshot.asks.filter((ask) => ask.group === group && needsOperator(ask.state));
  if (waiting.length) {
    lines.push(`Needs you (${waiting.length}): ${waiting.map((ask) => `${KIND_WORD[ask.kind]} "${oneLine(ask.title, 60)}"`).join("; ")}.`);
  }
  const open = summary.revisions.filter((revision) => revision.seq === summary.revision);
  for (const revision of open) {
    lines.push(`Revision r${revision.seq} (${revision.by}): ${oneLine(revision.statement, 160)}`);
  }
  return lines;
}

/** The lines a session reads: itself first, then the sessions it waits on and the revisions it has not applied. */
function sessionLines(snapshot: CoordinationSnapshot, group: string, sessionId: string): string[] {
  const summary = snapshot.groups.find((each) => each.group === group);
  const row = summary?.sessions.find((each) => each.sessionId === sessionId);
  if (!summary || !row) return [];
  const lines = [`Group «${group}», requirement revision r${summary.revision}.`];
  lines.push(`Your session:${rowLine(row, summary.revisions).slice(1)}`);
  const waitingOn = row.dependsOn.flatMap((id) => summary.sessions.filter((each) => each.sessionId === id));
  for (const dependency of waitingOn) lines.push(`You build on${rowLine(dependency, summary.revisions).slice(1)}`);
  for (const revision of summary.revisions.filter((each) => each.seq > row.appliedRev)) {
    const mine = revision.affectedSessionIds.length === 0 || revision.affectedSessionIds.includes(sessionId);
    if (!mine) continue;
    lines.push(`Revision r${revision.seq} (${revision.by}) applies to you: ${oneLine(revision.statement, 160)}. Apply it and call ack_revision with r${revision.seq}.`);
  }
  const waiting = snapshot.asks.filter((ask) => ask.sessionId === sessionId && needsOperator(ask.state));
  for (const ask of waiting) lines.push(`Waiting on you: ${KIND_WORD[ask.kind]} "${oneLine(ask.title, 60)}" (${ask.state}).`);
  return lines;
}

/**
 * The section, or undefined when there is nothing to say (no group, no row, no chief view). A chief also learns the two
 * tools that answer for it; a session learns which revision it owes an acknowledgement for.
 */
export function coordinationBriefSection(snapshot: CoordinationSnapshot, context: CoordinationBriefContext): string | undefined {
  const lines = context.isChief ? chiefLines(snapshot, context.group) : sessionLines(snapshot, context.group, context.sessionId);
  if (!lines.length) return undefined;
  const intro = context.isChief
    ? "You are this group's chief. `read_coordination` reads this again, `answer_ask` answers a card without leaving this chat, and `record_revision` states a change the whole group must follow."
    : "This is your group's shared status, composed again for this request, so a compacted history never loses it.";
  const kept = [intro, ...lines];
  // The cap keeps the section bounded: whole lines go first, the heading always stays.
  let body = kept.join("\n");
  while (kept.length > 1 && body.length > COORDINATION_BRIEF_LIMIT) {
    kept.pop();
    body = kept.join("\n");
  }
  return `## Coordination\n${body.length > COORDINATION_BRIEF_LIMIT ? `${body.slice(0, COORDINATION_BRIEF_LIMIT - 1)}…` : body}`;
}
