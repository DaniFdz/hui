/** Attachments over the count, size or total limits, or with unsafe names, are refused with a toast and never sent, a size refusal pointing larger files at the Files pane, while names with spaces and Unicode are fine, and more chips than fit stay inside the composer card (CHAT-014). */
import assert from "node:assert/strict";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const MB = 1024 * 1024;
const UNSAFE_NAME = "Attachment names must be 1–128 characters without path separators or controls.";
/** The composer card's hairline: `.agent-chat__input` in `composer-surface.css` draws one 1px border on each side. */
const CARD_BORDER = 1;
/** The remove target's declared box, `.chat-attachment-remove` in `composer.css`. */
const REMOVE_TARGET = 44;

test("attachments over the limits or with unsafe names are refused with a toast and never sent", { tags: ["CHAT-014"], platforms: ["web"] }, async ({ screen, hui }) => {
  const files = screen.getByLabel("Choose files");
  const attached = screen.getByLabel("Attached files");
  const transcript = screen.getByTestId("transcript");
  const refused = async (message: string) => {
    await expect(screen.getByText(message)).toBeVisible();
    await screen.getByRole("button", "Dismiss notification").tap();
    await expect(screen.getByText(message)).toBeHidden();
  };

  const session = await hui.createSession({ title: "Attachment limits" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  const parts = Array.from({ length: 8 }, (_, index) => `part ${index + 1}.txt`);
  await hui.attach(files, parts.map((name) => ({ name, bytes: 16 })));
  await expect(attached.getByRole("button", "Remove part 8.txt")).toBeVisible();
  await hui.attach(files, [{ name: "part 9.txt", bytes: 16 }]);
  await refused("At most 8 attachments may be sent at once. Send the rest in another message.");
  await expect(attached.getByRole("button", "Remove part 9.txt")).toBeHidden();

  // The rail is the composer card's scrollport: its border box is the card's inner width, so a chip with more chips
  // behind it is cut at the card's edge rather than painted over it, and the trailing fade says more are scrolled off.
  // This runs on the eight chips already held here, before the send below: attaching straight after a send races the
  // page's own reload, which drops the files on WebKit.
  const last = attached.getByRole("button", "Remove part 8.txt");
  const card = screen.getByTestId("composer-card");
  const cardBox = (await card.boundingBox())!;
  const rail = (await attached.boundingBox())!;
  assert.equal(Math.round(rail.width), Math.round(cardBox.width) - 2 * CARD_BORDER,
    `the rail fills the card inside its borders: rail ${rail.width}px, card ${cardBox.width}px`);
  assert.ok(Math.round(rail.x + rail.width) <= Math.round(cardBox.x + cardBox.width) - CARD_BORDER,
    `the rail stops inside the card: rail ends at ${rail.x + rail.width}, card at ${cardBox.x + cardBox.width}`);
  assert.ok(rail.x >= cardBox.x && rail.x + rail.width <= cardBox.x + cardBox.width,
    `the rail is no wider than the card: rail ${rail.x}..${rail.x + rail.width}, card ${cardBox.x}..${cardBox.x + cardBox.width}`);

  // Eight 162px chips cannot fit the rail at any target's width, and the observer writes the edges a frame later.
  await expect.poll(async () => attached.getAttribute("data-scrollable")).toBe("true");
  await expect.poll(async () => attached.getAttribute("data-at-start")).toBe("true");
  await expect.poll(async () => attached.getAttribute("data-at-end")).toBe("false");

  // The last chip is reachable the way a user reaches it: scrolled into view, then focused. Focus is also the state
  // that draws the remove target at its declared size, since a pointer rests it a tenth smaller.
  await last.scrollIntoView();
  await expect.poll(async () => attached.getAttribute("data-at-end")).toBe("true");
  await expect.poll(async () => attached.getAttribute("data-at-start")).toBe("false");
  await last.focus();
  await expect.poll(async () => Math.round((await last.boundingBox())!.width)).toBe(REMOVE_TARGET);
  const target = (await last.boundingBox())!;
  assert.equal(Math.round(target.height), REMOVE_TARGET, `the remove target keeps its declared height: ${target.height}px`);
  assert.ok(Math.round(target.x + target.width) <= Math.round(cardBox.x + cardBox.width) - CARD_BORDER,
    `the remove target ends inside the card: target ends at ${target.x + target.width}, card at ${cardBox.x + cardBox.width}`);

  await last.tap();
  await expect(attached.getByRole("button", "Remove part 8.txt")).toBeHidden();

  // The observer follows the chips, not only the scroll: one chip fits either width, so the rail stops scrolling and
  // both fades stop applying.
  for (const name of parts.slice(1, 7).reverse()) await attached.getByRole("button", `Remove ${name}`).tap();
  await expect(attached.getByRole("button", "Remove part 1.txt")).toBeVisible();
  await expect(attached.getByRole("button", "Remove part 2.txt")).toBeHidden();
  await expect.poll(async () => attached.getAttribute("data-scrollable")).toBe("false");
  await expect.poll(async () => attached.getAttribute("data-at-start")).toBe("true");
  await expect.poll(async () => attached.getAttribute("data-at-end")).toBe("true");

  // Put the eight chips back for the rest of the test.
  await hui.attach(files, parts.slice(1).map((name) => ({ name, bytes: 16 })));
  await expect(attached.getByRole("button", "Remove part 8.txt")).toBeVisible();

  for (const name of parts) await attached.getByRole("button", `Remove ${name}`).tap();
  await expect(attached.getByRole("button", "Remove part 8.txt")).toBeHidden();

  await hui.attach(files, [{ name: "huge.bin", bytes: 12 * MB + 1 }]);
  await refused("huge.bin is larger than 12 MB. Larger files can go in the Files pane, which takes up to 2 GB each.");
  await hui.attach(files, [{ name: "first half.bin", bytes: 9 * MB }, { name: "second half.bin", bytes: 9 * MB }]);
  await refused("Attachments must be 16 MB or less in total. Larger files can go in the Files pane, which takes up to 2 GB each.");
  await hui.attach(files, [{ name: "back\\slash.txt", bytes: 16 }]);
  await refused(UNSAFE_NAME);
  await hui.attach(files, [{ name: "bell\u0007.txt", bytes: 16 }]);
  await refused(UNSAFE_NAME);

  await hui.attach(files, [{ name: "notes ✓ 日本.txt", bytes: 16 }]);
  await expect(attached.getByRole("button", "Remove notes ✓ 日本.txt")).toBeVisible();
  await expect(attached.getByRole("button", "Remove huge.bin")).toBeHidden();
  await expect(attached.getByRole("button", "Remove first half.bin")).toBeHidden();
  await expect(transcript.getByText("Fixture response.")).toBeHidden();
  await screen.getByLabel("Message").fill("Read the notes");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(transcript.getByText("notes ✓ 日本.txt")).toBeVisible();
  await expect(transcript.getByText("Read the notes")).toBeVisible();
  await expect(transcript.getByText(/part \d\.txt|huge\.bin|half\.bin|slash\.txt|bell/u)).toBeHidden();
});
