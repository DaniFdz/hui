/** The Factory Chief of Staff sidebar and New Agent Lane modal (FACTORY-005). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryDecision, factoryLane, factoryState } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

async function openRoom(hui: Hui): Promise<void> {
  const state = await hui.intercept("GET", /\/__hui\/factory\/state$/u);
  await hui.open("/factory");
  await state.arrived();
  await state.answer(JSON.stringify(factoryState()));
}

test("the Chief of Staff sidebar collapses to a rail and reopens", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  const sidebar = screen.getByTestId("factory-sidebar");
  await expect(sidebar).toContainText("Chief of Staff");
  await screen.getByTestId("factory-sidebar-collapse").tap();
  await expect(screen.getByTestId("factory-sidebar-collapsed")).toBeVisible();
  await screen.getByTestId("factory-sidebar-expand").tap();
  await expect(screen.getByTestId("factory-sidebar")).toBeVisible();
});

test("New Agent Lane opens a new-chat-style modal with Group, Folder, Worker, and Spec and launches a lane", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  await screen.getByTestId("factory-new-lane").tap();
  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();
  await expect(hui.picker(dialog, { prefix: "Group: " })).toBeVisible();
  await expect(dialog.getByLabel("Folder")).toBeVisible();
  await expect(hui.picker(dialog, { prefix: "Worker: " })).toBeVisible();
  await expect(dialog.getByLabel("Spec")).toBeVisible();

  await dialog.getByTestId("factory-new-lane-submit").tap();
  await expect(dialog.getByTestId("factory-new-lane-error")).toContainText("Write or paste a spec");

  const create = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByLabel("Spec").fill("# Add changelog entry\n\nDocument the new Factory Control Room.");
  await dialog.getByTestId("factory-new-lane-submit").tap();
  await create.arrived();
  const body = JSON.parse(create.request().body) as { title?: string; prompt?: string; group?: string };
  expect(body.title).toBe("Add changelog entry");
  expect(body.prompt).toContain("Document the new Factory Control Room.");
  await create.answer(JSON.stringify({
    lane: factoryLane({ id: "lane-new", title: "Add changelog entry", status: "queued", currentStageId: "plan", waitingDecisionId: undefined, worktree: undefined }),
    decisions: [factoryDecision()],
    artifacts: [],
  }));
  await expect(screen.getByTestId("factory-action-notice")).toContainText("Lane started");
});
