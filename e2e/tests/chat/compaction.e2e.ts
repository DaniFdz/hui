/**
 * /compact and Compact now summarize a Durable session beside the conversation, which stays Idle (CHAT-036, CHAT-039),
 * the summary it shows ending with the line naming `session_transcript`, the tool that reads the turns it replaced,
 * and CHAT-039 reads the meter's Session total as the ledger of model calls does: none recorded yet on a fresh session,
 * the calls a streaming run already committed, and the whole conversation once it settles.
 */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { RECALL_LINE, summaryNotice } from "./compaction-summary.ts";

const LONG = `COMPACT_THREE ${"kept ".repeat(400)}`;

const chat = (screen: Screen) => ({
  message: screen.getByLabel("Message"),
  // The draft's source: the form field keeps it while the visible editor draws the Slack markers away.
  wire: screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown"),
  send: screen.getByRole("button", "Send message"),
  transcript: screen.getByTestId("transcript"),
  idle: screen.getByLabel("Session status: Idle"),
  compacted: screen.getByLabel(/^Context compacted, from \S+ tokens$/u),
});

async function startSession(screen: Screen, hui: Hui, title: string, turns: string[]) {
  const session = await hui.createSession({ title });
  for (const turn of turns) await hui.prompt(session, turn);
  await hui.open(`/sessions/${session.id}`);
  await expect(chat(screen).transcript.getByText("Fixture response.")).toHaveCount(turns.length);
  await expect(chat(screen).idle).toBeVisible();
  return session;
}

async function send(screen: Screen, text: string) {
  await chat(screen).message.fill(text);
  await chat(screen).send.tap();
}

test("/compact with focus text adds a Context compacted divider after the last turn, keeps every turn above it and shows the summary, while the session stays Idle; with attachments it is refused", { tags: ["CHAT-036"], platforms: ["web"] }, async ({ screen, hui }) => {
  const { message, wire, transcript, idle, compacted } = chat(screen);
  await startSession(screen, hui, "Compact a session", ["COMPACT_ONE first turn E2E_SLOW_COMPACT", "COMPACT_TWO second turn", LONG]);

  await message.fill("/compact keep the API decisions");
  await hui.attach(screen.getByLabel("Choose files"), ["notes.txt"]);
  await chat(screen).send.tap();
  await expect(screen.getByText("Use /compact without attachments.")).toBeVisible();
  await expect(wire).toHaveValue("/compact keep the API decisions");
  await screen.getByRole("button", "Remove notes.txt").tap();

  await chat(screen).send.tap();
  await hui.provider.held();
  await expect(screen.getByLabel("Compacting context…")).toBeVisible();
  await expect(idle).toBeVisible();
  await expect(screen.getByRole("button", "Stop")).toBeHidden();
  await hui.provider.release();
  await expect(compacted).toBeVisible();
  await expect(idle).toBeVisible();
  await expect(transcript).toHaveText(/COMPACT_ONE first turn.*COMPACT_TWO second turn.*COMPACT_THREE.*Fixture response\..*Context compacted · from \S+ tokens\s*Show summary\s*$/su);
  await expect(transcript.getByText("FIXTURE_SUMMARY")).toBeHidden();
  await transcript.getByText("Show summary").tap();
  await expect(transcript.getByText("FIXTURE_SUMMARY")).toBeVisible();
  // The summary ends with the line naming the tool that reads the turns it replaced.
  await expect(summaryNotice(transcript).getByText(RECALL_LINE)).toBeVisible();
  await expect.poll(async () => (await hui.textOf(summaryNotice(transcript))).trimEnd().endsWith(RECALL_LINE)).toBe(true);
});

test("The context ring opens Context usage with occupancy over the estimate of what it carries, the latest run's tokens, cost and Compact now, disabled while busy and absent in a bot's chat; with nothing new to summarize a Compaction failed divider stays until the next turn", { tags: ["CHAT-039"], platforms: ["web"] }, async ({ screen, hui }) => {
  const { transcript, idle } = chat(screen);
  const ring = screen.getByLabel(/^Context window: \d+% used$/u);
  const usage = screen.getByLabel("Context usage");
  const card = usage.getByRole("group", "Context window");
  const compactNow = usage.getByRole("button", "Compact now");
  const failed = screen.getByLabel("Compaction failed");

  // A session that has made no model call says so instead of reading as a zero total: its ledger is empty, and the
  // latest run's figures are not the total. Its ring has no occupancy to show yet, so it names its window alone.
  const fresh = await hui.createSession({ title: "Nothing spent yet" });
  await hui.open(`/sessions/${fresh.id}`);
  const emptyRing = screen.getByLabel(/^Context window: .*usage unavailable$/u);
  await expect(emptyRing).toBeVisible();
  await emptyRing.tap();
  await expect(usage).toBeVisible();
  await expect(usage).toContainText(/Session total All model calls No calls recorded yet Checked (?:just now|\d+[sm] ago)/iu);
  await expect(usage).not.toContainText(/\b0 tokens/u);
  await expect(usage).not.toContainText(/Latest run tokens/iu);
  await emptyRing.tap();
  await expect(usage).toBeHidden();

  // E2E_SLOW_TTFT keeps the fixture's first token in a partial of its own, which is the request HUI measures a first-token
  // wait from: the popover then reads every row the measurement has, not only the ones a whole-handed answer fills.
  const session = await startSession(screen, hui, "Check context usage", ["A short turn E2E_SLOW_TTFT"]);

  await ring.tap();
  await expect(usage).toBeVisible();
  await expect(card).toBeVisible();
  await expect(card).toContainText("Context window");
  await expect(card).toContainText("HUI SDK Fixture");
  await expect(card.getByTestId("context-window-figure")).toContainText(/of \S+ tokens/u);
  await expect(card.getByTestId("context-window-percent")).toHaveText(/^\d+%$/u);
  await expect(card.getByTestId("context-window-field")).toBeVisible();
  await expect(card.getByTestId("context-window-cell")).toHaveCount(216);
  await expect(usage).toContainText("Category breakdown is estimated");
  // The estimated split: each row names its part, its count where it has one, its tokens and its share of the window.
  const rows = card.getByTestId("context-window-row");
  await expect(rows.filter({ hasText: /^System prompt/u })).toContainText(/System prompt\s+\S+\s+\d+%/u);
  await expect(rows.filter({ hasText: /^Tool definitions/u })).toContainText(/Tool definitions\s+\d[\d,]* tools\s+\S+\s+\d+%/u);
  await expect(rows.filter({ hasText: /^Conversation/u })).toContainText(/Conversation\s+\d+ messages?\s+\S+\s+\d+%/u);
  await expect(card.getByTestId("context-window-remaining")).toHaveText(/^\d+(?:\.\d)?k left$/u);
  await expect(usage).toContainText(/Session total/iu);
  await expect(usage).toContainText("All model calls");
  await expect(usage).toContainText("Checked");
  await expect(usage).toContainText("Compact now");
  // The same popover carries the latest request HUI measured itself: its decode speed and its wait to the first token,
  // then the prompt rate, cache split and call detail behind them.
  await expect(usage).toContainText(/Last model request\s*Speed\s*\d+(?:\.\d)? tok\/s\s*TTFT\s*(?:\d+\.\d+|\d+) s/iu);
  await expect(usage).toContainText(/Prefill\s*\S+ tok\/s prompt \(est\.\)/iu);
  await expect(usage).toContainText(/Duration\s*\S+ s\s*Status\s*OK/iu);
  await expect(compactNow).toBeEnabled();
  // Compact now keeps the popover open after the compaction, so the summary it landed is read in the field it rewrote.
  await compactNow.tap();
  await expect(chat(screen).compacted).toBeVisible();
  await expect(usage).toBeVisible();
  await expect(rows.filter({ hasText: /^Summarized conversation/u })).toContainText(/Summarized conversation\s+\S+\s+\d+%/u);
  await expect(card.getByTestId("context-window-remaining")).toHaveText(/^\d+(?:\.\d)?k left$/u);
  await compactNow.tap();
  await expect(failed).toBeVisible();
  await expect(transcript).toHaveText(/Compaction failed\s*Nothing to compact \(session too small\)\s*$/su);
  await expect(idle).toBeVisible();
  await ring.tap();
  await expect(usage).toBeHidden();

  await send(screen, "E2E_REPLAY");
  await hui.provider.held();
  await expect(screen.getByRole("button", "Stop")).toBeVisible();
  await expect(failed).toBeHidden();
  await ring.tap();
  await expect(compactNow).toBeDisabled();
  await ring.tap();
  await hui.provider.release();
  await expect(idle).toBeVisible();

  // A live total is proved against the one before it, so the read of what the panel shows is told apart from the read
  // of what this run committed: the same figure cannot stand for both.
  const spent = async () => (await usage.textContent())?.match(/All model calls\s*(\S+ tokens · \$[\d.]+)/iu)?.[1];
  await ring.tap();
  await expect(usage).toBeVisible();
  const before = await spent();
  expect(before).toBeDefined();
  expect(before).not.toBe("No calls recorded yet");
  await ring.tap();
  await expect(usage).toBeHidden();

  // The ledger's total shows what this run already committed while its tool is still running, not only once it settles.
  const held = await hui.holdTool(session, "fixture_echo", { text: "held for the meter" });
  await expect(screen.getByRole("button", "Stop")).toBeVisible();
  await ring.tap();
  await expect(usage).toBeVisible();
  await expect(usage).toContainText(/Session total All model calls \S+ tokens · \$0\.00 Checked (?:just now|\d+[sm] ago)/iu);
  await expect(usage).not.toContainText("No calls recorded yet");
  await expect(usage).not.toContainText("unpriced");
  await expect(compactNow).toBeDisabled();
  // The held call's own ledger commit moved the total: reading the previous turn's figure again is not proof of that.
  const live = await spent();
  expect(live).toBeDefined();
  expect(live).not.toBe(before);
  await held.release();
  await expect(idle).toBeVisible();
  await expect(usage).toContainText(/All model calls \S+ tokens · \$0\.00/iu);
  await expect(usage).not.toContainText("No calls recorded yet");

  const { bot } = await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Meter Bot", soul: "A test bot." });
  await hui.open(`/bots/${bot.id}`);
  await expect(screen.getByText("Say hi to Meter Bot")).toBeVisible();
  await screen.getByLabel(/^Context (window: |usage unavailable)/u).tap();
  await expect(usage.getByText("Context window")).toBeVisible();
  await expect(compactNow).toBeHidden();
  await expect(usage).toHaveText(/Bot cost\s*(Chat, subagents and memory|Includes .*|Kept on|Reading|Could not read)\s*(Not reported|\$\d+\.\d\d|cost…|Unavailable)/iu);
});
