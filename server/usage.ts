/**
 * The Usage page's report: tokens, recorded PI cost estimates and message
 * counts read from the current histories of the registered local sessions,
 * bucketed into calendar days of one time zone.
 *
 * Durable conversations are read page by page, read-only, through the entries
 * HUI already views; a fork inherits its source's entries under the same entry
 * IDs, so an ID counts once globally and is attributed to the registered
 * conversation that owns it. Legacy PI transcripts are read from the file the
 * registry names, bounded and only for their own path. Durable's ledger also
 * records compaction summaries, tool-side model calls and imported history
 * outside the entries. That remainder is reported beside the dated totals,
 * without inventing dates. A ledger and its entry boundary are read together
 * so a concurrent reply cannot inflate the remainder. What was counted is kept
 * in `usage-cache.ts`, never a transcript body, and provider billing stays
 * outside this report.
 *
 * Each time zone keeps a range-independent scan. Range, zone and filter changes
 * slice it; recorded activity and safely appended sessions read only newer
 * entries. Changes that can reassign history, and Refresh, read it in full.
 * A conversation's counters are applied only after all its pages succeed.
 *
 * `sessionSpendOf` reads one session's cumulative spend from that scan and
 * `SessionSpendReader` keeps the scan a lane's projected cost reads: each
 * finished conversation is counted once, a session whose history moved reads
 * only its newer entries, and a session whose history identity changed (a new
 * conversation after a rewind, a migration or a move to a remote worker) is
 * read afresh instead of being merged into the cached buckets it left behind.
 */
import { readFile, stat } from "node:fs/promises";

import { CompactionEntry, type ConversationId, type EntryId } from "@earendil-works/pi-durable";
import type { UsageDay, UsageInvestigationRecord, UsageMetrics, UsageModel, UsageReport, UsageSession, UsageTool } from "./api/diagnostics.ts";
import { CreatedPullRequestScan, type PullRequestRef } from "./integrations/pull-requests.ts";
import { durableContext, durableHost } from "./runtimes/durable-host.ts";
import { sessionCostOf } from "./runtimes/durable-extensions.ts";
import { durableConversationId } from "./runtimes/durable.ts";
import type { SessionRecord } from "./sessions/sessions.ts";

const PAGE = 200;
const LINES_PER_YIELD = 1000;
const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
const MAX_LABEL = 160;
const MAX_RANGE_DAYS = 366;
const MAX_TIME = 8.64e15;
const DAY_MS = 86_400_000;
const UNKNOWN = "Unknown";

export class UsageQueryError extends Error {}

export type UsageQuery = { timeZone: string } & ({ kind: "all" } | { kind: "custom"; from: string; to: string });

type StoredMessage = {
  readonly role?: unknown;
  readonly timestamp?: unknown;
  readonly provider?: unknown;
  readonly model?: unknown;
  readonly usage?: unknown;
  readonly stopReason?: unknown;
  readonly isError?: unknown;
  readonly toolName?: unknown;
  readonly toolCallId?: unknown;
  readonly content?: unknown;
};

type StoredEntry = {
  readonly id: number;
  readonly conversationId: number;
  readonly kind: string;
  readonly model?: readonly StoredMessage[];
};

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: number | null };

type Spend = { totalTokens: number; cost: number };

/** A whole-session cost an extension measured, which replaces the sum of the session's recorded prices. */
export type CostReport = NonNullable<ReturnType<typeof sessionCostOf>>;

type UsageLabel = { provider: string; model: string };

type UsageEvent = {
  role: "user" | "assistant" | "toolResult" | "usage";
  time: number | undefined;
  usage?: Usage;
  label?: UsageLabel;
  tool?: string;
  /** Readable characters the tool returned, the driver of context growth. */
  outputChars?: number;
  isError?: boolean;
};

type DayBucket = {
  metrics: UsageMetrics;
  lastActivityAt: number;
  models: Map<string, UsageModel>;
  tools: Map<string, UsageTool>;
};

/** One pass over every registered history, bucketed by day and independent of the range a request asks for. */
export type UsageScan = {
  sessions: Map<string, { session: SessionRecord; days: Map<string, DayBucket> }>;
  /** Highest entry ID already counted per conversation, so a later pass reads only newer entries. */
  marks: Map<number, number>;
  /** Entry IDs already counted anywhere, so history a fork inherits counts once. */
  claimed: Set<number>;
  recordedSpend: Map<number, Spend>;
  /** Pull requests each registered history created, accumulated across incremental passes. */
  pullRequests: Map<string, PullRequestRef[]>;
  /** The newest whole-session cost each session's extensions reported. */
  reportedCost: Map<string, CostReport>;
  unplacedSpend: UsageReport["unplacedSpend"];
  registeredSessions: number;
  undatedRecords: Map<string, number>;
  unavailable: { sessionId: string; reason: string }[];
  readSessions: number;
};

/** Where a finished scan is kept, so the next gateway start continues from it instead of reading every history. */
export type UsageScanCache = {
  read(timeZone: string): Promise<{ scan: UsageScan; sessions: readonly SessionRecord[] } | undefined>;
  write(timeZone: string, value: { scan: UsageScan; sessions: readonly SessionRecord[] }): Promise<void>;
};

/** The minimal session record a spend read needs: the fields that decide whether its history moved. */
export type CostSessionRecord = {
  id: string;
  title?: string;
  group?: string;
  cwd?: string;
  tool?: string;
  parentId?: string;
  piSessionFile?: string;
  worker?: string;
  createdAt?: string;
  updatedAt?: string;
  runStartedAt?: string;
  archived?: boolean;
};

/** One session's cumulative spend as the Usage page counts it: processed tokens and their split (fresh input, output,
 * cache reads and cache writes) and recorded/reported USD, when priced. */
export type SessionSpend = {
  costUsd?: number;
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function label(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_LABEL) : UNKNOWN;
}

function stampOf(value: unknown): number | undefined {
  const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time > 0 && time <= MAX_TIME ? time : undefined;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

export function modelKeyOf(provider: string, model: string): string {
  return `${provider}\u0000${model}`;
}

/** Records one created pull request against its history once, in the order it was first reported. */
function addPullRequest(scan: UsageScan, sessionId: string, ref: PullRequestRef): void {
  const held = scan.pullRequests.get(sessionId);
  if (held?.some((each) => each.url.toLowerCase() === ref.url.toLowerCase())) return;
  scan.pullRequests.set(sessionId, [...(held ?? []), ref]);
}

/** Readable characters of a message's content, skipping images and other
 * non-text parts, so a tool's output volume can be reported without keeping it. */
function readableChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const text = (part as { type?: unknown; text?: unknown }).type === "text" ? (part as { text?: unknown }).text : undefined;
    if (typeof text === "string") chars += text.length;
  }
  return chars;
}

function readUsage(raw: unknown): Usage | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const usage = raw as Record<string, unknown>;
  const input = count(usage["input"]) ?? count(usage["inputTokens"]) ?? count(usage["input_tokens"]) ?? 0;
  const output = count(usage["output"]) ?? count(usage["outputTokens"]) ?? count(usage["output_tokens"]) ?? 0;
  const cacheRead = count(usage["cacheRead"]) ?? count(usage["cacheReadTokens"]) ?? count(usage["cache_read_input_tokens"]) ?? 0;
  const cacheWrite = count(usage["cacheWrite"]) ?? count(usage["cacheWriteTokens"]) ?? count(usage["cache_creation_input_tokens"]) ?? 0;
  const recorded = count(usage["total"]) ?? count(usage["totalTokens"]) ?? count(usage["total_tokens"]);
  const cost = usage["cost"];
  const parts = typeof cost === "object" && cost !== null ? (cost as Record<string, unknown>) : undefined;
  const priced = parts
    ? count(parts["total"]) ?? count(parts["usd"]) ?? count(parts["totalCost"])
    : count(cost) ?? count(usage["totalCost"]) ?? count(usage["costUsd"]) ?? count(usage["cost_usd"]);
  return {
    input, output, cacheRead, cacheWrite,
    totalTokens: recorded ?? input + output + cacheRead + cacheWrite,
    cost: priced ?? null,
  };
}

function emptyMetrics(): UsageMetrics {
  return {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0,
    costUsd: null, unpricedCalls: 0, calls: 0, userMessages: 0, assistantMessages: 0, toolResults: 0, errors: 0,
  };
}

function sumOf(rows: readonly UsageMetrics[]): UsageMetrics {
  const total = emptyMetrics();
  for (const row of rows) addMetrics(total, row);
  return total;
}

function modelsOf(models: ReadonlyMap<string, UsageModel>): UsageModel[] {
  return [...models.values()].toSorted((left, right) => right.metrics.totalTokens - left.metrics.totalTokens
    || left.provider.localeCompare(right.provider) || left.model.localeCompare(right.model));
}

function addMetrics(target: UsageMetrics, row: UsageMetrics): void {
  for (const key of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "unpricedCalls", "calls", "userMessages", "assistantMessages", "toolResults", "errors"] as const) {
    target[key] += row[key];
  }
  if (row.costUsd !== null) target.costUsd = (target.costUsd ?? 0) + row.costUsd;
}

function addEvent(target: UsageMetrics, event: UsageEvent): void {
  if (event.role === "user") target.userMessages += 1;
  if (event.role === "assistant") target.assistantMessages += 1;
  if (event.role === "toolResult") target.toolResults += 1;
  if (event.isError) target.errors += 1;
  const usage = event.usage;
  if (!usage) return;
  target.calls += 1;
  target.inputTokens += usage.input;
  target.outputTokens += usage.output;
  target.cacheReadTokens += usage.cacheRead;
  target.cacheWriteTokens += usage.cacheWrite;
  target.totalTokens += usage.totalTokens;
  if (usage.cost === null) target.unpricedCalls += 1;
  else target.costUsd = (target.costUsd ?? 0) + usage.cost;
}

function messageEvent(message: StoredMessage, time = stampOf(message.timestamp)): UsageEvent | undefined {
  if (message.role === "user") return { role: "user", time };
  if (message.role === "assistant") {
    return {
      role: "assistant", time, usage: readUsage(message.usage), isError: message.stopReason === "error",
      label: { provider: label(message.provider), model: label(message.model) },
    };
  }
  if (message.role === "toolResult") {
    return {
      role: "toolResult", time, usage: readUsage(message.usage), isError: message.isError === true, tool: label(message.toolName),
      outputChars: readableChars(message.content),
    };
  }
  return undefined;
}

function legacyEvent(record: Record<string, unknown>): UsageEvent | undefined {
  const message = typeof record["message"] === "object" && record["message"] !== null
    ? record["message"] as Record<string, unknown>
    : undefined;
  const time = stampOf(message?.["timestamp"]) ?? stampOf(record["timestamp"]);
  const event = message ? messageEvent(message, time) : undefined;
  if (event) return event;
  const usage = readUsage(record["usage"]);
  if (!usage) return undefined;
  return { role: "usage", time, usage, label: { provider: label(record["provider"]), model: label(record["model"]) } };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function dayValue(day: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const value = Date.UTC(year, month - 1, date);
  const written = new Date(value);
  return written.getUTCFullYear() === year && written.getUTCMonth() === month - 1 && written.getUTCDate() === date ? value : undefined;
}

export function usageQuery(params: URLSearchParams): UsageQuery {
  const timeZone = params.get("timeZone")?.trim() || "UTC";
  if (!isTimeZone(timeZone)) throw new UsageQueryError("timeZone is not a known IANA time zone.");
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if (!from && !to) return { kind: "all", timeZone };
  if (!from || !to) throw new UsageQueryError("from and to are given together.");
  const first = dayValue(from);
  const last = dayValue(to);
  if (first === undefined || last === undefined) throw new UsageQueryError("from and to are calendar days, YYYY-MM-DD.");
  const days = (last - first) / DAY_MS + 1;
  if (days < 1) throw new UsageQueryError("to is before from.");
  if (days > MAX_RANGE_DAYS) throw new UsageQueryError(`A range covers at most ${MAX_RANGE_DAYS} calendar days.`);
  return { kind: "custom", from, to, timeZone };
}

function dayReader(timeZone: string): (time: number) => string {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return (time) => {
    const parts = format.formatToParts(new Date(time));
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((each) => each.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  };
}

function spendOf(buckets: readonly (Record<string, Record<string, unknown>> | undefined)[]): Spend {
  let totalTokens = 0;
  let cost = 0;
  for (const bucket of buckets) {
    for (const entry of Object.values(bucket ?? {})) {
      totalTokens += count(entry["totalTokens"]) ?? 0;
      const parts = typeof entry["cost"] === "object" && entry["cost"] !== null ? entry["cost"] as Record<string, unknown> : undefined;
      cost += parts ? count(parts["total"]) ?? 0 : 0;
    }
  }
  return { totalTokens, cost };
}

function entrySpend(entry: StoredEntry): Spend {
  let totalTokens = 0;
  let cost = 0;
  for (const message of entry.model ?? []) {
    const usage = readUsage(message.usage);
    if (!usage) continue;
    totalTokens += usage.totalTokens;
    cost += usage.cost ?? 0;
  }
  return { totalTokens, cost };
}

function durableScan(): (conversationId: number, lastEntryId: EntryId | null, after: number | undefined) => AsyncIterable<StoredEntry> {
  return async function* (conversationId, lastEntryId, after) {
    if (lastEntryId === null) return;
    const harness = await durableHost().open();
    const conversation = await harness.conversation(conversationId as ConversationId, durableContext);
    if (!conversation) throw new Error("That conversation is not in this gateway's Durable store.");
    let cursor;
    do {
      const page = await conversation.entries({ maxEntryId: lastEntryId, ...(after === undefined ? {} : { minEntryId: after as EntryId }) }, PAGE, cursor, durableContext);
      yield* page.items;
      cursor = page.next;
      await yieldToEventLoop();
    } while (cursor);
  };
}

export async function scanUsage(sessions: readonly SessionRecord[], timeZone: string, previous?: UsageScan): Promise<UsageScan> {
  const scan = durableScan();
  const dayOf = dayReader(timeZone);
  const found: UsageScan = {
    sessions: new Map(), marks: new Map(previous?.marks), claimed: new Set(previous?.claimed),
    recordedSpend: new Map(previous?.recordedSpend), pullRequests: new Map(previous?.pullRequests),
    reportedCost: new Map(previous?.reportedCost),
    unplacedSpend: { totalTokens: 0, costUsd: 0 },
    registeredSessions: sessions.length, undatedRecords: new Map(previous?.undatedRecords), unavailable: [], readSessions: 0,
  };
  /** Sessions whose buckets in this pass replace the cached ones instead of adding to them. */
  const replaced = new Set<string>();

  const accept = (session: SessionRecord, event: UsageEvent): void => {
    if (event.time === undefined) {
      found.undatedRecords.set(session.id, (found.undatedRecords.get(session.id) ?? 0) + 1);
      return;
    }
    const day = dayOf(event.time);
    let sessionUsage = found.sessions.get(session.id);
    if (!sessionUsage) found.sessions.set(session.id, sessionUsage = { session, days: new Map() });
    let bucket = sessionUsage.days.get(day);
    if (!bucket) sessionUsage.days.set(day, bucket = { metrics: emptyMetrics(), lastActivityAt: 0, models: new Map(), tools: new Map() });
    addEvent(bucket.metrics, event);
    bucket.lastActivityAt = Math.max(bucket.lastActivityAt, event.time);
    const eventLabel = event.label;
    if (event.usage && eventLabel) {
      const key = modelKeyOf(eventLabel.provider, eventLabel.model);
      let model = bucket.models.get(key);
      if (!model) bucket.models.set(key, model = { provider: eventLabel.provider, model: eventLabel.model, metrics: emptyMetrics() });
      addEvent(model.metrics, event);
    }
    if (event.tool) {
      const tool = bucket.tools.get(event.tool) ?? { name: event.tool, calls: 0, errors: 0, outputChars: 0 };
      bucket.tools.set(event.tool, tool);
      tool.calls += 1;
      tool.outputChars += event.outputChars ?? 0;
      if (event.isError) tool.errors += 1;
    }
  };

  const ordered = sessions.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  const owners = new Map<number, SessionRecord>();
  for (const session of ordered) {
    if (session.worker) continue;
    const conversationId = durableConversationId(session.piSessionFile);
    if (conversationId !== undefined) owners.set(conversationId, session);
  }

  const readPaths = new Set<string>();
  const ledgers = new Map<number, Spend>();
  const readConversations = new Set<number>();

  for (const session of ordered) {
    const reference = session.piSessionFile;
    if (session.worker) {
      found.unavailable.push({ sessionId: session.id, reason: "The transcript lives on a remote worker and is not read here." });
      continue;
    }
    if (!reference) continue;

    const conversationId = durableConversationId(reference);
    if (conversationId !== undefined) {
      if (readConversations.has(conversationId)) continue;
      readConversations.add(conversationId);
      const after = previous?.marks.get(conversationId);
      const counted = new Set<number>();
      const spent = new Map<number, Spend>();
      const events: { session: SessionRecord; event: UsageEvent }[] = [];
      // Durable yields pages newest first, so evidence that spans two entries
      // is fed to the pull-request scan in entry order once the read succeeds.
      const messages: { session: SessionRecord; entryId: number; message: StoredMessage }[] = [];
      const created: { session: SessionRecord; ref: PullRequestRef }[] = [];
      // The scan reads entries newest first, so the first report of a session is its newest one.
      const reports = new Map<string, CostReport>();
      let highest = after;
      try {
        await durableHost().open();
        const ledger = await durableHost().conversationUsage(conversationId as ConversationId);
        if (!ledger) throw new Error("The local spend ledger is unavailable.");
        for await (const entry of scan(conversationId, ledger.lastEntryId, after === undefined ? undefined : after + 1)) {
          if (after !== undefined && entry.id <= after) continue;
          highest = Math.max(highest ?? 0, entry.id);
          if (found.claimed.has(entry.id) || counted.has(entry.id)) continue;
          counted.add(entry.id);
          const spend = entrySpend(entry);
          const already = spent.get(entry.conversationId);
          spent.set(entry.conversationId, {
            totalTokens: (already?.totalTokens ?? 0) + spend.totalTokens,
            cost: (already?.cost ?? 0) + spend.cost,
          });
          const owner = owners.get(entry.conversationId) ?? session;
          const report = sessionCostOf(entry);
          if (report && !reports.has(owner.id)) reports.set(owner.id, report);
          for (const message of entry.model ?? []) {
            if (entry.kind === CompactionEntry.kind && message.role === "user") continue;
            messages.push({ session: owner, entryId: entry.id, message });
            const event = messageEvent(message);
            if (event) events.push({ session: owner, event });
          }
        }
        for (const { session, event } of events) accept(session, event);
        // The same entries already read for usage carry a create call and the
        // URL its result printed, which is what cost attribution links.
        const scanners = new Map<string, CreatedPullRequestScan>();
        for (const { session: owner, message } of messages.toSorted((left, right) => left.entryId - right.entryId)) {
          let scanner = scanners.get(owner.id);
          if (!scanner) scanners.set(owner.id, scanner = new CreatedPullRequestScan());
          for (const ref of scanner.add(message)) created.push({ session: owner, ref });
        }
        for (const { session, ref } of created) addPullRequest(found, session.id, ref);
        for (const [owner, report] of reports) found.reportedCost.set(owner, report);
        for (const [owner, spend] of spent) {
          const already = found.recordedSpend.get(owner);
          found.recordedSpend.set(owner, { totalTokens: (already?.totalTokens ?? 0) + spend.totalTokens, cost: (already?.cost ?? 0) + spend.cost });
        }
        for (const id of counted) found.claimed.add(id);
        if (highest !== undefined) found.marks.set(conversationId, highest);
        found.readSessions += 1;
        ledgers.set(conversationId, spendOf([ledger.models, ledger.tools]));
      } catch {
        found.unavailable.push({ sessionId: session.id, reason: "The local conversation or its spend ledger could not be read." });
      }
      continue;
    }

    if (readPaths.has(reference)) continue;
    readPaths.add(reference);
    replaced.add(session.id);
    found.undatedRecords.delete(session.id);
    found.pullRequests.delete(session.id);
    const scanner = new CreatedPullRequestScan();
    try {
      const info = await stat(reference);
      if (!info.isFile() || info.size > MAX_TRANSCRIPT_BYTES) {
        found.unavailable.push({ sessionId: session.id, reason: "The transcript is too large or unavailable." });
        continue;
      }
      const source = await readFile(reference, "utf8");
      if (Buffer.byteLength(source) > MAX_TRANSCRIPT_BYTES) {
        found.unavailable.push({ sessionId: session.id, reason: "The transcript is too large or unavailable." });
        continue;
      }
      found.readSessions += 1;
      let malformed = false;
      let lines = 0;
      for (const line of source.split("\n")) {
        if (lines > 0 && lines % LINES_PER_YIELD === 0) await yieldToEventLoop();
        lines += 1;
        if (!line.trim()) continue;
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          malformed = true;
          continue;
        }
        if (typeof record !== "object" || record === null) continue;
        const event = legacyEvent(record as Record<string, unknown>);
        if (event) accept(session, event);
        const message = (record as Record<string, unknown>)["message"];
        if (typeof message === "object" && message !== null) scanner.add(message as Record<string, unknown>);
      }
      for (const ref of scanner.refs) addPullRequest(found, session.id, ref);
      if (malformed) found.unavailable.push({ sessionId: session.id, reason: "Some transcript records could not be read." });
    } catch {
      found.unavailable.push({ sessionId: session.id, reason: "The transcript is unavailable." });
    }
  }

  for (const [conversationId, ledger] of ledgers) {
    const entries = found.recordedSpend.get(conversationId);
    found.unplacedSpend.totalTokens += Math.max(0, ledger.totalTokens - (entries?.totalTokens ?? 0));
    found.unplacedSpend.costUsd += Math.max(0, ledger.cost - (entries?.cost ?? 0));
  }

  if (!previous) return found;
  mergeScan(previous, found, replaced);
  for (const session of sessions) {
    const held = previous.sessions.get(session.id);
    if (held) held.session = session;
  }
  return previous;
}

/** Adds a later pass into the scan held in memory, which no other code mutates while this runs. */
function mergeScan(target: UsageScan, delta: UsageScan, replaced: ReadonlySet<string>): void {
  for (const id of replaced) {
    target.sessions.delete(id);
    target.pullRequests.delete(id);
  }
  for (const [id, incoming] of delta.sessions) {
    const held = target.sessions.get(id);
    const sessionUsage = { session: incoming.session, days: new Map(held?.days) };
    target.sessions.set(id, sessionUsage);
    for (const [date, added] of incoming.days) {
      let bucket = sessionUsage.days.get(date);
      if (!bucket) sessionUsage.days.set(date, bucket = { metrics: emptyMetrics(), lastActivityAt: 0, models: new Map(), tools: new Map() });
      addMetrics(bucket.metrics, added.metrics);
      bucket.lastActivityAt = Math.max(bucket.lastActivityAt, added.lastActivityAt);
      for (const [key, model] of added.models) {
        const held = bucket.models.get(key);
        bucket.models.set(key, held ? { ...held, metrics: sumOf([held.metrics, model.metrics]) } : model);
      }
      for (const tool of added.tools.values()) {
        const held = bucket.tools.get(tool.name);
        bucket.tools.set(tool.name, held ? { ...held, calls: held.calls + tool.calls, errors: held.errors + tool.errors, outputChars: held.outputChars + tool.outputChars } : tool);
      }
    }
  }
  target.marks = delta.marks;
  target.claimed = delta.claimed;
  target.recordedSpend = delta.recordedSpend;
  target.pullRequests = delta.pullRequests;
  target.reportedCost = delta.reportedCost;
  target.unplacedSpend = delta.unplacedSpend;
  target.registeredSessions = delta.registeredSessions;
  target.undatedRecords = delta.undatedRecords;
  target.unavailable = delta.unavailable;
  target.readSessions = delta.readSessions;
}

export function sliceUsage(scan: UsageScan, query: UsageQuery, investigations: readonly UsageInvestigationRecord[] = []): UsageReport {
  const now = Date.now();
  const today = dayReader(query.timeZone)(now);
  const inRange = (day: string): boolean => query.kind === "all" || (day >= query.from && day <= query.to);
  const sessions: UsageSession[] = [];
  const recordedDays: string[] = [];

  for (const { session, days } of scan.sessions.values()) {
    const kept = [...days.entries()].filter(([day]) => inRange(day)).toSorted(([left], [right]) => left.localeCompare(right));
    if (!kept.length) continue;
    const metrics = emptyMetrics();
    const models = new Map<string, UsageModel>();
    const tools = new Map<string, UsageTool>();
    let lastActivityAt = 0;
    for (const [date, bucket] of kept) {
      recordedDays.push(date);
      addMetrics(metrics, bucket.metrics);
      lastActivityAt = Math.max(lastActivityAt, bucket.lastActivityAt);
      for (const [key, row] of bucket.models) {
        const previous = models.get(key);
        models.set(key, { ...row, metrics: sumOf(previous ? [previous.metrics, row.metrics] : [row.metrics]) });
      }
      for (const row of bucket.tools.values()) {
        const previous = tools.get(row.name);
        tools.set(row.name, { name: row.name, calls: (previous?.calls ?? 0) + row.calls, errors: (previous?.errors ?? 0) + row.errors, outputChars: (previous?.outputChars ?? 0) + row.outputChars });
      }
    }
    const report = scan.reportedCost.get(session.id);
    const wholeSession = report && kept.length === days.size ? report : undefined;
    if (wholeSession) metrics.costUsd = wholeSession.usd;
    sessions.push({
      id: session.id,
      title: session.title,
      ...(session.parentId ? { parentId: session.parentId } : {}),
      lastActivityAt,
      metrics,
      ...(wholeSession ? { reportedCost: wholeSession } : {}),
      days: kept.map(([date, bucket]): UsageDay => ({ date, metrics: { ...bucket.metrics }, models: modelsOf(bucket.models) })),
      models: modelsOf(models),
      tools: [...tools.values()].toSorted((left, right) => right.calls - left.calls || left.name.localeCompare(right.name)),
      ...(scan.pullRequests.get(session.id)?.length ? { pullRequests: [...scan.pullRequests.get(session.id)!] } : {}),
    });
  }

  const latest = recordedDays.reduce((last, day) => (day > last ? day : last), today);
  const from = query.kind === "custom" ? query.from : recordedDays.length ? recordedDays.reduce((first, day) => (day < first ? day : first)) : today;
  const to = query.kind === "custom" ? query.to : latest;

  return {
    generatedAt: new Date(now).toISOString(),
    range: { from, to, timeZone: query.timeZone },
    sessions: sessions.toSorted((left, right) => right.lastActivityAt - left.lastActivityAt || left.id.localeCompare(right.id)),
    investigations: [...investigations],
    unplacedSpend: scan.unplacedSpend,
    coverage: {
      registeredSessions: scan.registeredSessions,
      readSessions: scan.readSessions,
      unavailable: scan.unavailable.toSorted((left, right) => left.sessionId.localeCompare(right.sessionId)),
      undatedRecords: [...scan.undatedRecords.values()].reduce((sum, value) => sum + value, 0),
    },
  };
}

/**
 * One session's cumulative spend across its whole history, counted the way an all-time
 * `sliceUsage` report counts it: every day bucket's tokens and priced cost summed, and an
 * extension's reported whole-session cost replacing the recorded prices when one is present.
 * A reported zero is a cost and stays zero; a session with no day buckets has no spend to report.
 */
export function sessionSpendOf(scan: UsageScan, sessionId: string): SessionSpend | undefined {
  const held = scan.sessions.get(sessionId);
  if (!held || held.days.size === 0) return undefined;
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cost: number | undefined;
  for (const bucket of held.days.values()) {
    totalTokens += bucket.metrics.totalTokens;
    inputTokens += bucket.metrics.inputTokens;
    outputTokens += bucket.metrics.outputTokens;
    cacheReadTokens += bucket.metrics.cacheReadTokens;
    cacheWriteTokens += bucket.metrics.cacheWriteTokens;
    if (bucket.metrics.costUsd !== null) cost = (cost ?? 0) + bucket.metrics.costUsd;
  }
  const report = scan.reportedCost.get(sessionId);
  if (report) cost = report.usd;
  return {
    tokens: totalTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(cost !== undefined ? { costUsd: cost } : {}),
  };
}

const COST_SESSION_EPOCH = "1970-01-01T00:00:00.000Z";

/** The session fields that decide whether a cached history needs reading again; a changed identity is handled apart. */
function costSessionStamp(record: CostSessionRecord): string {
  return JSON.stringify([
    record.id,
    record.updatedAt ?? null,
    record.runStartedAt ?? null,
    record.parentId ?? null,
  ]);
}

/** What decides whose history a session's cached spend is: its file, its worker and when it was created. */
type CostSessionIdentity = {
  key: string;
  /** The Durable conversation its history was read from, when it was one, so a changed identity can drop its marks. */
  conversationId?: number;
};

function costSessionIdentity(record: CostSessionRecord): CostSessionIdentity {
  const conversationId = record.worker === undefined ? durableConversationId(record.piSessionFile) : undefined;
  return {
    key: JSON.stringify([record.piSessionFile ?? null, record.worker ?? null, record.createdAt ?? null]),
    ...(conversationId !== undefined ? { conversationId } : {}),
  };
}

/** Drops a session's cached spend and identity-bound counters, so a new history replaces them instead of adding to them. */
function forgetCachedSession(
  scan: UsageScan,
  id: string,
  held: CostSessionIdentity,
  identities: ReadonlyMap<string, CostSessionIdentity>,
  forgotten: ReadonlySet<string>,
): void {
  scan.sessions.delete(id);
  scan.reportedCost.delete(id);
  scan.pullRequests.delete(id);
  scan.undatedRecords.delete(id);
  scan.unavailable = scan.unavailable.filter((entry) => entry.sessionId !== id);
  const conversationId = held.conversationId;
  if (conversationId === undefined) return;
  // A conversation another session still reads keeps its marks and recorded spend.
  for (const [otherId, identity] of identities) {
    if (!forgotten.has(otherId) && identity.conversationId === conversationId) return;
  }
  scan.marks.delete(conversationId);
  scan.recordedSpend.delete(conversationId);
}

/**
 * Adds a full scan of a replaced session's new history into the cached scan: its old buckets were dropped
 * before the read, so the fresh ones replace them while every unaffected session stays counted.
 */
function mergeFreshScan(target: UsageScan | undefined, fresh: UsageScan): UsageScan {
  if (!target) return fresh;
  for (const [id, incoming] of fresh.sessions) target.sessions.set(id, incoming);
  for (const [id, report] of fresh.reportedCost) target.reportedCost.set(id, report);
  for (const [id, refs] of fresh.pullRequests) target.pullRequests.set(id, refs);
  for (const [id, count] of fresh.undatedRecords) target.undatedRecords.set(id, count);
  for (const [conversationId, mark] of fresh.marks) target.marks.set(conversationId, mark);
  for (const [conversationId, spend] of fresh.recordedSpend) target.recordedSpend.set(conversationId, spend);
  for (const id of fresh.claimed) target.claimed.add(id);
  target.unavailable = [...target.unavailable, ...fresh.unavailable];
  return target;
}

/** A minimal record normalized to the defaults a `SessionRecord` carries, so one partial shape scans uniformly. */
function costSessionRecord(record: CostSessionRecord): SessionRecord {
  const createdAt = record.createdAt && record.createdAt.trim() !== "" ? record.createdAt : COST_SESSION_EPOCH;
  const updatedAt = record.updatedAt && record.updatedAt.trim() !== "" ? record.updatedAt : createdAt;
  return {
    id: record.id,
    title: record.title ?? record.id,
    group: record.group ?? "default",
    cwd: record.cwd ?? "",
    tool: record.tool ?? "pi",
    createdAt,
    updatedAt,
    ...(record.parentId !== undefined ? { parentId: record.parentId } : {}),
    ...(record.piSessionFile !== undefined ? { piSessionFile: record.piSessionFile } : {}),
    ...(record.worker !== undefined ? { worker: record.worker } : {}),
    ...(record.runStartedAt !== undefined ? { runStartedAt: record.runStartedAt } : {}),
    ...(record.archived === true ? { archived: true } : {}),
  };
}

/** What one poll asks the reader for: the sessions in front of it and those whose live runtime is generating now. */
export type SessionSpendOptions = {
  refresh?: readonly string[];
};

/**
 * Reads the cumulative spend of a changing set of sessions through the Usage scan, reading only
 * the records whose history moved. A finished conversation is read once and reused across every
 * poll; a changed record scans only entries past its conversation's mark, and a session named in
 * `refresh` is treated as changed so entries a live runtime appended since the last poll are read
 * without the registry record moving. A session whose history identity changed (its file, worker
 * or creation time) drops its cached entries and is read afresh, never merged into the buckets
 * of the history it left. A local read the scan could not finish is retried on the next poll; a
 * remote worker's history can never be read here, so it is stamped once. Refreshes serialize, a
 * concurrent call re-checks the stamps inside the lock instead of reading again, and a failed
 * read keeps the previous scan so the next call retries.
 */
export class SessionSpendReader {
  #scan: UsageScan | undefined;
  #stamps = new Map<string, string>();
  #identities = new Map<string, CostSessionIdentity>();
  #chain: Promise<void> = Promise.resolve();
  #read: (sessions: readonly SessionRecord[], timeZone: string, previous?: UsageScan) => Promise<UsageScan>;

  constructor(read = scanUsage) {
    this.#read = read;
  }

  async costs(sessions: readonly CostSessionRecord[], options: SessionSpendOptions = {}): Promise<Map<string, SessionSpend>> {
    const refresh = new Set(options.refresh ?? []);
    const requested = sessions.map((record) => ({ record, stamp: costSessionStamp(record), identity: costSessionIdentity(record) }));
    const run = this.#chain.then(() => this.#refresh(requested, refresh));
    this.#chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async #refresh(
    requested: readonly { record: CostSessionRecord; stamp: string; identity: CostSessionIdentity }[],
    refresh: ReadonlySet<string>,
  ): Promise<Map<string, SessionSpend>> {
    type Requested = (typeof requested)[number];
    const moved = new Map<string, Requested>();
    const replaced = new Map<string, Requested>();
    for (const item of requested) {
      if (this.#scan === undefined) {
        moved.set(item.record.id, item);
        continue;
      }
      const held = this.#identities.get(item.record.id);
      if (held !== undefined && held.key !== item.identity.key) {
        replaced.set(item.record.id, item);
        continue;
      }
      if (this.#stamps.get(item.record.id) !== item.stamp || refresh.has(item.record.id)) moved.set(item.record.id, item);
    }
    const settle = (item: Requested, unavailable: boolean): void => {
      this.#identities.set(item.record.id, item.identity);
      // A failed local read must be retried on the next poll; only a remote worker's history can never be read here.
      if (unavailable && item.record.worker === undefined) this.#stamps.delete(item.record.id);
      else this.#stamps.set(item.record.id, item.stamp);
    };
    if (replaced.size > 0 && this.#scan !== undefined) {
      const forgotten = new Set(replaced.keys());
      for (const [id] of replaced) {
        const held = this.#identities.get(id);
        if (held !== undefined) forgetCachedSession(this.#scan, id, held, this.#identities, forgotten);
      }
    }
    if (moved.size > 0) {
      const scanning = [...moved.values()];
      const next = await this.#read(scanning.map(({ record }) => costSessionRecord(record)), "UTC", this.#scan);
      this.#scan = next;
      const unavailable = new Set(next.unavailable.map((entry) => entry.sessionId));
      for (const item of scanning) settle(item, unavailable.has(item.record.id));
    }
    if (replaced.size > 0) {
      const scanning = [...replaced.values()];
      const fresh = await this.#read(scanning.map(({ record }) => costSessionRecord(record)), "UTC");
      this.#scan = mergeFreshScan(this.#scan, fresh);
      const unavailable = new Set(fresh.unavailable.map((entry) => entry.sessionId));
      for (const item of scanning) settle(item, unavailable.has(item.record.id));
    }
    const out = new Map<string, SessionSpend>();
    if (!this.#scan) return out;
    for (const { record } of requested) {
      const spend = sessionSpendOf(this.#scan, record.id);
      if (spend !== undefined) out.set(record.id, spend);
    }
    return out;
  }
}

/** Every registered session HUI started to explain a cost, newest first. */
export function investigationsOf(sessions: readonly SessionRecord[]): UsageInvestigationRecord[] {
  return sessions.flatMap((session) => session.investigation
    ? [{ id: session.id, title: session.title, target: session.investigation.target, range: session.investigation.range, createdAt: session.createdAt }]
    : []).toSorted((left, right) => right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id));
}

function coverageStamp(sessions: readonly SessionRecord[]): string {
  return JSON.stringify(sessions.map((session) => [session.id, session.piSessionFile, session.worker, session.createdAt, session.updatedAt, session.runStartedAt, session.title, session.parentId]));
}

function canReuse(scan: UsageScan, before: readonly SessionRecord[], after: readonly SessionRecord[]): boolean {
  if (before.length > after.length || new Set(after.map((session) => session.id)).size !== after.length) return false;
  for (const [index, held] of before.entries()) {
    const next = after[index];
    if (!next || held.id !== next.id || held.piSessionFile !== next.piSessionFile || held.worker !== next.worker || held.createdAt !== next.createdAt) return false;
  }
  const latest = before.reduce((last, session) => session.createdAt > last ? session.createdAt : last, "");
  const sources = new Set(before.filter((session) => !session.worker).map((session) => durableConversationId(session.piSessionFile)));
  for (const session of after.slice(before.length)) {
    if (session.worker || !session.piSessionFile) continue;
    const id = durableConversationId(session.piSessionFile);
    if (id === undefined || session.createdAt <= latest || sources.has(id) || scan.marks.has(id) || scan.recordedSpend.has(id)) return false;
    sources.add(id);
  }
  return true;
}

export class UsageReports {
  #scans = new Map<string, { scan: UsageScan; stamp: string; sessions: readonly SessionRecord[] }>();
  #pending = new Map<string, { scan: Promise<UsageScan>; stamp: string; full: boolean }>();
  #loaded = new Map<string, Promise<void>>();
  #registry: () => Promise<readonly SessionRecord[]>;
  #read: (sessions: readonly SessionRecord[], timeZone: string, previous?: UsageScan) => Promise<UsageScan>;
  #cache: UsageScanCache | undefined;

  constructor(registry: () => Promise<readonly SessionRecord[]>, read = scanUsage, cache?: UsageScanCache) {
    this.#registry = registry;
    this.#read = read;
    this.#cache = cache;
  }

  async get(query: UsageQuery, refresh = false): Promise<UsageReport> {
    const sessions = (await this.#registry()).map((session) => ({ ...session }));
    return sliceUsage(await this.#rescan(query.timeZone, sessions, coverageStamp(sessions), refresh), query, investigationsOf(sessions));
  }

  async #rescan(timeZone: string, sessions: readonly SessionRecord[], stamp: string, refresh: boolean): Promise<UsageScan> {
    await this.#load(timeZone);
    for (;;) {
      const pending = this.#pending.get(timeZone);
      if (pending) {
        if (pending.stamp === stamp && (!refresh || pending.full)) return pending.scan;
        await pending.scan.catch(() => undefined);
        continue;
      }
      const cached = this.#scans.get(timeZone);
      if (cached?.stamp === stamp && !refresh) return cached.scan;
      const previous = !refresh && cached && canReuse(cached.scan, cached.sessions, sessions) ? cached.scan : undefined;
      const scan = this.#read(sessions, timeZone, previous).then(async (found) => {
        this.#scans.set(timeZone, { scan: found, stamp, sessions });
        const written = this.#cache?.write(timeZone, { scan: found, sessions });
        written?.catch(() => undefined);
        // A full read is written before its report answers; a grown scan is saved in the background.
        if (previous === undefined) await written;
        return found;
      }).finally(() => this.#pending.delete(timeZone));
      this.#pending.set(timeZone, { scan, stamp, full: !previous });
      return scan;
    }
  }

  #load(timeZone: string): Promise<void> {
    if (!this.#cache) return Promise.resolve();
    let loading = this.#loaded.get(timeZone);
    if (!loading) {
      loading = this.#cache.read(timeZone).then((held) => {
        if (!held || this.#scans.has(timeZone)) return;
        this.#scans.set(timeZone, { scan: held.scan, stamp: coverageStamp(held.sessions), sessions: held.sessions });
      }).catch(() => undefined);
      this.#loaded.set(timeZone, loading);
    }
    return loading;
  }
}
