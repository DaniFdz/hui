/** Pending `factory_dispatch` drafts in the Control Room: clipped previews, dismissing one against the gateway,
 * reviewing and cancelling, and confirming a launch with its `draftId` (FACTORY-009). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import {
  DRAFT_LAUNCH_ID,
  DRAFT_LAUNCH_SPEC,
  factoryDraft,
  factoryDraftSummary,
  factoryLane,
  factoryLaneSummary,
  factoryState,
} from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("the Control Room lists pending drafts, dismisses one and reviews and launches the other", { tags: ["FACTORY-009"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  // Seed the named group so the Send to Factory dialog's Group picker offers and selects the draft's own group.
  await hui.api("POST", "/__hui/session-groups", { name: "E2E Factory", cwd: hui.workspace });
  await hui.open("/factory");

  const drafts = screen.getByTestId("factory-drafts");
  await expect(drafts).toBeVisible();
  await expect(drafts.getByRole("heading", "Pending drafts")).toBeVisible();
  await expect(drafts).toContainText("2 drafts");
  await expect(drafts.getByTestId("factory-draft")).toHaveCount(2);

  // Both seeded drafts draw their title, metadata, source session and actions; the long spec clips at 240 characters.
  const dismissRow = drafts.getByTestId("factory-draft").filter({ hasText: "Drop unused queue metrics" });
  await expect(dismissRow).toContainText("Default");
  await expect(dismissRow).toContainText("quick-fix");
  await expect(dismissRow).toContainText("default");
  await expect(dismissRow).toContainText("Source session sess-e2e-dismiss");
  await expect(dismissRow.getByRole("button", "Review & launch")).toBeVisible();
  await expect(dismissRow.getByRole("button", "Dismiss")).toBeVisible();

  const launchSummary = factoryDraftSummary();
  const launchRow = drafts.getByTestId("factory-draft").filter({ hasText: launchSummary.title });
  await expect(launchRow).toContainText("E2E Factory");
  await expect(launchRow).toContainText("default-sdlc");
  await expect(launchRow).toContainText("heavy");
  await expect(launchRow).toContainText("Source session sess-e2e-launch");
  expect(launchSummary.preview.endsWith("…")).toBe(true);
  expect(launchSummary.preview.length).toBeLessThanOrEqual(241);
  await expect(launchRow.getByText(launchSummary.preview, { exact: true })).toBeVisible();
  const launchRowText = await hui.textOf(launchRow);
  expect(launchRowText).toContain("…");
  expect(launchRowText).not.toContain("Verify retry timing with a fake clock");
  await expect(launchRow.getByRole("button", "Review & launch")).toBeVisible();
  await expect(launchRow.getByRole("button", "Dismiss")).toBeVisible();

  // The Pending drafts section never scrolls sideways on a phone.
  await hui.phoneScreen();
  expect(await hui.overflowsSideways()).toBe(false);

  // Dismiss settles the first draft against the real gateway, drops its row and shows the notice.
  await dismissRow.getByRole("button", "Dismiss").tap();
  await expect(screen.getByTestId("factory-action-notice")).toHaveText("Draft dismissed.");
  await expect(drafts.getByTestId("factory-draft")).toHaveCount(1);
  await expect(drafts).toContainText("1 draft");
  await expect(drafts.getByTestId("factory-draft").filter({ hasText: "Drop unused queue metrics" })).toHaveCount(0);
  await expect.poll(async () => {
    const state = await hui.api<{ drafts: { id: string }[] }>("GET", "/__hui/factory/state");
    return state.drafts.map((draft) => draft.id);
  }).toEqual([DRAFT_LAUNCH_ID]);

  // Review & launch reads the full draft from the gateway and prefills the confirmation dialog with all its fields.
  await launchRow.getByRole("button", "Review & launch").tap();
  const dialog = screen.getByTestId("factory-send-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`Confirming draft ${DRAFT_LAUNCH_ID}.`);
  await expect(dialog.getByLabel("Lane title")).toHaveValue(launchSummary.title);
  await expect(dialog.getByLabel("Spec")).toHaveValue(DRAFT_LAUNCH_SPEC);
  await expect(hui.picker(dialog, "Group: E2E Factory")).toBeVisible();
  await expect(hui.picker(dialog, "Pipeline: default-sdlc")).toBeVisible();
  await expect(hui.picker(dialog, "Worker pool: heavy")).toBeVisible();

  // Cancel closes the dialog without posting a lane.
  const launching = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByRole("button", "Cancel").tap();
  await expect(screen.getByTestId("factory-send-dialog")).toHaveCount(0);
  expect(launching.count()).toBe(0);

  // Reopening and confirming launches the lane carrying draftId, closes the dialog and hides Pending drafts once empty.
  await launchRow.getByRole("button", "Review & launch").tap();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`Confirming draft ${DRAFT_LAUNCH_ID}.`);

  const launchedLane = factoryLane({
    id: "lane-from-draft",
    title: launchSummary.title,
    prompt: DRAFT_LAUNCH_SPEC,
    group: "E2E Factory",
    status: "queued",
    currentStageId: "plan",
    waitingDecisionId: undefined,
    worktree: undefined,
  });
  const launchedSummary = factoryLaneSummary({
    id: launchedLane.id,
    title: launchedLane.title,
    group: launchedLane.group,
    status: launchedLane.status,
    currentStageId: launchedLane.currentStageId,
    waitingDecisionId: undefined,
    worktree: undefined,
  });

  await dialog.getByRole("button", "Launch lane").tap();
  await launching.arrived();
  const body = JSON.parse(launching.request().body) as {
    title?: string;
    prompt?: string;
    group?: string;
    pipeline?: string;
    workerPool?: string;
    draftId?: string;
  };
  expect(body.draftId).toBe(DRAFT_LAUNCH_ID);
  expect(body.title).toBe(launchSummary.title);
  expect(body.prompt).toBe(DRAFT_LAUNCH_SPEC);
  expect(body.group).toBe("E2E Factory");
  expect(body.pipeline).toBe("default-sdlc");
  expect(body.workerPool).toBe("heavy");

  // Keep the following state poll aligned with the intercepted launch so the claimed draft stays gone.
  await hui.answerAll("GET", /\/__hui\/factory\/state$/u, JSON.stringify(factoryState({
    revision: 9,
    lanes: [factoryLaneSummary(), launchedSummary],
    drafts: [],
  })));
  await launching.answer(JSON.stringify({
    lane: launchedLane,
    decisions: [],
    artifacts: [],
    draft: factoryDraft({ status: "claimed", claimedAt: "2026-12-18T12:00:00.000Z" }),
  }));

  await expect(screen.getByTestId("factory-send-dialog")).toHaveCount(0);
  await expect(screen.getByTestId("factory-action-notice")).toHaveText(`Lane started: ${launchSummary.title}`);
  await expect(screen.getByTestId("factory-drafts")).toHaveCount(0);
  const lanes = screen.getByTestId("factory-lanes");
  await expect(lanes.getByTestId("factory-lane-row").filter({ hasText: launchSummary.title })).toBeVisible();
});
