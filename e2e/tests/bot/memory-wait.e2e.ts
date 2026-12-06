/** A bot's turn no longer waits for its memory: sent while a summary is still building, it answers at once while the
 * pane's live line and the header say the memory is summarizing, and the summary catches up afterwards (BOT-036). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { roster } from "./bot-panel.ts";

/** Over one summary line (512 bytes), so the compactor must summarize it; the fixture holds that reply until release. */
const long = `OPT_NOTES Notes for later, keep them word for word: ${"the blue door opens at nine and the archive closes at five; ".repeat(10)}E2E_HOLD_MEMORY`;

test("a bot answers while its memory is still summarizing, says so in the pane and the header, and the summary catches up", { tags: ["BOT-036"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Summarizer", soul: "# Who I am\nA terse fixture bot.\n" })).bot;
  const transcript = screen.getByTestId("transcript");
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const idle = screen.getByLabel("Session status: Idle");
  type Memory = { status: { built: number; pending: number; waiting?: boolean }; view: string };
  const memory = () => hui.api<Memory>("GET", `/__hui/bots/${bot.id}/memory`);
  await hui.open(`/bots/${bot.id}`);
  await expect(idle).toBeVisible();

  // A message of its own, and one long enough to need a summary, whose compactor reply the fixture holds.
  await message.fill("Remember the blue vault.");
  await send.tap();
  await expect(transcript.getByText("Fixture response.")).toHaveCount(1);
  await hui.api("POST", `/__hui/bots/${bot.id}/messages`, { text: long, wait: true, timeoutSeconds: 120 });
  await expect(transcript.getByText("Fixture response.")).toHaveCount(2);
  await hui.provider.held();
  await expect.poll(async () => (await memory()).status.waiting).toBe(true);
  expect((await memory()).status.pending).toBeGreaterThan(0);

  // A turn sent while that summary is still building reaches the provider and answers, without the release.
  await message.fill("E2E_REPLAY Anything new today?");
  await send.tap();
  await expect(transcript.getByText(/Replay prefix/u)).toBeVisible();
  await expect(screen.getByLabel(/^Agent activity: Summarizing memory…(?: \d+ of \d+ summaries)?$/u)).toBeVisible();
  await expect(screen.getByLabel("Session status: Summarizing memory…")).toBeVisible();
  expect((await memory()).status.waiting).toBe(true);
  // The roster row reads the same memory status; a phone draws that roster in its navigation drawer, so the check
  // walks back to the chat afterwards.
  const row = screen.getByLabel("Summarizer, summarizing memory");
  await roster(screen, hui);
  await expect(row).toBeVisible();
  await row.tap();
  await expect(transcript.getByText(/Replay prefix/u)).toBeVisible();

  // Releasing the held summary lets the memory catch up and the held reply finish.
  await hui.provider.release();
  await expect(transcript.getByText("Replay prefix — replay suffix")).toBeVisible();
  await expect(idle).toBeVisible();
  await expect(screen.getByLabel(/^Agent activity: /u)).toBeHidden();
  await expect.poll(async () => (await memory()).status.pending).toBe(0);
  // The summary the compactor wrote is the line the memory shows for that message now.
  const built = await memory();
  expect(built.view).toContain("FIXTURE_MEMORY OPT_NOTES");
  expect(built.view).not.toContain("not summarized yet");

  // A later turn reads the summary the compactor wrote, not the message it was built from.
  await message.fill("E2E_CONTEXT_HOLDS FIXTURE_MEMORY");
  await send.tap();
  await expect(transcript.getByText("Earlier context: FIXTURE_MEMORY yes")).toBeVisible();
});
