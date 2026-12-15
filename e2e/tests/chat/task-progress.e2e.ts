/** HUI's utility model writes each session's Task progress card, the Run status popover draws its plan (AGENT-053)
 * and the session row's hovercard reads the same stored card without opening the session (SESS-043). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openRunStatus } from "../agent/run-status.ts";
import type { Settings } from "../../../src/api/schema/settings.ts";

test("Task progress stays open, recomputes on request, and survives a reload", { tags: ["AGENT-053"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const trigger = screen.getByTestId("run-status-trigger");
  const popover = screen.getByLabel("Run status");
  const plan = screen.getByTestId("task-progress");
  const steps = plan.getByLabel("Task progress steps");
  // No run opens the popover: the shared helper presses the pill the turn leaves in the header.
  const openPanel = () => openRunStatus(screen);
  // HUI writes the card with the utility model; this instance points it at the fixture.
  const settings = await hui.api<Settings>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, models: { ...settings.models, utility: "hui-e2e/fixture" } });

  const session = await hui.createSession({ title: "Task progress" });
  await hui.open(`/sessions/${session.id}`);

  await message.fill("E2E_PROGRESS");
  await send.tap();

  // The plan lives in the popover: the title, the count, the utility model's note and each step's state.
  await expect(trigger).toHaveAccessibleName(/^Run status:/u);
  await openPanel();
  // The head's close line is the operator's close on a phone too, and it gives focus back to the trigger.
  await screen.getByTestId("run-status-head-close").tap();
  await expect(popover).toBeHidden();
  await expect(trigger).toBeFocused();
  await openPanel();
  await expect(steps).toBeVisible();
  await expect(plan.getByText("1 of 2")).toBeVisible();
  await expect(plan).toContainText("HUI's utility model writes this");
  await expect(plan.getByText("Plan · 2 steps", { exact: true })).toBeVisible();
  await expect(plan.getByRole("heading", { name: "Task progress", exact: true })).toBeVisible();
  await expect.poll(() => hui.contentOf("[data-testid='task-progress'] .agent-plan__status-label")).toBe("Paused · 1 of 2");
  await expect(plan.getByRole("listitem").filter({ hasText: "Read fixture" })).toHaveAttribute("data-status", "completed");
  await expect(plan.getByRole("listitem").filter({ hasText: "Verify presentation" })).toHaveAttribute("data-status", "in_progress");
  await expect(plan.getByRole("listitem").filter({ hasText: "Verify presentation" })).toHaveAttribute("aria-current", "step");
  // The step markers sit at the card's own 13px icon scale: the completed step's disc is a 14 to 16px square that stands
  // within a few pixels of the tray's 13px status icon, instead of a 20px badge towering over the 13px step text beside
  // it. Only the circle shrank, though: the ray spinner inside it kept its original 13px box, and the check's tick sits
  // in a 12px box — an even 2px inset — so Chromium paints it centred on whole pixels, the path scaled and shifted to
  // centre its bbox in that box. The centre bounds below measure that DOM path bbox, not GPU paint snapping.
  // Both bounds hold each shape, so neither a tiny dot nor a drifted tray icon slips past.
  // The check's pop animation scales it from 0.5 to none over 300ms, so its geometry is read once the box settles at 12px.
  await expect.poll(async () => Math.round((await hui.rect("[data-testid='task-progress'] .agent-plan__step[data-status='completed'] .agent-plan__mark"))?.width ?? 0)).toBe(12);
  const completedMarker = await hui.rect("[data-testid='task-progress'] .agent-plan__step[data-status='completed'] .agent-plan__marker");
  const trayStatusIcon = await hui.rect("[data-testid='task-progress'] .agent-plan__status-icon");
  const completedCheck = await hui.rect("[data-testid='task-progress'] .agent-plan__step[data-status='completed'] .agent-plan__mark");
  const completedTick = await hui.rect("[data-testid='task-progress'] .agent-plan__step[data-status='completed'] .agent-plan__mark path");
  const runningSpinner = await hui.rect("[data-testid='task-progress'] .agent-plan__step[data-status='in_progress'] .agent-plan__spinner");
  const markerWidth = completedMarker?.width ?? 0;
  const markerHeight = completedMarker?.height ?? 0;
  const trayIconWidth = trayStatusIcon?.width ?? 0;
  const checkWidth = completedCheck?.width ?? 0;
  const checkHeight = completedCheck?.height ?? 0;
  const spinnerWidth = runningSpinner?.width ?? 0;
  const spinnerHeight = runningSpinner?.height ?? 0;
  expect(completedMarker, "the completed step draws its marker on the row").not.toBeNull();
  expect(trayStatusIcon, "and the tray draws its status icon beside the count").not.toBeNull();
  expect(completedCheck, "the completed step draws its check inside the disc").not.toBeNull();
  expect(completedTick, "and the check draws its tick path inside that box").not.toBeNull();
  expect(runningSpinner, "and the step in hand draws its ray spinner inside the disc").not.toBeNull();
  expect(markerWidth, "the completed marker is a disc at the card's 16px scale, not a 20px badge over the 13px text").toBeLessThanOrEqual(16);
  expect(markerWidth, "nor shrunk below the 14px floor that keeps it read as a disc").toBeGreaterThanOrEqual(14);
  expect(markerHeight, "and it is no taller than that same 16px scale").toBeLessThanOrEqual(16);
  expect(markerHeight, "nor shorter than that 14px floor").toBeGreaterThanOrEqual(14);
  expect(Math.abs(markerWidth - markerHeight), "the marker is a square disc").toBeLessThanOrEqual(1);
  expect(checkWidth, "the check's 12px box leaves an even 2px inset in the 16px disc").toBeGreaterThanOrEqual(11.5);
  expect(checkWidth, "and is no wider than that 12px box").toBeLessThanOrEqual(12.5);
  expect(checkHeight, "the check's box is no taller than that 12px box").toBeLessThanOrEqual(12.5);
  expect(checkHeight, "nor shorter than it").toBeGreaterThanOrEqual(11.5);
  if (completedCheck && completedTick) {
    const tickCentreX = completedTick.x + completedTick.width / 2;
    const tickCentreY = completedTick.y + completedTick.height / 2;
    const checkCentreX = completedCheck.x + completedCheck.width / 2;
    const checkCentreY = completedCheck.y + completedCheck.height / 2;
    expect(Math.abs(tickCentreX - checkCentreX), "the tick path is centred horizontally in its box").toBeLessThanOrEqual(0.1);
    expect(Math.abs(tickCentreY - checkCentreY), "and centred vertically in it").toBeLessThanOrEqual(0.1);
    expect(completedTick.width, "the tick keeps its original drawn width inside the wider box").toBeGreaterThanOrEqual(5);
    expect(completedTick.width, "and is no wider than that tick").toBeLessThanOrEqual(5.5);
    expect(completedTick.height, "the tick keeps its original drawn height too").toBeGreaterThanOrEqual(3.6);
    expect(completedTick.height, "and is no taller than it").toBeLessThanOrEqual(4.1);
  }
  expect(spinnerWidth, "the ray spinner keeps its original 13px box inside the smaller disc").toBeGreaterThanOrEqual(12);
  expect(spinnerWidth, "and is no wider than that 13px box").toBeLessThanOrEqual(14);
  expect(spinnerHeight, "the spinner is no taller than that 13px box").toBeLessThanOrEqual(14);
  expect(spinnerHeight, "nor shorter than it").toBeGreaterThanOrEqual(12);
  expect(trayIconWidth, "the tray's status icon draws at the card's 13px scale").toBeLessThanOrEqual(14);
  expect(trayIconWidth, "and not smaller than 12px either").toBeGreaterThanOrEqual(12);
  expect(Math.abs(markerWidth - trayIconWidth), "the marker stays within a few pixels of the tray's 13px status icon, so neither drifts away from the other").toBeLessThanOrEqual(4);

  // The next turn rewrites it from the conversation: the plan moved on.
  await message.fill("E2E_PROGRESS_TWO");
  await send.tap();
  await openPanel();
  await expect(steps).toBeVisible();
  await expect(plan.getByText("2 of 3")).toBeVisible();
  await expect(plan).toContainText("the plan moved on");

  // Plan is an always-open Agent Plan card, not a disclosure. Tapping its count cannot hide its rows.
  await expect.poll(() => hui.contentOf("[data-testid='task-progress'] .agent-plan__state-label")).toContain("Plan");
  await expect.poll(() => hui.contentOf("[data-testid='task-progress'] summary")).toBe("");
  await plan.getByText("2 of 3").tap();
  await expect(steps).toBeVisible();
  await expect(steps.getByText("Report the plan")).toBeVisible();

  // Hold the actual mutation at HTTP so the pending control is observable on every target, not just a slow model.
  const recompute = plan.getByRole("button", { name: "Recompute", exact: true });
  await expect(recompute).toHaveAttribute("data-hui-tooltip", "Ask HUI to recompute the plan from what is actually done and running");
  const refresh = await hui.intercept("POST", /\/__hui\/sessions\/[^/]+\/progress$/u);
  await recompute.tap();
  await refresh.arrived();
  await expect(plan.getByRole("button", { name: "Recomputing…", exact: true })).toBeDisabled();
  await expect(steps.getByText("Report the plan")).toBeVisible();
  await expect(plan.getByText("2 of 3")).toBeVisible();
  await refresh.deliver();
  await expect(recompute).toBeEnabled();
  await expect(plan).toContainText("the plan moved on");

  // A refused recompute reports the error without replacing the last good card or collapsing its rows.
  const refused = await hui.intercept("POST", /\/__hui\/sessions\/[^/]+\/progress$/u);
  await recompute.tap();
  await refused.arrived();
  await expect(plan.getByRole("button", { name: "Recomputing…", exact: true })).toBeDisabled();
  await refused.reject(503, "Progress fixture unavailable");
  await expect(popover.getByRole("alert")).toContainText("Progress fixture unavailable");
  await expect(recompute).toBeEnabled();
  await expect(steps.getByText("Report the plan")).toBeVisible();
  await expect(plan.getByText("2 of 3")).toBeVisible();
  await expect(plan).toContainText("the plan moved on");

  // HUI stores the card with the session, so reopening the popover after a reload shows the same one.
  await hui.reload();
  await expect(popover).toBeHidden();
  await openPanel();
  await expect(steps).toBeVisible();
  await expect(plan.getByText("2 of 3", { visible: true })).toBeVisible();
  await expect(plan).toContainText("the plan moved on");

  // Finishing the last step does not turn the Plan into a folded disclosure either.
  await message.fill("E2E_PROGRESS_DONE");
  await send.tap();
  await openPanel();
  await expect(plan.getByText("3 of 3", { visible: true })).toBeVisible();
  await expect(steps.getByText("Report the plan")).toBeVisible();
  await expect(plan.getByRole("listitem").filter({ hasText: "Report the plan" })).toHaveAttribute("data-status", "completed");
  await expect.poll(() => hui.contentOf("[data-testid='task-progress'] .agent-plan__status-label")).toBe("Done · 3 of 3");
  await plan.getByText("3 of 3").tap();
  await expect(steps.getByText("Read fixture")).toBeVisible();
});

test("a session's stored card shows in its row hovercard without opening it", { tags: ["SESS-043"], platforms: ["web"] }, async ({ screen, hui }) => {
  const settings = await hui.api<Settings>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, models: { ...settings.models, utility: "hui-e2e/fixture" } });

  const session = await hui.createSession({ title: "Hovercard progress" });
  await hui.open(`/sessions/${session.id}`);
  await screen.getByLabel("Message").fill("E2E_PROGRESS");
  await screen.getByRole("button", "Send message").tap();
  await openRunStatus(screen);
  await expect(screen.getByText("1 of 2")).toBeVisible();

  // Home lists the session on its own: the stored card reaches the row's preview without opening anything.
  await hui.open("/");
  await screen.getByRole("link", { name: /, status idle, tool durable$/u }).hover();
  await expect(screen.getByLabel("Agent Notepad")).toContainText("HUI's utility model writes this");
  await expect(screen.getByText("1/2")).toBeVisible();
  await expect(screen.getByText("Verify presentation")).toBeVisible();
});
