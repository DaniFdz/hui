/** Starting a Factory lane from a followup opens the pre-filled New Agent Lane modal, replacing the old chat header
 * Send to Factory button (FACTORY-006). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("the chat header no longer shows Send to Factory, and Follow-ups launch a pre-filled New Agent Lane modal", { tags: ["FACTORY-006"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const session = await hui.createSession({ title: "No header Send button" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByTestId("chat-header")).toBeVisible();
  await expect(screen.getByRole("button", "Send to Factory")).toHaveCount(0);

  await hui.open("/factory");
  const followups = screen.getByTestId("factory-followups");
  await followups.getByTestId("factory-followup-start-factory").tap();

  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Prompt")).toHaveValue(/Drop the legacy reader/u);

  const launching = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByTestId("factory-new-lane-submit").tap();
  await launching.arrived();
  await launching.answer(JSON.stringify({
    lane: factoryLane({ id: "lane-from-followup", title: "Drop the legacy reader" }),
    decisions: [],
    artifacts: [],
  }));
  await expect(screen.getByTestId("factory-new-lane-dialog")).toHaveCount(0);
});
