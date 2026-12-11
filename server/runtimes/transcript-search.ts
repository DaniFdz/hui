/**
 * Transcript reading: finds the sessions whose user and assistant messages contain a text, and reads one conversation
 * turn by turn, where it is stored (this host's Durable store or a PI session file) without starting a runtime. One
 * id-aware reader serves both stores, so a search and the read of what it found see the same turns. The gateway runs
 * the search for local sessions and each remote worker host for its own; a conversation's own agent reads its turn
 * through `session_transcript` (`server/agent-tools/session-transcript.ts`). A store is read in pages that yield to the
 * event loop between them, and one `search` or `read` scans only the newest `SCAN_TURNS` turns, so neither a long
 * conversation nor one that never matches holds the gateway.
 */
import { readFile } from "node:fs/promises";
import type { Message } from "@earendil-works/pi-ai";
import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { CompactionEntry, ResetEntry, SystemEntry, type Cursor, type Harness } from "@earendil-works/pi-durable";
import { durableContext, type DurableHost } from "./durable-host.ts";
import { durableConversationId, textOf } from "./durable.ts";
import { ExtensionMessageEntry, isCustomInput } from "./durable-extensions.ts";
import { restoreAttachmentNames } from "./pi.ts";

export type TranscriptHit = { sessionFile: string; snippet: string; matches: number };

/** One turn of a conversation as the chat shows it: the id that addresses it, whose words they are, and their text. */
export type TranscriptTurn = { id: string; role: "user" | "assistant"; text: string };

/** One turn a search found, with the words around the match. */
export type TranscriptMatch = { id: string; role: "user" | "assistant"; excerpt: string };

const PAGE = 200;
/** How many of a conversation's newest turns one `search` or `read` scans: bounded per call, however long the
 * conversation is. Far more than any compaction drops (a summary replaces the older context, and only a marathon
 * conversation leaves thousands of turns behind it), and a scan that reaches it says so with `partial`, which tells
 * the model to search a narrower phrase instead of reading everything. */
export const SCAN_TURNS = 2_000;
const SNIPPET_CONTEXT = 60;
/** Longest excerpt around a match, and how much of a longer match it prints. */
const EXCERPT = 160;
const MATCH_IN_EXCERPT = EXCERPT - SNIPPET_CONTEXT * 2;
const SKILL_BLOCK = /<skill name="[^"]*" location="[^"]*">[\s\S]*?<\/skill>\s*/gu;

/** The text the chat shows for a message and whose it is, or undefined for one that is no turn of its own: user text
 * without inlined skills and attachment manifests, an answer's words. */
function shown(message: unknown): { role: "user" | "assistant"; text: string } | undefined {
  const role = (message as { role?: unknown } | undefined)?.role;
  if (role === "assistant") return { role, text: textOf(message as Message) };
  if (role !== "user" || isCustomInput(message)) return undefined;
  return { role, text: restoreAttachmentNames(textOf(message as Message)).text.replace(SKILL_BLOCK, "") };
}

/** Newest message first, from the latest reset on: what the conversation shows, including what a summary dropped.
 * The store is a synchronous database behind async methods, so the loop yields between its pages as `durable.ts`
 * `#read` does: even a history read whole never holds the event loop for long. */
async function* durableTurns(harness: Harness, reference: string): AsyncGenerator<TranscriptTurn> {
  const id = durableConversationId(reference);
  const conversation = id === undefined ? undefined : await harness.conversation(id, durableContext);
  if (!conversation) return;
  let cursor: Cursor | undefined;
  do {
    const page = await conversation.entries({}, PAGE, cursor, durableContext);
    for (const entry of page.items) {
      if (ResetEntry.is(entry)) return;
      if (SystemEntry.is(entry) || ExtensionMessageEntry.is(entry) || CompactionEntry.is(entry)) continue;
      for (const message of [...entry.model ?? []].reverse()) {
        const turn = shown(message);
        if (turn) yield { id: String(entry.id), ...turn };
      }
    }
    cursor = page.next;
    if (cursor) await new Promise<void>((resolve) => setImmediate(resolve));
  } while (cursor);
}

async function* piFileTurns(path: string): AsyncGenerator<TranscriptTurn> {
  for (const entry of parseSessionEntries(await readFile(path, "utf8")).reverse()) {
    if (entry.type !== "message") continue;
    const turn = shown(entry.message);
    if (turn) yield { id: entry.id, ...turn };
  }
}

/** The turns of one conversation, newest first, read where it is stored. A Durable store is opened only for a
 * conversation that is one. */
async function turns(host: DurableHost, sessionFile: string): Promise<AsyncGenerator<TranscriptTurn>> {
  return durableConversationId(sessionFile) === undefined
    ? piFileTurns(sessionFile)
    : durableTurns(await host.open(), sessionFile);
}

/** Why a bounded scan ended: at the conversation's start, at the turns it may read, or at the call's own abort. */
type ScanStop = "start" | "bound" | "aborted";

/** One conversation's turns, at most `SCAN_TURNS` of them: the yield checks the call's abort between turns, so a Stop
 * ends the scan, and pulling one turn past the bound is what tells a scan that ended at the bound from one that ended
 * at the conversation's own start. */
function bounded(reads: AsyncGenerator<TranscriptTurn>, signal?: AbortSignal): { turns: AsyncGenerator<TranscriptTurn>; stop: () => ScanStop } {
  let stopped: ScanStop = "aborted";
  const turns = (async function* (): AsyncGenerator<TranscriptTurn> {
    for (let count = 0; ; count++) {
      if (signal?.aborted) return;
      const next = await reads.next();
      if (next.done) {
        stopped = "start";
        return;
      }
      if (count === SCAN_TURNS) {
        stopped = "bound";
        return;
      }
      yield next.value;
    }
  })();
  return { turns, stop: () => stopped };
}

function snippet(text: string, at: number, length: number): string {
  const start = Math.max(0, at - SNIPPET_CONTEXT);
  const end = Math.min(text.length, at + length + SNIPPET_CONTEXT);
  return `${start ? "…" : ""}${text.slice(start, end).replace(/\s+/gu, " ").trim()}${end < text.length ? "…" : ""}`;
}

function queryPattern(needle: string): RegExp {
  return new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu");
}

/** Sessions whose history contains `query`, case-insensitively, with the newest matching message as the snippet.
 * A conversation that cannot be read is left out; an aborted search returns what it found so far. */
export async function searchTranscripts(host: DurableHost, sessionFiles: readonly string[], query: string, signal?: AbortSignal): Promise<TranscriptHit[]> {
  const needle = query.trim();
  const hits: TranscriptHit[] = [];
  if (!needle) return hits;
  const pattern = queryPattern(needle);
  const harness = sessionFiles.some((file) => durableConversationId(file) !== undefined) ? await host.open() : undefined;
  for (const sessionFile of sessionFiles) {
    if (signal?.aborted) break;
    let hit: TranscriptHit | undefined;
    try {
      const reads = harness && durableConversationId(sessionFile) !== undefined ? durableTurns(harness, sessionFile) : piFileTurns(sessionFile);
      for await (const turn of reads) {
        const match = pattern.exec(turn.text);
        if (!match) continue;
        hit ??= { sessionFile, snippet: snippet(turn.text, match.index, match[0].length), matches: 0 };
        hit.matches++;
      }
    } catch {
      continue;
    }
    if (hit) hits.push(hit);
  }
  return hits;
}

/** The newest turns of one conversation whose text contains `query`, case-insensitively, each with an excerpt around
 * the match. `more` says at least one further matching turn exists beyond the ones returned, and `partial` says the
 * scan stopped at the newest `SCAN_TURNS` turns without reaching the conversation's start (or the call was aborted
 * first), so older turns were not searched at all; the two are independent. An aborted search returns what it found
 * so far. */
export async function searchTurns(
  host: DurableHost,
  sessionFile: string,
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<{ matches: TranscriptMatch[]; more: boolean; partial: boolean }> {
  const needle = query.trim();
  const matches: TranscriptMatch[] = [];
  if (!needle || limit < 1) return { matches, more: false, partial: false };
  const pattern = queryPattern(needle);
  const seen = new Set<string>();
  const scan = bounded(await turns(host, sessionFile), signal);
  for await (const turn of scan.turns) {
    const match = pattern.exec(turn.text);
    if (!match) continue;
    // A Durable entry can carry several messages: the newest one that matched speaks for the whole turn.
    if (seen.has(turn.id)) continue;
    seen.add(turn.id);
    // A search that has its `limit` covered what it was asked for: `more` speaks for the rest, not `partial`.
    if (matches.length >= limit) return { matches, more: true, partial: false };
    matches.push({ id: turn.id, role: turn.role, excerpt: snippet(turn.text, match.index, Math.min(match[0].length, MATCH_IN_EXCERPT)) });
  }
  const stopped = scan.stop();
  return { matches, more: false, partial: stopped === "bound" || stopped === "aborted" };
}

/** One turn by the id a search returned, from the newest `SCAN_TURNS` turns of this conversation: a turn older than
 * that is not found, exactly as a search could not have returned its id. Undefined when no turn has the id. */
export async function readTurn(host: DurableHost, sessionFile: string, id: string, signal?: AbortSignal): Promise<TranscriptTurn | undefined> {
  let found: TranscriptTurn | undefined;
  for await (const turn of bounded(await turns(host, sessionFile), signal).turns) {
    if (turn.id !== id) {
      if (found) break;
      continue;
    }
    // One entry may carry several messages, newest first: the older text goes in front, and its role goes with it, so
    // the label is whose words the text opens with rather than whose words end it.
    found = { id, role: turn.role, text: found ? `${turn.text}\n${found.text}` : turn.text };
  }
  return found;
}
