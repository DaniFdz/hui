/**
 * Pure plain-Markdown helpers for the ChatGPT-style composer textarea: detecting an unclosed fenced code block
 * (including inside quotes and lists) so plain Enter inserts a newline instead of sending unfinished code,
 * wrapping/unwrapping Markdown syntax on formatting chords (`Mod+B`, `Mod+I`, `Mod+E`, `Mod+Shift+X`, `Mod+K`),
 * paste-URL-onto-selection, and list/fence Tab indent.
 */

const HTTP_URL_RE = /^https?:\/\/[^\s<>]+$/iu;
const BLOCK_CONTAINER_PREFIX_RE = /^(?:[ ]*(?:> ?|[-*+] |\d+[.)] ))*[ ]*/u;
const FENCE_OPEN_RE = /^(`{3,}|~{3,})([^\n]*)$/u;
const LIST_LINE_RE = /^[ ]*(?:[-*+]|\d+[.)])\s/u;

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

/**
 * Whether `caret` sits inside an unclosed Markdown code fence (including top-level, quoted, or list-nested fences, and
 * at the end of the opening fence line itself such as ```` ```ts| ````). Plain Enter inside an open fence inserts a
 * newline instead of sending half-written code; closing the fence restores normal Enter-to-send.
 */
export function isInsideOpenCodeFence(text: string, caret: number): boolean {
  const prefix = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  const lines = prefix.split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (const rawLine of lines) {
    const line = rawLine.replace(BLOCK_CONTAINER_PREFIX_RE, "");
    if (fenceChar === null) {
      const open = FENCE_OPEN_RE.exec(line);
      if (!open) continue;
      const marker = open[1]!;
      const info = open[2] ?? "";
      // Backtick fences cannot contain backticks in their info string (CommonMark 4.5).
      if (marker[0] === "`" && info.includes("`")) continue;
      fenceChar = marker[0] as "`" | "~";
      fenceLen = marker.length;
    } else {
      const closeRe = fenceChar === "`" ? /^(`{3,})[ \t]*$/u : /^(~{3,})[ \t]*$/u;
      const close = closeRe.exec(line);
      if (close && close[1]!.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
    }
  }
  return fenceChar !== null;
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
