import assert from "node:assert/strict";
import { test } from "vitest";

import { isStopCommand, speakable, SpeechChunker } from "./speech-text.ts";

test("speakable strips Markdown and skips code, tables and rules", () => {
  assert.equal(speakable("## Short answers"), "Short answers");
  assert.equal(speakable("- **Done**: `npm test` passes"), "Done: npm test passes");
  assert.equal(speakable("[the pull request](https://example.com/pr/1) is ready."), "the pull request is ready.");
  assert.equal(speakable("See https://example.com/very/long?path for details."), "See a link for details.");
  assert.equal(speakable("| a | b |"), "");
  assert.equal(speakable("---"), "");
  assert.equal(speakable("```"), "");
  assert.equal(speakable("🙂"), "");
});

test("the chunker emits complete sentences as text streams, skipping code blocks", () => {
  const chunker = new SpeechChunker();
  assert.deepEqual(chunker.push("The Apple Pay fix is ready. The payment"), ["The Apple Pay fix is ready."]);
  assert.deepEqual(chunker.push("The Apple Pay fix is ready. The payment"), [], "an unfinished sentence waits");
  // A complete line ends a sentence; a fenced code block is skipped whole.
  assert.deepEqual(chunker.push("The Apple Pay fix is ready. The payment sheet passed its tests.\n```js\nconst x = 1.\n```\nNow it waits for you."), [
    "The payment sheet passed its tests.",
  ]);
  // With final, the trailing text is spoken even without punctuation.
  assert.deepEqual(chunker.push("The Apple Pay fix is ready. The payment sheet passed its tests.\n```js\nconst x = 1.\n```\nNow it waits for you.", true), ["Now it waits for you."]);
  const tail = new SpeechChunker();
  assert.deepEqual(tail.push("Almost done without a period", true), ["Almost done without a period"]);
});

test("abbreviations and numbered list markers do not split sentences", () => {
  const chunker = new SpeechChunker();
  assert.deepEqual(chunker.push("See e.g. the file. It waits for a review.", true), ["See e.g. the file.", "It waits for a review."]);
  const list = new SpeechChunker();
  assert.deepEqual(list.push("1. run the tests\n2. merge the change\n", true), ["run the tests", "merge the change"]);
});

test("stop commands stop instead of being sent as messages", () => {
  for (const phrase of ["stop", "Stop.", "stop it", "be quiet", "never mind", "please stop", "okay stop"]) {
    assert.equal(isStopCommand(phrase), true, phrase);
  }
  for (const phrase of ["stop the server", "please don't stop", "stopping", "no"]) {
    assert.equal(isStopCommand(phrase), false, phrase);
  }
});
