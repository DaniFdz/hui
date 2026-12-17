/**
 * Where one session's recorded Durable time went: working (model response
 * durations), tool calls (tool execution wall-clock, parallel calls counted
 * once), waiting on you (a finished reply to the next operator message) and
 * idle (the remaining gaps in the session's recorded span). Only the session's
 * current conversation is read; entries are read newest first in pages and
 * yielding to the event loop between pages. Nothing is cached or persisted.
 */
import { AssistantEntry, ToolResultEntry, UserEntry, type ConversationId } from "@earendil-works/pi-durable";
import type { SessionTimeSplit } from "../api/sessions.ts";
import { durableContext, durableHost, type DurableHost } from "../runtimes/durable-host.ts";
import { durableConversationId } from "../runtimes/durable.ts";
import { botTurnOrigin } from "../runtimes/turn-origins.ts";
import { operatorText } from "./digest.ts";
import { GOAL_CONTINUE_PROMPT } from "./goals.ts";
import type { SessionRecord } from "./sessions.ts";

const FIRST_PAGE = 20;
const PAGE = 200;

/** A stored message, reduced to the fields a time split reads. */
type StoredMessage = {
  role?: unknown;
  timestamp?: unknown;
  durationMs?: unknown;
  stopReason?: unknown;
  content?: unknown;
  toolCallId?: unknown;
};

/** One stored conversation entry. `id` orders entries chronologically. */
export type StoredEntry = { id?: number; kind: string; model?: readonly StoredMessage[] };

/** One conversation's entries, newest first; the gateway store is the default. */
export type TimeSplitScan = (conversationId: ConversationId) => AsyncIterable<StoredEntry>;

export class SessionTimeSplitError extends Error {}

type UserEvent = { kind: "user"; at: number; operator: boolean };
type AssistantEvent = { kind: "assistant"; at: number; duration?: number; toolCalls: boolean; callIds: readonly string[]; end: number };
type ToolEvent = { kind: "tool"; at: number; duration?: number; callId?: string; owner?: AssistantEvent };
type SessionEvent = UserEvent | AssistantEvent | ToolEvent;

type Interval = { start: number; end: number };

function validTime(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function validDuration(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => {
    if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "text") return [];
    return [String((part as { text?: unknown }).text ?? "")];
  }).join("\n");
}

function toolCallIds(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) => {
    if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "toolCall") return [];
    const id = (part as { id?: unknown }).id;
    return typeof id === "string" ? [id] : [];
  });
}

function isOperatorText(text: string): boolean {
  const said = operatorText(text);
  return said !== undefined && said !== GOAL_CONTINUE_PROMPT && botTurnOrigin(said).kind === "operator";
}

function eventsOf(entries: readonly StoredEntry[]): SessionEvent[] {
  const events: SessionEvent[] = [];
  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      const at = validTime(message.timestamp);
      if (at === undefined) continue;
      if (entry.kind === UserEntry.kind) {
        events.push({ kind: "user", at, operator: isOperatorText(textOf(message.content)) });
      } else if (entry.kind === AssistantEntry.kind) {
        const callIds = toolCallIds(message.content);
        const toolCalls = callIds.length > 0 || message.stopReason === "toolUse";
        events.push({ kind: "assistant", at, duration: validDuration(message.durationMs), toolCalls, callIds, end: at });
      } else if (entry.kind === ToolResultEntry.kind) {
        events.push({
          kind: "tool", at, duration: validDuration(message.durationMs),
          ...(typeof message.toolCallId === "string" ? { callId: message.toolCallId } : {}),
        });
      }
    }
  }
  events.sort((left, right) => left.at - right.at);
  return events;
}

/** The latest assistant entry that declared each tool call, matched as results arrive. */
function linkToolOwners(events: readonly SessionEvent[]): void {
  const owners = new Map<string, AssistantEvent>();
  for (const event of events) {
    if (event.kind === "assistant") {
      for (const id of event.callIds) owners.set(id, event);
    } else if (event.kind === "tool" && event.callId !== undefined) {
      const owner = owners.get(event.callId);
      if (owner) event.owner = owner;
    }
  }
}

function intervals(events: readonly SessionEvent[]): { working: Interval[]; tool: Interval[]; waiting: Interval[] } {
  linkToolOwners(events);
  const working: Interval[] = [];
  const tool: Interval[] = [];
  const waiting: Interval[] = [];

  for (const event of events) {
    if (event.kind !== "assistant") continue;
    if (event.duration !== undefined) {
      event.end = event.at + event.duration;
    } else if (event.toolCalls) {
      const starts = events.flatMap((other) => other.kind === "tool" && other.owner === event
        ? [other.at - (other.duration ?? 0)]
        : []);
      event.end = starts.length ? Math.max(event.at, Math.min(...starts)) : event.at;
    }
  }
  for (const event of events) {
    if (event.kind === "assistant" && event.end > event.at) working.push({ start: event.at, end: event.end });
    if (event.kind === "tool") {
      if (event.duration !== undefined) {
        if (event.duration > 0) tool.push({ start: Math.max(0, event.at - event.duration), end: event.at });
      } else if (event.owner && event.at > event.owner.end) {
        tool.push({ start: event.owner.end, end: event.at });
      }
    }
  }
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    const next = events[index + 1];
    if (event.kind !== "assistant" || event.toolCalls || next?.kind !== "user" || !next.operator) continue;
    if (next.at > event.end) waiting.push({ start: event.end, end: next.at });
  }
  return { working, tool, waiting };
}

/**
 * Splits one conversation's entries into the four time parts. Entries are
 * chronological; every recorded message timestamp and duration is read, and
 * any time inside the recorded span that no interval proves falls to idle.
 */
export function splitSessionEntries(entries: readonly StoredEntry[]): SessionTimeSplit {
  const events = eventsOf(entries);
  if (events.length === 0) return { workingMs: 0, toolMs: 0, waitingMs: 0, idleMs: 0 };
  const { working, tool, waiting } = intervals(events);
  const all = [...working, ...tool, ...waiting];
  const starts = [events.map((event) => event.at), ...all.map((interval) => interval.start)].flat();
  const ends = [
    events.map((event) => event.at),
    events.flatMap((event) => event.kind === "assistant" ? [event.end] : []),
    ...all.map((interval) => interval.end),
  ].flat();
  const first = Math.min(...starts);
  const last = Math.max(...ends);
  if (last <= first) return { workingMs: 0, toolMs: 0, waitingMs: 0, idleMs: 0 };

  const bounded = all
    .map((interval) => ({ start: Math.max(first, interval.start), end: Math.min(last, interval.end) }))
    .filter((interval) => interval.end > interval.start);
  const inside = (candidates: readonly Interval[], from: number, to: number) =>
    candidates.some((interval) => interval.start <= from && interval.end >= to);
  const keptWorking = working.map((interval) => ({ start: Math.max(first, interval.start), end: Math.min(last, interval.end) })).filter((interval) => interval.end > interval.start);
  const keptTool = tool.map((interval) => ({ start: Math.max(first, interval.start), end: Math.min(last, interval.end) })).filter((interval) => interval.end > interval.start);
  const keptWaiting = waiting.map((interval) => ({ start: Math.max(first, interval.start), end: Math.min(last, interval.end) })).filter((interval) => interval.end > interval.start);
  const boundaries = [...new Set([first, last, ...bounded.flatMap((interval) => [interval.start, interval.end])])].sort((left, right) => left - right);

  let workingMs = 0;
  let toolMs = 0;
  let waitingMs = 0;
  let idleMs = 0;
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const from = boundaries[index]!;
    const to = boundaries[index + 1]!;
    if (to <= from) continue;
    const length = to - from;
    if (inside(keptWorking, from, to)) workingMs += length;
    else if (inside(keptTool, from, to)) toolMs += length;
    else if (inside(keptWaiting, from, to)) waitingMs += length;
    else idleMs += length;
  }
  return { workingMs, toolMs, waitingMs, idleMs };
}

export function durableScan(host: DurableHost = durableHost()): TimeSplitScan {
  return async function* (conversationId) {
    const harness = await host.open();
    const conversation = await harness.conversation(conversationId, durableContext);
    if (!conversation) throw new Error("That conversation is not in this gateway's Durable store.");
    let cursor;
    do {
      const page = await conversation.entries({}, cursor ? PAGE : FIRST_PAGE, cursor, durableContext);
      yield* page.items as readonly StoredEntry[];
      cursor = page.next;
      // The store is synchronous SQLite; let the gateway serve other requests between pages.
      await new Promise<void>((resolve) => setImmediate(resolve));
    } while (cursor);
  };
}

/** Reads one session's current Durable conversation and splits its recorded span. */
export async function readSessionTimeSplit(record: SessionRecord, { scan = durableScan() }: { scan?: TimeSplitScan } = {}): Promise<SessionTimeSplit> {
  if (record.worker) {
    throw new SessionTimeSplitError("This session runs on a remote worker; its time split is read on that machine and is not reported here.");
  }
  const conversationId = durableConversationId(record.piSessionFile);
  if (conversationId === undefined) {
    throw new SessionTimeSplitError("Time split is recorded for Durable conversations. Sessions still on PI's worker appear here once `hui doctor --fix` moves them.");
  }
  const entries: StoredEntry[] = [];
  for await (const entry of scan(conversationId)) entries.push(entry);
  if (entries.every((entry) => entry.id !== undefined)) entries.sort((left, right) => left.id! - right.id!);
  else entries.reverse();
  return splitSessionEntries(entries);
}
