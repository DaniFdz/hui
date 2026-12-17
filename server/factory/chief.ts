/**
 * General Chief's single conversation — its record in `runs/chief.json`, the idempotent `ensure()` that creates it
 * through the ordinary session path, and the bounded context digest it answers from (lane digests, the open Decision
 * Inbox and each repository's distilled memory). Nothing here prompts the conversation or reacts to lane events.
 *
 * One conversation per gateway, recorded so a sidebar reopen, a restart or two concurrent opens all land on the same
 * session: `ensure()` answers the recorded session when it still exists, creates one through the injected ordinary
 * session path only when there is none, and shares one creation between concurrent calls so a double POST starts one
 * conversation. The record is written atomically (temporary file and rename, mode 0600) the moment the conversation
 * exists, before the runtime is waited on and before OptChat is turned on, so neither a ready-wait that rejects nor
 * a failure to enable memory ever costs the conversation: the next `ensure()` reuses the recorded session and tries
 * the enable again.
 *
 * Zero unsolicited agent noise is structural. This module subscribes to nothing, registers no handler and never
 * hands a lane's question, verdict or failure to Chief: it reads the factory store only when `context()` or
 * `ensure()` is called, and the route calls those only on an operator POST. There is no second chat either — the
 * conversation is HUI's own session, so the sidebar embeds the ordinary session view and nothing here sends it a
 * message.
 *
 * The digest is bounded on every axis — the whole rendered text, the lanes, the open cards, the repositories and each
 * memory head — so a long factory or a long memory file can never make what Chief reads grow. The text drops memory
 * heads first (keeping the badges), then lanes, then clips with a closing `…`, so the byte cap always holds. A lane's
 * `repo` is the repository's memory key (`repoSlug` of `repoIdentity(lane.repoDir)`), the same key the memory module
 * files and reads, so a Chief answer connects a lane to the file it relies on.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { FACTORY_CHIEF_FILE, FACTORY_MEMORY_DIR } from "../paths.ts";
import { listProjectMemory, repoIdentity, repoSlug } from "./memory.ts";
import { FACTORY_DECISION_HEADLINE_LIMIT, FACTORY_TITLE_LIMIT, sortDecisionQueue } from "./state-machine.ts";
import type { FactoryDecision, FactoryDecisionKind, FactoryLane, FactoryLaneStatus } from "./state-machine.ts";
import type { FactoryStore } from "./store.ts";

/** The session title General Chief's conversation is created with. */
export const FACTORY_CHIEF_TITLE = "General Chief";
/** The record's file name inside the factory runs directory. */
export const FACTORY_CHIEF_FILE_NAME = "chief.json";
/** `runs/chief.json` (`server/paths.ts`): where the gateway keeps the id of General Chief's one conversation. */
export { FACTORY_CHIEF_FILE };
/** Caps that keep the context digest small: whole text, lanes, open cards and repository memories. */
export const CHIEF_CONTEXT_LIMIT_BYTES = 8_000;
export const CHIEF_CONTEXT_LANES = 8;
export const CHIEF_CONTEXT_DECISIONS = 5;
export const CHIEF_CONTEXT_MEMORY_REPOS = 6;
export const CHIEF_MEMORY_HEAD_CHARS = 600;
/** How long a lane's group name may be in the digest: a hand-edited `factory.json` could carry a long one. */
const CHIEF_GROUP_LIMIT = 120;

/** General Chief's record: one conversation per gateway. `memoryEnabled` records that OptChat was turned on for it,
 * so a failed enable is retried by the next ensure() instead of being forgotten. */
export type FactoryChiefRecord = { sessionId: string; createdAt: string; updatedAt: string; memoryEnabled?: boolean };

/** One lane as Chief's digest carries it. */
export type FactoryChiefLaneDigest = {
  id: string; title: string; status: FactoryLaneStatus; group: string;
  repo: string;              // repoSlug(repoIdentity(lane.repoDir)): the repository's memory key
  stage?: string;            // lane.currentStageId
  loop: number;              // sum of lane.loopCounts
  waitingDecisionId?: string;
};

/** One open Decision Inbox card as Chief's digest carries it. */
export type FactoryChiefDecisionDigest = {
  id: string; laneId: string; kind: FactoryDecisionKind; priority: number; stage: string; loop: number; headline: string;
};

/** One repository's distilled memory as Chief's digest carries it: the file's badge and the head of its text. */
export type FactoryChiefMemoryDigest = { repo: string; bytes: number; updatedAt?: string; head: string };

/** The bounded context General Chief answers from. `text` is the Markdown rendering, the same facts the fields carry. */
export type FactoryChiefContext = {
  revision: number;
  lanes: FactoryChiefLaneDigest[];
  decisions: { open: number; cards: FactoryChiefDecisionDigest[] };
  memory: FactoryChiefMemoryDigest[];
  text: string;
};

/** What a POST answers: the conversation's session id, whether this call created it, and the digest Chief reads. */
export type FactoryChiefEnsure = { sessionId: string; created: boolean; context: FactoryChiefContext };

export type FactoryChiefDeps = {
  /** The factory state the digest reads. */
  store: Pick<FactoryStore, "read">;
  /** `runs/chief.json`; defaults to `FACTORY_CHIEF_FILE`. */
  file?: string;
  /** The memory directory; defaults to `FACTORY_MEMORY_DIR`. */
  memoryDir?: () => string;
  /** Creates General Chief's conversation through the ordinary session path and answers its session id. Injected so
   * a test never starts a session. */
  createConversation: () => Promise<{ id: string }>;
  /** Waits until a new session's runtime can take a prompt. Absent: the id is used at once. */
  waitUntilReady?: (sessionId: string) => Promise<void>;
  /** Whether the record's session still exists, so a record whose session was deleted is replaced. */
  sessionExists: (sessionId: string) => Promise<boolean>;
  /** Turns OptChat on for the conversation the created session owns. Absent: no memory is turned on. */
  enableMemory?: (sessionId: string) => Promise<void>;
  now?: () => Date;
  uuid?: () => string;
};

export type FactoryChief = {
  /** Ensure the conversation exists: answers the existing one, or creates it and records it. Idempotent, and two
   * concurrent calls share one creation. Never prompts the conversation. */
  ensure(): Promise<FactoryChiefEnsure>;
  /** The bounded context digest, read from the store and the memory directory. Never creates anything. */
  context(): Promise<FactoryChiefContext>;
  /** The stored record, when there is one; never throws on a missing or unreadable file. */
  record(): Promise<FactoryChiefRecord | undefined>;
};

/** The statuses of a lane still in hand: these lanes are the ones Chief's digest shows first. */
const IN_HAND_STATUSES: readonly FactoryLaneStatus[] = ["queued", "running", "waiting_decision", "blocked"];

const errnoCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : undefined;

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const stampOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** `value` cut to at most `max` UTF-16 units without splitting a surrogate pair. */
function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  // A high surrogate at the cut would be left without its pair, so the cut moves back one unit.
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** The sum of one of the lane's counter maps, ignoring a value that is not a finite number. */
function sumCounts(values: Record<string, number> | undefined): number {
  let total = 0;
  for (const value of Object.values(values ?? {})) {
    if (typeof value === "number" && Number.isFinite(value)) total += value;
  }
  return total;
}

/** The rank a lane sorts by: the lanes still in hand come before the ones that have finished. */
const laneRank = (status: FactoryLaneStatus): number => (IN_HAND_STATUSES.includes(status) ? 0 : 1);

/**
 * One lane, reduced to the digest fields Chief reads. A prompt, a stage summary or a failure never rides. `repo` is
 * the repository's memory key, resolved by the caller through `repoIdentity` (an async read of the lane's directory),
 * so this helper stays pure and the digest names the key the memory module answers.
 */
function laneDigest(lane: FactoryLane, repo: string): FactoryChiefLaneDigest {
  const stage = typeof lane.currentStageId === "string" && lane.currentStageId !== "" ? lane.currentStageId : undefined;
  const waitingDecisionId = typeof lane.waitingDecisionId === "string" && lane.waitingDecisionId !== ""
    ? lane.waitingDecisionId
    : undefined;
  return {
    id: lane.id,
    title: clip(textOf(lane.title), FACTORY_TITLE_LIMIT),
    status: lane.status,
    group: clip(textOf(lane.group), CHIEF_GROUP_LIMIT),
    repo,
    ...(stage !== undefined ? { stage } : {}),
    loop: sumCounts(lane.loopCounts),
    ...(waitingDecisionId !== undefined ? { waitingDecisionId } : {}),
  };
}

/** One open card, reduced to the digest fields Chief reads. The headline is clipped; the detail never rides. */
function decisionDigest(decision: FactoryDecision): FactoryChiefDecisionDigest {
  const impact = decision.impact as { headline?: unknown } | undefined;
  return {
    id: decision.id,
    laneId: decision.laneId,
    kind: decision.kind,
    priority: decision.priority,
    stage: textOf(decision.stageId),
    loop: typeof decision.loop === "number" && Number.isFinite(decision.loop) ? decision.loop : 0,
    headline: clip(textOf(impact?.headline), FACTORY_DECISION_HEADLINE_LIMIT),
  };
}

/**
 * The head of one repository's memory file: the first `CHIEF_MEMORY_HEAD_CHARS` characters of its text, never
 * splitting a surrogate pair and never carrying a half entry line past the last complete line.
 */
function memoryHead(text: string): string {
  const clipped = clip(text, CHIEF_MEMORY_HEAD_CHARS);
  if (clipped.length === text.length) return clipped.trimEnd();
  const newline = clipped.lastIndexOf("\n");
  return (newline === -1 ? clipped : clipped.slice(0, newline)).trimEnd();
}

/**
 * The first `CHIEF_MEMORY_HEAD_CHARS` characters of a file, read without loading the rest: a memory file can hold
 * 16384 bytes of notes and the digest only ever shows the head of it. Four bytes per character covers every UTF-8
 * code point, so the read always holds at least the characters the head asks for; a file shorter than the read is
 * read whole. A file that vanished between the listing and this read rejects with ENOENT, which `memoryDigests`
 * tolerates as an empty head; any other read error is the caller's to see.
 */
async function memoryHeadOfFile(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(CHIEF_MEMORY_HEAD_CHARS * 4);
    let bytes = 0;
    while (bytes < buffer.length) {
      const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
      if (bytesRead === 0) break;
      bytes += bytesRead;
    }
    return buffer.toString("utf8", 0, bytes);
  } finally {
    await handle.close();
  }
}

/**
 * Every repository memory the digest carries, as its badge and the head of its text. The badge comes from the
 * listing, which stat'ed the file itself: `readProjectMemory` resolves a file by the repository's raw name, and a
 * listing answers only the slug it is filed under, so the text is read from the file the listing resolved.
 */
async function memoryDigests(dir: string): Promise<FactoryChiefMemoryDigest[]> {
  const summaries = (await listProjectMemory({ dir })).slice(0, CHIEF_CONTEXT_MEMORY_REPOS);
  const digests: FactoryChiefMemoryDigest[] = [];
  for (const summary of summaries) {
    let text = "";
    try {
      text = await memoryHeadOfFile(summary.path);
    } catch (error) {
      // A file that vanished between the listing and this read answers an empty head rather than a failed digest.
      if (errnoCode(error) !== "ENOENT") throw error;
    }
    digests.push({
      repo: summary.repo,
      bytes: summary.bytes,
      ...(summary.updatedAt !== undefined ? { updatedAt: summary.updatedAt } : {}),
      head: memoryHead(text),
    });
  }
  return digests;
}

/** The facts the digest carries: both the fields and the Markdown rendering read from this one shape. */
type ContextFacts = {
  revision: number;
  lanes: FactoryChiefLaneDigest[];
  decisions: { open: number; cards: FactoryChiefDecisionDigest[] };
  memory: FactoryChiefMemoryDigest[];
};

const bytesOf = (text: string): number => Buffer.byteLength(text, "utf8");

/**
 * The Markdown rendering of a digest: the lanes, the open cards and each repository's memory badge, with a memory
 * head as a blockquote while `heads` says so and only the first `laneLimit` lanes.
 */
function renderContext(facts: ContextFacts, options: { heads: boolean; laneLimit: number }): string {
  const lines: string[] = ["# General Chief · factory context", "", `Revision ${facts.revision}.`, "", "## Lanes"];
  const shown = facts.lanes.slice(0, Math.max(0, options.laneLimit));
  if (shown.length === 0) lines.push("- No lanes.");
  for (const lane of shown) {
    const stage = lane.stage ?? "no stage";
    const waiting = lane.waitingDecisionId === undefined ? "" : ` · waiting on ${lane.waitingDecisionId}`;
    lines.push(`- ${lane.id} · ${lane.title} · ${lane.status} · ${stage} · ${lane.repo}${waiting}`);
  }
  const hidden = facts.lanes.length - shown.length;
  if (hidden > 0) lines.push(`- … ${hidden} more lane(s) not shown.`);

  lines.push("", "## Open decisions");
  const cards = facts.decisions.cards;
  const partial = facts.decisions.open > cards.length ? `; ${cards.length} shown` : "";
  lines.push(`- ${facts.decisions.open} open${partial}.`);
  for (const card of cards) {
    lines.push(`- ${card.id} · ${card.kind} · priority ${card.priority} · lane ${card.laneId} · ${card.stage} · loop ${card.loop} · ${card.headline}`);
  }

  lines.push("", "## Project memory");
  if (facts.memory.length === 0) lines.push("- No project memory yet.");
  for (const entry of facts.memory) {
    const updated = entry.updatedAt === undefined ? "" : ` · updated ${entry.updatedAt}`;
    lines.push(`- memory/${entry.repo}.md · ${entry.bytes} bytes${updated}`);
    if (!options.heads || entry.head === "") continue;
    for (const line of entry.head.split("\n")) lines.push(`  > ${line}`);
  }
  return `${lines.join("\n")}\n`;
}

/** `text` cut to at most `limit` UTF-8 bytes, ending in a closing `…` line. Only called once `text` is over. */
function clipToBytes(text: string, limit: number): string {
  const tail = "\n…";
  const allowed = limit - bytesOf(tail);
  if (allowed <= 0) return "";
  let bytes = 0;
  let end = 0;
  // Iterating the string walks whole code points, so the cut never splits a surrogate pair.
  for (const char of text) {
    const size = bytesOf(char);
    if (bytes + size > allowed) break;
    bytes += size;
    end += char.length;
  }
  return `${text.slice(0, end).replace(/\s+$/u, "")}${tail}`;
}

/**
 * The rendering that always fits `CHIEF_CONTEXT_LIMIT_BYTES`: memory heads go first, the badges stay; then lanes
 * from the end; then what is left is clipped with a closing `…` line.
 */
function boundedContextText(facts: ContextFacts): string {
  const withHeads = renderContext(facts, { heads: true, laneLimit: facts.lanes.length });
  if (bytesOf(withHeads) <= CHIEF_CONTEXT_LIMIT_BYTES) return withHeads;
  const badges = renderContext(facts, { heads: false, laneLimit: facts.lanes.length });
  if (bytesOf(badges) <= CHIEF_CONTEXT_LIMIT_BYTES) return badges;
  for (let laneLimit = facts.lanes.length - 1; laneLimit >= 0; laneLimit -= 1) {
    const text = renderContext(facts, { heads: false, laneLimit });
    if (bytesOf(text) <= CHIEF_CONTEXT_LIMIT_BYTES) return text;
  }
  return clipToBytes(renderContext(facts, { heads: false, laneLimit: 0 }), CHIEF_CONTEXT_LIMIT_BYTES);
}

/** The bounded digest, read from the store and the memory directory. Reads only: it creates nothing. */
async function buildContext(input: { store: Pick<FactoryStore, "read">; memoryDir: () => string }): Promise<FactoryChiefContext> {
  const state = await input.store.read();
  // Only the lanes the digest keeps have their repository identity resolved: one `repoIdentity` call per kept lane,
  // never a read over the whole state, and each lane's `repo` is the memory key the memory module files it under.
  const kept = state.lanes
    .toSorted((left, right) =>
      laneRank(left.status) - laneRank(right.status)
      || stampOf(right.updatedAt).localeCompare(stampOf(left.updatedAt))
      || left.id.localeCompare(right.id))
    .slice(0, CHIEF_CONTEXT_LANES);
  const lanes = await Promise.all(kept.map(async (lane) =>
    laneDigest(lane, repoSlug(await repoIdentity(textOf(lane.repoDir))))));
  const open = sortDecisionQueue(state.decisions).filter((decision) => decision.status === "open");
  const cards = open.slice(0, CHIEF_CONTEXT_DECISIONS).map(decisionDigest);
  const memory = await memoryDigests(input.memoryDir());
  const facts: ContextFacts = { revision: state.revision, lanes, decisions: { open: open.length, cards }, memory };
  return { ...facts, text: boundedContextText(facts) };
}

/** A stored record read from its file: anything unusable — bad JSON, the wrong shape, an empty session id — is none. */
function recordValue(source: string): FactoryChiefRecord | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const fields = raw as Record<string, unknown>;
  const sessionId = fields["sessionId"];
  if (typeof sessionId !== "string" || sessionId === "") return undefined;
  const createdAt = textOf(fields["createdAt"]);
  const updatedAt = textOf(fields["updatedAt"]) || createdAt;
  return {
    sessionId,
    createdAt,
    updatedAt,
    ...(fields["memoryEnabled"] === true ? { memoryEnabled: true } : {}),
  };
}

/**
 * General Chief's one conversation and the bounded digest it answers from. Nothing in the returned object prompts
 * the conversation: `ensure()` records the session, `context()` reads the factory, and both are called only on an
 * operator POST.
 */
export function createFactoryChief(deps: FactoryChiefDeps): FactoryChief {
  const store = deps.store;
  const createConversation = deps.createConversation;
  const sessionExists = deps.sessionExists;
  const waitUntilReady = deps.waitUntilReady;
  const enableMemory = deps.enableMemory;
  const explicitFile = deps.file;
  const explicitMemoryDir = deps.memoryDir;
  const now = deps.now ?? (() => new Date());
  const uuid = deps.uuid ?? randomUUID;
  const file = (): string => explicitFile ?? FACTORY_CHIEF_FILE;
  const memoryDir = (): string => (explicitMemoryDir === undefined ? FACTORY_MEMORY_DIR : explicitMemoryDir());
  /** The creation in flight, shared by every `ensure()` that arrives before it settles. */
  let inflight: Promise<FactoryChiefEnsure> | undefined;

  /**
   * The stored record, or nothing: a missing file, unparseable JSON or a record without a session id is no record, so
   * the next `ensure()` replaces it. Any other read error is the caller's to see.
   */
  async function readStored(): Promise<FactoryChiefRecord | undefined> {
    let source: string;
    try {
      source = await readFile(file(), "utf8");
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return undefined;
      throw error;
    }
    return recordValue(source);
  }

  /** Write the record atomically: a temporary file beside it, mode 0600, renamed over it. */
  async function writeStored(record: FactoryChiefRecord): Promise<void> {
    const path = file();
    const temporary = `${path}.${uuid()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  }

  function context(): Promise<FactoryChiefContext> {
    return buildContext({ store, memoryDir });
  }

  /**
   * Turn OptChat on for the conversation and record that it is on. A conversation already recorded with it is left
   * alone, and a failure leaves the record as it was so the next `ensure()` tries again: memory is never worth the
   * conversation.
   */
  async function enableMemoryFor(record: FactoryChiefRecord, ready: boolean): Promise<FactoryChiefRecord> {
    if (record.memoryEnabled === true || enableMemory === undefined) return record;
    try {
      if (!ready && waitUntilReady !== undefined) await waitUntilReady(record.sessionId);
      await enableMemory(record.sessionId);
      const updated: FactoryChiefRecord = { ...record, memoryEnabled: true, updatedAt: now().toISOString() };
      await writeStored(updated);
      return updated;
    } catch {
      return record;
    }
  }

  /** One pass of `ensure()`: reuse the recorded session when it still exists, else create and record one. */
  async function ensureOnce(): Promise<FactoryChiefEnsure> {
    const stored = await readStored();
    if (stored !== undefined && await sessionExists(stored.sessionId)) {
      const kept = await enableMemoryFor(stored, false);
      return { sessionId: kept.sessionId, created: false, context: await context() };
    }
    const created = await createConversation();
    const at = now().toISOString();
    // Recorded the moment the conversation exists, before the runtime is waited on and before OptChat is turned on:
    // a conversation the gateway has created is never forgotten, so a ready-wait that rejects leaves a record the
    // next ensure() reuses instead of a second General Chief, and a failed enable is retried there.
    const record: FactoryChiefRecord = { sessionId: created.id, createdAt: at, updatedAt: at };
    await writeStored(record);
    if (waitUntilReady !== undefined) await waitUntilReady(created.id);
    const settled = await enableMemoryFor(record, true);
    return { sessionId: settled.sessionId, created: true, context: await context() };
  }

  return {
    ensure(): Promise<FactoryChiefEnsure> {
      if (inflight !== undefined) {
        // A call that joins a creation in flight answers the same conversation and says it did not create it.
        return inflight.then((answer) => ({ ...answer, created: false }));
      }
      const running = (async () => {
        try {
          return await ensureOnce();
        } finally {
          // Cleared once it settles, honest or rejected, so a later call retries instead of reusing a failure.
          inflight = undefined;
        }
      })();
      inflight = running;
      return running;
    },
    context,
    async record(): Promise<FactoryChiefRecord | undefined> {
      try {
        return await readStored();
      } catch {
        return undefined;
      }
    },
  };
}
