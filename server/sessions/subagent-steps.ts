/**
 * What a helper's steps say: one plain-words row per tool call a child's Agent Monitor card draws (its tool, kind,
 * mark, label, detail, output preview and state), with the caps that keep a card small.
 *
 * The wording mirrors the chat's own tool rows (`src/views/chat/tool-call-group.ts`): the browser draws a parent's
 * calls and a child's steps with the same verbs, and nothing here is shared with `src/` — the server keeps its own
 * copy, like the other tool-family lists. Pure projection: the transcript and the live monitor both build their steps
 * here, so a seeded card and a running one cannot disagree.
 */
import type { TranscriptEntry } from "../runtimes/types.ts";

/** How a step is doing: the call in flight, settled, or failed. */
export type SubagentStepState = "running" | "done" | "failed";

/** What a step counts as, for the card's own grouping and mark. */
export type SubagentStepKind = "read" | "search" | "edit" | "run" | "think" | "web" | "other";

/** One tool call of a child as its Agent Monitor card draws it. Everything is bounded: a card is small on a phone. */
export type SubagentStep = {
  id: string;
  /** The raw tool name (`bash`, `read_file`, `fixture_echo`). */
  tool: string;
  kind: SubagentStepKind;
  /** The CLI binary a command runs (`gh`, `npm`), or the lowercased tool name otherwise. */
  mark?: string;
  /** One line: "Reading foo.ts" while it runs, "Read foo.ts" once it settled. */
  label: string;
  /** What it touched: the path, the whole command, the pattern, the url or the browser action. */
  detail?: string;
  /** A one-line preview of what came back. */
  output?: string;
  state: SubagentStepState;
  /** Epoch milliseconds the call started, when known. */
  startedAt?: number;
  /** How long the call took in milliseconds, once it finished and the time is known. */
  tookMs?: number;
};

/** The newest steps one card carries. */
export const MAX_SUBAGENT_STEPS = 8;
const MAX_LABEL_CHARS = 80;
const MAX_DETAIL_CHARS = 160;
const MAX_OUTPUT_CHARS = 200;
const MAX_TOOL_CHARS = 48;
const MAX_MARK_CHARS = 32;

const READ_TOOLS: ReadonlySet<string> = new Set(["read", "read_file", "readfile", "notebookread", "notebook_read"]);
const EDIT_TOOLS: ReadonlySet<string> = new Set(["edit", "edit_file", "apply_patch", "multiedit", "multi_edit"]);
const WRITE_TOOLS: ReadonlySet<string> = new Set(["write", "write_file", "create_file", "file_write"]);
const SEARCH_TOOLS: ReadonlySet<string> = new Set(["grep", "glob", "find", "search", "code_search", "ripgrep", "rg", "search_chat"]);
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["bash", "shell", "exec", "run_command", "run_terminal_cmd", "command", "terminal"]);
const FETCH_TOOLS: ReadonlySet<string> = new Set(["web_fetch", "webfetch", "fetch"]);
const WEB_SEARCH_TOOLS: ReadonlySet<string> = new Set(["web_search", "websearch"]);
const THINK_TOOLS: ReadonlySet<string> = new Set(["think", "thinking"]);
const PATH_KEYS = ["path", "file_path", "filePath", "file", "filepath", "filename", "notebook_path"];

/** Leading wrappers a command may carry before its program, with the options they take a value for. */
const COMMAND_WRAPPERS: ReadonlySet<string> = new Set(["sudo", "time", "env", "command", "nohup", "nice", "stdbuf"]);
const WRAPPER_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  sudo: new Set(["-u", "-g", "-C", "-h", "-p"]),
  nice: new Set(["-n"]),
  env: new Set(["-u", "-C", "-S"]),
  stdbuf: new Set(["-i", "-o", "-e"]),
};
const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(["npx", "bunx"]);
/** Shell builtins that only set up the command that follows. */
const SHELL_SETUP: ReadonlySet<string> = new Set(["cd", "export", "set", "source", "."]);

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** One line, no run of spaces, at most `max` characters including its ellipsis. A surrogate pair at the edge stays
 * whole. */
function clip(value: string, max: number): string {
  const oneLine = value.replace(/\s+/gu, " ").trim();
  if (oneLine.length <= max) return oneLine;
  const cut = max - 1;
  const end = /[\uD800-\uDBFF]/.test(oneLine[cut - 1] ?? "") && /[\uDC00-\uDFFF]/.test(oneLine[cut] ?? "") ? cut - 1 : cut;
  return `${oneLine.slice(0, end).trimEnd()}…`;
}

/** A tool's output as a card previews it: one line, at most 200 characters, and nothing for an empty answer. */
export function outputPreview(output: string | undefined): string | undefined {
  return output ? clip(output, MAX_OUTPUT_CHARS) || undefined : undefined;
}

function argRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
}

function stringArg(args: unknown, ...keys: string[]): string {
  const record = argRecord(args);
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** The file a read, edit or write names, without its directories: what a row's label says, while the detail keeps
 * the path as the tool was given it. */
function fileName(args: unknown): string {
  const path = stringArg(args, ...PATH_KEYS);
  if (!path) return "";
  const normalized = path.replace(/\\/gu, "/").replace(/\/+$/u, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || path;
}

/** A url's host without `www.`: what a fetch or a browser step is about. A malformed value names no host rather than
 * failing the step. */
function hostOf(url: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/iu.test(url) ? url : `https://${url}`).hostname.replace(/^www\./u, "");
  } catch {
    return "";
  }
}

/** The program a shell command runs: `FOO=bar` assignments, wrappers and a path are stripped, `npx foo` reports
 * `foo`, and a segment that only sets the shell up (`cd`, `export`) is skipped for the one that does the work. */
export function commandBinary(command: string): string {
  for (const segment of command.split(/&&|\|\||;|\n/u)) {
    const tokens = segment.trim().split(/\s+/u).filter(Boolean);
    while (tokens.length) {
      const token = tokens[0]!;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) { tokens.shift(); continue; }
      // `sudo -u user`, `env -i`, `nice -n 5`: the wrapper and its own options are not the program.
      if (COMMAND_WRAPPERS.has(token)) {
        const withValue = WRAPPER_VALUE_OPTIONS[token];
        tokens.shift();
        while (tokens.length && tokens[0]!.startsWith("-")) {
          const option = tokens.shift()!;
          if (withValue?.has(option)) tokens.shift();
        }
        continue;
      }
      break;
    }
    const binary = (tokens[0] ?? "").replace(/^.*[/\\]/u, "").replace(/\.(?:exe|cmd)$/iu, "");
    if (!binary || SHELL_SETUP.has(binary)) continue;
    if (PACKAGE_RUNNERS.has(binary)) {
      const program = tokens.slice(1).find((token) => !token.startsWith("-"));
      if (program) return program.replace(/^.*[/\\]/u, "");
    }
    return binary;
  }
  return "";
}

export function stepKind(name: string): SubagentStepKind {
  const key = name.trim().toLowerCase();
  if (READ_TOOLS.has(key)) return "read";
  if (EDIT_TOOLS.has(key) || WRITE_TOOLS.has(key)) return "edit";
  if (SEARCH_TOOLS.has(key)) return "search";
  if (COMMAND_TOOLS.has(key) || key === "codemode") return "run";
  if (FETCH_TOOLS.has(key) || WEB_SEARCH_TOOLS.has(key) || key === "browser") return "web";
  if (THINK_TOOLS.has(key)) return "think";
  return "other";
}

type Phrasing = { mark: string; running: string; done: string; detail?: string };

/** The row's words in both tenses, its mark and what it touched. A call whose arguments name nothing the phrasing
 * needs falls back to its own readable name, as the chat's rows do. */
function phrasing(name: string, args: unknown): Phrasing {
  const key = name.trim().toLowerCase();
  const file = fileName(args);
  const path = stringArg(args, ...PATH_KEYS);
  if (READ_TOOLS.has(key) && file) {
    return { mark: key, running: `Reading ${file}`, done: `Read ${file}`, ...(path ? { detail: path } : {}) };
  }
  if ((EDIT_TOOLS.has(key) || WRITE_TOOLS.has(key)) && file) {
    const [running, done] = WRITE_TOOLS.has(key) ? ["Writing", "Wrote"] : ["Editing", "Edited"];
    return { mark: key, running: `${running} ${file}`, done: `${done} ${file}`, ...(path ? { detail: path } : {}) };
  }
  if (COMMAND_TOOLS.has(key)) {
    const command = stringArg(args, "command");
    if (command) {
      const shown = clip(command, 60);
      return { mark: commandBinary(command) || key, running: `Running ${shown}`, done: `Ran ${shown}`, detail: command };
    }
  }
  if (SEARCH_TOOLS.has(key)) {
    const pattern = stringArg(args, "pattern", "query", "glob", "expression");
    if (pattern) {
      const shown = clip(pattern, 44);
      return { mark: key, running: `Searching for ${shown}`, done: `Searched for ${shown}`, detail: pattern };
    }
  }
  if (FETCH_TOOLS.has(key)) {
    const url = stringArg(args, "url", "href");
    const host = url ? hostOf(url) : "";
    if (host) return { mark: key, running: `Fetching ${host}`, done: `Fetched ${host}`, detail: url };
  }
  if (WEB_SEARCH_TOOLS.has(key)) {
    const query = stringArg(args, "query", "q");
    if (query) {
      const shown = clip(query, 40);
      return {
        mark: key,
        running: `Searching the web for “${shown}”`,
        done: `Searched the web for “${shown}”`,
        detail: query,
      };
    }
  }
  if (key === "codemode") return { mark: key, running: "Running a codemode script", done: "Ran a codemode script" };
  if (key === "browser") {
    const action = stringArg(args, "action");
    const url = stringArg(args, "url", "href");
    const detail = [action, url].filter(Boolean).join(" ");
    if (action === "open" || action === "navigate") {
      const host = url ? hostOf(url) : "";
      if (host) {
        return {
          mark: key, running: `Opening ${host}`, done: `Opened ${host}`, ...(detail ? { detail } : {}),
        };
      }
    }
    // `act` names a page element the card should not paraphrase: the row says a page was touched.
    if (action === "act") {
      return { mark: key, running: "Acting on the page", done: "Acted on the page", ...(detail ? { detail } : {}) };
    }
    return { mark: key, running: "Using the browser", done: "Used the browser", ...(detail ? { detail } : {}) };
  }
  const readable = name.trim().replace(/[_-]+/gu, " ").trim() || key;
  return { mark: key, running: `Using ${readable}`, done: `Used ${readable}` };
}

/** What builds a step: the tool call as the transcript or the runtime reported it, how it is doing, and the timing
 * the caller knows. A step never carries more than its caps allow. */
export type SubagentStepInput = {
  id: string;
  name: string;
  args?: unknown;
  output?: string;
  failed?: boolean;
  state: SubagentStepState;
  startedAt?: number;
  tookMs?: number;
};

/** One step from a tool call: the tense follows `state`, and the output preview is one line of at most 200
 * characters. Absent facts stay absent rather than becoming empty strings or zeroes. */
export function buildStep(input: SubagentStepInput): SubagentStep {
  const said = phrasing(input.name, input.args);
  const tool = clip(input.name.trim(), MAX_TOOL_CHARS) || "tool";
  const mark = said.mark ? clip(said.mark, MAX_MARK_CHARS) : "";
  const detail = said.detail ? clip(said.detail, MAX_DETAIL_CHARS) : "";
  const output = outputPreview(input.output) ?? "";
  const startedAt = finite(input.startedAt);
  const tookMs = finite(input.tookMs);
  return {
    id: input.id,
    tool,
    kind: stepKind(tool),
    ...(mark ? { mark } : {}),
    label: clip(input.state === "running" ? said.running : said.done, MAX_LABEL_CHARS),
    ...(detail ? { detail } : {}),
    ...(output ? { output } : {}),
    state: input.state,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(tookMs !== undefined ? { tookMs: Math.max(0, Math.round(tookMs)) } : {}),
  };
}

/** The newest steps a card keeps, oldest first. */
export function capSteps(steps: readonly SubagentStep[]): SubagentStep[] {
  return steps.length <= MAX_SUBAGENT_STEPS ? [...steps] : steps.slice(-MAX_SUBAGENT_STEPS);
}

/** How long a finished tool call took: its own measurement when it has one, else the gap between its timestamps. */
function measuredTookMs(metrics: { timestamp?: unknown; completedAt?: unknown; durationMs?: unknown }): number | undefined {
  const durationMs = finite(metrics.durationMs);
  if (durationMs !== undefined) return durationMs;
  const startedAt = finite(metrics.timestamp);
  const completedAt = finite(metrics.completedAt);
  return startedAt !== undefined && completedAt !== undefined && completedAt >= startedAt
    ? completedAt - startedAt
    : undefined;
}

/** What a child's transcript already proves about its steps, for the first paint of a fresh monitor. A call is
 * running only while the child is: the newest tool entry of an active child that reported neither an outcome nor a
 * failure is the one still in flight. */
export function stepsFromTranscript(entries: readonly TranscriptEntry[], active: boolean): SubagentStep[] {
  const calls = entries.filter((entry) => entry.kind === "tool");
  const newest = calls.length - 1;
  const steps = calls.map((entry, index) => {
    const metrics = entry.metrics ?? {};
    const startedAt = finite(metrics.timestamp);
    const running = index === newest && active && entry.failed === undefined && entry.output === undefined;
    const state: SubagentStepState = entry.failed === true ? "failed" : running ? "running" : "done";
    const tookMs = state === "running" ? undefined : measuredTookMs(metrics);
    return buildStep({
      id: entry.id,
      name: entry.name,
      ...(entry.args !== undefined ? { args: entry.args } : {}),
      ...(entry.output !== undefined ? { output: entry.output } : {}),
      ...(entry.failed !== undefined ? { failed: entry.failed } : {}),
      state,
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(tookMs !== undefined ? { tookMs } : {}),
    });
  });
  return capSteps(steps);
}
