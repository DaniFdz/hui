import assert from "node:assert/strict";
import { test } from "vitest";
import {
  continueBlockOnShiftEnter,
  continueListOnEnter,
  continueTableOnEnter,
  exitBlockOnShiftEnter,
  fenceEnterAt,
  fenceLineNumbers,
  indentMarkdownLines,
  leaveListOnDelete,
  isHttpUrl,
  isInsideOpenCodeFence,
  wrapSelectionAsLink,
} from "./markdown-shortcuts.ts";

test("isInsideOpenCodeFence tracks top-level, quoted and list-nested fences accurately", () => {
  assert.equal(isInsideOpenCodeFence("hello", 5), false);
  assert.equal(isInsideOpenCodeFence("```", 3), true);
  assert.equal(isInsideOpenCodeFence("```ts", 5), true);
  assert.equal(isInsideOpenCodeFence("```ts\nconst x = 1;", 18), true);
  assert.equal(isInsideOpenCodeFence("```ts\nconst x = 1;\n```", 22), false);
  assert.equal(isInsideOpenCodeFence("```ts\nconst x = 1;\n```\nnext", 27), false);
  // Longer opening fence is not closed by a shorter run.
  assert.equal(isInsideOpenCodeFence("````md\n```\n", 11), true);
  assert.equal(isInsideOpenCodeFence("````md\n```\n````", 15), false);
  // Inline backticks on one line are not a fence.
  assert.equal(isInsideOpenCodeFence("```inline```", 12), false);
  // Caret before the fence is not inside it.
  assert.equal(isInsideOpenCodeFence("before\n```ts\ncode", 6), false);
  // Nested fences inside quotes and lists open and close accurately.
  assert.equal(isInsideOpenCodeFence("> ```js\n> foo()", 15), true);  assert.equal(isInsideOpenCodeFence("> ```js\n> foo()\n> ```", 21), false);
  assert.equal(isInsideOpenCodeFence("- ```\n  x", 9), true);
  assert.equal(isInsideOpenCodeFence("- ```\n  x\n  ```", 15), false);
  assert.equal(isInsideOpenCodeFence("- item\n\n    ```js\n    foo()", 27), true);
  assert.equal(isInsideOpenCodeFence("- item\n\n    ```js\n    foo()\n    ```", 35), false);
});

test("wrapSelectionAsLink handles paste-URL, Mod+K, parenthesized destinations and bracket labels", () => {
  assert.equal(isHttpUrl("https://example.com/docs"), true);
  assert.equal(isHttpUrl("javascript:alert(1)"), false);

  assert.deepEqual(
    wrapSelectionAsLink("read docs now", 5, 9, "https://example.com"),
    { text: "read [docs](https://example.com) now", start: 32, end: 32 },
  );
  assert.deepEqual(
    wrapSelectionAsLink("read foo]bar", 5, 12, "https://example.com"),
    { text: "read [foo\\]bar](https://example.com)", start: 36, end: 36 },
  );
  assert.deepEqual(
    wrapSelectionAsLink("read docs", 5, 9, "https://example.com/a(b)"),
    { text: "read [docs](<https://example.com/a(b)>)", start: 39, end: 39 },
  );
  assert.deepEqual(
    wrapSelectionAsLink("read docs", 5, 9),
    { text: "read [docs]()", start: 12, end: 12 },
  );
  assert.deepEqual(
    wrapSelectionAsLink("read ", 5, 5),
    { text: "read []()", start: 6, end: 6 },
  );
});

test("Shift+Enter on a block's empty last line closes the fence or leaves the quote", () => {
  // Inside a fence, an empty last line closes it and steps into a paragraph below.
  const fence = "```ts\nconst a = 1;\n";
  assert.deepEqual(exitBlockOnShiftEnter(fence, fence.length), {
    text: "```ts\nconst a = 1;\n```\n",
    start: 23,
    end: 23,
  });
  // The opening fence line is content, so Shift+Enter there is still a newline.
  assert.equal(exitBlockOnShiftEnter("```ts", 5), undefined);
  assert.equal(exitBlockOnShiftEnter("```ts\nconst a = 1;", 18), undefined);
  // A quoted fence closes with its own `> ` prefix and leaves the quote too.
  const quoted = "> ```js\n> f()\n> ";
  assert.deepEqual(exitBlockOnShiftEnter(quoted, quoted.length), {
    text: "> ```js\n> f()\n> ```\n",
    start: 20,
    end: 20,
  });
  // An empty quote line loses its markers and the blank line under it ends the quote.
  const quote = "> hello\n> ";
  assert.deepEqual(exitBlockOnShiftEnter(quote, quote.length), { text: "> hello\n\n", start: 9, end: 9 });
  // A quote line holding text is a line break, not an exit.
  assert.equal(exitBlockOnShiftEnter("> hello", 7), undefined);
  // Prose is never a block to leave.
  assert.equal(exitBlockOnShiftEnter("plain", 5), undefined);
});

test("Enter continues a list, numbers it, and ends it on an empty item", () => {
  assert.deepEqual(continueListOnEnter("- item", 6), {
    text: "- item\n- ", start: 9, end: 9,
  });
  assert.deepEqual(continueListOnEnter("1. first", 8), {
    text: "1. first\n2. ", start: 12, end: 12,
  });
  assert.deepEqual(continueListOnEnter("  * nested", 10), {
    text: "  * nested\n  * ", start: 15, end: 15,
  });
  assert.deepEqual(continueListOnEnter("9) nine", 7), {
    text: "9) nine\n10) ", start: 12, end: 12,
  });
  // An item holding no text loses its marker, and the blank line under it ends the list.
  assert.deepEqual(continueListOnEnter("- done\n- ", 9), { text: "- done\n\n", start: 8, end: 8 });
  assert.equal(continueListOnEnter("prose", 5), undefined);
  assert.equal(continueListOnEnter("a * b", 5), undefined);
});

test("Enter inside a fence closes it below the caret, adds lines in it, and leaves it from its empty last line", () => {
  // Typing a fence and pressing Enter closes it at once: the code goes between the two runs.
  assert.deepEqual(fenceEnterAt("```", 3), {
    kind: "open",
    edit: { text: "```\n\n```\n", start: 4, end: 4 },
  });
  // The draft's own line break after the opening line is reused, never doubled.
  assert.deepEqual(fenceEnterAt("```\n", 3), { kind: "open", edit: { text: "```\n\n```\n", start: 4, end: 4 } });
  // A quoted fence closes with its container prefix, and its empty last line leaves the quote too.
  assert.deepEqual(fenceEnterAt("> ```js", 7), { kind: "open", edit: { text: "> ```js\n\n> ```\n", start: 8, end: 8 } });

  // A body line breaks the line above the closing fence, never sending half-written code.
  assert.deepEqual(fenceEnterAt("```\ncode", 8), { kind: "line" });

  // The empty last line leaves the block for a paragraph below it, dropping that line and opening one under the closer.
  assert.deepEqual(fenceEnterAt("```\ncode\n\n```\n", 9), {
    kind: "exit",
    edit: { text: "```\ncode\n```\n\n", start: 13, end: 13 },
  });
  // An open fence gets its closing run on that line.
  assert.deepEqual(fenceEnterAt("```\ncode\n", 9), {
    kind: "exit",
    edit: { text: "```\ncode\n```\n", start: 13, end: 13 },
  });
  // A quoted fence closes in its container and leaves a paragraph outside the quote.
  assert.deepEqual(fenceEnterAt("> ```js\n> ", 10), {
    kind: "exit",
    edit: { text: "> ```js\n> ```\n", start: 14, end: 14 },
  });

  // The closing fence line itself is outside the block, where Enter sends.
  assert.equal(fenceEnterAt("```\ncode\n```", 12), undefined);
  assert.equal(fenceEnterAt("plain prose", 5), undefined);
});

test("delete on an empty list item leaves the list in one press", () => {
  // The marker goes and the caret stays on the line it was on, so the next delete joins the lines above.
  assert.deepEqual(leaveListOnDelete("- one\n- ", 9), { text: "- one\n", start: 6, end: 6 });
  assert.deepEqual(leaveListOnDelete("- one\n  * ", 12), { text: "- one\n", start: 6, end: 6 });
  assert.deepEqual(leaveListOnDelete("- ", 2), { text: "", start: 0, end: 0 });
  // An item holding text is the browser's own deletion.
  assert.equal(leaveListOnDelete("- one", 5), undefined);
  assert.equal(leaveListOnDelete("plain", 5), undefined);
});

test("Enter keeps a table's rows going and ends it on a row holding no text", () => {
  assert.deepEqual(continueTableOnEnter("| a | b |", 9), {
    text: "| a | b |\n|  |  |", start: 12, end: 12,
  });
  // The caret may sit in any cell: the row goes under the line and the caret moves into it.
  assert.deepEqual(continueTableOnEnter("| a | b |", 3), {
    text: "| a | b |\n|  |  |", start: 12, end: 12,
  });
  assert.deepEqual(continueTableOnEnter("| --- | --- |", 13), {
    text: "| --- | --- |\n|  |  |", start: 16, end: 16,
  });
  // A row holding no text leaves the table with the blank line that ends it.
  assert.deepEqual(continueTableOnEnter("| a | b |\n|  |  |", 17), { text: "| a | b |\n\n", start: 11, end: 11 });
  assert.equal(continueTableOnEnter("plain prose", 5), undefined);
  assert.equal(continueTableOnEnter("- one | two", 7), undefined);
});

test("fenceLineNumbers covers a block's code and fence lines", () => {
  assert.deepEqual(fenceLineNumbers("```ts\nconst a = 1;\n```\nafter"), { code: [2], fences: [1, 3] });
  assert.deepEqual(fenceLineNumbers("> ```js\n> f()\n> g()"), { code: [2, 3], fences: [1] });
  assert.deepEqual(fenceLineNumbers("plain"), { code: [], fences: [] });
});

test("Shift+Enter continues a list exactly as Enter does, and adds a line inside a quote", () => {
  assert.deepEqual(continueBlockOnShiftEnter("- item", 6), {
    text: "- item\n- ", start: 9, end: 9,
  });
  assert.deepEqual(continueBlockOnShiftEnter("1. item", 7), {
    text: "1. item\n2. ", start: 11, end: 11,
  });
  // A second Shift+Enter on the empty item leaves the list with the blank line that ends it.
  assert.deepEqual(continueBlockOnShiftEnter("- item\n- ", 9), { text: "- item\n\n", start: 8, end: 8 });
  assert.deepEqual(continueBlockOnShiftEnter("> hello", 7), {
    text: "> hello\n> ", start: 10, end: 10,
  });
  // The exit owns the empty lines, and prose keeps the plain line break.
  assert.equal(continueBlockOnShiftEnter("", 0), undefined);
  assert.equal(continueBlockOnShiftEnter("plain", 5), undefined);
});

test("indentMarkdownLines respects leading newline, exclusive selection end, lists and open fences", () => {
  assert.equal(indentMarkdownLines("plain prose", 5, 5, false), undefined);
  assert.equal(indentMarkdownLines("\n- item", 0, 0, false), undefined);
  assert.deepEqual(
    indentMarkdownLines("- first\nsecond", 0, 8, false),
    { text: "  - first\nsecond", start: 2, end: 10 },
  );
  assert.deepEqual(
    indentMarkdownLines("- item", 6, 6, false),
    { text: "  - item", start: 8, end: 8 },
  );
  assert.deepEqual(
    indentMarkdownLines("  - item", 8, 8, true),
    { text: "- item", start: 6, end: 6 },
  );
  assert.deepEqual(
    indentMarkdownLines("```ts\nconst a = 1;", 18, 18, false),
    { text: "```ts\n  const a = 1;", start: 20, end: 20 },
  );
});
