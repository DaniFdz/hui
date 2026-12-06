/**
 * The composer's Slack text dialect, converted to standard Markdown at the two boundaries that own meaning: a prompt is
 * sent to the agent as Markdown, and text returned to the composer (a rewound message, a quoted reply, a restored
 * prompt) is converted back to the Slack markers the operator writes.
 *
 * Slack's markers differ from Markdown's: `*bold*` and `_italic_` in Slack, against `**bold**` and `*italic*` in
 * Markdown, with `*_both_*` for both. Each conversion is one left-to-right pass, so a rule never rewrites another
 * rule's output, and fenced or inline code is never rewritten. `read_text_file`, `2 * 3 * 4`, `a * b` and a `* bullet`
 * stay literal, as they do in Slack.
 *
 * One scanner answers both questions the dialect is asked: `convert` renders a span's markers, and `scanSlack` hands
 * the same spans to the composer's live preview (`preview.ts`), so the box and the Markdown a send writes can never
 * disagree about which characters are markers and which are text.
 */
import { withoutEdgeSpaces, type TextEdit } from "./markdown-shortcuts.ts";

/** A span's meaning, whether it is drawn as formatted text or written as markers. */
export type MarkKind = "bold" | "italic" | "strike" | "code";

/** A run of characters in the source text. */
export type TextRange = { from: number; to: number };

/** A span opens after the start of the text, whitespace, or one of the punctuation marks Slack accepts. */
const OPEN = String.raw`(?<![^\s([{<"'])`;
/** A span closes before the end of the text, whitespace, or one of the closing punctuation marks. */
const CLOSE = String.raw`(?![^\s)\]}>.,;:!?"'])`;
const BODY = String.raw`([^\s_*~\n](?:[^_*~\n]*[^\s_*~\n])?)`;

/** Fenced blocks, then inline code: the segments a conversion must leave byte for byte. */
const CODE_SEGMENT_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/u;

/** One marker run a rule claims: what the run means, and how many characters it is. */
type Marker = { kind: MarkKind; length: number };

/**
 * One conversion rule. Its pattern is global and captures the body; `open` and `close` are the marker runs the match
 * is written as, and `markers` names the source runs it claims, outermost first.
 */
type Rule = {
  pattern: RegExp;
  open: string;
  close: string;
  markers: readonly Marker[];
};

/** One span a rule claimed: its markers, the body they format, and the text the conversion writes for the whole span. */
export type SlackSpan = {
  from: number;
  to: number;
  /** Every source marker run the span claims: its opening run, then its closing run mirrored. */
  markers: readonly (TextRange & { kind: MarkKind })[];
  /** The characters between the markers, which the span formats. Empty for a span with no body. */
  body: TextRange;
  /** The meanings the body carries, so `*_x_*` is both at once. */
  kinds: readonly MarkKind[];
  /** What the conversion writes for `from`–`to`: the same body between the other dialect's markers. */
  markdown: string;
};

/** Everything one scan found: the code no rule touches, and the spans the rules claimed, in document order. */
export type SlackScan = {
  /** Fenced blocks and inline code spans, byte for byte: no rule rewrites anything inside one. */
  code: readonly TextRange[];
  spans: readonly SlackSpan[];
};

/** Slack to Markdown, in the order spans claim characters: both, strike, italic, then bold. */
const TO_MARKDOWN: readonly Rule[] = [
  { pattern: new RegExp(`${OPEN}\\*_${BODY}_\\*${CLOSE}`, "gu"), open: "***", close: "***", markers: [{ kind: "bold", length: 1 }, { kind: "italic", length: 1 }] },
  { pattern: new RegExp(`${OPEN}_\\*${BODY}\\*_${CLOSE}`, "gu"), open: "***", close: "***", markers: [{ kind: "italic", length: 1 }, { kind: "bold", length: 1 }] },
  { pattern: new RegExp(`${OPEN}~([^\\s~_\\n](?:[^~_\\n]*[^\\s~_\\n])?)~${CLOSE}`, "gu"), open: "~~", close: "~~", markers: [{ kind: "strike", length: 1 }] },
  { pattern: new RegExp(`${OPEN}_${BODY}_${CLOSE}`, "gu"), open: "*", close: "*", markers: [{ kind: "italic", length: 1 }] },
  { pattern: new RegExp(`${OPEN}\\*${BODY}\\*${CLOSE}`, "gu"), open: "**", close: "**", markers: [{ kind: "bold", length: 1 }] },
];

/** Markdown to Slack, widening runs first so `***x***` is not read as bold around italic. */
const TO_SLACK: readonly Rule[] = [
  { pattern: new RegExp(`\\*\\*\\*${BODY}\\*\\*\\*`, "gu"), open: "*_", close: "_*", markers: [{ kind: "bold", length: 2 }, { kind: "italic", length: 1 }] },
  { pattern: new RegExp(`\\*\\*${BODY}\\*\\*`, "gu"), open: "*", close: "*", markers: [{ kind: "bold", length: 2 }] },
  { pattern: new RegExp(`__${BODY}__`, "gu"), open: "*", close: "*", markers: [{ kind: "bold", length: 2 }] },
  { pattern: new RegExp(`~~${BODY}~~`, "gu"), open: "~", close: "~", markers: [{ kind: "strike", length: 2 }] },
  { pattern: new RegExp(`${OPEN}\\*${BODY}\\*${CLOSE}`, "gu"), open: "_", close: "_", markers: [{ kind: "italic", length: 1 }] },
  { pattern: new RegExp(`${OPEN}_${BODY}_${CLOSE}`, "gu"), open: "_", close: "_", markers: [{ kind: "italic", length: 1 }] },
];

/** A rule's whole match, body included: its markers are `markers` long at each end. */
function spanOf(
  base: number,
  match: RegExpExecArray,
  rule: Rule,
  body: string,
): SlackSpan {
  const from = base + match.index;
  const to = from + match[0].length;
  const openLength = rule.markers.reduce((total, marker) => total + marker.length, 0);
  const markers: (TextRange & { kind: MarkKind })[] = [];
  let opening = from;
  for (const marker of rule.markers) {
    markers.push({ kind: marker.kind, from: opening, to: opening + marker.length });
    opening += marker.length;
  }
  // The closing run mirrors the opening one in reading order: the innermost marker closes first, so the outermost —
  // `rule.markers`'s first — is the run's rightmost character.
  let closing = to;
  for (const marker of rule.markers) {
    markers.push({ kind: marker.kind, from: closing - marker.length, to: closing });
    closing -= marker.length;
  }
  return {
    from,
    to,
    markers,
    body: { from: from + openLength, to: to - openLength },
    kinds: rule.markers.map((marker) => marker.kind),
    markdown: `${rule.open}${body}${rule.close}`,
  };
}

/** One stretch of text between code segments: the rules' matches inside it, in document order. */
function scanSegment(text: string, from: number, to: number, rules: readonly Rule[]): SlackSpan[] {
  const segment = text.slice(from, to);
  const found: { start: number; end: number; span: SlackSpan }[] = [];
  for (const rule of rules) {
    for (const match of segment.matchAll(rule.pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (found.some((earlier) => start < earlier.end && end > earlier.start)) continue;
      found.push({ start, end, span: spanOf(from, match, rule, match[1] ?? "") });
    }
  }
  return found.sort((a, b) => a.start - b.start).map((entry) => entry.span);
}

/**
 * One left-to-right pass over `text` with one dialect's rules: the code segments it leaves alone, and the spans the
 * rules claim. The single source of truth behind both conversions and the composer's preview.
 */
function scan(text: string, rules: readonly Rule[]): SlackScan {
  const code: TextRange[] = [];
  const spans: SlackSpan[] = [];
  let cursor = 0;
  for (const match of text.matchAll(new RegExp(CODE_SEGMENT_RE.source, "gu"))) {
    const from = match.index;
    const to = from + match[0].length;
    code.push({ from, to });
    spans.push(...scanSegment(text, cursor, from, rules));
    cursor = to;
  }
  spans.push(...scanSegment(text, cursor, text.length, rules));
  return { code, spans };
}

/** The Slack spans a composer draws as formatted text: exactly the scan `slackToMarkdown` converts. */
export function scanSlack(text: string): SlackScan {
  return scan(text, TO_MARKDOWN);
}

function convert(text: string, rules: readonly Rule[]): string {
  if (!text.includes("*") && !text.includes("_") && !text.includes("~")) return text;
  let out = "";
  let cursor = 0;
  for (const span of scan(text, rules).spans) {
    out += text.slice(cursor, span.from) + span.markdown;
    cursor = span.to;
  }
  return out + text.slice(cursor);
}

/** The Markdown a Slack-marked prompt means: `*bold*`, `_italic_`, `*_both_*`, `~strike~`. */
export function slackToMarkdown(text: string): string {
  return convert(text, TO_MARKDOWN);
}

/** The Slack markers a Markdown message means, for text going back into the composer: a rewound or quoted prompt. */
export function markdownToSlack(text: string): string {
  return convert(text, TO_SLACK);
}

/** The Slack marker a shortcut writes, and the runs around a wrapped selection it may unwrap. */
const MARKS = {
  bold: { marker: "*", outer: ["*", "**"] },
  italic: { marker: "_", outer: ["_"] },
  strike: { marker: "~", outer: ["~", "~~"] },
  code: { marker: "`", outer: ["`"] },
} as const;

/** A backtick run long enough to hold `inner`, since code may itself contain backticks. */
function codeFence(inner: string): { marker: string; pad: string } {
  let maxRun = 0;
  let run = 0;
  for (const ch of inner) {
    run = ch === "`" ? run + 1 : 0;
    if (run > maxRun) maxRun = run;
  }
  return { marker: "`".repeat(maxRun + 1), pad: inner.startsWith("`") || inner.endsWith("`") ? " " : "" };
}

/**
 * Wraps or unwraps a selection with the marker its shortcut writes: `⌘B` gives `*bold*`, `⌘I` gives `_italic_`,
 * `⌘⇧X` gives `~strike~` and `⌘E` gives a backtick span. A selection already wrapped by the Slack marker, or by its
 * Markdown equivalent, is unwrapped. Padded selections keep their spaces outside the markers.
 */
export function toggleSlackMark(text: string, start: number, end: number, kind: MarkKind): TextEdit {
  const { marker, outer } = MARKS[kind];
  const { from, to } = withoutEdgeSpaces(text, start, end);

  // A wider run first: `**bold**` is one bold span, not two italic ones.
  for (const run of [...outer].sort((a, b) => b.length - a.length)) {
    if (from >= run.length && to + run.length <= text.length
      && text.slice(from - run.length, from) === run
      && text.slice(to, to + run.length) === run) {
      return {
        text: text.slice(0, from - run.length) + text.slice(from, to) + text.slice(to + run.length),
        start: from - run.length,
        end: to - run.length,
      };
    }
  }

  const selected = text.slice(from, to);
  const wrap = kind === "code" ? codeFence(selected) : { marker, pad: "" };
  const opening = `${wrap.marker}${wrap.pad}`;
  const closing = `${wrap.pad}${wrap.marker}`;
  return {
    text: `${text.slice(0, from)}${opening}${selected}${closing}${text.slice(to)}`,
    start: from + opening.length,
    end: from + opening.length + selected.length,
  };
}
