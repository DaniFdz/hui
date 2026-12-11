/**
 * The line every compaction summary ends with, and the summary's own box in the chat: `server/runtimes/compaction-recall.ts`
 * owns the wording, the summary draws through the chat's Markdown, so the tool it names reads as inline code and the
 * backticks the model's copy carries are not in the text a reader reads. Shared by the two tests that prove it
 * (CHAT-036): `compaction.e2e.ts`, and `recall-compaction-history.e2e.ts` where a dropped turn is read back through it.
 */
import type { Locator } from "e2e";

/** The last line of every summary, as the chat draws it: the tool's name in inline code, without its backticks. */
export const RECALL_LINE = 'Turns from before this summary are still stored: call session_transcript with action "search" to find one, and action "read" to read it.';

/** The newest compaction notice's own box: the "Show summary" its disclosure draws tells it from any other group in the
 * chat, which holds a message's own footer groups too, and the last one is the notice this conversation compacted
 * most recently — a chat that compacted twice matches twice. The filter reads text rather than a locator chained to the
 * transcript, because a `has` locator is re-rooted inside each candidate and `transcript` is not inside the notice. */
export function summaryNotice(transcript: Locator): Locator {
  return transcript.getByRole("group").filter({ hasText: "Show summary" }).last();
}
