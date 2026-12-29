/**
 * The record of an old GPT-Live call (`hui.call`) still stored in chats: parsing it, its lines as transcript text and
 * its summary for OptChat memory. New local live calls write no call card; this module only keeps existing history
 * readable and searchable.
 */
import type { CallRecord, CallRecordLine } from "./api/calls.ts";

export type { CallRecord, CallRecordLine } from "./api/calls.ts";

/** How a call's record starts in a bot's memory (OptChat's view). */
export const CALL_RECORD_PREFIX = "[call]";

const RECORD_ROLES: ReadonlySet<string> = new Set(["user", "assistant", "helper", "handoff"]);

/** A stored call record, keeping what validates; undefined when it is not one. */
export function parseCallRecord(raw: unknown): CallRecord | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const startedAt = value["startedAt"];
  const endedAt = value["endedAt"];
  if (typeof value["call"] !== "string" || typeof startedAt !== "number" || typeof endedAt !== "number" || !Array.isArray(value["lines"])) return undefined;
  const lines = value["lines"].flatMap((item): CallRecordLine[] => {
    if (!item || typeof item !== "object") return [];
    const line = item as Record<string, unknown>;
    if (typeof line["role"] !== "string" || !RECORD_ROLES.has(line["role"]) || typeof line["text"] !== "string") return [];
    return [{ role: line["role"] as CallRecordLine["role"], text: line["text"], at: typeof line["at"] === "number" ? line["at"] : startedAt, ...(typeof line["request"] === "string" ? { request: line["request"] } : {}) }];
  });
  return {
    call: value["call"],
    ...(typeof value["bot"] === "string" && value["bot"] ? { bot: value["bot"] } : {}),
    startedAt, endedAt,
    ...(typeof value["summary"] === "string" && value["summary"].trim() ? { summary: value["summary"] } : {}),
    ...(value["summaryUnavailable"] === true ? { summaryUnavailable: true as const } : {}),
    lines,
  };
}

/** The speaker of a record line, as a transcript reads it. */
export function callLineSpeaker(line: CallRecordLine, botName: string, operator = "You"): string {
  if (line.role === "user") return operator;
  if (line.role === "assistant") return botName;
  if (line.role === "helper") return `${botName}'s helper`;
  return `Handed to ${botName}'s chat`;
}

/** The call, one line per turn: what OptChat memory keeps. */
export function callTranscriptText(lines: readonly CallRecordLine[], botName: string, operator = "User"): string {
  return lines.map((line) => line.role === "helper"
    ? `${callLineSpeaker(line, botName, operator)} (asked "${line.request ?? ""}"): ${line.text}`
    : `${callLineSpeaker(line, botName, operator)}: ${line.text}`).join("\n");
}

/** Minutes a call lasted, at least one. */
export function callMinutes(record: Pick<CallRecord, "startedAt" | "endedAt">): number {
  return Math.max(1, Math.round((record.endedAt - record.startedAt) / 60_000));
}

/** The record as OptChat logs it: its transcript (a user line), then its summary (the bot's), marked as a call. */
export function callRecordLines(record: CallRecord): { transcript: string; summary?: string } {
  const bot = record.bot ?? "Bot";
  const when = new Date(record.startedAt).toISOString().slice(0, 16).replace("T", " ");
  return {
    transcript: `${CALL_RECORD_PREFIX} A voice call with ${bot} (${when} UTC, about ${callMinutes(record)} min). Transcript:\n${callTranscriptText(record.lines, bot)}`,
    ...(record.summary ? { summary: `${CALL_RECORD_PREFIX} ${bot}'s summary of that call: ${record.summary}` } : {}),
  };
}
