/** The Activity view's Time tab: the Agent Time Split card over a session's recorded Durable history, its Refresh,
 * its kept card on a failed refresh and its empty/unavailable states (WORK-089). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openWork } from "./work-views.ts";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SPLIT = {
  workingMs: 25 * HOUR + 10 * MINUTE,
  toolMs: 6 * HOUR + 30 * MINUTE,
  waitingMs: 10 * HOUR + 41 * MINUTE,
  idleMs: 3 * HOUR + 39 * MINUTE,
};

test("the Activity Time tab draws where a session's time went, refreshes and keeps its card when a read fails", { tags: ["WORK-089"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Activity time split" });
  await hui.open(`/sessions/${session.id}`);
  await screen.getByLabel("Message").fill("E2E_RICH");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByTestId("transcript").getByText("Tool complete")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  const real = await hui.api<{ workingMs: number; toolMs: number; waitingMs: number; idleMs: number }>("GET", `/__hui/sessions/${session.id}/time-split`);
  for (const value of Object.values(real)) expect(Number.isFinite(value)).toBe(true);
  expect(real.workingMs + real.toolMs + real.waitingMs + real.idleMs).toBeGreaterThan(0);

  const split = await hui.intercept("GET", /\/__hui\/sessions\/[^/]+\/time-split/u);
  await hui.open(`/sessions/${session.id}`);
  await openWork(screen, "Activity");
  const pane = screen.getByLabel("Work pane");
  const tabs = pane.getByRole("tablist", "Activity views");
  await tabs.getByRole("tab", /^Time/u).tap();
  await split.arrived();
  await split.answer(JSON.stringify(SPLIT));

  const card = pane.getByTestId("activity-time");
  const splitCard = card.getByTestId("agent-time-split");
  await expect(splitCard).toBeVisible();
  await expect(splitCard).toContainText("Time split");
  await expect(splitCard).toContainText("46h 00m");
  await expect(splitCard.getByLabel("Time split parts")).toBeVisible();
  for (const name of ["Working: 25h 10m (55%)", "Tool calls: 6h 30m (14%)", "Waiting on you: 10h 41m (23%)", "Idle: 3h 39m (8%)"]) {
    await expect(splitCard.getByRole("button", { name })).toBeVisible();
  }
  expect((await hui.measure(".ats-tick")).filter(({ drawn }) => drawn)).toHaveLength(60);
  await expect(card).toHaveAttribute("aria-busy", "false");

  const resumed = { workingMs: 30 * HOUR, toolMs: 4 * HOUR, waitingMs: 8 * HOUR, idleMs: 4 * HOUR };
  const refresh = await hui.intercept("GET", /\/__hui\/sessions\/[^/]+\/time-split/u);
  await splitCard.getByRole("button", { name: "Refresh" }).tap();
  await refresh.arrived();
  await expect(card).toHaveAttribute("aria-busy", "true");
  await expect(splitCard.getByRole("button", { name: "Refreshing…" })).toBeDisabled();
  await refresh.answer(JSON.stringify(resumed));
  await expect(splitCard.getByRole("button", { name: "Working: 30h 00m (65%)" })).toBeVisible();
  await expect(splitCard.getByRole("button", { name: "Tool calls: 4h 00m (9%)" })).toBeVisible();
  await expect(card).toHaveAttribute("aria-busy", "false");

  const failing = await hui.intercept("GET", /\/__hui\/sessions\/[^/]+\/time-split/u);
  await splitCard.getByRole("button", { name: "Refresh" }).tap();
  await failing.arrived();
  await failing.reject(503, "The time store is restarting.");
  const error = card.getByTestId("activity-time-error");
  await expect(error).toContainText("The time store is restarting.");
  await expect(splitCard).toContainText("30h 00m");

  const reread = await hui.intercept("GET", /\/__hui\/sessions\/[^/]+\/time-split/u);
  await error.getByRole("button", { name: "Retry" }).tap();
  await reread.arrived();
  await reread.answer(JSON.stringify(SPLIT));
  await expect(splitCard.getByRole("button", { name: "Working: 25h 10m (55%)" })).toBeVisible();
  await expect(error).toBeHidden();
});

test("the Activity Time tab explains an unavailable read and an empty history", { tags: ["WORK-089"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Empty time split" });
  await hui.open(`/sessions/${session.id}`);
  await openWork(screen, "Activity");
  const pane = screen.getByLabel("Work pane");
  const tabs = pane.getByRole("tablist", "Activity views");
  await expect(tabs.getByRole("tab", /^Time/u)).toBeVisible();
  const failing = await hui.intercept("GET", /\/__hui\/sessions\/[^/]+\/time-split/u);
  await tabs.getByRole("tab", /^Time/u).tap();
  await failing.arrived();
  await failing.reject(409, "Time split is recorded for Durable conversations.");
  const error = pane.getByTestId("activity-time-error");
  await expect(error).toContainText("Time split is recorded for Durable conversations.");
  await expect(error.getByRole("button", { name: "Retry" })).toBeVisible();

  const empty = await hui.intercept("GET", /\/__hui\/sessions\/[^/]+\/time-split/u);
  await error.getByRole("button", { name: "Retry" }).tap();
  await empty.arrived();
  await empty.answer(JSON.stringify({ workingMs: 0, toolMs: 0, waitingMs: 0, idleMs: 0 }));
  await expect(pane.getByTestId("activity-time-empty")).toContainText("No recorded time yet.");
});
