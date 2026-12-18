/**
 * Turns PI's transcript items into the rows the chat renders: message groups (each user row by its sender: the operator,
 * or the bot, session, routine or trigger HUI delivered it from), every assistant message on a row of its own with the
 * activity between them folded, compactions, calls, subagent events and bot kickoffs, plus the working labels and where
 * the live browser preview goes. Presentation only; PI's transcript keeps the order and the data.
 */
import type { TranscriptItem } from "../api/sessions.ts";
import type { BotMemoryStatus } from "../api/schema/bots.ts";
import type { QuestionnaireQuestion, QuestionnaireResult } from "../api/schema/sessions.ts";
import { parseSubagentCompletionEvent, type SubagentCompletionItem } from "./subagent-completion.ts";
import { agentReplyTo, botKickoffName, botTurnOrigin } from "./bots/bots.ts";
import { parseWatcherEvent, type WatcherEvent } from "./watchers.ts";
import { inlineArtifactCall } from "./artifacts.ts";

export type ChatMessage = Extract<TranscriptItem, { kind: "message" }>;
export type ChatCompaction = Extract<TranscriptItem, { kind: "compaction" }>;
export type ChatCall = Extract<TranscriptItem, { kind: "call" }>;
export type ChatActivity = Exclude<TranscriptItem, { kind: "message" | "compaction" | "call" }>;

/** Tool calls that present something to the user, or hand a message to another chat, get a row of their own, so
 * they stay visible after the turn's other activity folds into a disclosure. */
const PRESENTATION_TOOLS = new Set(["present_media", "show_widget", "ask_user_question", "message_bot"]);

function isPresentationTool(item: ChatActivity): boolean {
  if (item.kind !== "tool") return false;
  return PRESENTATION_TOOLS.has(item.name) || Boolean(inlineArtifactCall(item));
}

/** Who HUI delivered a user-role message from when the operator didn't write it, by the header it starts with: a bot's
 * tag, a session's tag or `sessions_send`, a subagent's task (from its parent), a bot's routine or trigger. */
export type MessageSender =
  | { kind: "bot"; handle: string }
  | { kind: "session"; title: string; id?: string }
  | { kind: "parent" }
  | { kind: "routine"; name: string }
  | { kind: "trigger"; name: string; summary: string };

/** `sessions_send` (server/agent-tools/subagents.ts): the sender's title and id on the first line. */
const INTER_SESSION = /^\[Inter-session message from (.*) \(([^()\s]+)\)\]\n/u;
/** A subagent's first prompt, its task from the session that spawned it (server/agent-tools/subagents.ts). */
const SUBAGENT_TASK = "[Subagent Task]\n";
/**
 * A header a bot wrote itself into a message HUI delivered untagged: the handle without its `@`, or a note after it.
 * Presentation only: the gateway judges a turn by HUI's own headers, never by one a bot wrote.
 */
const WRITTEN_BOT_TAG = /^\[from @?([a-z0-9-]+)(?: · [^\]\n]*)?\] /u;

/**
 * A message's sender and the text after its header; undefined for the operator's own words. Bots' and sessions' tags,
 * routines and triggers are read by the gateway's own `botTurnOrigin`, so the chat attributes the headers its gated
 * tools refuse to treat as the operator's, plus the near miss a bot wrote before HUI tagged a new session's brief.
 */
export function attributedMessage(text: string): { sender: MessageSender; body: string } | undefined {
  if (text.startsWith(SUBAGENT_TASK)) return { sender: { kind: "parent" }, body: text.slice(SUBAGENT_TASK.length) };
  const relayed = INTER_SESSION.exec(text);
  if (relayed) return { sender: { kind: "session", title: relayed[1]!, id: relayed[2]! }, body: text.slice(relayed[0].length) };
  const origin = botTurnOrigin(text);
  if (origin.kind === "operator" || origin.kind === "kickoff" || origin.kind === "imported") {
    const written = WRITTEN_BOT_TAG.exec(text);
    return written ? { sender: { kind: "bot", handle: written[1]! }, body: text.slice(written[0].length) } : undefined;
  }
  // A header ends at its first `]` (handles, sanitized titles, trigger names and summaries hold none), a routine's after
  // its name, which may hold one.
  const end = text.indexOf("]", origin.kind === "routine" ? "[routine: ".length + origin.name.length : 0);
  // HUI always closes its headers: an unclosed one is the operator's own text.
  if (end < 0) return undefined;
  const body = text.slice(end + 1).replace(/^ /u, "");
  if (origin.kind === "agent") {
    const id = agentReplyTo(text)?.slice("agent:".length);
    return { sender: { kind: "session", title: origin.title, ...(id ? { id } : {}) }, body };
  }
  if (origin.kind === "trigger") {
    const summary = text.slice(0, end).split(" · ").slice(1).join(" · ");
    return { sender: { kind: "trigger", name: origin.name, summary }, body: body.replace(/^\n+/u, "") };
  }
  return { sender: origin, body };
}

const sameSender = (a: MessageSender | undefined, b: MessageSender | undefined) => JSON.stringify(a) === JSON.stringify(b);

export type ChatProjectionRow =
  /** `sender`: who HUI delivered a user row from; absent for the operator's own messages and for the agent's replies. */
  | { kind: "messages"; id: string; role: ChatMessage["role"]; messages: readonly ChatMessage[]; sender?: MessageSender }
  | { kind: "activity"; id: string; items: readonly ChatActivity[] }
  /** Where PI summarized the history above; it stays visible and rewindable. */
  | { kind: "compaction"; id: string; item: ChatCompaction }
  /** A GPT-Live call with a bot: one card (chat-call.ts). */
  | { kind: "call"; id: string; item: ChatCall }
  /** A HUI-injected subagent completion: a system event, never a user turn. */
  | { kind: "subagentEvent"; id: string; items: readonly SubagentCompletionItem[] }
  /** The one event a settled watcher writes: a system note, never the operator's words. */
  | { kind: "watcherEvent"; id: string; event: WatcherEvent }
  /** HUI's kickoff of a new bot (`[HUI bot created]`): a note where its first turn began, never the operator's words.
   * `name` is the bot's name when the message carries one. */
  | { kind: "botCreated"; id: string; name: string };

/**
 * Presentation-only projection of PI's durable transcript. OpenClaw groups adjacent user messages by author. Every
 * assistant message keeps a row of its own, live or settled, so what the agent wrote mid-turn (a first finding, links
 * to check) stays in sight; only the activity between messages (thinking, tool calls, errors) folds into a disclosure.
 * PI remains the owner of event order and data.
 */
export function projectChatTranscript(items: readonly TranscriptItem[]): ChatProjectionRow[] {
  const rows: ChatProjectionRow[] = [];
  let assistantTurn: (ChatActivity | ChatMessage)[] = [];

  const pushActivity = (items: readonly ChatActivity[]) => {
    let ordinary: ChatActivity[] = [];
    const flushOrdinary = () => {
      if (!ordinary.length) return;
      rows.push({ kind: "activity", id: ordinary[0]!.id, items: ordinary });
      ordinary = [];
    };
    for (const item of items) {
      if (isPresentationTool(item)) {
        flushOrdinary();
        rows.push({ kind: "activity", id: item.id, items: [item] });
      } else ordinary.push(item);
    }
    flushOrdinary();
  };

  const flushAssistantTurn = () => {
    let activity: ChatActivity[] = [];
    const flushActivity = () => {
      if (activity.length === 0) return;
      pushActivity(activity);
      activity = [];
    };
    for (const item of assistantTurn) {
      if (item.kind === "message") {
        flushActivity();
        rows.push({ kind: "messages", id: item.id, role: "assistant", messages: [item] });
      } else {
        activity.push(item);
      }
    }
    flushActivity();
    assistantTurn = [];
  };

  for (const item of items) {
    if (item.kind === "message" && item.role === "user") {
      flushAssistantTurn();
      const event = parseSubagentCompletionEvent(item.text);
      if (event) {
        rows.push({ kind: "subagentEvent", id: item.id, items: event });
        continue;
      }
      const watched = parseWatcherEvent(item.text);
      if (watched) {
        rows.push({ kind: "watcherEvent", id: item.id, event: watched });
        continue;
      }
      const created = botKickoffName(item.text);
      if (created !== undefined) {
        rows.push({ kind: "botCreated", id: item.id, name: created });
        continue;
      }
      const sender = attributedMessage(item.text)?.sender;
      const previous = rows.at(-1);
      if (previous?.kind === "messages" && previous.role === "user" && sameSender(previous.sender, sender)) {
        rows[rows.length - 1] = { ...previous, messages: [...previous.messages, item] };
      } else {
        rows.push({ kind: "messages", id: item.id, role: "user", messages: [item], ...(sender ? { sender } : {}) });
      }
      continue;
    }
    if (item.kind === "compaction") {
      flushAssistantTurn();
      rows.push({ kind: "compaction", id: item.id, item });
      continue;
    }
    if (item.kind === "call") {
      flushAssistantTurn();
      rows.push({ kind: "call", id: item.id, item });
      continue;
    }
    assistantTurn.push(item);
  }
  flushAssistantTurn();
  return rows;
}

export function activityLabel(items: readonly ChatActivity[], streaming: boolean): string {
  const tools = items.filter((item): item is Extract<TranscriptItem, { kind: "tool" }> => item.kind === "tool");
  const running = items.findLast(
    (item) => item.kind === "tool" && (item.status ?? "running") === "running",
  );
  if (running?.kind === "tool" && tools.length === 1) return `${running.name}${streaming ? "…" : ""}`;
  if (running?.kind === "tool" && tools.length > 1) return `Ran ${tools.length} commands${streaming ? "…" : ""}`;
  if (tools.length > 0) {
    const edited = tools.filter((item) => /^(apply_patch|edit|write|file_write)$/i.test(item.name)).length;
    const commands = `Ran ${tools.length} ${tools.length === 1 ? "command" : "commands"}`;
    return edited > 0 ? `${commands}, edited ${edited} ${edited === 1 ? "file" : "files"}` : commands;
  }
  if (items.some((item) => item.kind === "thinking")) return streaming ? "Thinking…" : "Reasoning";
  return "Run details";
}

/** Longest memory failure reason the working indicator shows before it ellipsizes. */
const MEMORY_ERROR_CHARS = 90;

/** What a running tool call is doing, by its name; undefined for a name HUI has no words for. */
function toolWorkingLabel(name: string): string | undefined {
  const normalized = name.toLocaleLowerCase().replace(/[\s-]+/g, "_");
  if (/^(read|read_file|file_read|glob|grep|find|search|list|ls)(_|$)/u.test(normalized)) return "Reading files…";
  if (/^(write|write_file|file_write|edit|apply_patch)(_|$)/u.test(normalized)) return "Editing files…";
  if (/^(bash|shell|exec|run_command|command|terminal|npm|pnpm|yarn|test)(_|$)/u.test(normalized)) return "Running command…";
  if (/^git(_|$)/u.test(normalized)) return "Checking git…";
  return undefined;
}

/** Which of the working indicator's phases a transcript is in, in the order `workingStatus` tries them. */
export type WorkingPhase = "tool" | "memory-failing" | "memory" | "writing" | "thinking" | "working";

/** What the working indicator says: its phase and the short user-facing description of it. */
export type WorkingStatus = { phase: WorkingPhase; label: string };

/** The transient working indicator: its phase, and the short user-facing description of it. A tool call still running is
 * what the turn is doing, so it wins over the memory's state; otherwise that state, or the transcript's last item,
 * describes it. */
export function workingStatus(items: readonly TranscriptItem[], memory?: BotMemoryStatus): WorkingStatus {
  const latest = items.at(-1);
  const running = latest?.kind === "tool" && (latest.status ?? "running") === "running" ? toolWorkingLabel(latest.name) : undefined;
  if (running) return { phase: "tool", label: running };
  if (memory?.failing) {
    const reason = memory.failing.error.replace(/\s+/gu, " ").trim();
    const label = reason.length > MEMORY_ERROR_CHARS ? `${reason.slice(0, MEMORY_ERROR_CHARS).trimEnd()}…` : reason;
    return { phase: "memory-failing", label: `Memory summaries retrying: ${label}` };
  }
  if (memory?.waiting) {
    const total = memory.built + memory.pending;
    return { phase: "memory", label: memory.pending > 0 ? `Summarizing memory… ${memory.built} of ${total} summaries` : "Summarizing memory…" };
  }
  if (latest?.kind === "message" && latest.role === "assistant") return { phase: "writing", label: "Writing response…" };
  if (latest?.kind === "thinking") return { phase: "thinking", label: "Thinking…" };
  return { phase: "working", label: "Working…" };
}

/** The working indicator's label alone; `workingStatus` adds the phase that produced it. */
export function workingLabel(items: readonly TranscriptItem[], memory?: BotMemoryStatus): string {
  return workingStatus(items, memory).label;
}

/** Whether the working indicator would only repeat what the chat already draws: a live activity trail as the newest
 * row carries its own `Thinking…`/`Working…` line, so the separate indicator beside it would say the same words
 * twice. A writing or memory phase still gets the indicator — the trail says nothing about either. */
export function workingIndicatorRedundant(status: WorkingStatus, lastRowIsLiveTrail: boolean): boolean {
  if (!lastRowIsLiveTrail) return false;
  return status.phase === "tool" || status.phase === "thinking" || status.phase === "working";
}

/** Where the chat shows its live browser preview: the index of the activity row
 * holding the conversation's latest `browser` call (an index, since tool call
 * ids and so row ids can repeat across turns). `pending` while that call runs;
 * `currentTurn` while no later prompt started another turn. */
export const TRANSCRIPT_WINDOW_ROWS = 50;

export function transcriptWindowStart(rowCount: number, heldStart?: number): number {
  return Math.min(heldStart ?? Number.POSITIVE_INFINITY, Math.max(0, rowCount - TRANSCRIPT_WINDOW_ROWS));
}

export function rowOfMessage(rows: readonly ChatProjectionRow[], messageId: string): number {
  return rows.findIndex((row) => row.kind === "messages" && row.messages.some((message) => message.id === messageId));
}

export function browserPreviewRow(rows: readonly ChatProjectionRow[]): { index: number; pending: boolean; currentTurn: boolean } | undefined {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.kind !== "activity") continue;
    const call = row.items.findLast((item) => item.kind === "tool" && item.name === "browser");
    if (call?.kind !== "tool") continue;
    const currentTurn = !rows.slice(index + 1).some((later) => later.kind === "subagentEvent" || later.kind === "watcherEvent" || (later.kind === "messages" && later.role === "user"));
    return { index, pending: (call.status ?? "running") === "running", currentTurn };
  }
  return undefined;
}

export type QuestionnaireSummary = QuestionnaireResult & { asked: readonly QuestionnaireQuestion[] };

/** An ended `ask_user_question` call, kept in sight like the card it replaced: what the operator chose, or, when
 * nobody answered in time, what was asked. A running or failed one stays an ordinary tool row. */
export function questionnaireSummary(items: readonly ChatActivity[]): QuestionnaireSummary | undefined {
  const item = items.length === 1 ? items[0] : undefined;
  if (item?.kind !== "tool" || item.name !== "ask_user_question" || item.status !== "succeeded") return undefined;
  const details = item.details as Partial<QuestionnaireResult> | undefined;
  // Only HUI's own result: a PI extension's call of the same name (older transcripts) has another shape.
  const answers = details?.answers;
  if (!Array.isArray(answers) || !answers.every((answer) => typeof answer?.header === "string" && Array.isArray(answer.selected))) return undefined;
  if (details?.timedOut !== true) return { cancelled: details?.cancelled === true, answers, asked: [] };
  // The call's own input as the model wrote it, before PI's argument conversion took a lone question for a list of one.
  const raw = (item.args as { questions?: unknown } | undefined)?.questions;
  const asked = [raw ?? []].flat().filter((question): question is QuestionnaireQuestion => Array.isArray((question as Partial<QuestionnaireQuestion> | null)?.options));
  return { cancelled: true, answers: [], timedOut: true, timeoutMinutes: details.timeoutMinutes, asked };
}
