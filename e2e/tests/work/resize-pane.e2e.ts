/** The Work pane resize keys move the pane within its minimum and maximum (WORK-009). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the Work pane resize keys move it within its bounds", { tags: ["WORK-009"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Resize pane" });
  const resizer = screen.getByLabel("Resize Work pane");
  const width = async () => Number(await resizer.getAttribute("aria-valuenow"));

  await hui.wideScreen();
  await hui.open(`/sessions/${session.id}`);
  await screen.getByRole("button", "Show Work pane").tap();
  await screen.getByRole("button", { name: /^New terminal/u }).tap();
  // The launched terminal takes keyboard focus once it is ready; resize keys must run after that settles.
  await expect(screen.getByRole("textbox", "Terminal input", { visible: true })).toBeFocused();

  const start = await width();
  await resizer.press("ArrowLeft");
  await expect.poll(width).toBeGreaterThan(start);
  const wider = await width();
  await resizer.press("ArrowRight");
  await expect.poll(width).toBe(start);
  await resizer.press("Home");
  await expect.poll(width).toBe(320);
  await resizer.press("End");
  await expect.poll(width).toBeGreaterThan(wider);
});
