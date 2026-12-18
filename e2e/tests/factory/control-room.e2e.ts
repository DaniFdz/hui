/** The reworked Control Room: Decisions (Review Center), Agent Lanes (30m task timeline), and expanded arrow-navigated
 * Follow-ups with "Start Factory task" (FACTORY-003). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryDecision, factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("the Control Room draws Review Center decisions, 30m Agent Lanes, and expanded Follow-ups", { tags: ["FACTORY-003"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  const reviewCenter = screen.getByTestId("factory-review-center");
  await expect(reviewCenter).toBeVisible();
  await expect(reviewCenter.getByLabel("Pending decisions")).toBeVisible();
  await expect(reviewCenter.getByLabel("Filter decisions")).toBeVisible();
  const detail = screen.getByTestId("factory-rc-detail");
  await expect(detail).toContainText("Both candidates pass, and B keeps the old reader one release longer.");
  await expect(detail).toContainText("Take B: the old reader costs one release and one test.");
  await expect(detail.getByTestId("factory-decision-arena-option")).toHaveCount(2);
  await expect(detail.getByTestId("factory-decision-arena-option").first()).toHaveAttribute("data-option-id", "b");
  await expect(detail.getByRole("img", "Inbox after merge")).toBeAttached();
  await expect(screen.getByLabel("Project filters")).toBeVisible();

  // Reject opens the Rejection reason picker, and Escape closes it cleanly.
  await screen.getByTestId("factory-rc-reject").tap();
  await expect(reviewCenter.getByLabel("Rejection reason")).toBeVisible();
  await reviewCenter.getByRole("button", "Cancel").tap();

  // Approving queues the 5 s undo banner and then commits through the gateway.
  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-e2e\/answer$/u);
  await screen.getByTestId("factory-rc-approve").tap();
  await expect(screen.getByTestId("factory-rc-undo")).toBeVisible();
  await answering.arrived();
  await answering.answer(JSON.stringify({
    decision: factoryDecision({ status: "answered", answer: { optionId: "b", answeredAt: "2026-12-17T10:05:00.000Z" } }),
    lane: factoryLane(),
  }));

  const lanes = screen.getByTestId("factory-lanes");
  await expect(lanes).toBeVisible();
  await expect(screen.getByTestId("factory-tl-span")).toHaveText("Last 30m");
  const row = screen.getByTestId("factory-lane-row");
  await expect(row).toContainText("Ship the inbox");
  await expect(row).toContainText("E2E Factory");

  const followups = screen.getByTestId("factory-followups");
  await expect(followups).toBeVisible();
  await expect(followups).toContainText("Drop the legacy reader");
  await expect(followups.getByTestId("factory-followup-start-factory")).toBeVisible();
  await expect(followups.getByLabel("Previous follow-up")).toBeVisible();
  await expect(followups.getByLabel("Next follow-up")).toBeVisible();
  await expect(followups.getByLabel("Dismiss follow-up")).toBeVisible();
});
