/**
 * Pure plain-Markdown helpers for the ChatGPT-style composer textarea: detecting an unclosed fenced code block
 * (including inside quotes and lists) so plain Enter inserts a newline instead of sending unfinished code; entering and
 * leaving lists, quotes and fences with Enter and Shift+Enter; wrapping/unwrapping Markdown syntax on formatting chords
 * (`Mod+B`, `Mod+I`, `Mod+E`, `Mod+Shift+X`, `Mod+K`); paste-URL-onto-selection; and list/fence Tab indent.
 */

const HTTP_URL_RE = /^https?:\/\/[^\s<>]+$/iu;
const BLOCK_CONTAINER_PREFIX_RE = /^(?:[ ]*(?:> ?|[-*+] |\d+[.)] ))*[ ]*/u;
const FENCE_OPEN_RE = /^(`{3,}|~{3,})([^\n]*)$/u;
const LIST_LINE_RE = /^[ ]*(?:[-*+]|\d+[.)])\s/u;
const LIST_ITEM_RE = /^(\s*)([-*+]|(\d+)([.)]))(\s+)(.*)$/u;
const QUOTE_LINE_RE = /^(\s*(?:> ?)+)(.*)$/u;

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
 * Shift+Enter inside a list item or a quote adds a line that stays in it: a list item's continuation is indented to its
 * content column, and a quote's carries its `>` markers. `undefined` elsewhere, and on the empty lines the exit owns.
 */
export function continueBlockOnShiftEnter(text: string, caret: number): TextEdit | undefined {
  const { end, line } = lineBounds(text, caret);
  if (caret !== end) return undefined;
  const item = LIST_ITEM_RE.exec(line);
  if (item) {
    const indent = `${item[1] ?? ""}${" ".repeat((item[2] ?? "-").length + 1)}`;
    const caretAt = caret + 1 + indent.length;
    return { text: `${text.slice(0, caret)}\n${indent}${text.slice(caret)}`, start: caretAt, end: caretAt };
  }
  const quote = QUOTE_LINE_RE.exec(line);
  if (!quote || (quote[2] ?? "").trim() === "") return undefined;
  const prefix = quote[1] ?? "> ";
  const caretAt = caret + 1 + prefix.length;
  return { text: `${text.slice(0, caret)}\n${prefix}${text.slice(caret)}`, start: caretAt, end: caretAt };
}

export type TextEdit = {
  text: string;
  start: number;
  end: number;
};

/** Checks whether `marker` sits cleanly around `[from, to)` without mistaking `**` (bold) for `*` (italic). */
function hasExactOuterMarker(text: string, from: number, to: number, marker: string): boolean {
  const len = marker.length;
  if (from < len || text.slice(from - len, from) !== marker || text.slice(to, to + len) !== marker) {
    return false;
  }
  if (marker === "*") {
    let leftStars = 0;
    while (from - 1 - leftStars >= 0 && text[from - 1 - leftStars] === "*") leftStars += 1;
    let rightStars = 0;
    while (to + rightStars < text.length && text[to + rightStars] === "*") rightStars += 1;
    // Odd star runs (1 = italic, 3 = bold+italic) carry italic; an even run like `**` is bold alone.
    return leftStars % 2 === 1 && rightStars % 2 === 1;
  }
  return true;
}

function wrapInlineCodeFence(inner: string): { open: string; close: string } {
  let maxRun = 0;
  let run = 0;
  for (const ch of inner) {
    if (ch === "`") {
      run += 1;
      if (run > maxRun) maxRun = run;
    } else {
      run = 0;
    }
  }
  const fence = "`".repeat(maxRun + 1);
  const pad = inner.startsWith("`") || inner.endsWith("`") ? " " : "";
  return { open: `${fence}${pad}`, close: `${pad}${fence}` };
}

/**
 * Wraps or unwraps `[start, end)` in a Markdown inline delimiter (`**`, `*`, `` ` ``, `~~`).
 * Keeps leading/trailing spaces outside emphasis delimiters, widens backticks when code contains backticks, and never
 * strips bold `**` when toggling italic `*`.
 */
export function toggleMarkdownWrap(text: string, start: number, end: number, marker: string): TextEdit {
  let from = Math.max(0, Math.min(start, end));
  let to = Math.max(from, Math.min(Math.max(start, end), text.length));
  const len = marker.length;

  // Keep edge whitespace outside emphasis/strike markers so `**a **` never becomes invalid CommonMark.
  if (marker !== "`" && to > from) {
    const selected = text.slice(from, to);
    const lead = /^[ \t]+/.exec(selected)?.[0].length ?? 0;
    const trail = /[ \t]+$/.exec(selected)?.[0].length ?? 0;
    if (lead + trail < selected.length) {
      from += lead;
      to -= trail;
    }
  }

  if (hasExactOuterMarker(text, from, to, marker)) {
    return {
      text: text.slice(0, from - len) + text.slice(from, to) + text.slice(to + len),
      start: from - len,
      end: to - len,
    };
  }

  const selected = text.slice(from, to);
  if (selected.length >= len * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(len, selected.length - len);
    const isBoldConfusedWithItalic = marker === "*" && selected.startsWith("**") && selected.endsWith("**")
      && !(selected.startsWith("***") && selected.endsWith("***"));
    if (!isBoldConfusedWithItalic) {
      return {
        text: text.slice(0, from) + inner + text.slice(to),
        start: from,
        end: from + inner.length,
      };
    }
  }

  if (marker === "`" && selected.includes("`")) {
    const { open, close } = wrapInlineCodeFence(selected);
    return {
      text: text.slice(0, from) + open + selected + close + text.slice(to),
      start: from + open.length,
      end: to + open.length,
    };
  }

  return {
    text: text.slice(0, from) + marker + selected + marker + text.slice(to),
    start: from + len,
    end: to + len,
  };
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
