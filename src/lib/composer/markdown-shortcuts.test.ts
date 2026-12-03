import assert from "node:assert/strict";
import { test } from "vitest";
import {
  indentMarkdownLines,
  isHttpUrl,
  isInsideOpenCodeFence,
  toggleMarkdownWrap,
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
  assert.equal(isInsideOpenCodeFence("> ```js\n> foo()", 15), true);
  assert.equal(isInsideOpenCodeFence("> ```js\n> foo()\n> ```", 21), false);
  assert.equal(isInsideOpenCodeFence("- ```\n  x", 9), true);
  assert.equal(isInsideOpenCodeFence("- ```\n  x\n  ```", 15), false);
  assert.equal(isInsideOpenCodeFence("- item\n\n    ```js\n    foo()", 27), true);
  assert.equal(isInsideOpenCodeFence("- item\n\n    ```js\n    foo()\n    ```", 35), false);
});

test("toggleMarkdownWrap wraps, unwraps, preserves bold when italicizing, trims edge spaces and widens backticks", () => {
  const bolded = toggleMarkdownWrap("hello world", 6, 11, "**");
  assert.deepEqual(bolded, { text: "hello **world**", start: 8, end: 13 });
  const unbolded = toggleMarkdownWrap(bolded.text, bolded.start, bolded.end, "**");
  assert.deepEqual(unbolded, { text: "hello world", start: 6, end: 11 });

  // Italicizing bold text adds `*` around it instead of stripping `**`.
  const boldAndItalic = toggleMarkdownWrap("**bold**", 2, 6, "*");
  assert.deepEqual(boldAndItalic, { text: "***bold***", start: 3, end: 7 });
  const backToBold = toggleMarkdownWrap(boldAndItalic.text, boldAndItalic.start, boldAndItalic.end, "*");
  assert.deepEqual(backToBold, { text: "**bold**", start: 2, end: 6 });

  // Edge spaces stay outside emphasis markers.
  assert.deepEqual(toggleMarkdownWrap("say a ", 4, 6, "**"), { text: "say **a** ", start: 6, end: 7 });

  // Inline code containing backticks widens its fence cleanly.
  assert.deepEqual(toggleMarkdownWrap("hello`world", 0, 11, "`"), { text: "``hello`world``", start: 2, end: 13 });

  const unwrappedIncludingMarkers = toggleMarkdownWrap("hello **world**", 6, 15, "**");
  assert.deepEqual(unwrappedIncludingMarkers, { text: "hello world", start: 6, end: 11 });

  const emptyCaret = toggleMarkdownWrap("say ", 4, 4, "`");
  assert.deepEqual(emptyCaret, { text: "say ``", start: 5, end: 5 });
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
