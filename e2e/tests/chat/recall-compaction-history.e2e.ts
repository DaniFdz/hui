/**
 * A compaction drops older turns from what the model is given, and they stay readable: the summary the chat shows ends
 * with the line naming `session_transcript`, the model's search of its own transcript draws a card whose answer holds
 * the dropped turn's id and excerpt, and a read of the id the card shows answers with that turn's text (CHAT-103).
 * CHAT-036's own test proves the line; this one proves what the line promises, above the turns it names.
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { RECALL_LINE, summaryNotice } from "./compaction-summary.ts";

/** The turn the compaction drops: short enough that the search answers with its own text as the excerpt, and carrying
 * the marker that holds the summarizer so nothing about the compaction is raced. Its other marker, `NIGHTSHIFT`, is what
 * the turn after the compaction asks about, so that question never holds the phrase this turn is searched by. */
const DROPPED = "RECALL_ONE the NIGHTSHIFT staging key rotates weekly E2E_SLOW_COMPACT";
/** The newest turn, longer than the four hundred tokens this gateway keeps: everything above it is what gets summarized. */
const LONG = `RECALL_THREE ${"kept ".repeat(400)}`;

/** One `session_transcript` call the fixture's model makes, and nothing else about the turn. */
const call = (input: Record<string, unknown>) => `E2E_CALL:${Buffer.from(JSON.stringify({ name: "session_transcript", input })).toString("base64url")}`;

test("a turn a compaction dropped is found and read back through session_transcript", { tags: ["CHAT-103"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const message = screen.getByLabel("Message");
  const idle = screen.getByLabel("Session status: Idle");
  const answered = transcript.getByText(/^tool answered: /u);
  const send = () => screen.getByRole("button", "Send message").tap();
  /** The newest settled run's call, opened the way a reader opens one: the card's Steps toggle, then the call's row. The
   * run is read by its group rather than by the row, because a row of the same name from an earlier run is still on the
   * screen when that run's card stays open. Each toggle is read by the state the page shows rather than assumed closed:
   * an open list or row is left open. */
  const openNewestCall = async () => {
    const run = transcript.getByTestId("activity-trail-group").last();
    const head = run.getByTestId("activity-trail");
    await hui.scrollTo(transcript, head);
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.tap();
    await expect(head).toHaveAttribute("aria-expanded", "true");
    const row = run.getByRole("button", /^Used session transcript/u);
    await expect(row).toBeVisible();
    await hui.scrollTo(transcript, row);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.tap();
    await expect(row).toHaveAttribute("aria-expanded", "true");
    return run.getByTestId("tool-call-body");
  };

  const session = await hui.createSession({ title: "Read a dropped turn" });
  for (const turn of [DROPPED, "RECALL_TWO a second turn between them", LONG]) await hui.prompt(session, turn);
  await hui.open(`/sessions/${session.id}`);
  await expect(transcript.getByText("Fixture response.")).toHaveCount(3);
  await expect(idle).toBeVisible();
  // The chat keeps every turn a compaction reads; what a summary replaces is the model's own view of them.
  await expect(transcript.getByText(DROPPED)).toBeVisible();

  // /compact summarizes the older turns, and the summary it shows ends with the line naming the tool that reads them.
  await message.fill("/compact");
  await send();
  await hui.provider.held();
  await hui.provider.release();
  await expect(screen.getByLabel(/^Context compacted, from \S+ tokens$/u)).toBeVisible();
  await expect(idle).toBeVisible();
  const notice = summaryNotice(transcript);
  await transcript.getByText("Show summary").tap();
  await expect(notice.getByText("FIXTURE_SUMMARY")).toBeVisible();
  await expect(notice.getByText(RECALL_LINE)).toBeVisible();
  await expect.poll(async () => (await hui.textOf(notice)).trimEnd().endsWith(RECALL_LINE)).toBe(true);

  // The summary replaced that turn: the next request no longer carries its marker, which the fixture reports by name.
  await message.fill("E2E_CONTEXT_HOLDS NIGHTSHIFT");
  await send();
  await expect(transcript.getByText("Earlier context: NIGHTSHIFT no")).toBeVisible();
  await expect(idle).toBeVisible();

  // The model searches its own transcript with a phrase from the dropped turn, and the card shows what it found.
  await message.fill(call({ action: "search", query: "RECALL_ONE" }));
  await send();
  await expect(answered).toHaveCount(1);
  await expect(idle).toBeVisible();
  const found = await openNewestCall();
  await expect(found).toContainText('"query": "RECALL_ONE"');
  await expect(found).toContainText('"role": "user"');
  // The excerpt is the dropped turn's own text, so this answer is this conversation's own history and nothing else.
  await expect(found).toContainText(DROPPED);
  await expect(found).toContainText('"more": false');
  // The scan reached the start of this conversation, so nothing older went unsearched.
  await expect(found).toContainText('"partial": false');
  const shown = await hui.textOf(found);
  const id = /"id": "([^"]+)"/u.exec(shown)?.[1];
  if (id === undefined) throw new Error(`the search card shows no turn id: ${shown}`);

  // Reading that id, taken from the card, gives the turn back: the same text, and a read that cut nothing.
  await message.fill(call({ action: "read", id }));
  await send();
  await expect(answered).toHaveCount(2);
  await expect(idle).toBeVisible();
  const read = await openNewestCall();
  await expect(read).toContainText(`"id": "${id}"`);
  await expect(read).toContainText(DROPPED);
  await expect(read).toContainText('"truncated": false');
});
