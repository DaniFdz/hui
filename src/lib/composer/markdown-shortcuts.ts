/**
 * Pure plain-Markdown helpers for the ChatGPT-style composer: what Enter does inside a fenced code block (close the
 * block on an opener line, add a line in its body, leave it from its empty last line) so unfinished code is never sent;
 * continuing and leaving lists, quotes and fences with Enter and Shift+Enter; the fenced lines the composer draws as a
 * block; wrapping/unwrapping Markdown syntax on formatting chords (`Mod+B`, `Mod+I`, `Mod+E`, `Mod+Shift+X`);
 * paste-URL-onto-selection; and list/fence Tab indent.
 */

const HTTP_URL_RE = /^https?:\/\/[^\s<>]+$/iu;
const BLOCK_CONTAINER_PREFIX_RE = /^(?:[ ]*(?:> ?|[-*+] |\d+[.)] ))*[ ]*/u;
const FENCE_OPEN_RE = /^(`{3,}|~{3,})([^\n]*)$/u;
const LIST_LINE_RE = /^[ ]*(?:[-*+]|\d+[.)])\s/u;
const LIST_ITEM_RE = /^(\s*)([-*+]|(\d+)([.)]))(\s+)(.*)$/u;
const QUOTE_LINE_RE = /^(\s*(?:> ?)+)(.*)$/u;
const TABLE_ROW_RE = /^\s*\|(.*)\|\s*$/u;

export function isHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!HTTP_URL_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** The line `offset` sits on: its bounds, and its text without the trailing newline. */
function lineBounds(text: string, offset: number): { start: number; end: number; line: string } {
  const at = Math.max(0, Math.min(offset, text.length));
  const start = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
  const breakIndex = text.indexOf("\n", at);
  const end = breakIndex === -1 ? text.length : breakIndex;
  return { start, end, line: text.slice(start, end) };
}

/** The container markers a line carries before its content (`> `, `- `, `  `), as Markdown nests them. */
function containerPrefixOf(line: string): string {
  return BLOCK_CONTAINER_PREFIX_RE.exec(line)?.[0] ?? "";
}

/** An unclosed fence the caret sits in: its character, its opening run's length, and the markers of the line it opened on. */
export type OpenFence = { char: "`" | "~"; length: number };

/**
 * The fence still open at `caret`, if any: top-level, quoted, or list-nested. Its opening markers are matched by a
 * closing run of the same character and at least the same length.
 */
export function openFenceAt(text: string, caret: number): OpenFence | undefined {
  const prefix = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  let fence: OpenFence | undefined;
  for (const rawLine of prefix.split("\n")) {
    const line = rawLine.slice(containerPrefixOf(rawLine).length);
    if (!fence) {
      const open = FENCE_OPEN_RE.exec(line);
      if (!open) continue;
      const marker = open[1]!;
      // Backtick fences cannot contain backticks in their info string (CommonMark 4.5).
      if (marker[0] === "`" && (open[2] ?? "").includes("`")) continue;
      fence = { char: marker[0] as "`" | "~", length: marker.length };
    } else {
      const closeRe = fence.char === "`" ? /^(`{3,})[ \t]*$/u : /^(~{3,})[ \t]*$/u;
      const close = closeRe.exec(line);
      if (close && close[1]!.length >= fence.length) fence = undefined;
    }
  }
  return fence;
}

/**
 * Whether `caret` sits inside an unclosed Markdown code fence (including top-level, quoted, or list-nested fences, and
 * at the end of the opening fence line itself such as ```` ```ts| ````). Plain Enter inside an open fence inserts a
 * newline instead of sending half-written code; closing the fence restores normal Enter-to-send.
 */
export function isInsideOpenCodeFence(text: string, caret: number): boolean {
  return openFenceAt(text, caret) !== undefined;
}

/** A fenced code block the caret is in: its opening line, its closing line when it has one, and the markers it uses. */
type FenceBlock = {
  char: "`" | "~";
  length: number;
  prefix: string;
  openLine: number;
  openEnd: number;
  closeLine?: number;
  closeStart?: number;
  closeEnd?: number;
};

/** Every fenced block in `text`, in document order, from the same scan a send reads. */
function fencedBlocks(text: string): FenceBlock[] {
  const blocks: FenceBlock[] = [];
  let open: FenceBlock | undefined;
  let start = 0;
  let line = 1;
  for (;;) {
    const breakIndex = text.indexOf("\n", start);
    const end = breakIndex === -1 ? text.length : breakIndex;
    const content = text.slice(start, end);
    const prefix = containerPrefixOf(content);
    const body = content.slice(prefix.length);
    if (!open) {
      const match = FENCE_OPEN_RE.exec(body);
      // A backtick fence cannot carry a backtick in its info string (CommonMark 4.5).
      if (match && !(match[1]![0] === "`" && (match[2] ?? "").includes("`"))) {
        open = { char: match[1]![0] as "`" | "~", length: match[1]!.length, prefix, openLine: line, openEnd: end };
      }
    } else {
      const closeRe = open.char === "`" ? /^(`{3,})[ \t]*$/u : /^(~{3,})[ \t]*$/u;
      const close = closeRe.exec(body);
      if (close && close[1]!.length >= open.length) {
        open.closeLine = line;
        open.closeStart = start;
        open.closeEnd = end;
        blocks.push(open);
        open = undefined;
      }
    }
    if (breakIndex === -1) break;
    start = breakIndex + 1;
    line += 1;
  }
  if (open) blocks.push(open);
  return blocks;
}

/** The block whose body holds `caret`: after its opening line and, when it has one, before its closing line. */
function fenceBlockAt(text: string, caret: number): FenceBlock | undefined {
  return fencedBlocks(text).find((block) => caret >= block.openEnd && (block.closeStart === undefined || caret < block.closeStart));
}

/** What Enter does inside a fenced code block: `open` its closing fence, add a `line` in its body, or `exit` it. */
export type FenceEnter = { kind: "line" } | { kind: "open" | "exit"; edit: TextEdit };

/**
 * What Enter does inside a fenced code block, which is always content and never a send:
 *
 * - `open` on the opening line itself: the fence closes below the caret, which stays on the blank line between, so the
 *   block exists the moment it is typed and the code goes in the middle. ChatGPT's own box does the same.
 * - `line` anywhere in the body: a new line above the closing fence.
 * - `exit` on the body's empty last line: the block is left for a paragraph below it, closing an open fence there
 *   first, so prose typed next is its own paragraph and never a lazy continuation.
 *
 * `undefined` outside a fence, and on the closing fence line itself, where Enter sends as it always did.
 */
export function fenceEnterAt(text: string, caret: number): FenceEnter | undefined {
  const at = Math.max(0, Math.min(caret, text.length));
  const block = fenceBlockAt(text, at);
  if (!block) return undefined;
  if (at === block.openEnd) {
    // A fence that already closed itself below the caret is a body line, not a second opening.
    if (block.closeStart !== undefined) return { kind: "line" };
    const closer = `${block.prefix}${block.char.repeat(block.length)}`;
    const rest = text.slice(at);
    // A paragraph after the block needs the closer's own line break, which the rest of the draft may not carry.
    const tail = rest.startsWith("\n") ? "" : "\n";
    return {
      kind: "open",
      edit: { text: `${text.slice(0, at)}\n\n${closer}${tail}${rest}`, start: at + 1, end: at + 1 },
    };
  }
  const { start, end, line } = lineBounds(text, at);
  const blank = line.slice(containerPrefixOf(line).length).trim() === "";
  const lastLine = block.closeStart === undefined ? end === text.length : end + 1 === block.closeStart;
  if (!blank || !lastLine || at !== end) return { kind: "line" };
  if (block.closeStart === undefined) {
    const edit = exitBlockOnShiftEnter(text, at);
    return edit ? { kind: "exit", edit } : { kind: "line" };
  }

  // The block is already closed: drop the blank line and open one under the closer, so the caret leaves the block.
  const withoutBlank = text.slice(0, start) + text.slice(end + 1);
  const closerEnd = block.closeEnd! - (end + 1 - start);
  const caretAt = closerEnd + 1;
  return {
    kind: "exit",
    edit: { text: `${withoutBlank.slice(0, closerEnd)}\n${withoutBlank.slice(closerEnd)}`, start: caretAt, end: caretAt },
  };
}

/**
 * The fenced lines the composer draws as a code block: the 1-based line numbers of the code inside each fence, and of
 * the fence lines themselves, so a box can show the block without changing a character the operator typed.
 */
export function fenceLineNumbers(text: string): { code: number[]; fences: number[] } {
  const code: number[] = [];
  const fences: number[] = [];
  for (const block of fencedBlocks(text)) {
    fences.push(block.openLine);
    // An open fence draws to the end of the draft: one past its last line is where its closing line would be.
    const last = block.closeLine ?? text.split("\n").length + 1;
    for (let line = block.openLine + 1; line < last; line += 1) code.push(line);
    if (block.closeLine !== undefined) fences.push(block.closeLine);
  }
  return { code, fences };
}

/**
 * Shift+Enter on a block's empty last line leaves that block, the way a rich editor's block escape does: an open fence
 * gets its closing run on that line and the caret steps into a new paragraph below it, and an empty quote line becomes
 * the blank line that ends the quote. `undefined` everywhere else, so Shift+Enter stays a plain line break.
 */
export function exitBlockOnShiftEnter(text: string, caret: number): TextEdit | undefined {
  const { start, end, line } = lineBounds(text, caret);
  if (caret !== end) return undefined;
  const containerPrefix = containerPrefixOf(line);
  const content = line.slice(containerPrefix.length);
  const fence = openFenceAt(text, caret);
  const lineEnd = end < text.length ? end + 1 : end;

  if (fence) {
    // The fence's own opening line carries markers, so only an empty line inside it is the way out.
    if (content.trim() !== "") return undefined;
    const closing = `${containerPrefix}${fence.char.repeat(fence.length)}`;
    const caretAt = start + closing.length + 1;
    return { text: text.slice(0, start) + closing + "\n" + text.slice(lineEnd), start: caretAt, end: caretAt };
  }

  // An empty quote line (`>` or `> `) stops being a quote line, which ends the quote there. The blank line it leaves
  // keeps the prose typed next out of the quote: a line directly under a quote is its lazy continuation.
  if (!/^\s*(?:>\s?)+$/u.test(line)) return undefined;
  return { text: `${text.slice(0, start)}\n${text.slice(lineEnd)}`, start: start + 1, end: start + 1 };
}

/**
 * Enter on a list item continues the list: the next item carries the same marker, with an ordered item's number one
 * higher. Enter on an item that holds no text drops its marker and leaves the blank line that ends the list.
 * `undefined` elsewhere.
 */
export function continueListOnEnter(text: string, caret: number): TextEdit | undefined {
  const { start, end, line } = lineBounds(text, caret);
  if (caret !== end) return undefined;
  const match = LIST_ITEM_RE.exec(line);
  if (!match) return undefined;
  const indent = match[1] ?? "";
  const marker = match[2] ?? "-";
  const number = match[3];
  const delimiter = match[4] ?? ".";
  const content = match[6] ?? "";
  if (content.trim() === "") {
    // The blank line it leaves keeps the prose typed next out of the list: a line directly under an item continues it.
    return { text: `${text.slice(0, start)}\n${text.slice(end)}`, start: start + 1, end: start + 1 };
  }
  const next = number ? `${Number(number) + 1}${delimiter}` : marker;
  const insert = `\n${indent}${next} `;
  const caretAt = caret + insert.length;
  return { text: text.slice(0, caret) + insert + text.slice(caret), start: caretAt, end: caretAt };
}

/**
 * Shift+Enter in a list continues it exactly as Enter does — the next item carries the marker, and an item holding no
 * text ends the list — because the two keys differ in where a message goes, never in how Markdown is written. Inside a
 * quote it adds a line that carries its `>` markers. `undefined` elsewhere, and on the empty lines the exit owns.
 */
export function continueBlockOnShiftEnter(text: string, caret: number): TextEdit | undefined {
  const { end, line } = lineBounds(text, caret);
  if (caret !== end) return undefined;
  const item = continueListOnEnter(text, caret);
  if (item) return item;
  const quote = QUOTE_LINE_RE.exec(line);
  if (!quote || (quote[2] ?? "").trim() === "") return undefined;
  const prefix = quote[1] ?? "> ";
  const caretAt = caret + 1 + prefix.length;
  return { text: `${text.slice(0, caret)}\n${prefix}${text.slice(caret)}`, start: caretAt, end: caretAt };
}

/**
 * Backspace or Delete on a list item holding no text leaves the list in that one press: the marker goes and the caret
 * stays where the line was, which is what an empty item's own delete means. `undefined` on an item with text, where the
 * browser's own deletion is what the operator asked for.
 */
export function leaveListOnDelete(text: string, caret: number): TextEdit | undefined {
  const at = Math.max(0, Math.min(caret, text.length));
  const { start, end, line } = lineBounds(text, at);
  const item = LIST_ITEM_RE.exec(line);
  if (!item || item[6]!.trim() !== "") return undefined;
  return { text: text.slice(0, start) + text.slice(end), start, end: start };
}

/**
 * Enter on a table row keeps the table going: the next row carries the same number of cells with the caret in the
 * first one. A row holding no text drops the row and leaves the blank line that ends the table, so the prose typed
 * next is its own paragraph. `undefined` elsewhere.
 */
export function continueTableOnEnter(text: string, caret: number): TextEdit | undefined {
  const at = Math.max(0, Math.min(caret, text.length));
  const { start, end, line } = lineBounds(text, at);
  const row = TABLE_ROW_RE.exec(line);
  if (!row) return undefined;
  const cells = (row[1] ?? "").split("|");
  if (cells.every((cell) => cell.trim() === "")) {
    return { text: `${text.slice(0, start)}\n${text.slice(end)}`, start: start + 1, end: start + 1 };
  }
  // The new row lands under the line being edited, whichever cell the caret is in, and takes it.
  const insert = `\n|${"  |".repeat(Math.max(1, cells.length))}`;
  const caretAt = end + 3;
  return { text: text.slice(0, end) + insert + text.slice(end), start: caretAt, end: caretAt };
}

export type TextEdit = {
  text: string;
  start: number;
  end: number;
};

/** Selection bounds with leading and trailing spaces kept outside an inline marker. */
export function withoutEdgeSpaces(text: string, start: number, end: number): { from: number; to: number } {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(from, Math.min(Math.max(start, end), text.length));
  if (to === from) return { from, to };
  const selected = text.slice(from, to);
  const lead = /^[ \t]+/u.exec(selected)?.[0].length ?? 0;
  const trail = /[ \t]+$/u.exec(selected)?.[0].length ?? 0;
  return lead + trail < selected.length ? { from: from + lead, to: to - trail } : { from, to };
}

function formatLinkDestination(url: string): string {
  const trimmed = url.trim();
  return /[\s()<>]/.test(trimmed) ? `<${trimmed}>` : trimmed;
}

function escapeLinkLabel(label: string): string {
  return label.replaceAll("]", "\\]");
}

/**
 * Turns `[start, end)` into a Markdown link. With `url` (e.g. pasting a URL over selected text), produces
 * `[selected](url)` with escaped `]` in the label and puts the caret after `)`. Without `url` (`Mod+K`), puts the
 * caret inside `()` or `[]`.
 */
export function wrapSelectionAsLink(text: string, start: number, end: number, url?: string): TextEdit {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(from, Math.min(Math.max(start, end), text.length));
  const selected = escapeLinkLabel(text.slice(from, to));
  if (url !== undefined) {
    const dest = formatLinkDestination(url);
    const inserted = `[${selected}](${dest})`;
    const caret = from + inserted.length;
    return { text: text.slice(0, from) + inserted + text.slice(to), start: caret, end: caret };
  }
  if (selected) {
    const inserted = `[${selected}]()`;
    const caret = from + inserted.length - 1;
    return { text: text.slice(0, from) + inserted + text.slice(to), start: caret, end: caret };
  }
  const inserted = "[]()";
  const caret = from + 1;
  return { text: text.slice(0, from) + inserted + text.slice(to), start: caret, end: caret };
}

/**
 * Indents or outdents the selected lines by two spaces when the caret sits inside an open code fence or on a Markdown
 * list line. Returns `undefined` elsewhere so `Tab` keeps normal keyboard focus navigation.
 */
export function indentMarkdownLines(text: string, start: number, end: number, outdent: boolean): TextEdit | undefined {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(from, Math.min(Math.max(start, end), text.length));
  const lineStart = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
  // Exclusive selection end: when selection ends right after a newline (at column 0 of the next line), do not indent that unselected line.
  const effectiveEnd = to > from && text[to - 1] === "\n" ? to - 1 : to;
  const lineEndIndex = text.indexOf("\n", effectiveEnd);
  const lineEnd = lineEndIndex === -1 ? text.length : lineEndIndex;
  const firstBreak = text.indexOf("\n", lineStart);
  const firstLine = text.slice(lineStart, firstBreak === -1 ? text.length : firstBreak);

  const inFence = isInsideOpenCodeFence(text, from);
  const inList = LIST_LINE_RE.test(firstLine);
  if (!inFence && !inList) return undefined;

  const block = text.slice(lineStart, lineEnd);
  const lines = block.split("\n");
  let firstDelta = 0;
  let totalDelta = 0;

  const updated = lines.map((line, index) => {
    if (!outdent) {
      const delta = 2;
      if (index === 0) firstDelta = delta;
      totalDelta += delta;
      return `  ${line}`;
    }
    const spaces = /^(?: {1,2}|\t)/.exec(line)?.[0] ?? "";
    const delta = -spaces.length;
    if (index === 0) firstDelta = delta;
    totalDelta += delta;
    return line.slice(spaces.length);
  });

  if (totalDelta === 0) return { text, start: from, end: to };
  const nextStart = Math.max(lineStart, from + firstDelta);
  const nextEnd = Math.max(nextStart, to + totalDelta);
  return {
    text: text.slice(0, lineStart) + updated.join("\n") + text.slice(lineEnd),
    start: nextStart,
    end: nextEnd,
  };
}
