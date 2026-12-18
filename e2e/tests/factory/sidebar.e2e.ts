/** The Factory sidebar: its docked panel and two tabs, collapsing it to the rail (wide) or to the page header's opener
 * (narrow), General Chief and the Agent Crew with project memory, and the 1-Prompt Quick Task (FACTORY-005). */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

  const sidebar = screen.getByLabel("Factory sidebar");
  await expect(sidebar).toBeVisible();
  await expect(sidebar).toContainText("Chief & Crew");
  await expect(sidebar).toContainText("Quick task");
  await expect(sidebar.getByRole("tab", "Chief & Crew")).toHaveAttribute("aria-selected", "true");
  // The strip is one tablist once the UI SDK's tabs have drawn it: the host wears the name until then, the library's
  // own list wears it afterwards, so the role names the node that holds the tabs on either path.
  await expect(screen.getByRole("tablist", "Factory sidebar views")).toBeVisible();
  await expect(sidebar.getByTestId("factory-chief")).toContainText("General Chief");
  await expect(sidebar.getByTestId("factory-crew")).toContainText("Agent Crew");
  await expect(screen.getByLabel("Hide Factory sidebar")).toBeVisible();

  // Collapse takes the panel away: a wide screen leaves the rail with a jump per view, and a phone leaves the page
  // header's opener. Each layout draws only its own opener, either one brings the panel back, and the control that
  // replaced the one just pressed takes the focus, so neither collapse nor reopen drops it.
  await screen.getByLabel("Hide Factory sidebar").tap();
  await expect(screen.getByLabel("Factory sidebar")).toBeHidden();
  const rail = screen.getByTestId("factory-sidebar-collapsed");
  if (await rail.isVisible()) {
    // Wide: the rail's expand control is the opener, and the narrow layout's header toggle stays hidden.
    await expect(screen.getByLabel("Show the Factory sidebar")).toBeHidden();
    await expect(rail.getByLabel("Show Factory sidebar")).toBeVisible();
    await expect(rail.getByLabel("Show Factory sidebar")).toBeFocused();
    await expect(rail.getByLabel("Show Chief & Crew")).toHaveAttribute("aria-current", "true");
    await rail.getByLabel("Show Factory sidebar").tap();
    const reopened = screen.getByLabel("Factory sidebar");
    await expect(reopened).toBeVisible();
    await expect(reopened.getByRole("tab", "Chief & Crew")).toHaveAttribute("aria-selected", "true");
    await expect(screen.getByLabel("Hide Factory sidebar")).toBeFocused();
    await screen.getByLabel("Hide Factory sidebar").tap();
    await rail.getByLabel("Show Quick task").tap();
    await expect(screen.getByLabel("Factory sidebar")).toBeVisible();
    await expect(screen.getByRole("tab", "Quick task")).toHaveAttribute("aria-selected", "true");
    await expect(screen.getByLabel("Hide Factory sidebar")).toBeFocused();
    await screen.getByLabel("Hide Factory sidebar").tap();
    await rail.getByLabel("Show Chief & Crew").tap();
    await expect(screen.getByRole("tab", "Chief & Crew")).toHaveAttribute("aria-selected", "true");
  } else {
    // Narrow: the rail is not drawn, and the page header's toggle reopens the panel on the view it was showing.
    await expect(rail).toBeHidden();
    await expect(screen.getByLabel("Show the Factory sidebar")).toBeFocused();
    await screen.getByLabel("Show the Factory sidebar").tap();
    const reopened = screen.getByLabel("Factory sidebar");
    await expect(reopened).toBeVisible();
    await expect(reopened.getByRole("tab", "Chief & Crew")).toHaveAttribute("aria-selected", "true");
    await expect(screen.getByLabel("Hide Factory sidebar")).toBeFocused();
  }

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

test("the Quick Task form draws HUI's pickers, refuses an empty prompt and posts the prompt with no title", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  await screen.getByRole("tab", "Quick task").tap();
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

  // One typed prompt posts the prompt itself: no title and no directory, so the gateway names the lane and picks
  // the repository from the group. (The real launch is the next test's; this one reads the body the form sends.)
  const create = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await form.getByLabel("Quick task prompt").fill("Add a changelog entry for the inbox");
  await form.getByRole("button", "Start lane").tap();
  await create.arrived();
  const body = JSON.parse(create.request().body) as { prompt?: string; group?: string; title?: string };
  expect(body.prompt).toBe("Add a changelog entry for the inbox");
  expect(body.group).toBe("default");
  expect(body.title).toBeUndefined();
  expect(Object.keys(body).sort()).toEqual(["group", "prompt", "worktree"]);

  // The notice names the lane the gateway answered with.
  await create.answer(JSON.stringify({ lane: factoryLane({ id: "lane-quick", title: "Add a changelog entry for the inbox", status: "queued", currentStageId: "plan", waitingDecisionId: undefined, worktree: undefined }), decisions: [factoryDecision()], artifacts: [] }));
  await expect(screen.getByTestId("factory-action-notice")).toContainText("Lane started");
});

/** A project directory a real lane can work in: a Git repository and a session group whose directory is it. */
async function projectGroup(hui: Hui, name: string): Promise<{ repo: string; group: string }> {
  const repo = await mkdtemp(join(tmpdir(), "hui-e2e-quick-task-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=e2e@example.test", "-c", "user.name=E2E", ...args]);
  git("init", "-b", "main");
  await writeFile(join(repo, "notes.txt"), "Quick task repository\n");
  git("add", ".");
  git("commit", "-m", "Fixture commit");
  const group = `${name} ${randomUUID().slice(0, 8)}`;
  await hui.api("POST", "/__hui/session-groups", { name: group, cwd: repo });
  return { repo, group };
}

test("the Quick Task form starts a real lane from one prompt, and the gateway derives its title from its first line", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const { repo, group } = await projectGroup(hui, "Quick task");
  try {
    await hui.open("/factory");
    await screen.getByRole("tab", "Quick task").tap();
    const form = screen.getByTestId("factory-quick-task");

    // One prompt, and nothing else: no title field exists, and the POST below reaches the real gateway.
    await form.getByLabel("Quick task prompt").fill("Add a changelog entry for the inbox\nCover the quick task form too.");
    await hui.picker(form, { prefix: "Group: " }).tap();
    await screen.getByTestId("picker-list", { visible: true }).getByRole("option", { name: group, exact: true }).tap();
    await expect(hui.picker(form, { prefix: "Group: " })).toHaveAttribute("aria-label", `Group: ${group}`);
    await form.getByRole("button", "Start lane").tap();

    // The gateway started the lane: its notice names the title it derived, and the form is cleared.
    await expect(screen.getByTestId("factory-action-notice")).toContainText("Lane started: Add a changelog entry for the inbox", { timeout: 90_000 });
    await expect(form.getByLabel("Quick task prompt")).toHaveValue("");
    await expect(hui.picker(form, { prefix: "Group: " })).toHaveAttribute("aria-label", "Group: Default");

    // The lane the real ledger holds: the derived title, the prompt as written and a live status. A previous run
    // against the same gateway leaves its own closed lane under the same title, so the run's group picks this one.
    type LedgerLane = { id: string; title: string; group: string };
    const lanes = (await hui.api<{ lanes: LedgerLane[] }>("GET", "/__hui/factory/lanes")).lanes;
    const created = lanes.find((each) => each.group === group && each.title === "Add a changelog entry for the inbox");
    expect(created, "the quick task's lane is in the ledger").toBeDefined();
    const lane = (await hui.api<{ lane: { id: string; title: string; prompt: string; status: string; group: string; pipeline: { name: string } } }>("GET", `/__hui/factory/lanes/${created!.id}`)).lane;
    expect(lane.title).toBe("Add a changelog entry for the inbox");
    expect(lane.prompt).toBe("Add a changelog entry for the inbox\nCover the quick task form too.");
    expect(lane.group).toBe(group);
    expect(["queued", "running", "waiting_decision"]).toContain(lane.status);

    // And the Agent Lanes list draws it under its own group.
    const row = screen.getByTestId("factory-lane-row")
      .filter({ hasText: "Add a changelog entry for the inbox" })
      .filter({ hasText: group });
    await expect(row).toContainText(lane.pipeline.name);
  } finally {
    // Close only the lane this run started, so the shared fixture ledger keeps only its seeded lanes at work.
    for (const each of (await hui.api<{ lanes: { id: string; title: string; group: string }[] }>("GET", "/__hui/factory/lanes")).lanes) {
      if (each.group === group && each.title === "Add a changelog entry for the inbox") {
        await hui.api("POST", `/__hui/factory/lanes/${each.id}/close`, { force: true });
      }
    }
    await rm(repo, { recursive: true, force: true });
  }
});

test("a refused Quick Task keeps the prompt and every pick and says why once, in the form", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const { repo, group } = await projectGroup(hui, "Quick refusal");
  const refusal = "This group has no project directory. Pick a group with a project folder, or name a directory.";
  // The gateway's own refusal, answered where the form posts: the lane never starts.
  const refused = await hui.answerAll("POST", /\/__hui\/factory\/lanes$/u, JSON.stringify({ code: "invalid-request", error: refusal }), 400);
  try {
    await hui.open("/factory");
    await screen.getByRole("tab", "Quick task").tap();
    const form = screen.getByTestId("factory-quick-task");

    // Type a prompt and leave every default: a group, a pipeline and the worktree switch.
    await form.getByLabel("Quick task prompt").fill("Fix the flaky test");
    await hui.picker(form, { prefix: "Group: " }).tap();
    await screen.getByTestId("picker-list", { visible: true }).getByRole("option", { name: group, exact: true }).tap();
    await hui.picker(form, { prefix: "Pipeline: " }).tap();
    await screen.getByTestId("picker-list", { visible: true }).getByRole("option").filter({ hasText: "default-sdlc" }).tap();
    await hui.flip(form.getByRole("switch", "Create a worktree"));
    await expect(form.getByRole("switch", "Create a worktree")).not.toBeChecked();
    await expect(hui.picker(form, { prefix: "Pipeline: " })).toHaveAttribute("aria-label", "Pipeline: default-sdlc");

    await form.getByRole("button", "Start lane").tap();

    // One alert, in the form, with the gateway's sentence; the page's own action banner says nothing.
    await expect(form.getByRole("alert")).toHaveCount(1);
    await expect(form.getByTestId("factory-quick-error"))
      .toHaveText(refusal);
    await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);

    // The refusal keeps what the operator typed and picked: nothing was reset behind their back.
    await expect(form.getByLabel("Quick task prompt")).toHaveValue("Fix the flaky test");
    await expect(hui.picker(form, { prefix: "Group: " })).toHaveAttribute("aria-label", `Group: ${group}`);
    await expect(hui.picker(form, { prefix: "Pipeline: " })).toHaveAttribute("aria-label", "Pipeline: default-sdlc");
    await expect(form.getByRole("switch", "Create a worktree")).not.toBeChecked();
    await expect(form.getByRole("button", "Start lane")).toBeEnabled();

    // A new attempt drops the refusal it is replacing: emptying the prompt and pressing Start lane leaves one alert,
    // the form's own check, and the picks stay where the operator left them.
    await form.getByLabel("Quick task prompt").fill("");
    await form.getByRole("button", "Start lane").tap();
    await expect(form.getByRole("alert")).toHaveCount(1);
    await expect(form.getByRole("alert")).toContainText("Describe the task the lane should do.");
    await expect(form.getByTestId("factory-quick-error")).toHaveCount(0);
    await expect(hui.picker(form, { prefix: "Group: " })).toHaveAttribute("aria-label", `Group: ${group}`);
    await expect(hui.picker(form, { prefix: "Pipeline: " })).toHaveAttribute("aria-label", "Pipeline: default-sdlc");
    await expect(form.getByRole("switch", "Create a worktree")).not.toBeChecked();
  } finally {
    await refused.stop();
    await rm(repo, { recursive: true, force: true });
  }
});
