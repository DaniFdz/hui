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

  // The card clips whatever leaves its box, and a clipped control still reads as visible to a role query, so the
  // decision detail and its Approve/Reject footer are proven in place by their own geometry. A wide card caps the
  // panel at 430px, so its detail column scrolls the decision rather than spilling past the card; a narrow card stacks
  // the queue over the detail, grows to the whole decision, and has nothing left for that column to scroll. The page
  // settles its scroll a frame after a viewport change, so the boxes are read until one layout answers with all of
  // them.
  const detailColumnInCard = (mode: "wide" | "narrow") =>
    expect.poll(async () => {
      const card = await hui.rect(`[data-testid="factory-review-center"]`);
      const column = await hui.rect(`[data-testid="factory-rc-detail"]`);
      const footer = await hui.rect(`[data-testid="factory-review-center"] .factory-rc__footer`);
      const [scroll] = await hui.scrolls(`[data-testid="factory-review-center"] .factory-rc__detail-scroll`);
      // A box the card has not laid out yet leaves nothing to measure, so the read is handed back as it stands: a
      // thrown TypeError would only say the poll crashed, not which of the four boxes was missing.
      if (!card || !column || !footer || !scroll) return { mode, card, column, footer, scroll };
      const edge = 0.5;
      return {
        mode, card, column, footer, scroll,
        // The card is the query container itself: its (max-width: 640px) rule reads the content box inside its 1px
        // border, so a border box of 642 or less is the stacked, narrow card.
        cardIsMode: mode === "wide" ? card.width > 642 : card.width <= 642,
        detailInsideCard: column.x + column.width <= card.x + card.width + edge && column.y + column.height <= card.y + card.height + edge,
        footerInsideCard: footer.y > card.y && footer.y + footer.height <= card.y + card.height + edge
          && footer.x >= card.x - edge && footer.x + footer.width <= card.x + card.width + edge,
        columnScrolls: mode === "wide" ? scroll.scroll > scroll.client : scroll.scroll <= scroll.client + 1,
      };
    }, { message: `the decision and its Approve/Reject footer stay inside the ${mode} card, and the ${mode} card scrolls its detail column only where it is capped` })
      .toMatchObject({ cardIsMode: true, detailInsideCard: true, footerInsideCard: true, columnScrolls: true });

  // The card stacks in the shell's phone layout, which is a 900px width or a short landscape phone, and a phone target
  // has no desktop width: hui.wideScreen() refuses there, so a run proves the layout its own viewport starts in and only
  // widens from the desktop it began at.
  const start = await hui.viewportSize();
  const startMode = start.width <= 900 || (start.width <= 932 && start.height <= 500) ? "narrow" : "wide";
  await detailColumnInCard(startMode);
  if (startMode === "wide") {
    // The phone's stacked layout draws the same card: proven at a phone's size even on the web target.
    await hui.phoneScreen();
    await detailColumnInCard("narrow");
    // The rest of the journey keeps the desktop coverage it had before the phone-size check.
    await hui.wideScreen(start.width, start.height);
  }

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
