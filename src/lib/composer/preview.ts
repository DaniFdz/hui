/**
 * What the composer draws in place of the Slack markers the operator typed: the runs to hide, the runs to show muted
 * (on the line being edited), and the runs whose text carries a format.
 *
 * It reads the source through the same scanner a send converts (`scanSlack` in `slack-markdown.ts`), so the box and the
 * Markdown that leaves it can never disagree about which characters are markers. Every block the operator types stays
 * their literal text, and the preview draws it around that text: a fence's lines read as code, a list item's marker is
 * drawn as a bullet or its own number in a hanging gutter, a quote's lines carry a rule, and a table's rows read in
 * monospace with their pipes muted. Inline code is the one span whose markers are backticks, and it carries the `code`
 * format.
 */
import { fenceLineNumbers } from "./markdown-shortcuts.ts";
import { scanSlack, type MarkKind, type TextRange } from "./slack-markdown.ts";

/** A run the marker draws nothing for, formatted by what it wraps. */
export type ComposerStyledRange = TextRange & { kind: MarkKind };

/** A list item line: the marker run the box draws in its gutter, as a bullet or the item's own number. */
export type ComposerListItem = { line: number; marker: string; from: number; to: number };

/** What one render of the preview marks up. Ranges are offsets into the source, in document order. */
export type ComposerPreview = {
  /** Marker runs on lines the selection does not touch: replaced, so the formatted text stands in their place. */
  hidden: readonly TextRange[];
  /** Marker runs on a line the selection touches: kept as text, muted, so the operator can edit them. */
  markers: readonly TextRange[];
  /** The runs the markers format. */
  styled: readonly ComposerStyledRange[];
  /** 1-based line numbers inside a fenced code block, which the box draws as code. */
  codeLines: readonly number[];
  /** 1-based line numbers of the fence lines themselves. */
  fenceLines: readonly number[];
  /** The list items the box draws a marker for, and the marker run it replaces. */
  listItems: readonly ComposerListItem[];
  /** 1-based line numbers of a quote's lines. */
  quoteLines: readonly number[];
  /** 1-based line numbers of a table's rows. */
  tableLines: readonly number[];
};

/** A list item's markers: its indent, its marker, and the spaces that follow it. */
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])(\s+)/u;
/** A quote line's markers: `>` for each level, with the spaces that follow it. */
const QUOTE_PREFIX_RE = /^(\s*(?:> ?)+)/u;

/**
 * The blocks drawn around the operator's own characters: the marker each list item shows, the lines a quote covers,
 * and the rows of a table. A fence's lines are skipped, because a fence's text is never a block of another kind.
 */
function blockLines(source: string, fenceLines: ReadonlySet<number>): {
  listItems: ComposerListItem[];
  quoteLines: number[];
  tableLines: number[];
  quoteMarkers: TextRange[];
  pipeMarkers: TextRange[];
} {
  const listItems: ComposerListItem[] = [];
  const quoteLines: number[] = [];
  const tableLines: number[] = [];
  const quoteMarkers: TextRange[] = [];
  const pipeMarkers: TextRange[] = [];
  let start = 0;
  let line = 1;
  for (;;) {
    const breakIndex = source.indexOf("\n", start);
    const end = breakIndex === -1 ? source.length : breakIndex;
    if (!fenceLines.has(line)) {
      let text = source.slice(start, end);
      let offset = start;
      const quote = QUOTE_PREFIX_RE.exec(text);
      if (quote) {
        quoteLines.push(line);
        quoteMarkers.push({ from: start, to: start + quote[1]!.length });
        text = text.slice(quote[1]!.length);
        offset += quote[1]!.length;
      }
      const item = LIST_ITEM_RE.exec(text);
      if (item) {
        const from = offset + item[1]!.length;
        // An ordered item shows its own number; a bullet shows the glyph its marker stands for.
        listItems.push({ line, marker: /\d/u.test(item[2]!) ? item[2]! : "•", from, to: from + item[2]!.length + item[3]!.length });
      }
      if (/^\s*\|.*\|\s*$/u.test(text)) {
        tableLines.push(line);
        for (const pipe of text.matchAll(/\|/gu)) pipeMarkers.push({ from: offset + (pipe.index ?? 0), to: offset + (pipe.index ?? 0) + 1 });
      }
    }
    if (breakIndex === -1) break;
    start = breakIndex + 1;
    line += 1;
  }
  return { listItems, quoteLines, tableLines, quoteMarkers, pipeMarkers };
}

/** A fenced block's opening run: three or more backticks or tildes, against inline code's single backtick. */
const FENCE_OPENS = ["```", "~~~"] as const;

/** Whether the code span at `from` opens a fence rather than an inline span. */
function isFence(source: string, from: number): boolean {
  return FENCE_OPENS.some((run) => source.startsWith(run, from));
}

/** The line numbers each offset in the document falls on, so a marker knows whether the selection touches its line. */
function lineNumbers(source: string): (offset: number) => number {
  const starts = [0];
  for (let at = source.indexOf("\n"); at !== -1; at = source.indexOf("\n", at + 1)) starts.push(at + 1);
  return (offset: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

/**
 * The markers, formatted runs and hidden runs of one draft. `lines` is the inclusive range of 1-based line numbers the
 * selection touches: a marker on one of those lines stays visible so the operator can put the caret next to it, and
 * every other marker is replaced. A range that ends before it starts (`{ from: 1, to: 0 }`) touches no line, which is
 * how a caller asks for the draft drawn with every marker hidden.
 */
export function composerPreview(source: string, lines: { from: number; to: number }): ComposerPreview {
  const lineOf = lineNumbers(source);
  const hidden: TextRange[] = [];
  const markers: TextRange[] = [];
  const styled: ComposerStyledRange[] = [];
  const touching = (from: number): boolean => {
    const line = lineOf(from);
    return line >= lines.from && line <= lines.to;
  };
  const fences = fenceLineNumbers(source);
  if (source === "") {
    return { hidden, markers, styled, codeLines: fences.code, fenceLines: fences.fences, listItems: [], quoteLines: [], tableLines: [] };
  }
  const blocks = blockLines(source, new Set([...fences.code, ...fences.fences]));
  markers.push(...blocks.quoteMarkers, ...blocks.pipeMarkers);

  const scanned = scanSlack(source);
  for (const span of scanned.spans) {
    const target = touching(span.from) ? markers : hidden;
    for (const marker of span.markers) target.push({ from: marker.from, to: marker.to });
    if (span.body.from < span.body.to) {
      for (const kind of span.kinds) styled.push({ from: span.body.from, to: span.body.to, kind });
    }
  }

  for (const code of scanned.code) {
    // A fence is a block the operator edits; only its inline sibling reads as code inside a line.
    if (isFence(source, code.from)) continue;
    // One backtick at each end and nothing between them is two adjacent backticks: a send leaves that literal text, so
    // the preview hides no marker there and formats no body.
    if (code.to - code.from < 3) continue;
    const target = touching(code.from) ? markers : hidden;
    target.push({ from: code.from, to: code.from + 1 }, { from: code.to - 1, to: code.to });
    styled.push({ from: code.from + 1, to: code.to - 1, kind: "code" });
  }

  const byPosition = (a: TextRange, b: TextRange): number => a.from - b.from || a.to - b.to;
  return {
    hidden: hidden.sort(byPosition),
    markers: markers.sort(byPosition),
    styled: styled.sort(byPosition),
    codeLines: fences.code,
    fenceLines: fences.fences,
    listItems: blocks.listItems,
    quoteLines: blocks.quoteLines,
    tableLines: blocks.tableLines,
  };
}
