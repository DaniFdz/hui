import assert from "node:assert/strict";
import { test } from "vitest";
import { markdownToSlack, scanSlack, slackToMarkdown, toggleSlackMark } from "./slack-markdown.ts";

test("Slack's bold, italic and both become the Markdown those words mean", () => {
  assert.equal(slackToMarkdown("*bold*"), "**bold**");
  assert.equal(slackToMarkdown("_italic_"), "*italic*");
  assert.equal(slackToMarkdown("*_both_*"), "***both***");
  assert.equal(slackToMarkdown("_*both*_"), "***both***");
  assert.equal(slackToMarkdown("~strike~"), "~~strike~~");
  assert.equal(slackToMarkdown("a *bold* word and an _italic_ one"), "a **bold** word and an *italic* one");
  assert.equal(slackToMarkdown("*one* then _two_"), "**one** then *two*");
  assert.equal(slackToMarkdown("a (_padded_) span"), "a (*padded*) span");
});

test("Markdown already in the text keeps its meaning, and a round trip returns the Slack it came from", () => {
  for (const text of ["**bold**", "__bold__", "***both***", "~~strike~~", "`*not bold*`"]) {
    assert.equal(slackToMarkdown(text), text, text);
  }
  const slack = "*a* _b_ *_c_* ~d~";
  assert.equal(markdownToSlack(slackToMarkdown(slack)), slack);
  assert.equal(markdownToSlack("**bold** and *italic* and ~~gone~~"), "*bold* and _italic_ and ~gone~");
  assert.equal(markdownToSlack("***both***"), "*_both_*");
});

test("literal asterisks, underscores and tildes stay literal, and code is never rewritten", () => {
  assert.equal(slackToMarkdown("read_text_file"), "read_text_file");
  assert.equal(slackToMarkdown("2 * 3 * 4"), "2 * 3 * 4");
  assert.equal(slackToMarkdown("a * b"), "a * b");
  assert.equal(slackToMarkdown("* a bullet"), "* a bullet");
  assert.equal(slackToMarkdown("a*b*"), "a*b*");
  assert.equal(slackToMarkdown("a_b_c"), "a_b_c");
  assert.equal(slackToMarkdown("price~tag"), "price~tag");
  assert.equal(slackToMarkdown("`*bold*` and ```\n_italic_\n```"), "`*bold*` and ```\n_italic_\n```");
  assert.equal(slackToMarkdown("`a` *b* `c`"), "`a` **b** `c`");
});

test("the Slack shortcut markers wrap, unwrap and convert inner Markdown", () => {
  assert.deepEqual(toggleSlackMark("plain words", 0, 11, "bold"), {
    text: "*plain words*", start: 1, end: 12,
  });
  assert.deepEqual(toggleSlackMark("*plain words*", 1, 12, "bold"), {
    text: "plain words", start: 0, end: 11,
  });
  assert.deepEqual(toggleSlackMark("**plain words**", 2, 13, "bold"), {
    text: "plain words", start: 0, end: 11,
  });
  assert.deepEqual(toggleSlackMark("plain words", 0, 11, "italic"), {
    text: "_plain words_", start: 1, end: 12,
  });
  assert.deepEqual(toggleSlackMark("_plain words_", 1, 12, "italic"), {
    text: "plain words", start: 0, end: 11,
  });
  assert.deepEqual(toggleSlackMark("plain words", 0, 11, "strike"), {
    text: "~plain words~", start: 1, end: 12,
  });
  assert.deepEqual(toggleSlackMark("plain words", 0, 11, "code"), {
    text: "`plain words`", start: 1, end: 12,
  });
  // Padding stays outside the markers, and inner Markdown becomes Slack.
  assert.deepEqual(toggleSlackMark("a plain words b", 2, 13, "bold"), {
    text: "a *plain words* b", start: 3, end: 14,
  });
  assert.deepEqual(toggleSlackMark("_inner_", 0, 7, "bold"), {
    text: "*_inner_*", start: 1, end: 8,
  });
});

test("a both-formatted span labels each of its four marker runs with the kind that run is", () => {
  const labelled = (source: string) => scanSlack(source).spans[0]!.markers
    .map((marker) => `${source.slice(marker.from, marker.to)}:${marker.kind}@${marker.from}`)
    .sort((a, b) => Number(a.slice(a.lastIndexOf("@") + 1)) - Number(b.slice(b.lastIndexOf("@") + 1)));
  // `*_x_*`: bold outside, italic inside. The closing run reads `_` then `*`, so the underscore closes the italic
  // and the asterisk closes the bold — a reversed list paired with forward offsets swapped those two labels.
  assert.deepEqual(labelled("*_x_*"), ["*:bold@0", "_:italic@1", "_:italic@3", "*:bold@4"]);
  assert.deepEqual(labelled("_*x*_"), ["_:italic@0", "*:bold@1", "*:bold@3", "_:italic@4"]);
});
