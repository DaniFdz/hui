/**
 * The coordination tools a Captain and an Autonomous session share: what the group is doing (`read_coordination`),
 * answering a card without leaving the chat (`answer_ask`), stating a change the whole group must follow
 * (`record_revision`) and acknowledging that a revision landed (`ack_revision`).
 *
 * Every one of them reads and writes the same durable store the dashboard uses (`server/coordination/store.ts`), and an
 * answer goes through the dashboard's own handler, so answering here and answering there are one decision rather than
 * two. The tools refuse what a caller is not: a session cannot answer another session's card, only a Captain states a
 * requirement, and only an Autonomous session acknowledges one.
 */
import type { CoordinationSessionRow, CoordinationSnapshot, DurableAsk, RequirementRevision } from "../api/coordination.ts";
import type { AutonomousMode } from "../api/sessions.ts";
import type { CoordinationStore } from "../coordination/store.ts";

/** The most of anything one tool result carries: a long-running group is summarised, never dumped into a turn. */
export const COORDINATION_TOOL_LIMITS = { sessions: 25, asks: 12, revisions: 8, statement: 2_000, note: 500 } as const;

/** The session a coordination tool acts for, as the tool needs it. */
export type ToolSession = {
  id: string;
  title: string;
  group: string;
  autonomousMode: AutonomousMode;
  updatedAt?: string;
};

export class CoordinationToolError extends Error {
  override name = "CoordinationToolError";
}

export type CoordinationToolDeps = {
  store: CoordinationStore;
  /** The board as the dashboard reads it: the registry, the live questions and the store, merged. */
  snapshot: () => Promise<CoordinationSnapshot>;
  /** The dashboard's own answer path, so a card answered here is answered everywhere. */
  answerAsk: (askId: string, request: { optionId?: string; text?: string; requestId: string }) => Promise<DurableAsk>;
  /** The registry record of a session, for its group and the row this tool states when the group has none. */
  session: (sessionId: string) => Promise<ToolSession | undefined>;
  /** Whether this conversation is a group Captain's chat. */
  isCaptain: (sessionId: string) => Promise<boolean>;
  now?: () => Date;
};

const oneLine = (text: string, maximum: number): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= maximum ? line : `${line.slice(0, maximum - 1).trimEnd()}…`;
};

const needsOperator = (ask: DurableAsk) => ask.state === "open" || ask.state === "answered";

function text(params: Record<string, unknown>, key: string, maximum: number, required = true): string {
  const raw = params[key];
  if (raw === undefined || raw === null) {
    if (required) throw new CoordinationToolError(`${key} is required.`);
    return "";
  }
  if (typeof raw !== "string") throw new CoordinationToolError(`${key} must be text.`);
  const value = raw.trim();
  if (!value && required) throw new CoordinationToolError(`${key} must not be empty.`);
  if (value.length > maximum) throw new CoordinationToolError(`${key} must be at most ${maximum} characters.`);
  return value;
}

function ids(params: Record<string, unknown>, key: string): string[] {
  const raw = params[key];
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new CoordinationToolError(`${key} must be a list of session ids.`);
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string" || !entry.trim()) throw new CoordinationToolError(`${key} must hold session ids.`);
    if (entry.trim().length > 200) throw new CoordinationToolError(`${key} entries must be at most 200 characters.`);
    seen.add(entry.trim());
  }
  return [...seen];
}

/** A row as a tool states it when its group has none yet: what the caller knows, and nothing invented. */
function baseRow(session: ToolSession, at: string): CoordinationSessionRow {
  return {
    sessionId: session.id,
    title: session.title,
    group: session.group,
    state: session.autonomousMode === "off" ? "planning" : "executing",
    dependsOn: [],
    files: [],
    contractRev: 0,
    appliedRev: 0,
    supervisorAttempts: 0,
    supervisorBudget: 0,
    autoAnsweredCount: 0,
    driver: session.autonomousMode === "off" ? "operator" : "supervisor",
    updatedAt: session.updatedAt ?? at,
  };
}

/** A revision's name as the Captain says it to a session: `r3`. */
export const revisionName = (seq: number): string => `r${seq}`;

export class CoordinationTools {
  readonly #deps: CoordinationToolDeps;
  readonly #now: () => Date;

  constructor(deps: CoordinationToolDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? (() => new Date());
  }

  async read(callerSessionId: string) {
    const session = await this.#require(callerSessionId);
    const snapshot = await this.#deps.snapshot();
    const group = snapshot.groups.find((each) => each.group === session.group);
    const asks = snapshot.asks.filter((ask) => ask.group === session.group);
    return {
      group: session.group,
      revision: group?.revision ?? 0,
      sessions: (group?.sessions ?? []).slice(0, COORDINATION_TOOL_LIMITS.sessions).map((row) => ({
        id: row.sessionId,
        title: row.title,
        state: row.state,
        ...(row.prUrl ? { pullRequest: row.prUrl } : {}),
        dependsOn: row.dependsOn,
        contractRev: revisionName(row.contractRev),
        appliedRev: revisionName(row.appliedRev),
        ...(row.lastSupervisorNote ? { supervisorNote: oneLine(row.lastSupervisorNote, 160) } : {}),
      })),
      needsYou: asks.filter(needsOperator).slice(0, COORDINATION_TOOL_LIMITS.asks).map((ask) => ({
        id: ask.id,
        kind: ask.kind,
        title: ask.title,
        session: ask.sessionTitle,
        state: ask.state,
        options: ask.options.map((option) => option.label),
      })),
      revisions: (group?.revisions ?? []).slice(-COORDINATION_TOOL_LIMITS.revisions).map((revision) => ({
        revision: revisionName(revision.seq),
        by: revision.by,
        statement: oneLine(revision.statement, 200),
        affectedSessionIds: revision.affectedSessionIds,
      })),
    };
  }

  /** Answer a card through the dashboard's own path. A Captain answers any card in its group; a session answers its own. */
  async answer(callerSessionId: string, params: Record<string, unknown>) {
    const session = await this.#require(callerSessionId);
    const askId = text(params, "askId", 200);
    const optionId = text(params, "optionId", 120, false) || undefined;
    const answerText = text(params, "text", 4_000, false) || undefined;
    if (!optionId && !answerText) throw new CoordinationToolError("An answer needs optionId, text, or both.");
    const ask = (await this.#deps.snapshot()).asks.find((each) => each.id === askId);
    if (!ask) throw new CoordinationToolError(`Unknown ask: ${askId}`);
    const captain = await this.#deps.isCaptain(callerSessionId);
    if (!captain && ask.sessionId !== session.id) throw new CoordinationToolError("A session answers its own cards; this one belongs to another session.");
    if (ask.group !== session.group && !captain) throw new CoordinationToolError("That card belongs to another group.");
    if (!needsOperator(ask)) throw new CoordinationToolError(`That card is already ${ask.state}.`);
    if (optionId && !ask.options.some((option) => option.id === optionId)) {
      throw new CoordinationToolError(`That card offers: ${ask.options.map((option) => option.id).join(", ")}.`);
    }
    const answered = await this.#deps.answerAsk(askId, {
      ...(optionId ? { optionId } : {}),
      ...(answerText ? { text: answerText } : {}),
      requestId: `agent-${callerSessionId}-${askId}-${answerText ? answerText.length : 0}`.slice(0, 100),
    });
    return {
      ask: { id: answered.id, title: answered.title, state: answered.state, ...(answered.deliveryError ? { deliveryError: answered.deliveryError } : {}) },
      message: answered.state === "delivered"
        ? "The answer reached the session."
        : "The answer is recorded. Delivery did not reach the session yet; the card stays open with the reason on it.",
    };
  }

  /** State a change the whole group must follow, and bump the contract of every session it affects. */
  async recordRevision(callerSessionId: string, params: Record<string, unknown>) {
    const session = await this.#require(callerSessionId);
    if (!(await this.#deps.isCaptain(callerSessionId))) throw new CoordinationToolError("Only a group's Captain records a requirement revision.");
    const statement = text(params, "statement", COORDINATION_TOOL_LIMITS.statement);
    const note = text(params, "note", COORDINATION_TOOL_LIMITS.note, false);
    const named = ids(params, "affectedSessionIds");
    const snapshot = await this.#deps.snapshot();
    const group = snapshot.groups.find((each) => each.group === session.group);
    const inGroup = new Set((group?.sessions ?? []).map((row) => row.sessionId));
    const unknown = named.filter((id) => !inGroup.has(id));
    if (unknown.length) throw new CoordinationToolError(`Not in this group: ${unknown.join(", ")}`);
    // No session named means the whole group: a change to what it delivers is the group's rule.
    const affectedSessionIds = named.length ? named : [...inGroup];
    const seq = (group?.revision ?? 0) + 1;
    const at = this.#now().toISOString();
    const revision: RequirementRevision = {
      seq,
      statement,
      ...(note ? { note } : {}),
      by: "chief",
      at,
      affectedSessionIds,
    };
    await this.#deps.store.appendRevision(session.group, revision);
    for (const id of affectedSessionIds) {
      const record = await this.#deps.session(id);
      if (!record || record.group !== session.group) continue;
      await this.#deps.store.patchSessionRow(session.group, baseRow(record, at), { contractRev: seq, updatedAt: at });
    }
    return {
      revision: revisionName(seq),
      seq,
      affectedSessionIds,
      message: [
        `Revision ${revisionName(seq)} is recorded and every affected session's contract moved to it.`,
        `Send it to them with sessions_send, starting the message with [Revision ${revisionName(seq)}]: the supervisor knows a revision is in flight until each acknowledges it with ack_revision.`,
      ].join(" "),
    };
  }

  /** Acknowledge that a revision this session was told about has been applied, which stops the supervisor waiting. */
  async ackRevision(callerSessionId: string, params: Record<string, unknown>) {
    const session = await this.#require(callerSessionId);
    const raw = params["revision"];
    const named = typeof raw === "string" ? raw.trim().replace(/^r/iu, "") : "";
    const seq = Number(named);
    if (!named || !Number.isSafeInteger(seq) || seq < 1) throw new CoordinationToolError("revision must be a revision name such as r3.");
    const snapshot = await this.#deps.snapshot();
    const group = snapshot.groups.find((each) => each.group === session.group);
    if (!group) throw new CoordinationToolError("Your group is not on the board yet.");
    const known = group.revisions.some((revision) => revision.seq === seq);
    if (!known) throw new CoordinationToolError(`Unknown revision ${revisionName(seq)}: the group is at r${group.revision}.`);
    const row = group.sessions.find((each) => each.sessionId === session.id);
    if (row && row.appliedRev >= seq) return { revision: revisionName(seq), appliedRev: revisionName(row.appliedRev), message: `Already acknowledged: you are at r${row.appliedRev}.` };
    const at = this.#now().toISOString();
    const merged = await this.#deps.store.patchSessionRow(session.group, baseRow(session, at), { appliedRev: seq, updatedAt: at });
    return {
      revision: revisionName(seq),
      appliedRev: revisionName(merged.appliedRev),
      message: `Acknowledged ${revisionName(seq)}. The supervisor no longer counts it as waiting on you.`,
    };
  }

  async #require(sessionId: string): Promise<ToolSession> {
    const session = await this.#deps.session(sessionId);
    if (!session) throw new CoordinationToolError("Conversation no longer exists.");
    return session;
  }
}
