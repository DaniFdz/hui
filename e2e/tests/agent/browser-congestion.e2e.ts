/** The taken-over browser pauses new input during congestion and resumes the accepted input when it drains. */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openWork } from "../work/work-views.ts";

test("browser input pauses under congestion and resumes automatically", { tags: ["AGENT-080"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Browser input congestion" });
  const pane = screen.getByLabel("Work pane");
  await hui.open(`/sessions/${session.id}`);
  await openWork(screen, "Browser");
  await hui.prompt(session, "E2E_BROWSER_TAKEOVER");
  const take = pane.getByRole("button", "Take control");
  await expect(take).toBeVisible({ timeout: 120_000 });
  await take.click();
  const frame = pane.getByLabel("You have control of the page");
  await expect(frame).toBeVisible();
  const box = await frame.boundingBox();
  if (!box) throw new Error("the takeover frame has no box");
  await frame.click({ position: { x: box.width / 2, y: box.height * 0.3 } });
  const picker = hui.picker(pane, { prefix: "Browser tab: " });
  await hui.type("A");
  await expect(picker).toHaveAttribute("aria-label", /\(typed 1\)$/u);

  await hui.browserStreamCongested(true);
  await hui.type("B"); // Accepted before the pause, but held behind the congested socket.
  const paused = pane.getByText("Input paused until the connection catches up. New input is not sent.");
  await expect(paused).toBeVisible();
  await hui.type("CCC"); // Refused while paused; its length differs from the accepted input.
  await hui.browserStreamCongested(false);
  await expect(paused).toBeHidden();
  await expect(picker).toHaveAttribute("aria-label", /\(typed 2\)$/u);
  await hui.type("D");
  await expect(picker).toHaveAttribute("aria-label", /\(typed 3\)$/u);
});
