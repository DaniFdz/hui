/**
 * The compaction summary's line naming `session_transcript`: that it goes on once per summary however many a request
 * carries, that it reaches only the summary message, and that a request without a summary is left exactly as it was.
 * `server/runtimes/durable.test.ts` proves it on a real compaction request and transcript row.
 */
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import type { Message } from "@earendil-works/pi-ai";
import { test } from "vitest";
import {
  COMPACTION_SUMMARY_PREFIX, COMPACTION_SUMMARY_SUFFIX, messagesWithRecallFooter, RECALL_FOOTER, RECALL_TOOL, withRecallFooter,
} from "./compaction-recall.ts";

const wrapped = (summary: string) => `${COMPACTION_SUMMARY_PREFIX}${summary}${COMPACTION_SUMMARY_SUFFIX}`;
const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 }) as Message;
const summaryMessage = (summary: string): Message => user(wrapped(summary));

test("the line names the tool it is about", () => {
  assert.match(RECALL_FOOTER, /`session_transcript`/u);
  assert.match(RECALL_FOOTER, /action "search"/u);
  assert.equal(RECALL_TOOL, "session_transcript");
});

test("withRecallFooter adds the line once, and a text that already ends with it is left alone", () => {
  assert.equal(withRecallFooter("SUMMARY"), `SUMMARY\n\n${RECALL_FOOTER}`);
  assert.equal(withRecallFooter(withRecallFooter("SUMMARY")), `SUMMARY\n\n${RECALL_FOOTER}`, "idempotent");
  assert.equal(withRecallFooter(`SUMMARY\n\n${RECALL_FOOTER}`), `SUMMARY\n\n${RECALL_FOOTER}`, "already there");
  assert.equal(withRecallFooter(""), `\n\n${RECALL_FOOTER}`, "an empty text has only the line to say");
});

test("only the compaction summary gets the line, and every other part and message is untouched", () => {
  const summary = summaryMessage("The API key rotates weekly.");
  const answer = { role: "assistant", content: [{ type: "text", text: "Noted." }, { type: "thinking", thinking: "hm" }], timestamp: 2 } as unknown as Message;
  const after = user("next question");
  const messages = [summary, answer, after];
  const replaced = messagesWithRecallFooter(messages);
  assert.ok(replaced);
  assert.deepEqual(replaced.map((message) => message.role), ["user", "assistant", "user"]);
  assert.deepEqual(replaced[0], user(wrapped("The API key rotates weekly.").concat(`\n\n${RECALL_FOOTER}`)));
  assert(isDeepStrictEqual(replaced[1], answer), "another message's content is identical, thinking part and all");
  assert(isDeepStrictEqual(replaced[2], after));
  assert.equal(messages[0], summary, "the call does not change the messages it was given");
});

test("two summaries in one request both get the line once, and a text that only quotes the wrapper is left alone", () => {
  const first = summaryMessage("First: the API key rotates weekly.");
  const second = summaryMessage("Second: the deployment window is Thursday.");
  const quoted = user(`Notes on compaction: ${COMPACTION_SUMMARY_PREFIX}quotes the wrapper mid-way${COMPACTION_SUMMARY_SUFFIX} and then some.`);
  const replaced = messagesWithRecallFooter([first, quoted, second]);
  assert.ok(replaced, "both summaries were found");
  for (const message of [replaced[0], replaced[2]]) {
    const content = (message?.content as { text: string }[])[0]!.text;
    assert.ok(content.endsWith(`\n\n${RECALL_FOOTER}`), content.slice(-RECALL_FOOTER.length - 4));
    assert.equal(content.split(RECALL_FOOTER).length - 1, 1, "once, not twice");
  }
  assert.deepEqual(replaced[1], quoted, "a wrapper that is not at the start of the text is no summary");
  assert.equal(messagesWithRecallFooter(replaced), undefined, "a second application changes nothing");
});

test("a request with no compaction summary is not replaced", () => {
  assert.equal(messagesWithRecallFooter([]), undefined);
  assert.equal(messagesWithRecallFooter([user("hello"), user("Turns from before this summary? no")]), undefined, "a text that only quotes it is no summary");
  assert.equal(messagesWithRecallFooter([user("The conversation history before this point…")]), undefined, "nor a prefix that is not Durable's");
});

test("a summary whose first part is not text, or a text summary, is left as it is", () => {
  const imageFirst = { role: "user", content: [{ type: "image", data: "x", mimeType: "image/png" }], timestamp: 1 } as unknown as Message;
  assert.equal(messagesWithRecallFooter([imageFirst]), undefined);
  const textSummary = { role: "user", content: wrapped("plain string content"), timestamp: 1 } as unknown as Message;
  const replaced = messagesWithRecallFooter([textSummary]);
  assert.deepEqual(replaced, [{ ...textSummary, content: `${wrapped("plain string content")}\n\n${RECALL_FOOTER}` }]);
});
