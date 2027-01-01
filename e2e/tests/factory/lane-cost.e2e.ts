/** A lane's accumulated cost and its stages' attributed spend, and a closed lane keeping its spend in the Archive
 * (FACTORY-024). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import {
  FINISHED_LANE_ID,
  factoryFinishedLane,
  factoryFinishedLaneSummary,
  factoryLane,
  factoryLaneSummary,
  factoryState,
} from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("the Task View and its stages show the lane's accumulated cost, and a closed lane keeps its spend", { tags: ["FACTORY-024"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory?lane=lane-e2e");
  await expect(screen.getByTestId("factory-lane-detail")).toContainText("Ship the inbox");

  // The header total is the lane's accumulated spend across its leader and every descendant worker, released ones
  // included.
  await expect(screen.getByTestId("factory-task-cost")).toHaveText("$0.42 spent");

  // The Agent Loop draws the same total and token count, and each stage step its attributed cost and tokens.
  const loop = screen.getByTestId("factory-agent-loop");
  await expect(loop.getByTestId("factory-al-total-cost")).toHaveText("$0.42 total");
  await expect(loop).toContainText("225K processed");
  const steps = loop.getByTestId("factory-al-step");
  await expect(steps).toHaveCount(6);
  await expect(steps.nth(0)).toContainText("$0.04");
  await expect(steps.nth(0)).toContainText("18K");
  await expect(steps.nth(1)).toContainText("$0.17");
  await expect(steps.nth(1)).toContainText("101K");
  await expect(steps.nth(2)).toContainText("$0.13");
  await expect(steps.nth(2)).toContainText("94K");

  // Steering answers with the lane as every lane response draws it, its projected cost included, and the header
  // total, the loop total and the steps' cost and tokens stay as they were.
  const steer = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/steer$/u);
  await screen.getByLabel("Prompt the lane leader").fill("Focus on the retry test first.");
  await screen.getByTestId("factory-leader-prompt-send").tap();
  await steer.arrived();
  await steer.answer(JSON.stringify({ lane: factoryLane(), queued: false }));
  await expect(screen.getByTestId("factory-task-cost")).toHaveText("$0.42 spent");
  await expect(loop.getByTestId("factory-al-total-cost")).toHaveText("$0.42 total");
  await expect(steps.nth(0)).toContainText("$0.04");
  await expect(steps.nth(0)).toContainText("18K");
  await expect(steps.nth(1)).toContainText("$0.17");
  await expect(steps.nth(1)).toContainText("101K");
  await expect(steps.nth(2)).toContainText("$0.13");
  await expect(steps.nth(2)).toContainText("94K");

  // A closed lane stays in the Archive with the spend its ledger kept, and its Task View still shows it.
  const closedAt = new Date().toISOString();
  const closedSummary = factoryFinishedLaneSummary({ status: "closed", closedAt });
  const closedLane = factoryFinishedLane({ status: "closed", closedAt });
  const state = await hui.answerAll("GET", /\/__hui\/factory\/state$/u, JSON.stringify(factoryState({
    revision: 9,
    lanes: [factoryLaneSummary(), closedSummary],
    counts: { lanes: 2, running: 0, waitingDecision: 1, paused: 0, openDecisions: 1, completed: 0, failed: 0, closed: 1 },
  })));
  const detail = await hui.answerAll("GET", /\/__hui\/factory\/lanes\/lane-e2e-finished$/u, JSON.stringify({ lane: closedLane, decisions: [], artifacts: [] }));
  try {
    await hui.open("/factory");
    const archive = screen.getByTestId("factory-archive");
    const row = archive.getByTestId("factory-archive-row");
    await expect(row).toContainText("Close the old reader");
    await expect(row).toContainText("$1.84");
    await row.getByRole("button", { name: /^Close the old reader/u }).tap();
    await expect.poll(() => hui.url()).toContain(`/factory?lane=${FINISHED_LANE_ID}`);
    await expect(screen.getByTestId("factory-task-cost")).toHaveText("$1.84 spent");
    expect(await hui.overflowsSideways()).toBe(false);
  } finally {
    await state.stop();
    await detail.stop();
  }
});
