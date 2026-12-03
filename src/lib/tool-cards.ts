/**
 * What the chat's read, command and codemode tool cards show, worked out from a tool call: the file a read names, the
 * command a shell call runs, a codemode script's calls and outcome, and how long a finished call took. Pure, so the
 * web's cards (`src/views/chat/*-tool-card.ts`) and `chat-rows.ts` read tool calls the same way.
 */
import type { TranscriptItem } from "../api/sessions.ts";
import { elapsedLabel } from "./message-metadata.ts";
import { stripShellPreamble } from "./tool-shell-display.ts";

type Tool = Extract<TranscriptItem, { kind: "tool" }>;

const READ_TOOLS = ["read", "read_file", "readfile", "notebookread", "notebook_read"];
/** Tools whose path argument names the one file they change. */
const FILE_TOOLS = [...READ_TOOLS, "edit", "edit_file", "multiedit", "multi_edit", "write", "write_file", "create_file", "notebookedit", "notebook_edit"];
const PATH_KEYS = ["path", "file_path", "filePath", "file", "filepath", "filename", "notebook_path"];

function toolArgs(item: Tool): Record<string, unknown> | null {
  return item.args && typeof item.args === "object" && !Array.isArray(item.args) ? item.args as Record<string, unknown> : null;
}

/** What the `summarize` tool read, as its chat card draws it. The extracted words stay in the tool result; the card
 * carries the source, its measurements and the opening of the text. */
export type SummarizeView = {
  kind: "youtube" | "article" | "podcast" | "text";
  title: string;
  url: string;
  author?: string;
  publishedAt?: string;
  durationSeconds?: number;
  language?: string;
  textSource: string;
  wordCount: number;
  totalChars: number;
  truncated: boolean;
  nextStartSeconds?: number;
  chapters: { startSeconds: number; title: string }[];
  preview: string;
};

const SUMMARIZE_KINDS = new Set(["youtube", "article", "podcast", "text"]);

function textField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The summarize tool's details, or null for every other tool and for a transcript without them (a call still running). */
export function summarizePresentation(item: Tool): SummarizeView | null {
  if (item.name.trim().toLowerCase() !== "summarize") return null;
  const details = item.details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return null;
  const source = details as Record<string, unknown>;
  const title = textField(source["title"]);
  const url = textField(source["url"]);
  const kind = typeof source["kind"] === "string" && SUMMARIZE_KINDS.has(source["kind"]) ? source["kind"] as SummarizeView["kind"] : "text";
  if (!title || !url) return null;
  return {
    kind,
    title,
    url: textField(source["finalUrl"]) ?? url,
    ...(textField(source["author"]) ? { author: textField(source["author"])! } : {}),
    ...(textField(source["publishedAt"]) ? { publishedAt: textField(source["publishedAt"])! } : {}),
    ...(numberField(source["durationSeconds"]) !== undefined ? { durationSeconds: numberField(source["durationSeconds"])! } : {}),
    ...(textField(source["language"]) ? { language: textField(source["language"])! } : {}),
    textSource: textField(source["textSource"]) ?? "",
    wordCount: numberField(source["wordCount"]) ?? 0,
    totalChars: numberField(source["totalChars"]) ?? 0,
    truncated: source["truncated"] === true,
    ...(numberField(source["nextStartSeconds"]) !== undefined ? { nextStartSeconds: numberField(source["nextStartSeconds"])! } : {}),
    chapters: Array.isArray(source["chapters"])
      ? source["chapters"].flatMap((chapter) => {
        const entry = chapter as Record<string, unknown>;
        const start = numberField(entry?.["startSeconds"]);
        const label = textField(entry?.["title"]);
        return start !== undefined && label ? [{ startSeconds: start, title: label }] : [];
      })
      : [],
    preview: textField(source["preview"]) ?? "",
  };
}

/** `2186` as `36:26`: the clock a video card shows for its length and chapter times. */
export function clockDuration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  const rest = whole % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}` : `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** `5412` as `5,412`. */
export function groupedCount(value: number): string {
  return String(Math.max(0, Math.round(value))).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

/** The file a read, edit or write tool call names, as the agent passed it. */
export function toolFilePath(item: Tool): string | undefined {
  if (!FILE_TOOLS.includes(item.name.trim().toLowerCase())) return undefined;
  const args = toolArgs(item);
  return PATH_KEYS.map((key) => args?.[key]).find((value): value is string => typeof value === "string" && !!value.trim());
}

export function readToolPresentation(item: Tool) {
  if (!READ_TOOLS.includes(item.name.trim().toLowerCase())) return null;
  const args = toolArgs(item);
  const path = toolFilePath(item);
  if (!path) return null;
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const target = normalized.slice(normalized.lastIndexOf("/") + 1) || path;
  const shortPath = path.replace(/^\/(?:Users|home)\/[^/]+(\/|$)/, "~$1").replace(/^C:\\Users\\[^\\]+(\\|$)/i, "~$1");
  // These are the exact row-summarized fields in upstream tool content.
  const summarizedKeys = new Set(["path", "file_path", "filePath", "notebook_path"]);
  const extras = Object.entries(args ?? {}).filter(([key]) => !summarizedKeys.has(key));
  return { target, path, shortPath, detail: `from ${shortPath}`, extras };
}

/** What a read card's body shows: the tool's output, or a note when a failed read returned none. */
export function readToolOutput(item: Tool): string {
  return item.output?.trim() ? item.output : item.failed || item.status === "failed" ? "No output — tool failed." : "";
}

export function printable(value: unknown): string {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

export function displayToolValue(value: unknown): string {
  const text = typeof value === "string" ? value : value === null || value === undefined ? String(value)
    : typeof value === "object" ? JSON.stringify(value) : String(value);
  // Avoid cutting a UTF-16 surrogate pair, as in the upstream display helper.
  const end = text.length > 400 && /[\uD800-\uDBFF]/.test(text[399] ?? "") && /[\uDC00-\uDFFF]/.test(text[400] ?? "") ? 399 : 400;
  return text.slice(0, end);
}

type CommandToolView = { command: string; preview: string; extras: [string, unknown][] };

// Every render of the transcript asks for each tool row's view, and parsing
// the shell for its preview costs ~12 ms per render on a long session.
// Transcript items are replaced, never mutated, so one parse per item holds.
const commandViews = new WeakMap<Tool, CommandToolView | null>();

export function commandToolPresentation(item: Tool): CommandToolView | null {
  let view = commandViews.get(item);
  if (view === undefined) commandViews.set(item, view = presentCommandTool(item));
  return view;
}

function presentCommandTool(item: Tool): CommandToolView | null {
  const args = item.args && typeof item.args === "object" && !Array.isArray(item.args) ? item.args as Record<string, unknown> : null;
  if (!args || typeof args.command !== "string" || !args.command.trim()) return null;
  const namedCommand = ["bash", "exec", "shell", "run_command", "run_terminal_cmd"].includes(item.name.trim().toLowerCase());
  if (!namedCommand && Object.keys(args).length > 3) return null;
  // Original tool-call-view wrapper normalization is display-only.
  const source = args.command;
  const match = source.match(/^\s*(?:\/(?:usr\/)?bin\/)?(?:ba|z|da)?sh\s+-l?c\s+(['"])([\s\S]+)\1\s*$/);
  const command = match?.[2] ?? source;
  const preview = (stripShellPreamble(command).command || command).replace(/\s+/gu, " ").trim();
  const end = /[\uD800-\uDBFF]/.test(preview[199] ?? "") && /[\uDC00-\uDFFF]/.test(preview[200] ?? "") ? 199 : 200;
  return { command, preview: preview.slice(0, end), extras: Object.entries(args).filter(([key]) => key !== "command") };
}

export type CodemodeCall = { name: string; args: string; status: "running" | "ok" | "error" | "cancelled"; durationMs?: number; error?: string };
export type CodemodeView = {
  code: string;
  calls: CodemodeCall[];
  /** The tools called, in first-call order: `read ×3, bash`. */
  tools: string;
  state: "running" | "completed" | "failed";
  failedCalls: number;
  /** What the model got, without the "Script completed / Wall time / Output:" header. */
  output: string;
  wallSeconds?: string;
  fullOutputPath?: string;
};

const STATUSES = new Set(["running", "ok", "error", "cancelled"]);
const HEADER = /^Script (completed|failed)\nWall time ([\d.]+) seconds\nOutput:\n?/u;

function isCall(value: unknown): value is CodemodeCall {
  const call = value as Partial<CodemodeCall> | null;
  return typeof call?.name === "string" && STATUSES.has(call.status as string);
}

/** Transcript items are replaced, never mutated: one view per item. */
const codemodeViews = new WeakMap<Tool, CodemodeView | null>();

export function codemodeToolPresentation(item: Tool): CodemodeView | null {
  let view = codemodeViews.get(item);
  if (view === undefined) codemodeViews.set(item, view = presentCodemode(item));
  return view;
}

function presentCodemode(item: Tool): CodemodeView | null {
  const code = (item.args as { code?: unknown } | undefined)?.code;
  if (item.name !== "codemode" || typeof code !== "string") return null;
  const details = (item.details ?? {}) as { calls?: unknown; fullOutputPath?: unknown };
  const calls = Array.isArray(details.calls) ? details.calls.filter(isCall) : [];
  const counts = new Map<string, number>();
  for (const call of calls) counts.set(call.name, (counts.get(call.name) ?? 0) + 1);
  const named = [...counts].map(([name, count]) => count > 1 ? `${name} ×${count}` : name);
  const header = HEADER.exec(item.output ?? "");
  const running = (item.status ?? "running") === "running";
  return {
    code,
    calls,
    tools: named.length > 4 ? `${named.slice(0, 4).join(", ")} +${named.length - 4} more` : named.join(", "),
    state: running ? "running" : item.failed || item.status === "failed" || header?.[1] === "failed" ? "failed" : "completed",
    failedCalls: calls.filter((call) => call.status === "error").length,
    output: (header ? item.output!.slice(header[0].length) : item.output ?? "").replace(/\n+$/u, ""),
    ...(header ? { wallSeconds: header[2]! } : {}),
    ...(typeof details.fullOutputPath === "string" ? { fullOutputPath: details.fullOutputPath } : {}),
  };
}

export function formatCallDuration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`;
}

/**
 * How long the gateway measured the tool itself taking, worded as the message footer words a call's duration
 * (" in 87 ms"), or nothing while it runs or when the gateway reported no timing.
 */
export function toolTiming(item: Tool): string {
  const duration = item.metrics?.durationMs;
  if (duration === undefined || (item.status ?? "running") === "running") return "";
  return ` in ${elapsedLabel(duration)}`;
}

/** The outcome line of a read or command card: what happened, and how long it took. */
export function toolCardOutcome(item: Tool): string {
  const running = (item.status ?? "running") === "running";
  const failed = item.failed || item.status === "failed";
  return `${failed ? "failed" : running ? "Running" : "Completed"}${toolTiming(item)}`;
}

/** The row's line after the name: the tools the script called. Its badge says what failed. */
export function codemodeSummary(view: CodemodeView): string {
  if (!view.calls.length) return view.state === "running" ? "Starting…" : "no tool calls";
  return view.state === "running" ? `${view.tools}…` : view.tools;
}

export function codemodeOutcome(view: CodemodeView): string {
  const calls = view.calls.length;
  const cancelled = view.calls.filter((call) => call.status === "cancelled").length;
  const parts = [`${calls} call${calls === 1 ? "" : "s"}`, ...(view.failedCalls ? [`${view.failedCalls} failed`] : []), ...(cancelled ? [`${cancelled} cancelled`] : [])].join(", ");
  if (view.state === "running") return `Running · ${parts} so far`;
  const time = view.wallSeconds ? ` ${view.state === "failed" ? "after" : "in"} ${view.wallSeconds}s` : "";
  return `${view.state === "failed" ? "Failed" : "Completed"}${time} · ${parts}`;
}
