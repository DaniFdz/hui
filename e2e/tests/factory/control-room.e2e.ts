/** The Control Room: the Decision Inbox's zero-context bundle, the Agent Lanes and the Follow-ups (FACTORY-003). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryDecision, factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("the Control Room draws the Decision Inbox's bundle, answers a card in place and lists lanes and follow-ups", { tags: ["FACTORY-003"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");
  const inbox = screen.getByTestId("factory-inbox");
  const card = screen.getByTestId("factory-decision-card");
  await expect(card).toContainText("E2E Factory · Ship the inbox · verify · loop 2");
  await expect(screen.getByTestId("factory-decision-impact")).toHaveText("Both candidates pass, and B keeps the old reader one release longer.");
  await expect(card).toContainText("A cuts over in one step; B leaves a compatibility read path for the release after this one.");
  await expect(card).toContainText("Take B: the old reader costs one release and one test.");
  await expect(card.getByTestId("factory-decision-arena-option")).toHaveCount(2);
  await expect(card.getByTestId("factory-decision-arena-option").first()).toHaveAttribute("data-option-id", "b");
  await expect(card.getByTestId("factory-decision-arena-option").first()).toContainText(/recommended/iu);
  await expect(card.getByLabel("Steer this decision")).toBeVisible();
  // The evidence draws through the shared Artifacts presentation: the staged screenshot is the shared zoomable image,
  // and an evidence summary stays the card's own Markdown.
  await expect(card.getByRole("img", "Inbox after merge")).toBeAttached();
  await expect(card.getByRole("button", "Inbox after merge")).toBeVisible();
  await expect(card.getByText("+180 -60 across 4 files")).toBeVisible();
  await expect(screen.getByLabel("Project filters")).toBeVisible();

  // Answering the recommended candidate commits through the route and folds the card.
  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-e2e\/answer$/u);
  await card.getByTestId("factory-decision-option").first().tap();
  await answering.arrived();
  await answering.answer(JSON.stringify({
    decision: factoryDecision({ status: "answered", answer: { optionId: "b", answeredAt: "2026-12-17T10:05:00.000Z" } }),
    lane: factoryLane(),
  }));
  await screen.getByText("Recently settled (1)").tap();
  await expect(screen.getByTestId("factory-decision-folded")).toContainText("Answered · Candidate B");

  const lanes = screen.getByTestId("factory-lanes");
  const row = screen.getByTestId("factory-lane-row");
  await expect(row).toContainText("Ship the inbox");
  await expect(row).toContainText(/waiting/iu);
  await expect(row).toContainText("E2E Factory");
  await expect(row).toContainText("default-sdlc");
  await expect(row).toContainText("Verify");
  await expect(row).toContainText("2 loops");
  await expect(row).toContainText("factory/ship-the-inbox");
  await expect(row.getByRole("button", "Pause")).toBeVisible();
  await expect(row.getByRole("button", "Close")).toBeVisible();
  await expect(lanes).toBeVisible();

  const followups = screen.getByTestId("factory-followups");
  await expect(followups).toContainText("Drop the legacy reader");
  await expect(followups.getByRole("button", "Promote")).toBeVisible();
  await expect(followups.getByRole("button", "Assign")).toBeVisible();
  await expect(followups.getByRole("button", "Dismiss")).toBeVisible();
  await expect(inbox).toBeVisible();
});
