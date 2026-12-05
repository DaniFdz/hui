/**
 * The composer's Slack text dialect, converted to standard Markdown at the two boundaries that own meaning: a prompt is
 * sent to the agent as Markdown, and text returned to the composer (a rewound message, a quoted reply, a restored
 * prompt) is converted back to the Slack markers the operator writes.
 *
 * Slack's markers differ from Markdown's: `*bold*` and `_italic_` in Slack, against `**bold**` and `*italic*` in
 * Markdown, with `*_both_*` for both. Each conversion is one left-to-right pass, so a rule never rewrites another
 * rule's output, and fenced or inline code is never rewritten. `read_text_file`, `2 * 3 * 4`, `a * b` and a `* bullet`
 * stay literal, as they do in Slack.
 */
import { withoutEdgeSpaces, type TextEdit } from "./markdown-shortcuts.ts";

/** A span opens after the start of the text, whitespace, or one of the punctuation marks Slack accepts. */
const OPEN = String.raw`(?<![^\s([{<"'])`;
/** A span closes before the end of the text, whitespace, or one of the closing punctuation marks. */
const CLOSE = String.raw`(?![^\s)\]}>.,;:!?"'])`;
const BODY = String.raw`([^\s_*~\n](?:[^_*~\n]*[^\s_*~\n])?)`;

/** Fenced blocks, then inline code: the segments a conversion must leave byte for byte. */
const CODE_SEGMENT_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/u;

type Rule = readonly [RegExp, string];

/** Slack to Markdown, in the order spans claim characters: both, strike, italic, then bold. */
const TO_MARKDOWN: readonly Rule[] = [
  [new RegExp(`${OPEN}\\*_${BODY}_\\*${CLOSE}`, "gu"), "***$1***"],
  [new RegExp(`${OPEN}_\\*${BODY}\\*_${CLOSE}`, "gu"), "***$1***"],
  [new RegExp(`${OPEN}~([^\\s~_\\n](?:[^~_\\n]*[^\\s~_\\n])?)~${CLOSE}`, "gu"), "~~$1~~"],
  [new RegExp(`${OPEN}_${BODY}_${CLOSE}`, "gu"), "*$1*"],
  [new RegExp(`${OPEN}\\*${BODY}\\*${CLOSE}`, "gu"), "**$1**"],
];

/** Markdown to Slack, widening runs first so `***x***` is not read as bold around italic. */
const TO_SLACK: readonly Rule[] = [
  [new RegExp(`\\*\\*\\*${BODY}\\*\\*\\*`, "gu"), "*_$1_*"],
  [new RegExp(`\\*\\*${BODY}\\*\\*`, "gu"), "*$1*"],
  [new RegExp(`__${BODY}__`, "gu"), "*$1*"],
  [new RegExp(`~~${BODY}~~`, "gu"), "~$1~"],
  [new RegExp(`${OPEN}\\*${BODY}\\*${CLOSE}`, "gu"), "_$1_"],
  [new RegExp(`${OPEN}_${BODY}_${CLOSE}`, "gu"), "_$1_"],
];

/** One segment's spans, each rule claiming its own characters: a rule never rewrites another rule's output. */
function convertSegment(segment: string, rules: readonly Rule[]): string {
  const edits: { start: number; end: number; text: string }[] = [];
  for (const [pattern, template] of rules) {
    for (const match of segment.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (edits.some((edit) => start < edit.end && end > edit.start)) continue;
      edits.push({ start, end, text: template.replace("$1", match[1] ?? "") });
    }
  }
  if (edits.length === 0) return segment;
  let out = "";
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    out += segment.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + segment.slice(cursor);
}

function convert(text: string, rules: readonly Rule[]): string {
  if (!text.includes("*") && !text.includes("_") && !text.includes("~")) return text;
  return text
    .split(CODE_SEGMENT_RE)
    .map((segment, index) => index % 2 === 1 ? segment : convertSegment(segment, rules))
    .join("");
}

/** The Markdown a Slack-marked prompt means: `*bold*`, `_italic_`, `*_both_*`, `~strike~`. */
export function slackToMarkdown(text: string): string {
  return convert(text, TO_MARKDOWN);
}

/** The Slack markers a Markdown message means, for text going back into the composer: a rewound or quoted prompt. */
export function markdownToSlack(text: string): string {
  return convert(text, TO_SLACK);
}

type MarkKind = "bold" | "italic" | "strike" | "code";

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
