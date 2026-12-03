import assert from "node:assert/strict";
import { test } from "vitest";
import { clockDuration, groupedCount, summarizePresentation } from "../../lib/tool-cards.ts";
import { renderSummarizeToolBody } from "./summarize-tool-card.ts";

const DETAILS = {
  url: "https://www.youtube.com/watch?v=ceU0tS6sXbU",
  finalUrl: "https://www.youtube.com/watch?v=ceU0tS6sXbU",
  kind: "youtube",
  title: "I Stole the Best Part of Every AI Agent",
  author: "Nick Vasilescu",
  durationSeconds: 2_186,
  language: "en",
  textSource: "auto-generated en captions",
  wordCount: 5_412,
  totalChars: 31_500,
  truncated: true,
  startSeconds: 0,
  nextStartSeconds: 1_200,
  chapters: [{ startSeconds: 0, title: "Cold open" }, { startSeconds: 134, title: "The tour" }],
  preview: "In this video, I use T3 to combine all the different things I love.",
};

/** A lit template as the text it draws, nested templates and lists included. */
function flatten(template: unknown): string {
  if (template === null || template === undefined) return "";
  if (typeof template === "string" || typeof template === "number") return String(template);
  if (Array.isArray(template)) return template.map(flatten).join(" ");
  const result = template as { strings?: readonly string[]; values?: readonly unknown[] };
  if (!Array.isArray(result.strings)) return "";
  return result.strings.reduce((text, part, index) => `${text}${part}${flatten(result.values?.[index])}`, "");
}

test("the summary card reads the tool's details, and no other tool's", () => {
  const view = summarizePresentation({ kind: "tool", id: "1", name: "summarize", details: DETAILS })!;
  assert.equal(view.kind, "youtube");
  assert.equal(view.title, DETAILS.title);
  assert.equal(view.url, DETAILS.finalUrl);
  assert.equal(view.author, "Nick Vasilescu");
  assert.equal(view.durationSeconds, 2_186);
  assert.equal(view.wordCount, 5_412);
  assert.equal(view.truncated, true);
  assert.equal(view.nextStartSeconds, 1_200);
  assert.deepEqual(view.chapters, DETAILS.chapters);
  assert.equal(view.preview, DETAILS.preview);
  assert.equal(summarizePresentation({ kind: "tool", id: "2", name: "bash", details: DETAILS }), null);
  assert.equal(summarizePresentation({ kind: "tool", id: "3", name: "summarize" }), null);
  assert.equal(summarizePresentation({ kind: "tool", id: "4", name: "summarize", details: { kind: "youtube" } }), null);
  // A running call has only its arguments, and a malformed chapter never reaches the card.
  assert.equal(summarizePresentation({ kind: "tool", id: "5", name: "summarize", args: { url: "https://example.com" } }), null);
  const mixed = summarizePresentation({
    kind: "tool", id: "6", name: "summarize",
    details: { ...DETAILS, kind: "reel", chapters: [{ startSeconds: 0, title: "Cold open" }, { title: "No time" }, { startSeconds: "x", title: "Bad" }] },
  })!;
  assert.equal(mixed.kind, "text");
  assert.deepEqual(mixed.chapters, [{ startSeconds: 0, title: "Cold open" }]);
});

test("the card names the source, measures what came back, lists chapters and never draws the transcript", () => {
  const view = summarizePresentation({ kind: "tool", id: "1", name: "summarize", details: DETAILS })!;
  const drawn = flatten(renderSummarizeToolBody(view));
  assert.match(drawn, /chat-summarize__kind/u);
  assert.match(drawn, /YouTube/u);
  assert.match(drawn, /I Stole the Best Part of Every AI Agent/u);
  assert.match(drawn, /Nick Vasilescu · 36:26 · 5,412 words · auto-generated en captions/u);
  assert.match(drawn, /Cold open/u);
  assert.match(drawn, /The tour/u);
  assert.match(drawn, /the transcript continues at 20:00/u);
  assert.match(drawn, /In this video, I use T3/u);
  // The extracted text is the tool result's content; this card only shows the opening.
  assert.doesNotMatch(drawn, /Words: 5,412/u);
});

test("a truncated page says how much it held, and a short source says nothing about truncation", () => {
  const long = summarizePresentation({
    kind: "tool", id: "1", name: "summarize",
    details: { ...DETAILS, kind: "article", title: "A long read", durationSeconds: undefined, chapters: [], nextStartSeconds: undefined, totalChars: 120_000 },
  })!;
  assert.match(flatten(renderSummarizeToolBody(long)), /120,000 characters in the source/u);
  const short = summarizePresentation({ kind: "tool", id: "2", name: "summarize", details: { ...DETAILS, truncated: false, chapters: [] } })!;
  assert.doesNotMatch(flatten(renderSummarizeToolBody(short)), /Longer than shown/u);
});

test("clocks and counts are the numbers a reader expects", () => {
  assert.equal(clockDuration(0), "0:00");
  assert.equal(clockDuration(2_186), "36:26");
  assert.equal(clockDuration(3_723), "1:02:03");
  assert.equal(groupedCount(5_412), "5,412");
  assert.equal(groupedCount(999), "999");
});
