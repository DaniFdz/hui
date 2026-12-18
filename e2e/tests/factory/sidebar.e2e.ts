/** The Factory sidebar: collapsing it, General Chief and the Agent Crew with project memory, and the 1-Prompt Quick Task
 * (FACTORY-005). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryCrew, factoryDecision, factoryLane, factoryState } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

/** Opens the Control Room with the snapshot and the crew served from the factory fixtures. */
async function openRoom(hui: Hui): Promise<void> {
  const state = await hui.intercept("GET", /\/__hui\/factory\/state$/u);
  const crew = await hui.intercept("GET", /\/__hui\/factory\/crew$/u);
  await hui.open("/factory");
  await state.arrived();
  await state.answer(JSON.stringify(factoryState()));
  await crew.arrived();
  await crew.answer(JSON.stringify(factoryCrew()));
}

test("the sidebar collapses to a rail and back, names General Chief and the crew, and opens a project memory file", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  const sidebar = screen.getByTestId("factory-sidebar");
  await expect(sidebar).toContainText("General Chief & Agent Crew");
  await expect(sidebar.getByLabel("Factory sidebar views")).toBeVisible();
  await expect(screen.getByLabel("Hide Factory sidebar")).toBeVisible();

  // Collapse leaves a rail whose control opens it again.
  await screen.getByLabel("Hide Factory sidebar").tap();
  await expect(screen.getByTestId("factory-sidebar-collapsed")).toBeVisible();
  await expect(screen.getByLabel("Show Factory sidebar")).toBeVisible();
  await screen.getByLabel("Show Factory sidebar").tap();
  await expect(screen.getByTestId("factory-sidebar")).toBeVisible();

  // The crew row: its status, route, model, context bar and memory badge.
  const lane = screen.getByTestId("factory-crew-lane");
  await expect(lane).toContainText("Ship the inbox");
  await expect(lane.getByTestId("factory-crew-subagent")).toContainText("verifier");
  await expect(lane.getByTestId("factory-crew-subagent")).toContainText("fixture");
  await expect(lane).toContainText("21% of 200k");
  const badge = lane.getByTestId("factory-memory-badge");
  await expect(badge).toContainText("e2e-factory");
  await expect(badge).toContainText("2.3 kB");

  // The badge opens that repository's memory file read-only, and Close puts it away.
  const memory = await hui.intercept("GET", /\/__hui\/factory\/memory\/e2e-factory$/u);
  await badge.tap();
  await memory.arrived();
  await memory.answer(JSON.stringify({ repo: "e2e-factory", text: "- [abcd1234] The suite runs on Node 24", bytes: 40, updatedAt: "2026-12-17T09:00:00.000Z" }));
  const viewer = screen.getByTestId("factory-memory-viewer");
  await expect(viewer).toContainText("e2e-factory");
  await expect(viewer).toContainText("- [abcd1234] The suite runs on Node 24");
  await viewer.getByRole("button", "Close").tap();
  await expect(screen.getByTestId("factory-memory-viewer")).toHaveCount(0);

  // General Chief is one conversation per gateway: opening it fills the digest and offers the session.
  const chief = await hui.intercept("POST", /\/__hui\/factory\/chief$/u);
  await screen.getByTestId("factory-open-chief").tap();
  await chief.arrived();
  await chief.answer(JSON.stringify({
    sessionId: "chief-e2e",
    created: false,
    context: { revision: 7, lanes: [], decisions: { open: 1, cards: [] }, memory: [{ repo: "e2e-factory", bytes: 2_400, head: "The suite runs on Node 24" }], text: "" },
  }));
  await expect(screen.getByTestId("factory-chief")).toContainText("1 decision waiting");
  await expect(screen.getByTestId("factory-open-chief-session")).toHaveText("Open Chief conversation");
});

test("the Quick Task form draws HUI's pickers, refuses an empty prompt and starts a lane once one is typed", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  await screen.getByLabel("Factory sidebar views").getByRole("button", "Quick task").tap();
  const form = screen.getByTestId("factory-quick-task");
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Quick task prompt")).toBeVisible();
  await expect(hui.picker(form, { prefix: "Group: " })).toBeVisible();
  await expect(hui.picker(form, { prefix: "Pipeline: " })).toBeVisible();
  await expect(hui.picker(form, { prefix: "Worker pool: " })).toBeVisible();
  await expect(form.getByRole("switch", "Create a worktree")).toBeVisible();

  // An empty prompt starts nothing.
  await form.getByRole("button", "Start lane").tap();
  await expect(form).toContainText("Describe the task the lane should do.");

  // One typed prompt posts a lane with that prompt, and the notice names it.
  const create = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await form.getByLabel("Quick task prompt").fill("Add a changelog entry for the inbox");
  await form.getByRole("button", "Start lane").tap();
  await create.arrived();
  const body = JSON.parse(create.request().body) as { prompt?: string; group?: string };
  expect(body.prompt).toBe("Add a changelog entry for the inbox");
  expect(body.group).toBe("default");
  await create.answer(JSON.stringify({ lane: factoryLane({ id: "lane-quick", title: "Add a changelog entry for the inbox", status: "queued", currentStageId: "plan", waitingDecisionId: undefined, worktree: undefined }), decisions: [factoryDecision()], artifacts: [] }));
  await expect(screen.getByTestId("factory-action-notice")).toContainText("Lane started");
});
