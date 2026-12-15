/**
 * One card for a run of consecutive tool calls inside an activity trail, drawn exactly as the base app draws it: a mark
 * stack and a live "Using N tools" header that settles to "Used N tools", over one row per call with the call in plain
 * words, its result size and measured duration, and its status. Opening a row draws that tool's own card body (read,
 * command or codemode), so a call's detail keeps living where it already did; a call without a card of its own draws
 * the generic body's Input and Output blocks, whose coloured JSON, per-section copy buttons and capped code block are
 * adapted from affectUI's Tool Call Card. The chips the calls prove (their file, pull requests, issues and sessions)
 * belong to the trail's summary through `renderToolChips`, so a closed fold still says what it touched. Presentation
 * only: the transcript owns the order and the data, the trail owns the outer fold, and a call without a known phrasing
 * falls back to its name.
 */
import { html, nothing, type TemplateResult } from "lit";
import { brandMarks, icons } from "../../lib/icons.ts";
import { activityDuration, toolReferenceLabel, toolReferences, type ToolReference } from "../../lib/activity-trail.ts";
import { foldClosed } from "../../lib/fold-motion.ts";
import {
  COMMAND_TOOLS, EDIT_TOOLS, FETCH_TOOLS, READ_TOOLS, SEARCH_TOOLS, WEB_SEARCH_TOOLS, WRITE_TOOLS,
  type ToolItem,
} from "../../lib/tool-kinds.ts";
import { readToolPresentation, commandToolPresentation, codemodeToolPresentation, toolFilePath } from "../../lib/tool-cards.ts";
import { toolDisplayValue } from "../../lib/json-display.ts";
import "../../components/tool-code-block.ts";
import { renderReadToolBody, renderToolFileReference } from "./read-tool-card.ts";
import { renderCommandToolBody } from "./command-tool-card.ts";
import { renderCodemodeToolBody } from "./codemode-tool-card.ts";
import "../../components/session-ref.ts";

export type { ToolItem };

/** Where the gateway serves a user's icon files (server/tool-icons.ts). The browser only builds the URL; it never
 * reads a path, and an unset or unknown file falls back to the next mark. */
const TOOL_ICON_BASE = "/__hui/tool-icons/";

function toolArgs(item: ToolItem): Record<string, unknown> {
  return item.args && typeof item.args === "object" && !Array.isArray(item.args) ? item.args as Record<string, unknown> : {};
}

function stringArg(item: ToolItem, ...keys: string[]): string {
  const args = toolArgs(item);
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** One line of the model's own words, clipped so a long command never pushes the row's meta away. */
function clip(text: string, max = 68): string {
  const oneLine = text.replace(/\s+/gu, " ").trim();
  if (oneLine.length <= max) return oneLine;
  const end = /[\uD800-\uDBFF]/.test(oneLine[max - 1] ?? "") && /[\uDC00-\uDFFF]/.test(oneLine[max] ?? "") ? max - 1 : max;
  return `${oneLine.slice(0, end).trimEnd()}…`;
}

function fileName(item: ToolItem): string {
  const path = toolFilePath(item);
  if (!path) return stringArg(item, "path", "file_path", "file", "filename");
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/u, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || path;
}

/** What the row says, in the tense its status calls for: `done` once it settled, `running` while it works. */
export function toolCallLabel(item: ToolItem): { done: string; running: string } {
  const name = item.name.trim().toLowerCase();
  const target = fileName(item);
  if (READ_TOOLS.has(name) && target) return { done: `Read ${target}`, running: `Reading ${target}` };
  if ((EDIT_TOOLS.has(name) || WRITE_TOOLS.has(name)) && target) {
    const [done, running] = WRITE_TOOLS.has(name) ? ["Wrote", "Writing"] : ["Edited", "Editing"];
    return { done: `${done} ${target}`, running: `${running} ${target}` };
  }
  if (COMMAND_TOOLS.has(name)) {
    const command = commandToolPresentation(item)?.preview ?? stringArg(item, "command");
    if (command) return { done: `Ran ${clip(command, 60)}`, running: `Running ${clip(command, 60)}` };
  }
  if (SEARCH_TOOLS.has(name)) {
    const pattern = stringArg(item, "pattern", "query", "glob", "expression");
    if (pattern) return { done: `Searched for ${clip(pattern, 44)}`, running: `Searching for ${clip(pattern, 44)}` };
  }
  if (FETCH_TOOLS.has(name)) {
    const url = stringArg(item, "url", "href");
    const host = url ? new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./u, "") : "";
    if (host) return { done: `Fetched ${host}`, running: `Fetching ${host}` };
  }
  if (WEB_SEARCH_TOOLS.has(name)) {
    const query = stringArg(item, "query", "q");
    if (query) return { done: `Searched the web for “${clip(query, 40)}”`, running: `Searching the web for “${clip(query, 40)}”` };
  }
  if (name === "codemode") return { done: "Ran a codemode script", running: "Running a codemode script" };
  if (name === "browser") {
    const action = stringArg(item, "action");
    if (action === "open" || action === "navigate") {
      const url = stringArg(item, "url");
      const shown = url ? new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./u, "") : "";
      if (shown) return { done: `Opened ${shown}`, running: `Opening ${shown}` };
    }
    // `act` names a page element the transcript should not paraphrase: the row says a page was touched.
    if (action === "act") return { done: "Acted on the page", running: "Acting on the page" };
    return { done: "Used the browser", running: "Using the browser" };
  }
  const readable = item.name.replace(/[_-]+/gu, " ").trim();
  return { done: `Used ${readable}`, running: `Using ${readable}` };
}

/** The one call a live trail names: its own sentence in the tense its status calls for, by the row's own rule. */
export function currentCallLabel(item: ToolItem): string {
  const label = toolCallLabel(item);
  return (item.status ?? "running") === "running" ? label.running : label.done;
}

/** The quiet result size before the status: how many lines, matches or rows came back. Only what the output itself
 * proves; an unknown tool gets none rather than a guess. */
export function toolCallMeta(item: ToolItem): string | undefined {
  const name = item.name.trim().toLowerCase();
  if (name === "codemode") {
    const view = codemodeToolPresentation(item);
    if (view?.calls.length) return `${view.calls.length} call${view.calls.length === 1 ? "" : "s"}`;
  }
  const output = item.output?.trimEnd() ?? "";
  if (!output) return undefined;
  // A bot's chat search answers in lines of its memory, `id+1|…`: its header and limit notes are not results.
  if (name === "search_chat") {
    const hits = output.split("\n").filter((line) => /^\d+\+1\|/u.test(line)).length;
    return hits ? `${hits} result${hits === 1 ? "" : "s"}` : undefined;
  }
  const lines = output.split("\n").filter((line) => line.trim()).length;
  // Only a read's output is the file; an edit or write returns a confirmation, whose line count says nothing.
  if (READ_TOOLS.has(name)) return `${lines} line${lines === 1 ? "" : "s"}`;
  if (SEARCH_TOOLS.has(name)) return `${lines} result${lines === 1 ? "" : "s"}`;
  // A command's output size is the only truth the transcript holds about what it returned.
  if (COMMAND_TOOLS.has(name)) return lines > 1 ? `${lines} lines` : undefined;
  return undefined;
}

type ToolKind = "read" | "command" | "codemode" | "edit" | "search" | "web" | "other";

/** The card's own kind, which is about the mark a row shows rather than what a trail counts (`lib/tool-kinds.ts`: a
 * browse of a page is its own globe there, and a codemode script is one other call). */
function toolKind(item: ToolItem): ToolKind {
  const name = item.name.trim().toLowerCase();
  if (READ_TOOLS.has(name)) return "read";
  if (COMMAND_TOOLS.has(name)) return "command";
  if (name === "codemode") return "codemode";
  if (EDIT_TOOLS.has(name) || WRITE_TOOLS.has(name)) return "edit";
  if (SEARCH_TOOLS.has(name)) return "search";
  if (FETCH_TOOLS.has(name) || WEB_SEARCH_TOOLS.has(name) || name === "browser") return "web";
  return "other";
}

const KIND_ICON: Record<ToolKind, TemplateResult> = {
  read: icons.fileText,
  command: icons.squareTerminal,
  codemode: icons.zap,
  edit: icons.edit,
  search: icons.search,
  web: icons.globe,
  other: icons.wrench,
};

/** A command's own mark, by the CLI it runs: the binary's name is the only signal the transcript carries. `color` is
 * the tool's own brand tint; a CLI without one keeps the row's muted ink. */
type ToolMark = { glyph: TemplateResult; color?: string };
const CLI_ICONS: Record<string, ToolMark> = {
  git: { glyph: brandMarks.github, color: "#e6edf3" }, gh: { glyph: brandMarks.github, color: "#e6edf3" },
  npm: { glyph: icons.box, color: "#cb3837" }, pnpm: { glyph: icons.box, color: "#f9ad00" },
  yarn: { glyph: icons.box, color: "#2c8ebb" }, bun: { glyph: icons.box, color: "#fbf0df" },
  node: { glyph: icons.box, color: "#5fa04e" }, deno: { glyph: icons.box, color: "#a3e635" },
  docker: { glyph: icons.box, color: "#2496ed" }, podman: { glyph: icons.box, color: "#c084fc" },
  curl: { glyph: icons.globe, color: "#4aa8ff" }, wget: { glyph: icons.globe, color: "#4aa8ff" }, http: { glyph: icons.globe, color: "#4aa8ff" },
  grep: { glyph: icons.search }, rg: { glyph: icons.search }, ag: { glyph: icons.search },
  cat: { glyph: icons.fileText }, head: { glyph: icons.fileText }, tail: { glyph: icons.fileText }, less: { glyph: icons.fileText }, bat: { glyph: icons.fileText },
  ls: { glyph: icons.folder }, find: { glyph: icons.folder }, tree: { glyph: icons.folder },
  make: { glyph: icons.wrench }, cmake: { glyph: icons.wrench }, cargo: { glyph: icons.wrench, color: "#dea584" },
  go: { glyph: icons.wrench, color: "#00add8" }, tsc: { glyph: icons.wrench },
  vitest: { glyph: icons.wrench, color: "#8fbf3f" }, jest: { glyph: icons.wrench, color: "#c21325" }, pytest: { glyph: icons.wrench, color: "#0a9edc" },
  kubectl: { glyph: brandMarks.kubernetes, color: "#326ce5" }, k9s: { glyph: brandMarks.kubernetes, color: "#326ce5" },
  minikube: { glyph: brandMarks.kubernetes, color: "#326ce5" }, kind: { glyph: brandMarks.kubernetes, color: "#326ce5" },
  kustomize: { glyph: brandMarks.kubernetes, color: "#326ce5" },
  helm: { glyph: icons.plug, color: "#277a9f" },
  terraform: { glyph: icons.plug, color: "#a78bfa" }, aws: { glyph: icons.plug, color: "#ff9900" },
  gcloud: { glyph: icons.plug, color: "#4285f4" }, ssh: { glyph: icons.plug }, rsync: { glyph: icons.plug },
};

const COMMAND_WRAPPERS = new Set(["sudo", "time", "env", "command", "nohup", "nice", "stdbuf"]);
const PACKAGE_RUNNERS = new Set(["npx", "bunx"]);
/** Shell builtins that only set up the command that follows. */
const SHELL_SETUP = new Set(["cd", "export", "set", "source", "."]);

/** A glyph per CLI and per tool, keyed like the marks: the CLI binary for a command, the tool's name otherwise.
 * Built in so the card is recognisable without configuration; `chat.toolMarks` overrides any of them. */
export const TOOL_EMOJI: Record<string, string> = {
  git: "🐙", gh: "🐙", npm: "📦", pnpm: "📦", yarn: "🧶", bun: "🥟", node: "🟢", deno: "🦕",
  docker: "🐳", podman: "🦭", curl: "🌐", wget: "🌐", http: "🌐", grep: "🔍", rg: "🔍", ag: "🔍",
  cat: "📄", head: "📄", tail: "📄", less: "📄", bat: "📄", ls: "📁", find: "📁", tree: "📁",
  make: "🔨", cmake: "🔨", cargo: "🦀", go: "🐹", tsc: "🟦", vitest: "🧪", jest: "🃏", pytest: "🐍",
  kubectl: "☸️", k9s: "☸️", minikube: "☸️", kind: "☸️", kustomize: "☸️", helm: "⛵",
  terraform: "🏗️", aws: "☁️", gcloud: "☁️", ssh: "🔑", rsync: "🔄",
  read: "📄", edit: "✏️", write: "✏️", apply_patch: "✏️", search: "🔍",
  web_fetch: "🌐", web_search: "🌐", codemode: "⚡", browser: "🧭", task: "🤖", message_bot: "💬",
  present_media: "🖼️", ask_user_question: "❓",
};

/** The program a shell command runs: leading `FOO=bar` assignments, wrappers and a path are stripped, and `npx foo`
 * reports `foo`, since that is the tool the row is about. */
export function commandBinary(item: ToolItem): string {
  const command = commandToolPresentation(item)?.command ?? stringArg(item, "command");
  for (const segment of command.split(/&&|\|\||;|\n/u)) {
    const tokens = segment.trim().split(/\s+/u).filter(Boolean);
    while (tokens.length) {
      const token = tokens[0]!;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) { tokens.shift(); continue; }
      // `sudo -u user`, `env -i`, `nice -n 5`: the wrapper and its own options are not the program.
      if (COMMAND_WRAPPERS.has(token)) {
        const takesValue = token === "sudo" && ["-u", "-g", "-C", "-h", "-p"].includes(tokens[1] ?? "");
        tokens.splice(0, takesValue ? 3 : token === "env" || token === "nice" ? 2 : 1);
        continue;
      }
      break;
    }
    const binary = (tokens[0] ?? "").replace(/^.*\//u, "").replace(/\.(?:exe|cmd)$/iu, "");
    if (!binary || SHELL_SETUP.has(binary)) continue;
    if (PACKAGE_RUNNERS.has(binary) && tokens[1] && !tokens[1].startsWith("-")) return tokens[1]!.replace(/^.*\//u, "");
    return binary;
  }
  return "";
}

/** The key a custom mark or an emoji is looked up by: the CLI for a command, the tool's name otherwise. */
function markKey(item: ToolItem): string {
  return toolKind(item) === "command" ? commandBinary(item) : item.name.trim().toLowerCase();
}

/** The glyph a row shows: the user's own emoji first, then the built-in one, then the SVG mark. */
function toolEmoji(item: ToolItem, marks: Readonly<Record<string, string>>): string | undefined {
  const key = markKey(item);
  const name = item.name.trim().toLowerCase();
  return marks[key] ?? marks[name] ?? TOOL_EMOJI[key] ?? TOOL_EMOJI[name] ?? TOOL_EMOJI[toolKind(item)];
}

/** The user's own icon file for a call, resolved like the emoji: its CLI first, then its tool name. */
export function toolIconName(item: ToolItem, icons: Readonly<Record<string, string>>): string | undefined {
  const key = markKey(item);
  const name = item.name.trim().toLowerCase();
  return icons[key] ?? icons[name];
}

/** The mark a call carries: its CLI for a command, its kind for every other tool. */
function toolIcon(item: ToolItem): { key: string; glyph: TemplateResult; color?: string } {
  if (toolKind(item) === "command") {
    const binary = commandBinary(item);
    const mark = CLI_ICONS[binary];
    if (mark) return { key: `cli:${binary === "gh" ? "git" : binary}`, ...mark };
    return { key: "cli", glyph: icons.squareTerminal };
  }
  const kind = toolKind(item);
  return { key: kind, glyph: KIND_ICON[kind] };
}

type Status = "running" | "succeeded" | "failed";

/** What each call proved, remembered per item object: a live turn redraws once a second, and scanning every row's
 * arguments and output again on each of those redraws is what a long trail cannot afford. A new item object (a call that
 * changed) has no entry and is read then. */
const REFERENCES = new WeakMap<ToolItem, ToolReference[]>();

function provenReferences(item: ToolItem): ToolReference[] {
  const remembered = REFERENCES.get(item);
  if (remembered) return remembered;
  const references = toolReferences(item);
  REFERENCES.set(item, references);
  return references;
}

function statusOf(item: ToolItem): Status {
  if (item.failed || item.status === "failed") return "failed";
  return (item.status ?? "running") === "running" ? "running" : "succeeded";
}

function statusGlyph(status: Status) {
  if (status === "running") return html`<span class="tool-call-row__spin" aria-hidden="true"></span>`;
  if (status === "failed") return html`<span class="tool-call-row__status tool-call-row__status--failed" role="img" aria-label="Failed">${icons.alertTriangle}</span>`;
  return html`<span class="tool-call-row__status tool-call-row__status--done" role="img" aria-label="Done">${icons.check}</span>`;
}

export type ToolCallGroupOptions = {
  /** Whether the run's own disclosure is open. The trail that holds it opens it with itself. */
  expanded: boolean;
  onToggle: (open: boolean) => void;
  /** Marks a row as the one row id, so its open state survives a re-render. */
  expansionId: (item: ToolItem) => string;
  expandedIds: ReadonlySet<string>;
  onRowToggle: (expansionId: string, open: boolean) => void;
  onCopy: (text: string, key: string) => void;
  /** Which copy key the screen just copied, so that section's button shows its check and Copied label. */
  copiedId?: string;
  /** `chat.toolMarks`: the user's own emoji per CLI or tool name, over the built-in set. */
  marks?: Readonly<Record<string, string>>;
  /** `chat.toolIcons`: the user's own image per CLI or tool name; it wins over an emoji or SVG mark. */
  icons?: Readonly<Record<string, string>>;
};

/** The one mark of a reference chip: the file the call named, the pull request or issue it printed, or the session. */
function renderReferenceChip(reference: ToolReference): TemplateResult {
  if (reference.kind === "file") return html`<span class="tool-call-chip tool-call-chip--file">${renderToolFileReference(reference.path)}</span>`;
  if (reference.kind === "session") {
    // No child expression: the element writes the text it shows (`components/session-ref.ts`), and a Lit child part a
    // chip's own `replaceChildren` would eject leaves Lit holding a marker with no parent, which throws on the next
    // render of the transcript.
    return html`<hui-session-ref class="tool-call-chip tool-call-chip--session" data-query=${reference.query}></hui-session-ref>`;
  }
  return html`<a class="tool-call-chip ${reference.kind === "pull" ? "tool-call-chip--pr" : "tool-call-chip--issue"}" href=${reference.href}
    target="_blank" rel="noopener">${toolReferenceLabel(reference)}</a>`;
}

/** A chip's identity across the calls of one stretch: two calls that named the same file, link or session draw one. */
function chipKey(reference: ToolReference): string {
  if (reference.kind === "file") return `file:${reference.path}`;
  if (reference.kind === "session") return `session:${reference.query}`;
  return `link:${reference.href}`;
}

/** The chips a stretch's calls proved, in transcript order, deduplicated and capped: the trail's summary carries them,
 * so what a fold touched is read while it is closed. A call's own data is read once and reused by every redraw, and
 * `keep` drops the references that would go nowhere before they take a slot. */
export function renderToolChips(items: readonly ToolItem[], limit = 3, keep?: (reference: ToolReference) => boolean): TemplateResult[] {
  const chips: TemplateResult[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    for (const reference of provenReferences(item)) {
      if (keep && !keep(reference)) continue;
      const key = chipKey(reference);
      if (seen.has(key)) continue;
      seen.add(key);
      chips.push(renderReferenceChip(reference));
      if (chips.length >= limit) return chips;
    }
  }
  return chips;
}

/** The distinct marks of the calls a trail holds, at most four and then `+N`: the CLI for a command, the kind for
 * every other tool. It stays in the collapsed header, so a custom icon file shows without opening anything. */
export function renderToolMarks(items: readonly ToolItem[], options: Pick<ToolCallGroupOptions, "marks" | "icons">): TemplateResult {
  const custom = options.marks ?? {};
  const iconsByName = options.icons ?? {};
  const distinct = new Map<string, { glyph: TemplateResult; color?: string; emoji?: string; icon?: string }>();
  for (const item of items) {
    const icon = toolIcon(item);
    const own = toolIconName(item, iconsByName);
    if (!distinct.has(icon.key)) distinct.set(icon.key, {
      glyph: icon.glyph,
      ...(icon.color ? { color: icon.color } : {}),
      ...(own ? { icon: own } : toolEmoji(item, custom) ? { emoji: toolEmoji(item, custom)! } : {}),
    });
  }
  const kinds = [...distinct];
  return html`<span class="tool-call-group__marks" aria-hidden="true">${kinds.slice(0, 4).map(([key, mark]) => html`<span class="tool-call-group__mark" title=${key.replace(/^cli:/u, "")}
    style=${mark.color ? `--tool-mark:${mark.color}` : nothing}>${mark.icon
      ? html`<img class="tool-call-group__icon" data-testid="tool-mark-icon" src=${`${TOOL_ICON_BASE}${encodeURIComponent(mark.icon)}`} alt="" />`
      : mark.emoji ? html`<span class="tool-call-group__emoji" aria-hidden="true">${mark.emoji}</span>` : mark.glyph}</span>`)}${kinds.length > 4 ? html`<span class="tool-call-group__mark tool-call-group__mark--more">+${kinds.length - 4}</span>` : nothing}</span>`;
}

/** One row for one call, in the order the run holds it. Only the row's own toggle opens its body, so the button keeps
 * its one label and the body waits for the reader who asked for it. */
function renderToolCallRow(item: ToolItem, options: ToolCallGroupOptions): TemplateResult {
  const custom = options.marks ?? {};
  const iconsByName = options.icons ?? {};
  const status = statusOf(item);
  const label = toolCallLabel(item);
  // A settled call reports its own measurement beside whatever its output proved; a running one has not measured itself.
  const measured = status === "running" ? undefined : activityDuration(item.metrics?.durationMs);
  const meta = [toolCallMeta(item), measured].filter(Boolean).join(" · ") || undefined;
  const expansionId = options.expansionId(item);
  const open = options.expandedIds.has(expansionId);
  const title = status === "running" ? label.running : label.done;
  const icon = toolIcon(item);
  const emoji = toolEmoji(item, custom);
  const iconName = toolIconName(item, iconsByName);
  return html`<div class="tool-call-row" data-status=${status}>
    <button type="button" class=${open ? "tool-call-row__toggle is-open" : "tool-call-row__toggle"} aria-expanded=${String(open)}
      @click=${() => options.onRowToggle(expansionId, !open)}>
      <span class="tool-call-row__icon${iconName ? " tool-call-row__icon--image" : emoji ? " tool-call-row__icon--emoji" : icon.color ? " tool-call-row__icon--brand" : ""}"
        style=${icon.color ? `--tool-mark:${icon.color}` : nothing} aria-hidden="true">${iconName
          ? html`<img class="tool-call-row__icon-img" data-testid="tool-icon" src=${`${TOOL_ICON_BASE}${encodeURIComponent(iconName)}`} alt="" />`
          : emoji ?? icon.glyph}</span>
      <span class=${status === "running" ? "tool-call-row__title tool-call-row__title--live" : "tool-call-row__title"}>${title}</span>
      ${meta ? html`<span class="tool-call-row__meta">${meta}</span>` : nothing}
      ${statusGlyph(status)}
      <span class="tool-call-row__chevron" aria-hidden="true">${icons.chevronDown}</span>
    </button>
    ${open ? renderToolBody(item, options.onCopy, options.copiedId) : nothing}
  </div>`;
}

/** The tool calls of one run as one card of their own, the card the base app drew for a turn's calls. Its header names
 * the run and its marks; its rows wait for its own open, which the trail gives it when the trail opens. */
export function renderToolCallGroup(items: readonly ToolItem[], options: ToolCallGroupOptions): TemplateResult {
  const running = items.some((item) => statusOf(item) === "running");
  const tools = items.length;
  return html`<div class="tool-call-group">
    <details class="tool-call-group__disclosure" .open=${options.expanded}
      @toggle=${(event: Event) => options.onToggle((event.currentTarget as HTMLDetailsElement).open)}>
      <summary class="tool-call-group__head" @click=${(event: Event) => foldClosed((event.currentTarget as Element).closest("details"), event)}>
        ${renderToolMarks(items, options)}
        <span class=${running ? "tool-call-group__label tool-call-group__label--live" : "tool-call-group__label"}>${running ? "Using" : "Used"} ${tools} ${tools === 1 ? "tool" : "tools"}</span>
        ${running ? html`<span class="tool-call-group__spin" aria-hidden="true"></span>` : nothing}
        <span class="tool-call-group__chevron" aria-hidden="true">${icons.chevronDown}</span>
      </summary>
      ${options.expanded ? html`<div class="tool-call-group__rows">${items.map((item) => renderToolCallRow(item, options))}</div>` : nothing}
    </details>
  </div>`;
}

/** A section header's copy button: HUI's copy presentation with its own label and copied state, never a native title. */
function blockCopyButton(label: string, text: string, key: string, copiedId: string | undefined, onCopy: (text: string, key: string) => void): TemplateResult {
  const copied = copiedId === key;
  const name = copied ? "Copied" : label;
  return html`<button type="button" class="chat-copy-btn chat-tool-card__block-copy" data-copy-state=${copied ? "copied" : "idle"}
    aria-label=${name} data-hui-tooltip=${name} @click=${() => onCopy(text, key)}>${copied ? icons.check : icons.copy}</button>`;
}

/** A tool without its own card: its name, then Input and Output as coloured, capped blocks with a copy button each. */
function renderGenericToolBody(item: ToolItem, onCopy: (text: string, key: string) => void, copiedId?: string): TemplateResult {
  const path = toolFilePath(item);
  const input = item.args !== undefined ? toolDisplayValue(item.args) : undefined;
  const output = item.output !== undefined ? (item.output ? toolDisplayValue(item.output) : { text: "No output", json: false }) : undefined;
  const inputKey = `tool-${item.id}:input`;
  const outputKey = `tool-${item.id}:output`;
  return html`<div class="chat-tool-msg-body" data-testid="tool-call-body"><div class="chat-tool-card chat-tool-card--generic">
    <div class="chat-tool-card__header"><span class="chat-tool-card__detail">${item.name}${path ? html` · ${renderToolFileReference(path)}` : nothing}</span></div>
    ${input ? html`<section class="chat-tool-card__block">
      <div class="chat-tool-card__block-header"><span class="chat-tool-card__block-label">Input</span>${blockCopyButton("Copy input", input.text, inputKey, copiedId, onCopy)}</div>
      <hui-tool-code .text=${input.text} .json=${input.json}></hui-tool-code>
    </section>` : nothing}
    ${output ? html`<section class="chat-tool-card__block">
      <div class="chat-tool-card__block-header"><span class="chat-tool-card__block-label">Output</span>${blockCopyButton("Copy output", item.output ? output.text : "", outputKey, copiedId, onCopy)}</div>
      <hui-tool-code .text=${output.text} .json=${output.json}></hui-tool-code>
    </section>` : nothing}
  </div></div>`;
}

/** The tool's own body when it has one; otherwise the arguments and output as the generic card shows them. */
export function renderToolBody(item: ToolItem, onCopy: (text: string, key: string) => void, copiedId?: string): TemplateResult {
  if (readToolPresentation(item)) return renderReadToolBody(item, { onCopy: (text) => Promise.resolve(onCopy(text, `tool-${item.id}`) as unknown as boolean) });
  if (commandToolPresentation(item)) return renderCommandToolBody(item, { onCopy: (text) => Promise.resolve(onCopy(text, `tool-${item.id}`) as unknown as boolean) });
  if (codemodeToolPresentation(item)) return renderCodemodeToolBody(item, { onCopy: (text) => Promise.resolve(onCopy(text, `tool-${item.id}`) as unknown as boolean) });
  return renderGenericToolBody(item, onCopy, copiedId);
}

