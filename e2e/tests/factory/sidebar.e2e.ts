/** The Factory floating Chief of Staff bubble/popover and New Agent Lane prompt modal (FACTORY-005). */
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

test("the Chief of Staff floating bubble opens its chat popover and closes cleanly", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  await expect(screen.getByTestId("factory-chief-popover")).toHaveCount(0);
  await screen.getByTestId("factory-chief-fab").tap();
  const popover = screen.getByTestId("factory-chief-popover");
  await expect(popover).toBeVisible();
  await expect(popover).toContainText("Chief of Staff");
  await expect(popover.getByLabel("Open full conversation")).toBeVisible();
  await popover.getByLabel("Close Chief of Staff").tap();
  await expect(screen.getByTestId("factory-chief-popover")).toHaveCount(0);
});

test("New Agent Lane inside Agent Lanes opens a New Session-style modal with Group, Worker, Folder and Prompt", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  await screen.getByTestId("factory-new-lane").tap();
  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Close modal")).toBeVisible();
  await expect(hui.picker(dialog, { prefix: "Group: " })).toBeVisible();
  const worker = hui.picker(dialog, { prefix: "Worker: " });
  await expect(worker).toHaveAttribute("aria-label", "Worker: Auto (pool picks)");
  await worker.tap();
  const rows = screen.getByTestId("picker-list", { visible: true });
  await expect(rows.getByRole("option").filter({ hasText: "Auto (pool picks)" })).toBeVisible();
  await rows.getByRole("option").filter({ hasText: "This machine (local)" }).tap();
  await expect(worker).toHaveAttribute("aria-label", "Worker: This machine (local)");
  // The machine is picked before the folder, because the folder's completion is that machine's.
  const folders = await hui.intercept("GET", /\/__hui\/directories\?/u);
  await dialog.getByLabel("Folder").fill("~/pro");
  await folders.arrived();
  expect(folders.request().url).toContain("worker=local");
  await folders.answer(JSON.stringify({ directories: [] }));
  await expect(dialog.getByLabel("Prompt")).toBeVisible();
  await expect(dialog.getByLabel("Attach files or screenshots")).toBeVisible();

  const create = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByLabel("Prompt").fill("Add a changelog entry for the new Factory Control Room.");
  await dialog.getByLabel("Start Agent Lane").tap();
  await create.arrived();
  const body = JSON.parse(create.request().body) as { title?: string; prompt?: string; group?: string; worker?: string; cwd?: string };
  expect(body.prompt).toContain("Add a changelog entry");
  expect(body.worker).toBe("local");
  expect(body.cwd).toBe("~/pro");
  await create.answer(JSON.stringify({
    lane: factoryLane({ id: "lane-new", title: "Add a changelog entry", status: "queued", currentStageId: "plan", waitingDecisionId: undefined, worktree: undefined }),
    decisions: [factoryDecision()],
    artifacts: [],
  }));
  await expect(screen.getByTestId("factory-action-notice")).toContainText("Lane started");
});
