/** A lane past its worker's cap waits in the queue: the Control Room draws it as queued with no stage blocks, its
 * Task View carries the status and offers Close lane with the Leader Prompt resting, and closing it asks first and
 * closes it through the same route so it never starts (FACTORY-021). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import {
  QUEUED_LANE_ID,
  factoryQueuedLane,
  factoryQueuedLaneSummary,
  factoryState,
} from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

const CLOSE_PATH = /\/__hui\/factory\/lanes\/lane-e2e-queued\/close$/u;

test("a lane past its pool's cap is drawn queued and can be closed before it starts", { tags: ["FACTORY-021"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const queued = factoryQueuedLane();
  const queuedState = factoryState({
    revision: 3,
    lanes: [factoryQueuedLaneSummary()],
    decisions: [],
    followups: [],
    drafts: [],
    counts: { lanes: 1, running: 0, waitingDecision: 0, paused: 0, openDecisions: 0, completed: 0, failed: 0, closed: 0 },
  });
  await hui.answerAll("GET", /\/__hui\/factory\/state$/u, JSON.stringify(queuedState));
  await hui.answerAll("GET", /\/__hui\/factory\/lanes\/lane-e2e-queued$/u, JSON.stringify({ lane: queued, decisions: [], artifacts: [] }));
  await hui.open("/factory");

  // Agent Lanes draws the queued lane with its own badge and no timeline blocks, and it holds no Finished row.
  const lanes = screen.getByTestId("factory-lanes");
  const row = lanes.getByTestId("factory-lane-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Wait for the worker");
  await expect(row).toHaveAttribute("data-status", "queued");
  await expect(row.getByText("Queued", { exact: true })).toBeVisible();
  await expect(lanes.getByTestId("factory-tl-queued-count")).toHaveText("1 queued");
  await expect(row.getByTestId("factory-tl-block")).toHaveCount(0);
  await expect(screen.getByTestId("factory-finished")).toHaveCount(0);

  // The queued row fits a phone without scrolling sideways, and so does its Task View.
  await hui.phoneScreen();
  expect(await hui.overflowsSideways()).toBe(false);

  // Opening the queued lane shows its status and offers Close lane; the Leader Prompt rests because it has no leader.
  await row.tap();
  await expect.poll(() => hui.url()).toContain(`/factory?lane=${QUEUED_LANE_ID}`);
  const detail = screen.getByTestId("factory-lane-detail");
  await expect(detail).toHaveAttribute("data-status", "queued");
  await expect(detail).toContainText(/queued/iu);
  await expect(detail.getByTestId("factory-lane-close")).toBeVisible();
  const prompt = screen.getByLabel("Prompt the lane leader");
  await expect(prompt).toBeDisabled();
  await expect(prompt).toHaveAttribute("placeholder", "This task is queued.");
  expect(await hui.overflowsSideways()).toBe(false);

  // Close lane asks first, naming the lane, and posts the empty body the close route reads.
  const closing = await hui.intercept("POST", CLOSE_PATH);
  await detail.getByTestId("factory-lane-close").tap();
  const dialog = screen.getByTestId("factory-close-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", "Close “Wait for the worker”?")).toBeVisible();
  await dialog.getByTestId("factory-close-confirm").tap();
  await closing.arrived();
  expect(JSON.parse(closing.request().body)).toEqual({});

  // Keep the following state polls aligned with the close the intercept answered.
  const closed = factoryQueuedLane({ status: "closed", closedAt: new Date().toISOString() });
  const closedSummary = factoryQueuedLaneSummary({ status: "closed", closedAt: closed.closedAt });
  await hui.answerAll("GET", /\/__hui\/factory\/state$/u, JSON.stringify(factoryState({
    revision: 4,
    lanes: [closedSummary],
    decisions: [],
    followups: [],
    drafts: [],
    counts: { lanes: 1, running: 0, waitingDecision: 0, paused: 0, openDecisions: 0, completed: 0, failed: 0, closed: 1 },
  })));
  await hui.answerAll("GET", /\/__hui\/factory\/lanes\/lane-e2e-queued$/u, JSON.stringify({ lane: closed, decisions: [], artifacts: [] }));
  await closing.answer(JSON.stringify({ lane: closed }));
  await expect(screen.getByTestId("factory-close-dialog")).toHaveCount(0);
  await expect(screen.getByTestId("factory-action-notice")).toHaveText("Closed Wait for the worker.");
  await expect(screen.getByTestId("factory-lane-detail")).toHaveAttribute("data-status", "closed");
  await expect(screen.getByTestId("factory-lane-close")).toHaveCount(0);

  // Back on the Control Room the closed queued lane is gone from Agent Lanes, so it can never start.
  await screen.getByTestId("factory-lane-back").tap();
  await expect.poll(() => hui.url()).not.toContain("lane=");
  await expect(screen.getByTestId("factory-lanes").getByTestId("factory-lane-row")).toHaveCount(0);
});
