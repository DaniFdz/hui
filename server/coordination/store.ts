/**
 * The gateway's own store of shared status: `coordination.json` beside the rest of HUI's state.
 *
 * A browser tab forgets and a session's process dies, so what the operator must decide lives here: one `DurableAsk`
 * per question, plan, stall, failure or report, and one row per session describing what it is doing and what a chief
 * knows about it. Answers are committed before they are delivered (a write-before-deliver outbox): a session that
 * cannot be reached leaves the ask `answered` with a `deliveryError` instead of losing the operator's decision.
 * One writer at a time (`update`), written through a temporary file and renamed, so a crash mid-write cannot leave a
 * half document. Settled asks are capped so the file cannot grow with the history of a long-running gateway; open and
 * answered ones are never dropped.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { AskAnswer, CoordinationSessionRow, DurableAsk, RequirementRevision } from "../api/coordination.ts";
import { CONFIG_DIR } from "../paths.ts";

export const COORDINATION_FILE = join(CONFIG_DIR, "coordination.json");
export const COORDINATION_STORE_VERSION = 1;
/** How many settled asks (`delivered`, `dismissed`, `expired`) the file keeps, newest first. */
export const MAX_SETTLED_ASKS = 200;

export type StoredGroup = {
  /** The group's requirement revision: what its sessions' plans were written against. */
  revision: number;
  rows: Record<string, CoordinationSessionRow>;
  revisions: RequirementRevision[];
};

export type CoordinationState = {
  version: number;
  /** Bumped by every write; a browser reads a snapshot and asks again when this moved. */
  revision: number;
  groups: Record<string, StoredGroup>;
  asks: DurableAsk[];
};

/** An ask no answer can be recorded for: the card is gone, or the operator never raised it. */
export class CoordinationNotFoundError extends Error {
  override name = "CoordinationNotFoundError";
}

/** An answer that no longer matches the card: a plan that changed under it, or a second, different answer. */
export class CoordinationConflictError extends Error {
  override name = "CoordinationConflictError";
}

export type AnswerInput = {
  optionId?: string;
  text?: string;
  requestId: string;
  expectedPlanDigest?: string;
  answeredBy?: string;
  /** A questionnaire's per-question answers, one entry per question the card drew. */
  answers?: AskAnswer[];
};

const emptyState = (): CoordinationState => ({ version: COORDINATION_STORE_VERSION, revision: 0, groups: {}, asks: [] });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function group(value: unknown): StoredGroup | undefined {
  if (!isRecord(value)) return undefined;
  const rows: Record<string, CoordinationSessionRow> = {};
  for (const [id, row] of Object.entries(isRecord(value["rows"]) ? value["rows"] : {})) {
    if (isRecord(row) && typeof row["sessionId"] === "string") rows[id] = row as unknown as CoordinationSessionRow;
  }
  return {
    revision: typeof value["revision"] === "number" ? value["revision"] : 0,
    rows,
    revisions: Array.isArray(value["revisions"]) ? value["revisions"] as RequirementRevision[] : [],
  };
}

/** A stored ask, as far as this store owns it: one that names its session and kind is answered and capped by it. */
function ask(value: unknown): DurableAsk | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value["id"] !== "string" || typeof value["sessionId"] !== "string") return undefined;
  if (typeof value["kind"] !== "string" || typeof value["state"] !== "string") return undefined;
  return value as unknown as DurableAsk;
}

function parse(source: string): CoordinationState {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return emptyState();
  }
  if (!isRecord(raw) || raw["version"] !== COORDINATION_STORE_VERSION) return emptyState();
  const groups: Record<string, StoredGroup> = {};
  for (const [label, value] of Object.entries(isRecord(raw["groups"]) ? raw["groups"] : {})) {
    const parsed = group(value);
    if (parsed) groups[label] = parsed;
  }
  return {
    version: COORDINATION_STORE_VERSION,
    revision: typeof raw["revision"] === "number" ? raw["revision"] : 0,
    groups,
    asks: (Array.isArray(raw["asks"]) ? raw["asks"] : []).flatMap((value) => ask(value) ?? []),
  };
}

/** Newest settled asks kept, and every ask that still needs an answer. */
function capped(asks: readonly DurableAsk[]): DurableAsk[] {
  const unsettled = asks.filter((each) => each.state === "open" || each.state === "answered");
  const settled = asks.filter((each) => each.state !== "open" && each.state !== "answered");
  const keep = new Set(unsettled);
  for (const each of settled.slice(-MAX_SETTLED_ASKS)) keep.add(each);
  return asks.filter((each) => keep.has(each));
}

/** What one answer says, so a resend of the same choice is recognised and a different one is refused. */
const answerChoice = (ask: Pick<DurableAsk, "answerOptionId" | "answerText" | "answerAnswers">): string =>
  JSON.stringify([ask.answerOptionId ?? "", ask.answerText ?? "", ask.answerAnswers ?? null]);

export class CoordinationStore {
  readonly #file: string;
  readonly #now: () => Date;
  readonly #uuid: () => string;
  #state: CoordinationState | undefined;
  #loading: Promise<CoordinationState> | undefined;
  /** The one writer's chain: every mutation runs after the previous one, in the order it was asked for. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: { file?: string; now?: () => Date; uuid?: () => string } = {}) {
    this.#file = options.file ?? COORDINATION_FILE;
    this.#now = options.now ?? (() => new Date());
    this.#uuid = options.uuid ?? randomUUID;
  }

  /** The store as it stands, as a copy: a caller never holds what the next write mutates. */
  async read(): Promise<CoordinationState> {
    const state = await this.#load();
    return structuredClone(state);
  }

  /** One ask, raised by a chief or mirrored from a live question. An ask already here, by id or by
   * `(sessionId, kind, fingerprint)`, is answered with that one instead of a second card — except that an `expired`
   * one reopens: the plan re-submitted with the same digest, the escalation raised again after `resume` and the
   * question a reconnected runtime republishes all come back as the same card, `open` with a fresh `createdAt` and no
   * trace of the answer nobody gave. A `dismissed` one stays dismissed: putting a card aside is the operator's. */
  async raiseAsk(ask: DurableAsk): Promise<DurableAsk> {
    return this.#update((state) => {
      const same = state.asks.find((each) => each.id === ask.id);
      if (same?.state === "expired") {
        // The card comes back with its id, title, options and the rest; only what settled it is cleared.
        same.state = "open";
        same.createdAt = this.#now().toISOString();
        delete same.answeredAt;
        delete same.requestId;
        delete same.answerOptionId;
        delete same.answerText;
        delete same.answerAnswers;
        delete same.answeredBy;
        delete same.deliveredAt;
        delete same.deliveryError;
        return same;
      }
      if (same) return same;
      if (ask.fingerprint) {
        const echoed = state.asks.find((each) => each.sessionId === ask.sessionId && each.kind === ask.kind
          && each.fingerprint === ask.fingerprint && (each.state === "open" || each.state === "answered"));
        if (echoed) return echoed;
      }
      const created: DurableAsk = { ...ask, state: ask.state ?? "open", createdAt: ask.createdAt || this.#now().toISOString() };
      state.asks.push(created);
      state.asks = capped(state.asks);
      return created;
    });
  }

  /**
   * The operator's answer, committed before anything is delivered. A client that resends its `requestId` gets the
   * first outcome and never a second answer; an answer that names a plan the card no longer shows, or a different
   * answer to a card that already has one, is refused.
   */
  async recordAnswer(id: string, answer: AnswerInput): Promise<DurableAsk> {
    return this.#update((state) => {
      const ask = state.asks.find((each) => each.id === id);
      if (!ask) throw new CoordinationNotFoundError(`Unknown ask: ${id}`);
      if (ask.state === "dismissed" || ask.state === "expired") {
        throw new CoordinationConflictError(`That ask is ${ask.state}; raise it again to answer it.`);
      }
      if (answer.expectedPlanDigest !== undefined && ask.planDigest !== undefined && answer.expectedPlanDigest !== ask.planDigest) {
        throw new CoordinationConflictError("The plan changed since this card was drawn: read the new one before answering.");
      }
      const choice = JSON.stringify([answer.optionId ?? "", answer.text ?? "", answer.answers ?? null]);
      // A resend of the same request is the same answer, and so is the same choice again: neither conflicts with itself.
      if (ask.requestId === answer.requestId) return ask;
      if (ask.state === "delivered" || ask.state === "answered") {
        if (answerChoice(ask) === choice) return ask;
        // A delivered answer is final. One whose delivery failed did not reach the session, so the card is still the
        // operator's to answer, with another choice if the first one was wrong.
        if (!ask.deliveryError) throw new CoordinationConflictError("That ask already has a different answer.");
      }
      const at = this.#now().toISOString();
      ask.state = "answered";
      ask.answeredAt = at;
      ask.requestId = answer.requestId;
      ask.answerOptionId = answer.optionId;
      ask.answerText = answer.text;
      if (answer.answers) ask.answerAnswers = answer.answers;
      else delete ask.answerAnswers;
      ask.answeredBy = answer.answeredBy;
      delete ask.deliveryError;
      return ask;
    });
  }

  /** The answer reached the session, in-process or as a prompt: the card is settled. */
  async markDelivered(id: string): Promise<DurableAsk> {
    return this.#update((state) => {
      const ask = state.asks.find((each) => each.id === id);
      if (!ask) throw new CoordinationNotFoundError(`Unknown ask: ${id}`);
      if (ask.state === "delivered" || ask.state === "dismissed") return ask;
      ask.state = "delivered";
      ask.deliveredAt = this.#now().toISOString();
      delete ask.deliveryError;
      state.asks = capped(state.asks);
      return ask;
    });
  }

  /** The answer is committed but did not reach the session: the card stays open, with the reason on it. */
  async markDeliveryError(id: string, error: string): Promise<DurableAsk> {
    return this.#update((state) => {
      const ask = state.asks.find((each) => each.id === id);
      if (!ask) throw new CoordinationNotFoundError(`Unknown ask: ${id}`);
      ask.deliveryError = error;
      return ask;
    });
  }

  /** The operator took the card off the board. A delivered answer is history and is never dismissed. */
  async dismissAsk(id: string): Promise<DurableAsk> {
    return this.#update((state) => {
      const ask = state.asks.find((each) => each.id === id);
      if (!ask) throw new CoordinationNotFoundError(`Unknown ask: ${id}`);
      if (ask.state === "delivered") throw new CoordinationConflictError("That ask is already answered and delivered.");
      if (ask.state === "dismissed") return ask;
      ask.state = "dismissed";
      state.asks = capped(state.asks);
      return ask;
    });
  }

  /** One session's row in its group, as a chief or the gateway states it. Absent fields keep the stored ones. */
  async upsertSessionRow(label: string, row: CoordinationSessionRow): Promise<CoordinationSessionRow> {
    return this.#update((state) => {
      const group = this.#group(state, label);
      const merged: CoordinationSessionRow = { ...group.rows[row.sessionId], ...row, group: label };
      group.rows[row.sessionId] = merged;
      return merged;
    });
  }

  /** One field set of a session's row, merged into what is stored. `base` is the row the caller would write from
   * scratch, used when no chief ever stated one; a patch never has to restate what it does not change. */
  async patchSessionRow(
    label: string,
    base: CoordinationSessionRow,
    patch: Partial<CoordinationSessionRow>,
  ): Promise<CoordinationSessionRow> {
    return this.#update((state) => {
      const group = this.#group(state, label);
      const merged: CoordinationSessionRow = { ...base, ...group.rows[base.sessionId], ...patch, group: label };
      group.rows[base.sessionId] = merged;
      return merged;
    });
  }

  /** A change to what the group must deliver. The group's revision is the newest change's `seq`. */
  async appendRevision(label: string, rev: RequirementRevision): Promise<RequirementRevision> {
    return this.#update((state) => {
      const group = this.#group(state, label);
      group.revisions.push(rev);
      group.revision = Math.max(group.revision, rev.seq);
      return rev;
    });
  }

  /**
   * Cards whose session has moved on, so nothing waits on them any more: they expire, and the operator stops seeing
   * them. Only an `open` ask at the ids named is touched — an `answered` one is an answer still being delivered — and
   * the ids it settled in that one write come back, in the asks' order. A call that settles nothing writes nothing, so
   * an id that is already settled, and an empty batch, leave the revision every open board compares where it was.
   */
  async expireAsks(ids: readonly string[]): Promise<string[]> {
    const named = new Set(ids);
    return this.#settleExpired((ask) => named.has(ask.id) && ask.state === "open");
  }

  /**
   * Asks whose session is gone or archived can never be delivered, so the operator stops seeing them: the ids it
   * settled in that one write come back, and one it matches nothing for writes nothing. Unlike `expireAsks`, this
   * reaches an `answered` one too: its answer was committed but no session is left to receive it, and the card would
   * otherwise sit on the board for good.
   */
  async pruneOrphanedAsks(validSessionIds: ReadonlySet<string>): Promise<string[]> {
    return this.#settleExpired((ask) => !validSessionIds.has(ask.sessionId)
      && (ask.state === "open" || ask.state === "answered"));
  }

  /** How many times the store has written: a caller reads it to know whether a snapshot it holds is stale. */
  async revision(): Promise<number> {
    return (await this.#load()).revision;
  }

  /**
   * The one writer for `expired`: every ask a caller says it may settle is marked so, through one write. The board is
   * read first, because a pass over a session that moved on finds nothing to settle most of the time, and a write with
   * nothing in it would still bump the revision every open Dashboard re-reads the board for.
   */
  async #settleExpired(maySettle: (ask: DurableAsk) => boolean): Promise<string[]> {
    const current = await this.#load();
    if (!current.asks.some((ask) => maySettle(ask))) return [];
    return this.#update((state) => {
      const expired: string[] = [];
      for (const ask of state.asks) {
        if (!maySettle(ask)) continue;
        ask.state = "expired";
        expired.push(ask.id);
      }
      if (expired.length > 0) state.asks = capped(state.asks);
      return expired;
    });
  }

  #group(state: CoordinationState, label: string): StoredGroup {
    state.groups[label] ??= { revision: 0, rows: {}, revisions: [] };
    return state.groups[label];
  }

  /** One mutation, after every mutation asked for before it, written before its result is handed back. */
  #update<T>(mutate: (state: CoordinationState) => T): Promise<T> {
    const run = this.#queue.then(async () => {
      const state = await this.#load();
      const result = mutate(state);
      state.revision += 1;
      await this.#write(state);
      return result;
    });
    // A refused mutation must not break the chain every later write waits on.
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #load(): Promise<CoordinationState> {
    if (this.#state) return Promise.resolve(this.#state);
    this.#loading ??= readFile(this.#file, "utf8")
      .then((source) => parse(source), () => emptyState())
      .then((state) => {
        this.#state ??= state;
        return this.#state;
      });
    return this.#loading;
  }

  async #write(state: CoordinationState): Promise<void> {
    const body = `${JSON.stringify(state, null, 2)}\n`;
    const temporary = `${this.#file}.${this.#uuid()}.tmp`;
    await mkdir(dirname(this.#file), { recursive: true });
    await writeFile(temporary, body, { mode: 0o600 });
    await rename(temporary, this.#file);
  }
}
