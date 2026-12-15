/** The path a read, edit or write tool card names is a link that opens that file in the conversation's Files view
 * (WORK-060). */
import { join } from "node:path";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** Tool calls the fixture provider asks HUI to run in one answer, the way the model would. */
const calls = (list: { name: string; input: Record<string, unknown> }[]) => `E2E_CALL:${Buffer.from(JSON.stringify(list)).toString("base64url")}`;

test("the path header of a read, edit or write tool card is a link that opens that file in Files", { tags: ["WORK-060"], platforms: ["web"] }, async ({ screen, hui }) => {
  const repository = await hui.repository();
  const keep = join(repository.path, "sub", "keep.txt");
  const written = join(repository.path, "sub", "written.txt");
  const session = await hui.createSession({ title: "Tool card paths", cwd: repository.path });
  const transcript = screen.getByTestId("transcript");

  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, calls([
    { name: "read", input: { path: keep } },
    { name: "edit", input: { path: keep, edits: [{ oldText: "sub", newText: "sub edited" }] } },
    { name: "write", input: { path: written, content: "written by the agent\n" } },
  ]));
  await expect.poll(() => hui.textOf(transcript)).toContain("tool answered:");

  await hui.scrollTo(transcript, transcript.getByTestId("activity-trail").first());
  if (await transcript.getByRole("button", /^Read keep\.txt/u).count() === 0) await transcript.getByTestId("activity-trail").first().tap();
  for (const row of [/^Read keep\.txt/u, /^Edited keep\.txt/u, /^Wrote written\.txt/u]) {
    const card = transcript.getByRole("button", row);
    await hui.scrollTo(transcript, card);
    await card.tap();
  }

  // Each opened card names its file in its own header: `keep.txt` on the read's card and on the edit's, `written.txt`
  // on the write's. The card draws no source inline while its Sources list stays closed.
  const sources = transcript.getByRole("list", "Sources");
  await expect(sources).toHaveCount(0);
  await expect(transcript.getByRole("link", "Open sub/keep.txt in Files")).toHaveCount(2);
  await expect(transcript.getByRole("link", "Open sub/written.txt in Files")).toHaveCount(1);

  // The card's Sources list says what the stretch touched, deduplicated: `keep.txt` once for the two calls that named
  // it, and `written.txt` once for its one write.
  await hui.scrollTo(transcript, transcript.getByRole("button", /^2 sources$/u));
  await transcript.getByRole("button", /^2 sources$/u).tap();
  await expect(sources).toBeVisible();
  await expect(sources.getByRole("link")).toHaveCount(2);
  await expect(transcript.getByRole("link", "Open sub/keep.txt in Files")).toHaveCount(3);
  await expect(transcript.getByRole("link", "Open sub/written.txt in Files")).toHaveCount(2);

  await transcript.getByRole("link", "Open sub/written.txt in Files").last().tap();
  await expect(screen.getByLabel(/Contents of .*sub\/written\.txt/u)).toHaveText(/written by the agent/u);
  await expect(screen.getByLabel("Work pane").getByRole("tab", "written.txt")).toBeVisible();
});
