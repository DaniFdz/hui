/**
 * The composer preview's own contract: which characters it hides, which it keeps visible on the edited line, what it
 * formats, and the one thing that must never drift — the text it reads as a marker is the text a send converts.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { composerPreview } from "./preview.ts";
import { slackToMarkdown } from "./slack-markdown.ts";

/** The draft with every marker hidden: no line is being edited. */
const untouched = (source: string) => composerPreview(source, { from: 1, to: 0 });

/** The draft with the caret on `line`, whose markers therefore stay visible. */
const caretOn = (source: string, line: number) => composerPreview(source, { from: line, to: line });

test("a formatted span hides its markers and formats the text between them", () => {
  const preview = untouched("*bold* and _italic_ and ~gone~");
  assert.deepEqual(preview.hidden, [
    { from: 0, to: 1 }, { from: 5, to: 6 },
    { from: 11, to: 12 }, { from: 18, to: 19 },
    { from: 24, to: 25 }, { from: 29, to: 30 },
  ]);
  assert.deepEqual(preview.styled, [
    { from: 1, to: 5, kind: "bold" },
    { from: 12, to: 18, kind: "italic" },
    { from: 25, to: 29, kind: "strike" },
  ]);
  assert.deepEqual(preview.markers, []);
});

test("a both-formatted span carries both kinds over one body, in either marker order", () => {
  for (const source of ["*_both_*", "_*both*_"]) {
    const preview = untouched(source);
    assert.deepEqual(preview.styled.map((range) => range.kind).sort(), ["bold", "italic"], source);
    assert.deepEqual(preview.styled.map((range) => [range.from, range.to]), [[2, 6], [2, 6]], source);
    assert.equal(preview.hidden.length, 4, source);
  }
});

test("markers on the line the caret is on stay visible, and the others are replaced", () => {
  const source = "*one* plain\n*two* plain";
  const second = caretOn(source, 2);
  assert.deepEqual(second.hidden, [{ from: 0, to: 1 }, { from: 4, to: 5 }], "the first line's markers hide");
  assert.deepEqual(second.markers, [{ from: 12, to: 13 }, { from: 16, to: 17 }], "the caret's own line keeps them");
  assert.deepEqual(caretOn(source, 1).markers, [{ from: 0, to: 1 }, { from: 4, to: 5 }]);
  // A selection spanning both lines shows every marker it covers.
  const both = composerPreview(source, { from: 1, to: 2 });
  assert.deepEqual(both.hidden, []);
  assert.equal(both.markers.length, 4);
});

test("fenced blocks, bullets, quotes, ordered items and tables stay literal text", () => {
  const cell = "*a*";
  const source = `* a bullet\n> a quote\n1. an item\n\n\`\`\`\n*bold in code*\n\`\`\`\n\n| ${cell} | b |`;
  const preview = untouched(source);
  const at = source.indexOf(cell);
  // Only the table cell's own emphasis is a span: a block's markers are not, nor is anything inside a fence.
  assert.deepEqual(preview.styled, [{ from: at + 1, to: at + 2, kind: "bold" }]);
  assert.deepEqual(preview.hidden, [{ from: at, to: at + 1 }, { from: at + 2, to: at + 3 }]);
});

test("inline code hides its backticks and reads as code; a fence's own run does not", () => {
  const preview = untouched("run `npm test` now");
  assert.deepEqual(preview.hidden, [{ from: 4, to: 5 }, { from: 13, to: 14 }]);
  assert.deepEqual(preview.styled, [{ from: 5, to: 13, kind: "code" }]);
  assert.deepEqual(untouched("```\n`x`\n```").styled, [], "nothing inside a fence is a span of its own");
  assert.deepEqual(untouched("``").styled, [], "empty code is no body to format");
});

test("an empty inline span stays literal text, exactly as a send leaves it", () => {
  // Two adjacent backticks are no code span to the conversion, so the preview must not hide them either.
  for (const source of ["``", "a `` b", "`` `x` ``"]) {
    const preview = untouched(source);
    assert.equal(preview.hidden.some((range) => source.slice(range.from, range.to).includes("``")), false, source);
    assert.equal(slackToMarkdown(source), source, source);
  }
  // The span that does have a body keeps its own markers and formats only that body.
  assert.deepEqual(untouched("`` `x` ``").hidden, [{ from: 3, to: 4 }, { from: 5, to: 6 }]);
});

test("literal markers and padding stay plain text", () => {
  for (const source of ["read_text_file", "2 * 3 * 4", "a * b", "a*b*", "a_b_c", "price~tag", "* bullet", ""]) {
    const preview = untouched(source);
    assert.deepEqual({ hidden: preview.hidden, markers: preview.markers, styled: preview.styled }, { hidden: [], markers: [], styled: [] }, source);
  }
});

test("list items, quotes and table rows draw around the characters typed", () => {
  const preview = untouched("- bullet\n1. ordered\n> quoted\n| a | b |\n| - | - |");
  assert.deepEqual(preview.listItems, [
    { line: 1, marker: "•", from: 0, to: 2 },
    { line: 2, marker: "1.", from: 9, to: 12 },
  ]);
  assert.deepEqual(preview.quoteLines, [3]);
  assert.deepEqual(preview.tableLines, [4, 5]);
  // The marker runs stay in the source; the box mutes what it draws around them.
  assert.deepEqual(preview.markers, [
    { from: 20, to: 22 },
    { from: 29, to: 30 }, { from: 33, to: 34 }, { from: 37, to: 38 },
    { from: 39, to: 40 }, { from: 43, to: 44 }, { from: 47, to: 48 },
  ]);

  // A fence's own text is never a list, a quote or a table, and prose is none of them either.
  const fenced = untouched("```\n- not a list\n| a | b |\n```");
  assert.deepEqual(fenced.listItems, []);
  assert.deepEqual(fenced.tableLines, []);
  const prose = untouched("read_text_file and 2 * 3 * 4");
  assert.deepEqual(prose.listItems, []);
  assert.deepEqual(prose.quoteLines, []);
  assert.deepEqual(prose.tableLines, []);
});

test("a fenced block's lines are the ones it draws as code, fences included", () => {
  const closed = untouched("```ts\nconst a = 1;\n```\nafter");
  assert.deepEqual(closed.codeLines, [2]);
  assert.deepEqual(closed.fenceLines, [1, 3]);
  // An unclosed fence runs to the end of the draft, and a quoted one draws inside its container.
  const open = untouched("> ```js\n> f()\n> g()");
  assert.deepEqual(open.codeLines, [2, 3]);
  assert.deepEqual(open.fenceLines, [1]);
  // Prose, and inline code on a line of its own, draw no block: only a fence line opens one.
  const prose = untouched("plain prose and `inline code`");
  assert.deepEqual(prose.codeLines, []);
  assert.deepEqual(prose.fenceLines, []);
});

test("the preview reads exactly the characters a send converts", () => {
  for (const source of ["*bold*", "_italic_", "*_both_*", "_*both*_", "~strike~", "a *b* c", "`a` *b* `c`", "a * b"]) {
    const preview = untouched(source);
    // What the preview leaves visible carries the words a send writes, marker for marker.
    const visible = [...preview.hidden].reverse()
      .reduce((text, range) => text.slice(0, range.from) + text.slice(range.to), source);
    assert.equal(visible.replaceAll(/[*_~`]/gu, ""), slackToMarkdown(source).replaceAll(/[*_~`]/gu, ""), source);
  }
});
