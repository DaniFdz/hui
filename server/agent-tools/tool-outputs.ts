/**
 * `tool_output`: read back a large `bash` or `read` result that HUI stored when its preview replaced the text in
 * context (`runtimes/tool-outputs.ts`). `search` finds lines holding a phrase (case-insensitive, bounded excerpts);
 * `read` returns a bounded line range. The caller is the HUI session the runtime bound the call to, never a tool
 * argument, so a handle is readable only in the conversation that stored it: another conversation's handle, a handle
 * the per-conversation cap evicted, a session on a remote worker and a non-Durable session are all refused with a
 * message the model reads.
 */
import { durableConversationId } from "../runtimes/durable.ts";
import { durableHost, type DurableHost } from "../runtimes/durable-host.ts";
import {
  READ_LIMIT, SEARCH_LIMIT, SEARCH_QUERY_LIMIT, TOOL_OUTPUT_HANDLE, outputLines, readToolOutputLines, searchToolOutput,
} from "../runtimes/tool-outputs.ts";
import { readRegistry } from "../sessions/sessions.ts";

export class ToolOutputError extends Error {
  override name = "ToolOutputError";
}

export type ToolOutputOptions = {
  readRegistry?: typeof readRegistry;
  durableHost?: () => DurableHost;
};

function handleOf(value: unknown): string {
  if (typeof value !== "string" || !TOOL_OUTPUT_HANDLE.test(value.trim())) {
    throw new ToolOutputError("handle must be the stored-output handle named in a tool result, such as out_0123456789abcdef.");
  }
  return value.trim();
}

function integer(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ToolOutputError(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

export async function toolOutput(
  callerSessionId: string,
  params: Record<string, unknown>,
  options: ToolOutputOptions = {},
): Promise<unknown> {
  const action = params["action"];
  if (action !== "search" && action !== "read") {
    throw new ToolOutputError(`Unknown tool_output action: ${typeof action === "string" ? action : "(missing)"}. Use "search" or "read".`);
  }
  const handle = handleOf(params["handle"]);
  const record = (await (options.readRegistry ?? readRegistry)()).find((session) => session.id === callerSessionId);
  if (!record) throw new ToolOutputError("Conversation no longer exists.");
  if (record.worker) {
    throw new ToolOutputError(`This conversation runs on ${record.worker}; its stored tool outputs are read there.`);
  }
  const conversationId = durableConversationId(record.piSessionFile);
  if (conversationId === undefined) throw new ToolOutputError("This conversation has no stored tool outputs.");
  const store = (options.durableHost ?? durableHost)().toolOutputs;
  const text = await store?.read(conversationId, handle);
  if (text === undefined) {
    throw new ToolOutputError(`No stored tool output for handle "${handle}". It may have been evicted by this conversation's output store cap; re-run the command or read if you still need it.`);
  }

  if (action === "search") {
    const query = typeof params["query"] === "string" ? params["query"].trim() : "";
    if (query.length < SEARCH_QUERY_LIMIT.min || query.length > SEARCH_QUERY_LIMIT.max) {
      throw new ToolOutputError(`query must be text of ${SEARCH_QUERY_LIMIT.min} to ${SEARCH_QUERY_LIMIT.max} characters.`);
    }
    const limit = params["limit"] === undefined ? SEARCH_LIMIT.default : integer(params["limit"], "limit", 1, SEARCH_LIMIT.max);
    const result = searchToolOutput(text, query, limit);
    return {
      handle,
      query,
      totalLines: result.totalLines,
      totalChars: text.length,
      matches: result.matches,
      totalMatches: result.totalMatches,
      more: result.totalMatches > result.matches.length,
    };
  }

  const offset = params["offset"] === undefined ? 1 : integer(params["offset"], "offset", 1, 1_000_000_000);
  const limit = params["limit"] === undefined ? READ_LIMIT.default : integer(params["limit"], "limit", 1, READ_LIMIT.max);
  const totalLines = outputLines(text).length;
  if (offset > totalLines) {
    throw new ToolOutputError(`offset ${offset} is past the end of the stored output (${totalLines} lines).`);
  }
  const range = readToolOutputLines(text, offset, limit);
  return {
    handle,
    startLine: range.startLine,
    endLine: range.endLine,
    totalLines,
    totalChars: text.length,
    text: range.text,
    truncated: range.truncated,
    ...(range.nextOffset === undefined ? {} : { nextOffset: range.nextOffset }),
  };
}
