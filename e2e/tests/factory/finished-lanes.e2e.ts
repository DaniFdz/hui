/** Closing a finished lane: the Control Room's Finished list and the Task View both offer Close, one guarded dialog
 * names the lane first, a worktree guard's refusal keeps it up with the lines it was composed into and the forced close
 * that follows, a lane in hand never draws the control, and none of it scrolls sideways on a phone (FACTORY-011). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import {
  FINISHED_LANE_ID,
  factoryFinishedLane,
  factoryFinishedLaneSummary,
  factoryLaneSummary,
  factoryState,
} from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

const CLOSE_PATH = /\/__hui\/factory\/lanes\/lane-e2e-finished\/close$/u;

test("the Control Room lists a finished lane under Finished and closes it through the guarded dialog", { tags: ["FACTORY-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  // Finished draws the completed lane with its group, pipeline, status and spend; Agent Lanes draws the lane in hand.
  const finished = screen.getByTestId("factory-finished");
  await expect(finished).toBeVisible();
  await expect(finished.getByRole("heading", "Finished")).toBeVisible();
  await expect(finished.getByTestId("factory-finished-count")).toHaveText("1 to close");
  const row = finished.getByTestId("factory-finished-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Close the old reader");
  await expect(row).toContainText("E2E Factory · default-sdlc");
  await expect(row).toContainText(/completed/iu);
  await expect(row).toContainText("$1.84");
  await expect(screen.getByTestId("factory-lanes").getByTestId("factory-lane-row")).toHaveCount(1);
  await expect(screen.getByTestId("factory-lanes")).toContainText("Ship the inbox");

  // Close asks first, naming the lane and what closing it does; Cancel closes the dialog and writes nothing.
  const closing = await hui.intercept("POST", CLOSE_PATH);
  await row.getByTestId("factory-finished-close").tap();
  const dialog = screen.getByTestId("factory-close-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", "Close “Close the old reader”?")).toBeVisible();
  await expect(dialog).toContainText("Closing stops the lane and dismisses its open decision cards as superseded.");
  await expect(dialog).toContainText("its artifacts, ledger record and leader conversation stay.");
  await dialog.getByRole("button", "Cancel").tap();
  await expect(screen.getByTestId("factory-close-dialog")).toHaveCount(0);
  expect(closing.count()).toBe(0);

  // Confirming posts the empty body the gateway reads; the lane merges as closed and leaves the Finished list.
  await row.getByTestId("factory-finished-close").tap();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("factory-close-confirm").tap();
  await closing.arrived();
  expect(JSON.parse(closing.request().body)).toEqual({});
  const closedLane = factoryFinishedLane({ status: "closed", closedAt: new Date().toISOString() });
  // Keep the following state polls aligned with the close the intercept answered.
  await hui.answerAll("GET", /\/__hui\/factory\/state$/u, JSON.stringify(factoryState({
    revision: 9,
    lanes: [factoryLaneSummary(), factoryFinishedLaneSummary({ status: "closed" })],
    counts: { lanes: 2, running: 0, waitingDecision: 1, paused: 0, openDecisions: 1, completed: 0, failed: 0, closed: 1 },
  })));
  await closing.answer(JSON.stringify({ lane: closedLane }));
  await expect(screen.getByTestId("factory-close-dialog")).toHaveCount(0);
  await expect(screen.getByTestId("factory-action-notice")).toHaveText("Closed Close the old reader.");
  await expect(screen.getByTestId("factory-finished")).toHaveCount(0);
  await expect(screen.getByTestId("factory-finished-row")).toHaveCount(0);
  await expect(screen.getByTestId("factory-finished-count")).toHaveCount(0);
});

test("a close the worktree guard refuses stays in the dialog with the lines it was composed into, and the forced close discards the checkout", { tags: ["FACTORY-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  const row = screen.getByTestId("factory-finished-row");
  await expect(row).toContainText("Close the old reader");

  // The guard refuses the checkout: the gateway answers 409 with the risks it found and the checkout it inspected.
  const refused = await hui.answerAll("POST", CLOSE_PATH, JSON.stringify({
    error: "The lane's worktree has uncommitted or unpushed work.",
    code: "worktree-risk",
    risks: ["dirty", "unpushed"],
    worktree: {
      path: "/tmp/factory-worktree",
      branch: "factory/old-reader",
      repository: "/tmp/factory-repo",
      dirty: true,
      changedFiles: ["src/store.ts", "src/readers.ts"],
      unpushedCommits: 2,
      risks: ["dirty", "unpushed"],
    },
  }), 409);

  await row.getByTestId("factory-finished-close").tap();
  const dialog = screen.getByTestId("factory-close-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("factory-close-confirm").tap();

  const alert = dialog.getByTestId("factory-close-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("The lane's worktree has uncommitted or unpushed work.");
  const risks = dialog.getByTestId("factory-close-risks");
  await expect(risks).toContainText("Uncommitted changes in 2 files: src/store.ts, src/readers.ts.");
  await expect(risks).toContainText("2 unpushed commits on factory/old-reader.");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("factory-close-confirm")).toHaveCount(0);
  await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);
  await expect(row).toBeVisible();

  // Keep it open leaves the lane alone and writes nothing more.
  await dialog.getByRole("button", "Keep it open").tap();
  await expect(screen.getByTestId("factory-close-dialog")).toHaveCount(0);
  await expect(row).toBeVisible();

  // Asking again and letting the guard refuse again offers the forced close, which posts force: true.
  await row.getByTestId("factory-finished-close").tap();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("factory-close-confirm").tap();
  await expect(dialog.getByTestId("factory-close-force")).toBeVisible();
  await refused.stop();

  const forced = await hui.intercept("POST", CLOSE_PATH);
  await dialog.getByTestId("factory-close-force").tap();
  await forced.arrived();
  expect(JSON.parse(forced.request().body)).toEqual({ force: true });
  const closedLane = factoryFinishedLane({ status: "closed", closedAt: new Date().toISOString() });
  await hui.answerAll("GET", /\/__hui\/factory\/state$/u, JSON.stringify(factoryState({
    revision: 9,
    lanes: [factoryLaneSummary(), factoryFinishedLaneSummary({ status: "closed" })],
    counts: { lanes: 2, running: 0, waitingDecision: 1, paused: 0, openDecisions: 1, completed: 0, failed: 0, closed: 1 },
  })));
  await forced.answer(JSON.stringify({ lane: closedLane }));
  await expect(screen.getByTestId("factory-close-dialog")).toHaveCount(0);
  await expect(screen.getByTestId("factory-action-notice")).toHaveText("Closed Close the old reader.");
  await expect(screen.getByTestId("factory-finished-row")).toHaveCount(0);
});

test("the Task View offers Close lane to a finished lane only, and closes it through the same dialog", { tags: ["FACTORY-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);

  // A lane in hand draws no Close control at all.
  await hui.open("/factory?lane=lane-e2e");
  const waiting = screen.getByTestId("factory-lane-detail");
  await expect(waiting).toContainText("Ship the inbox");
  await expect(screen.getByTestId("factory-lane-close")).toHaveCount(0);

  // Clicking the Finished row opens the lane's Task View, which carries Close lane in its header.
  await hui.open("/factory");
  const row = screen.getByTestId("factory-finished-row");
  await expect(row).toContainText("Close the old reader");
  await row.getByRole("button", { name: /^Close the old reader/u }).tap();
  await expect.poll(() => hui.url()).toContain(`/factory?lane=${FINISHED_LANE_ID}`);
  const detail = screen.getByTestId("factory-lane-detail");
  await expect(detail).toContainText("Close the old reader");
  await expect(detail.getByTestId("factory-lane-close")).toBeVisible();

  // Hold every later read on the lane the close settles, so a poll landing mid-close cannot put the completed lane back.
  const closedLane = factoryFinishedLane({ status: "closed", closedAt: new Date().toISOString() });
  await hui.answerAll("GET", /\/__hui\/factory\/state$/u, JSON.stringify(factoryState({
    revision: 9,
    lanes: [factoryLaneSummary(), factoryFinishedLaneSummary({ status: "closed" })],
    counts: { lanes: 2, running: 0, waitingDecision: 1, paused: 0, openDecisions: 1, completed: 0, failed: 0, closed: 1 },
  })));
  await hui.answerAll("GET", /\/__hui\/factory\/lanes\/lane-e2e-finished$/u, JSON.stringify({ lane: closedLane, decisions: [], artifacts: [] }));

  const closing = await hui.intercept("POST", CLOSE_PATH);
  await detail.getByTestId("factory-lane-close").tap();
  const dialog = screen.getByTestId("factory-close-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", "Close “Close the old reader”?")).toBeVisible();
  await dialog.getByTestId("factory-close-confirm").tap();
  await closing.arrived();
  expect(JSON.parse(closing.request().body)).toEqual({});
  await closing.answer(JSON.stringify({ lane: closedLane }));

  await expect(screen.getByTestId("factory-close-dialog")).toHaveCount(0);
  await expect(screen.getByTestId("factory-action-notice")).toHaveText("Closed Close the old reader.");
  await expect(screen.getByTestId("factory-lane-detail")).toHaveAttribute("data-status", "closed");
  await expect(screen.getByTestId("factory-lane-close")).toHaveCount(0);
});

test("the Finished list and its close dialog never scroll sideways on a phone", { tags: ["FACTORY-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.phoneScreen();
  await hui.open("/factory");

  const finished = screen.getByTestId("factory-finished");
  await expect(finished).toBeVisible();
  const row = finished.getByTestId("factory-finished-row");
  await expect(row).toBeVisible();
  await expect(row).toContainText("Close the old reader");
  expect(await hui.overflowsSideways()).toBe(false);

  await row.getByTestId("factory-finished-close").tap();
  const dialog = screen.getByTestId("factory-close-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("factory-close-confirm")).toBeVisible();
  await expect(dialog.getByRole("button", "Cancel")).toBeVisible();
  expect(await hui.overflowsSideways()).toBe(false);

  await dialog.getByRole("button", "Cancel").tap();
  await expect(screen.getByTestId("factory-close-dialog")).toHaveCount(0);
});
