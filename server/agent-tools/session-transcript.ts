/**
 * `session_transcript`: a conversation's own transcript, including the turns a compaction dropped from what the model
 * reads. `search` finds the newest turns whose text holds a phrase; `read` returns one of them by the id a search
 * returned. The caller is the HUI session the runtime bound its tool call to, never a tool argument, so a conversation
 * can only read its own history: another session's id, and a conversation on a remote worker (whose store this gateway
 * does not hold), are both refused. Reads go through `runtimes/transcript-search.ts`, which understands a Durable
 * conversation and a PI session file alike and scans only its newest `SCAN_TURNS` turns, so a search that stopped at
 * that bound says so with `partial`, and a `read` only finds ids a search could have returned.
 */
import { durableHost, type DurableHost } from "../runtimes/durable-host.ts";
import { readTurn, searchTurns } from "../runtimes/transcript-search.ts";
import { readRegistry } from "../sessions/sessions.ts";

/** What a search returns when the call gives no limit, and the most it will return. */
export const SEARCH_LIMIT = { default: 5, max: 10 } as const;
/** Longest text one `read` returns; `truncated` says it was cut. */
export const READ_LIMIT = 4_000;
/** Shortest and longest phrase a search takes: one letter matches everything, and a sentence is a read. */
export const QUERY_LIMIT = { min: 2, max: 200 } as const;

export class SessionTranscriptError extends Error {
  override name = "SessionTranscriptError";
}

export type SessionTranscriptOptions = {
  /** The tool call's own abort (Stop): a scan checks it between turns, so a Stop ends a long search or read. */
  signal?: AbortSignal;
  /** Test seams: the conversation registry, and this host's Durable store. */
  readRegistry?: typeof readRegistry;
  durableHost?: () => DurableHost;
};

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new SessionTranscriptError(`${label} must be text.`);
  return value.trim();
}

export async function sessionTranscript(
  callerSessionId: string,
  params: Record<string, unknown>,
  options: SessionTranscriptOptions = {},
): Promise<unknown> {
  const action = params["action"];
  if (action !== "search" && action !== "read") {
    throw new SessionTranscriptError(`Unknown session_transcript action: ${typeof action === "string" ? action : "(missing)"}. Use "search" or "read".`);
  }
  const record = (await (options.readRegistry ?? readRegistry)()).find((session) => session.id === callerSessionId);
  if (!record) throw new SessionTranscriptError("Conversation no longer exists.");
  if (record.worker) {
    throw new SessionTranscriptError(`This conversation runs on ${record.worker}; its transcript cannot be read here.`);
  }
  const sessionFile = record.piSessionFile;
  if (!sessionFile) throw new SessionTranscriptError("This conversation has no stored transcript yet.");
  const host = (options.durableHost ?? durableHost)();

  if (action === "read") {
    const id = text(params["id"], "id").slice(0, 100);
    const turn = await readTurn(host, sessionFile, id, options.signal);
    if (!turn) throw new SessionTranscriptError(`No turn ${id} in this conversation's transcript. Search for a phrase to find its id.`);
    return { id: turn.id, role: turn.role, text: turn.text.slice(0, READ_LIMIT), truncated: turn.text.length > READ_LIMIT };
  }

  const query = text(params["query"], "query").slice(0, QUERY_LIMIT.max);
  if (query.length < QUERY_LIMIT.min) {
    throw new SessionTranscriptError(`query must be at least ${QUERY_LIMIT.min} characters: search with a distinctive phrase.`);
  }
  const requested = params["limit"];
  if (requested !== undefined && (typeof requested !== "number" || !Number.isInteger(requested) || requested < 1 || requested > SEARCH_LIMIT.max)) {
    throw new SessionTranscriptError(`limit must be a whole number from 1 to ${SEARCH_LIMIT.max}.`);
  }
  const limit = requested ?? SEARCH_LIMIT.default;
  const { matches, more, partial } = await searchTurns(host, sessionFile, query, limit, options.signal);
  return { query, matches, more, partial };
}
