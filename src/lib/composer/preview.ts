/**
 * What the composer draws in place of the Slack markers the operator typed: the runs to hide, the runs to show muted
 * (on the line being edited), and the runs whose text carries a format.
 *
 * It reads the source through the same scanner a send converts (`scanSlack` in `slack-markdown.ts`), so the box and the
 * Markdown that leaves it can never disagree about which characters are markers. Block structure stays literal text,
 * as it always was: `- ` bullets, `> ` quotes, ordered items and tables are what the operator edits, and a fenced code
 * block's lines are the one block the preview does draw — as the lines a code block covers, never as changed text.
 * Inline code is the one span whose markers are backticks, and it carries the `code` format.
 */
import { fenceLineNumbers } from "./markdown-shortcuts.ts";
import { scanSlack, type MarkKind, type TextRange } from "./slack-markdown.ts";

/** A run the marker draws nothing for, formatted by what it wraps. */
export type ComposerStyledRange = TextRange & { kind: MarkKind };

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
};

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
  if (source === "") return { hidden, markers, styled, codeLines: fences.code, fenceLines: fences.fences };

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
  };
}
