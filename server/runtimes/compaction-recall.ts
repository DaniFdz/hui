/**
 * What a compacted conversation still knows about the turns its summary replaced. Durable wraps a summary for the
 * model (`COMPACTION_SUMMARY_PREFIX`/`SUFFIX`) and stores that entry untouched; this module owns the wrapper's
 * constants and the one line every summary carries into the request and into the chat, naming the `session_transcript`
 * tool (`RECALL_TOOL`) that reads the turns the summary dropped. Companions:
 * `durable-extensions.ts` adds the line to each model request's summary message, `durable.ts` adds it to the summary
 * the transcript shows, and `server/agent-tools/session-transcript.ts` is the tool it names.
 */
import type { Message } from "@earendil-works/pi-ai";

/** How Durable wraps a summary for the model (`harness/compaction.js`). */
export const COMPACTION_SUMMARY_PREFIX = "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
export const COMPACTION_SUMMARY_SUFFIX = "\n</summary>";

/** The HUI tool a summary's line names, and the action it tells the model to call. */
export const RECALL_TOOL = "session_transcript";

/** The one line a summary ends with, worded so the model knows the dropped turns are still there. */
export const RECALL_FOOTER = `Turns from before this summary are still stored: call \`${RECALL_TOOL}\` with action "search" to find one, and action "read" to read it.`;

/** `text` ending with the line, once: a text that already ends with it is left as it is. */
export function withRecallFooter(text: string): string {
  return text.endsWith(RECALL_FOOTER) ? text : `${text}\n\n${RECALL_FOOTER}`;
}

/** The summary message's text, when it is the compaction summary the wrapper marks. */
function summaryText(message: Message): string | undefined {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content.startsWith(COMPACTION_SUMMARY_PREFIX) ? content : undefined;
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const first = content[0] as { type?: unknown; text?: unknown } | undefined;
  return first?.type === "text" && typeof first.text === "string" && first.text.startsWith(COMPACTION_SUMMARY_PREFIX) ? first.text : undefined;
}

/** The same message with the line at the end of its summary: only the first text part changes, and every other part
 * and message is left exactly as it was. A summary that already ends with the line is left as it is, so applying this
 * to a request twice changes nothing. */
function withFooter(message: Message): Message | undefined {
  const summary = summaryText(message);
  if (summary === undefined || summary.endsWith(RECALL_FOOTER)) return undefined;
  const content = (message as { content: unknown }).content;
  if (typeof content === "string") return { ...message, content: withRecallFooter(content) } as Message;
  const [first, ...rest] = content as Array<{ type?: unknown; text?: unknown }>;
  return { ...message, content: [{ ...first, text: withRecallFooter(String(first?.text)) }, ...rest] } as Message;
}

/** The messages a request carries, with the summary's line added: undefined when no message is a compaction summary,
 * so a conversation that never compacted sends exactly what it did before. */
export function messagesWithRecallFooter(messages: readonly Message[]): Message[] | undefined {
  let changed = false;
  const next = messages.map((message) => {
    const replaced = withFooter(message);
    if (replaced) changed = true;
    return replaced ?? message;
  });
  return changed ? next : undefined;
}
