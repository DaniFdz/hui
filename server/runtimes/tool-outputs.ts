/**
 * Spilled tool outputs: a large successful `bash` or `read` result is stored per Durable conversation and replaced,
 * before it is committed, by a head/tail preview naming a handle. The model reads the stored text back with
 * `tool_output` (`server/agent-tools/tool-outputs.ts`); the browser opens it through the session route
 * (`server/routes/tool-outputs.ts`). This module owns the pure preview/search/read helpers, the capped file store under
 * a Durable host's directory (`<dir>/tool-outputs/<conversationId>/<handle>.txt`), and the Durable `afterTool` hook
 * that performs the replacement. Nested calls (a codemode script's tool calls), errors, non-text results and any
 * output over the per-output cap are left untouched.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { hook, ToolTask, type HookRegistration, type ToolExecutionResult, type ToolHookCall } from "@earendil-works/pi-durable";

/** A handle is the one path segment a conversation's stored output is addressed by, and the preview names it. */
export const TOOL_OUTPUT_HANDLE = /^out_[0-9a-f]{16}$/u;
/** Results over this many characters are stored; smaller ones stay in context as they are. */
export const SPILL_THRESHOLD_CHARS = 16 * 1024;
/** The preview keeps this many characters from the start and the end of a stored result. */
export const PREVIEW_HEAD_CHARS = 1_024;
export const PREVIEW_TAIL_CHARS = 1_024;
/** The longest single result this store keeps, and the most one conversation may use before old entries are evicted. */
export const MAX_STORED_OUTPUT_CHARS = 256 * 1024;
export const MAX_CONVERSATION_BYTES = 4 * 1024 * 1024;
export const SEARCH_QUERY_LIMIT = { min: 2, max: 200 } as const;
export const SEARCH_LIMIT = { default: 5, max: 20 } as const;
export const SEARCH_EXCERPT_CHARS = 240;
export const READ_LIMIT = { default: 60, max: 200, chars: 8_000 } as const;

export type StoredToolOutput = { handle: string; chars: number; lines: number };
export type ToolOutputSearchMatch = { line: number; text: string };
export type ToolOutputSearch = { matches: ToolOutputSearchMatch[]; totalMatches: number; totalLines: number };
export type ToolOutputRead = { startLine: number; endLine: number; nextOffset?: number; text: string; truncated: boolean };

const COUNT = new Intl.NumberFormat("en-US");
const STORED_FILE = /^out_[0-9a-f]{16}\.txt$/u;

function isHigh(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** A prefix of `text` of at most `max` characters, never cutting a UTF-16 surrogate pair in half. */
export function clipHead(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  if (end > 0 && isHigh(text.charCodeAt(end - 1)) && isLow(text.charCodeAt(end))) end -= 1;
  return text.slice(0, end);
}

/** A suffix of `text` of at most `max` characters, never cutting a UTF-16 surrogate pair in half. */
export function clipTail(text: string, max: number): string {
  if (text.length <= max) return text;
  let start = text.length - Math.max(0, max);
  if (start > 0 && isHigh(text.charCodeAt(start - 1)) && isLow(text.charCodeAt(start))) start += 1;
  return text.slice(start);
}

/** The output's lines, with a trailing newline not counted as an extra empty line. */
export function outputLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/u);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** What the model reads instead of the full result: a bounded head/tail preview and the handle to read the rest. */
export function storedOutputPreview(toolName: string, text: string, output: StoredToolOutput): string {
  const head = clipHead(text, PREVIEW_HEAD_CHARS);
  const tail = clipTail(text, PREVIEW_TAIL_CHARS);
  const omitted = Math.max(0, text.length - head.length - tail.length);
  return [
    `[HUI stored this ${toolName} result: ${COUNT.format(output.chars)} chars, ${COUNT.format(output.lines)} ${output.lines === 1 ? "line" : "lines"}. Handle: ${output.handle}]`,
    head,
    `[... ${COUNT.format(omitted)} chars omitted ...]`,
    tail,
    `[The preview shows only the first ${COUNT.format(PREVIEW_HEAD_CHARS)} and last ${COUNT.format(PREVIEW_TAIL_CHARS)} chars. Call tool_output with handle "${output.handle}": action "search" and query finds lines, or action "read" with offset and limit reads a line range.]`,
  ].join("\n");
}

/** A line of `text` around a match, bounded and never splitting a surrogate pair. */
function excerptAround(line: string, at: number, matchLength: number): string {
  if (line.length <= SEARCH_EXCERPT_CHARS) return line;
  const padding = Math.max(0, Math.floor((SEARCH_EXCERPT_CHARS - matchLength) / 2));
  let start = Math.max(0, at - padding);
  let end = Math.min(line.length, start + SEARCH_EXCERPT_CHARS);
  start = Math.max(0, end - SEARCH_EXCERPT_CHARS);
  if (start > 0 && isLow(line.charCodeAt(start)) && isHigh(line.charCodeAt(start - 1))) start += 1;
  if (end < line.length && isHigh(line.charCodeAt(end - 1)) && isLow(line.charCodeAt(end))) end -= 1;
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
}

/** Case-insensitive line search over a stored output, returning at most `limit` bounded excerpts. */
export function searchToolOutput(text: string, query: string, limit: number): ToolOutputSearch {
  const needle = query.toLowerCase();
  const lines = outputLines(text);
  const matches: ToolOutputSearchMatch[] = [];
  let totalMatches = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const at = line.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    totalMatches += 1;
    if (matches.length < limit) matches.push({ line: index + 1, text: excerptAround(line, at, needle.length) });
  }
  return { matches, totalMatches, totalLines: lines.length };
}

/**
 * A bounded line range of a stored output: at most `limit` lines, at most `READ_LIMIT.chars` characters, and never a
 * partial line unless the first line alone is longer than the character cap (then it is clipped and `truncated` is
 * true). `nextOffset` names the next line when the output holds more after this range.
 */
export function readToolOutputLines(text: string, offset: number, limit: number): ToolOutputRead {
  const lines = outputLines(text);
  const chosen: string[] = [];
  let size = 0;
  let index = offset - 1;
  let truncated = false;
  while (index < lines.length && chosen.length < limit) {
    const line = lines[index]!;
    const separator = chosen.length > 0 ? 1 : 0;
    if (size + separator + line.length > READ_LIMIT.chars) {
      if (chosen.length === 0) {
        const clipped = clipHead(line, READ_LIMIT.chars);
        chosen.push(clipped);
        size = clipped.length;
        index += 1;
      }
      truncated = true;
      break;
    }
    chosen.push(line);
    size += separator + line.length;
    index += 1;
  }
  const nextOffset = index < lines.length ? index + 1 : undefined;
  return {
    startLine: offset,
    endLine: offset + chosen.length - 1,
    ...(nextOffset === undefined ? {} : { nextOffset }),
    text: chosen.join("\n"),
    truncated,
  };
}

function isRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The text a successful top-level `bash` or `read` result should spill, or undefined when it stays as it is:
 * nested calls keep their structured output for the script, errors keep their message, non-text content is never
 * replaced, and results within the threshold or past the per-output cap are left alone.
 */
export function spillableText(
  toolName: string,
  call: Pick<ToolHookCall, "parent">,
  result: Pick<ToolExecutionResult, "output" | "isError" | "details">,
): string | undefined {
  if (call.parent !== undefined) return undefined;
  if (toolName !== "bash" && toolName !== "read") return undefined;
  if (result.isError === true) return undefined;
  const content = result.output as readonly { type?: unknown; text?: unknown }[] | undefined;
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const texts: string[] = [];
  for (const part of content) {
    if (!part || part.type !== "text" || typeof part.text !== "string") return undefined;
    texts.push(part.text);
  }
  const text = texts.join("");
  if (text.length <= SPILL_THRESHOLD_CHARS || text.length > MAX_STORED_OUTPUT_CHARS) return undefined;
  if (result.details !== undefined && !isRecord(result.details)) return undefined;
  return text;
}

function conversationKey(conversationId: string | number): string {
  const key = String(conversationId);
  if (!/^\d+$/u.test(key)) throw new Error(`Invalid conversation id for stored tool outputs: ${key}`);
  return key;
}

/**
 * A per-conversation store of spilled tool outputs. Files live under `<root>/<conversationId>/<handle>.txt`, mode
 * 0600 in a 0700 directory; the oldest files are evicted once a conversation's bytes exceed its cap. Writes in one
 * conversation are serialized, and a handle is readable only in the conversation that wrote it.
 */
export class ToolOutputStore {
  readonly root: string;
  readonly #maxConversationBytes: number;
  readonly #queues = new Map<string, Promise<void>>();

  constructor(root: string, options: { maxConversationBytes?: number } = {}) {
    this.root = root;
    this.#maxConversationBytes = options.maxConversationBytes ?? MAX_CONVERSATION_BYTES;
  }

  /** Store `text` for `conversationId`, returning the handle and counts the preview names. */
  async write(conversationId: string | number, text: string): Promise<StoredToolOutput> {
    if (text.length > MAX_STORED_OUTPUT_CHARS) throw new Error("The tool output is too large to spill.");
    const key = conversationKey(conversationId);
    const dir = join(this.root, key);
    const handle = `out_${randomBytes(8).toString("hex")}`;
    await this.#serial(key, async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, `${handle}.txt`);
      const temp = join(dir, `.${handle}.${randomBytes(4).toString("hex")}.tmp`);
      try {
        await writeFile(temp, text, { encoding: "utf8", mode: 0o600 });
        await rename(temp, file);
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
      await this.#prune(dir, file);
    });
    return { handle, chars: text.length, lines: outputLines(text).length };
  }

  /** One stored output's full text, or undefined when the handle is unknown, evicted or not this conversation's. */
  async read(conversationId: string | number, handle: string): Promise<string | undefined> {
    if (!TOOL_OUTPUT_HANDLE.test(handle)) return undefined;
    const key = conversationKey(conversationId);
    try {
      return await readFile(join(this.root, key, `${handle}.txt`), "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw error;
    }
  }

  async #prune(dir: string, keep: string): Promise<void> {
    const files: { path: string; size: number; mtimeMs: number }[] = [];
    for (const name of await readdir(dir)) {
      if (!STORED_FILE.test(name)) continue;
      const path = join(dir, name);
      const info = await stat(path).catch(() => undefined);
      if (info?.isFile()) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
    }
    // The file just written always survives this pass; older files follow newest first.
    files.sort((left, right) => (left.path === keep ? -1 : right.path === keep ? 1 : 0) || right.mtimeMs - left.mtimeMs);
    let total = 0;
    for (const [index, file] of files.entries()) {
      if (index === 0 || total + file.size <= this.#maxConversationBytes) {
        total += file.size;
        continue;
      }
      await rm(file.path, { force: true });
    }
  }

  #serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.then(() => undefined, () => undefined);
    this.#queues.set(key, settled);
    void settled.then(() => {
      if (this.#queues.get(key) === settled) this.#queues.delete(key);
    });
    return next;
  }
}

/**
 * The Durable `afterTool` hook: stores an eligible result and returns the preview with `details.huiOutput` naming the
 * handle for the chat card. A store failure leaves the result untouched, so a full disk never costs the model the
 * output it already received.
 */
export function toolOutputSpillHook(store: ToolOutputStore): HookRegistration {
  return hook(ToolTask, {
    afterTool: async (call: ToolHookCall, result: ToolExecutionResult, api) => {
      const text = spillableText(call.name, call, result);
      if (text === undefined) return undefined;
      try {
        const stored = await store.write(String(api.conversationId), text);
        const details = { ...(isRecord(result.details) ? result.details : {}), huiOutput: stored } as JsonValue;
        return { ...result, output: [{ type: "text", text: storedOutputPreview(call.name, text, stored) }], details };
      } catch {
        return undefined;
      }
    },
  });
}
