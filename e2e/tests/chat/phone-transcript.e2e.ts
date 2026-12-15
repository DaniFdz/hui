/** At 390 px, a turn's mid-turn messages and its always-visible Reasoning Summary card fit the width with no sideways
 * scrolling, and opening the card's steps keeps them readable (CHAT-079). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("mid-turn messages and the activity card fit a 390 px screen and stay readable once the steps open", { tags: ["CHAT-079"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");

  const session = await hui.createSession({ title: "Mid-turn on a phone" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  const phone = await hui.phoneScreen();
  const inside = (box: { x: number; y: number; width: number; height: number }) => {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
  };

  await screen.getByLabel("Message").fill("E2E_MIDTURN_MESSAGE");
  await screen.getByRole("button", "Send message").tap();
  const midTurn = transcript.getByText("Started two helpers in the background; I'll report when they're back.");
  await expect(midTurn).toBeVisible();
  await expect(idle).toBeVisible();
  expect(await hui.overflowX()).toBe(0);
  inside((await midTurn.boundingBox())!);

  // The activity between the messages is one always-visible Reasoning Summary card, and the card itself fits the width.
  const card = transcript.getByRole("region", "Reasoning summary");
  await expect(card).toHaveCount(1);
  await hui.scrollTo(transcript, card);
  await expect(card).toBeVisible();
  inside((await card.boundingBox())!);
  await expect(card.getByText(/^Reasoned(?: for)?$/u)).toBeVisible();
  // Its steps wait behind the toggle; opened, the call's row is readable inside the same width.
  const steps = card.getByTestId("activity-trail");
  await hui.scrollTo(transcript, steps);
  await steps.tap();
  await expect(steps).toHaveAttribute("aria-expanded", "true");
  const read = card.getByRole("button", /^Read fixture\.txt/u);
  await expect(read).toBeVisible();
  inside((await read.boundingBox())!);
  // The row opens its own body, which fits the width as well.
  await read.tap();
  const body = card.getByTestId("tool-call-body");
  await expect(body).toBeVisible();
  inside((await body.boundingBox())!);
  expect(await hui.overflowX()).toBe(0);
  // The message written before the activity keeps its own row, readable at the same width.
  await hui.scrollTo(transcript, midTurn);
  await expect(midTurn).toBeVisible();
  inside((await midTurn.boundingBox())!);
});
