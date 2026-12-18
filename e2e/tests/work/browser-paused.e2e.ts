/** A quiet browser tab shows one neutral notice until a new frame arrives (WORK-086). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openWork } from "./work-views.ts";

test("a quiet browser tab keeps its frame and clears its notice on the next frame", { tags: ["WORK-087"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Quiet browser frames" });
  const pane = screen.getByLabel("Work pane");
  const picker = hui.picker(pane, { prefix: "Browser tab: " });
  const notice = pane.getByRole("status").filter({ hasText: "No new browser frame" });
  await hui.open(`/sessions/${session.id}`);
  await openWork(screen, "Browser");
  await hui.prompt(session, "E2E_BROWSER_TAKEOVER");
  const take = pane.getByRole("button", "Take control");
  await expect(take).toBeVisible({ timeout: 120_000 });
  await take.tap();
  await expect(pane.getByText("You have control. The agent is stopped.")).toBeVisible();
  const controlled = pane.getByLabel("You have control of the page");
  await expect(controlled).toBeVisible();
  const box = await controlled.boundingBox();
  if (!box) throw new Error("the takeover frame has no box");
  const frame = pane.getByRole("img", { name: /Live view of HUI takeover fixture/ });
  await expect(frame).toBeVisible();
  await hui.controllableClock();
  // Typing in the fixture changes both its title and its visible field, delivering a frame on the frozen clock.
  await controlled.click({ position: { x: box.width / 2, y: box.height * 0.3 } });
  const beforeTyping = await frame.getAttribute("src");
  await hui.type("A");
  await expect(picker).toHaveAttribute("aria-label", /\(typed 1\)$/u);
  await expect.poll(() => frame.getAttribute("src")).not.toBe(beforeTyping);
  const firstSrc = await frame.getAttribute("src");
  await expect(notice).toHaveCount(0);
  await hui.advanceClock(1999);
  await expect(notice).toHaveCount(0);
  await hui.advanceClock(1);
  await expect(notice).toHaveCount(1);
  await expect(notice).toBeVisible();
  await expect(frame).toBeVisible();
  await hui.advanceClock(10_000);
  await expect(notice).toHaveCount(1);
  await expect(pane.getByRole("alert")).toHaveCount(0);

  // A second keystroke repaints the same tab, not a tab switch or reconnect. Check the image actually changed.
  await hui.type("b");
  await expect(picker).toHaveAttribute("aria-label", /\(typed 2\)$/u);
  await expect.poll(() => frame.getAttribute("src")).not.toBe(firstSrc);
  await expect(notice).toBeHidden();
});
