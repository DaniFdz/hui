/** The Factory floating Chief of Staff bubble/popover (FACTORY-005, its Escape FACTORY-010) and the New Agent Lane
 * prompt modal (FACTORY-005). */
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

test("Escape closes the Chief of Staff popover with a tooltip showing, from outside the widget, and out of fullscreen first", { tags: ["FACTORY-010"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);

  const fab = () => screen.getByTestId("factory-chief-fab");
  const popover = () => screen.getByTestId("factory-chief-popover");
  const widget = () => screen.getByTestId("factory-chief-widget");
  // A tap on the popover's heading moves the pointer off the bubble and drops the focus the bubble took on the tap, so
  // the bubble's tooltip is gone without touching the popover.
  const tapHeading = () => popover().getByRole("heading", "Chief of Staff").tap();
  const escape = async () => {
    await hui.keyboard.down("Escape");
    await hui.keyboard.up("Escape");
  };

  // A tooltip the bubble draws is a hover card, and the card's own controller takes Escape in document capture. The
  // press still closes both: the card showing over the bubble and the popover behind it.
  await fab().tap();
  await expect(popover()).toBeVisible();
  await tapHeading();
  await expect(screen.getByRole("tooltip")).toHaveCount(0);
  await fab().hover();
  await expect(screen.getByRole("tooltip")).toBeVisible();
  await escape();
  await expect(popover()).toHaveCount(0);
  await expect(screen.getByRole("tooltip")).toHaveCount(0);

  // No tooltip, and focus on a control outside the widget's own subtree: the press is still the popover's.
  await fab().tap();
  await expect(popover()).toBeVisible();
  await tapHeading();
  await screen.getByTestId("factory-new-lane").focus();
  await expect(screen.getByRole("tooltip")).toHaveCount(0);
  await escape();
  await expect(popover()).toHaveCount(0);

  // Fullscreen: the first press leaves fullscreen with the popover open, the next closes the popover.
  await fab().tap();
  await expect(popover()).toBeVisible();
  await popover().getByTestId("factory-chief-fullscreen").tap();
  await expect(widget()).toHaveAttribute("data-fullscreen", "true");
  await tapHeading();
  await expect(screen.getByRole("tooltip")).toHaveCount(0);
  await escape();
  await expect(popover()).toBeVisible();
  await expect(widget()).toHaveAttribute("data-fullscreen", "false");
  await escape();
  await expect(popover()).toHaveCount(0);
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
  // The machine is picked before the folder, because the folder's completion is that machine's. Clicking the Folder
  // field opens its completion list the way New Session's directory field does, without typing a character first.
  const folderField = dialog.getByRole("combobox", { name: "Folder" });
  const folders = await hui.intercept("GET", /\/__hui\/directories\?/u);
  await folderField.tap();
  await folders.arrived();
  expect(folders.request().url).toContain("worker=local");
  await folders.answer(JSON.stringify({ directories: ["~/Projects/HUI/"] }));
  const suggestions = dialog.getByRole("listbox", { name: "Folder" });
  const suggestion = suggestions.getByRole("option", { name: "~/Projects/HUI/" });
  await expect(suggestion).toBeVisible();
  await suggestion.tap();
  await expect(folderField).toHaveValue("~/Projects/HUI/");
  await expect(folderField).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.getByLabel("Prompt")).toBeVisible();
  await expect(dialog.getByLabel("Attach files or screenshots")).toBeVisible();

  const create = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByLabel("Prompt").fill("Add a changelog entry for the new Factory Control Room.");
  await dialog.getByLabel("Start Agent Lane").tap();
  await create.arrived();
  const body = JSON.parse(create.request().body) as { title?: string; prompt?: string; group?: string; worker?: string; cwd?: string };
  expect(body.prompt).toContain("Add a changelog entry");
  expect(body.worker).toBe("local");
  expect(body.cwd).toBe("~/Projects/HUI/");
  await create.answer(JSON.stringify({
    lane: factoryLane({ id: "lane-new", title: "Add a changelog entry", status: "queued", currentStageId: "plan", waitingDecisionId: undefined, worktree: undefined }),
    decisions: [factoryDecision()],
    artifacts: [],
  }));
  await expect(screen.getByTestId("factory-action-notice")).toContainText("Lane started");
});

test("a group with no folder empties the Folder, and switching groups clears the gateway's refusal", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const withFolder = `E2E Folder ${Date.now().toString(36)}`;
  const withoutFolder = `E2E No Folder ${Date.now().toString(36)}`;
  await hui.api("POST", "/__hui/session-groups", { name: withFolder, cwd: hui.workspace });
  await hui.api("POST", "/__hui/session-groups", { name: withoutFolder });
  await openRoom(hui);

  await screen.getByTestId("factory-new-lane").tap();
  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();
  const group = hui.picker(dialog, { prefix: "Group: " });
  const folder = dialog.getByLabel("Folder");
  const options = screen.getByTestId("picker-list", { visible: true });

  await group.tap();
  await options.getByRole("option").filter({ hasText: withFolder }).tap();
  await expect(group).toHaveAttribute("aria-label", `Group: ${withFolder}`);
  await expect(folder).toHaveValue(hui.workspace);

  // A group that names no project directory empties the Folder rather than carrying the previous group's along.
  await group.tap();
  await options.getByRole("option").filter({ hasText: withoutFolder }).tap();
  await expect(group).toHaveAttribute("aria-label", `Group: ${withoutFolder}`);
  await expect(folder).toHaveValue("");

  const prompt = "Report the group that has no project directory.";
  await dialog.getByLabel("Prompt").fill(prompt);
  await dialog.getByLabel("Start Agent Lane").tap();
  const error = dialog.getByTestId("factory-new-lane-error");
  await expect(error).toBeVisible();
  expect(await hui.textOf(error)).toBe("This group has no project directory. Set it in the group's New session defaults.");

  // The refusal was about the group the operator just left, so picking another group clears it and the prompt stays.
  await group.tap();
  await options.getByRole("option").filter({ hasText: withFolder }).tap();
  await expect(group).toHaveAttribute("aria-label", `Group: ${withFolder}`);
  await expect(dialog.getByTestId("factory-new-lane-error")).toHaveCount(0);
  await expect(folder).toHaveValue(hui.workspace);
  await expect(dialog.getByLabel("Prompt")).toHaveValue(prompt);
  await expect(dialog).toBeVisible();
});

test("a lane start the gateway answers past the 20-second deadline still reaches the modal as started", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openRoom(hui);
  // The page's own clock: the deadline that would cut the write off is on it, so both sides of it are read without
  // waiting for either.
  await hui.controllableClock();

  await screen.getByTestId("factory-new-lane").tap();
  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();

  // The gateway cuts the lane's checkout and then waits for the leader session's runtime to boot before it answers
  // the lane POST (server/services.ts allows 120 s for that boot), so the lane is already starting while the
  // browser still has no answer. Holding the write is that wait, without a slow machine behind it.
  const create = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByLabel("Prompt").fill("Add a changelog entry for the new Factory Control Room.");
  await dialog.getByLabel("Start Agent Lane").tap();
  await create.arrived();
  await expect(dialog.getByTestId("factory-new-lane-submit")).toBeDisabled();

  // One second past the generic 20-second response deadline the write is still the lane starting: the modal keeps
  // its launching state instead of reporting a start the gateway already made.
  await hui.advanceClock(21_000);
  await expect(dialog.getByTestId("factory-new-lane-error")).toHaveCount(0);
  await expect(dialog.getByTestId("factory-new-lane-submit")).toBeDisabled();

  await create.answer(JSON.stringify({
    lane: factoryLane({ id: "lane-slow", title: "Add a changelog entry", status: "queued", currentStageId: "plan", waitingDecisionId: undefined, worktree: undefined }),
    decisions: [],
    artifacts: [],
  }));
  await expect(screen.getByTestId("factory-action-notice")).toContainText("Lane started");
  await expect(screen.getByTestId("factory-new-lane-dialog")).toHaveCount(0);
});

test("a Folder the picker would offer as `~/…/` reaches the lane routes resolved, not as a literal `~`", { tags: ["FACTORY-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  await screen.getByTestId("factory-new-lane").tap();
  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();

  // The Folder picker suggests display paths: a `~` for the home folder and the directory's trailing slash. The lane
  // route resolves one the way a session's folder is resolved, so a folder that is not there is this request's own
  // refusal naming the directory the `~` stands for — not git's realpath failure on the display path as written.
  const missing = `~/hui-e2e-missing-${Date.now().toString(36)}/`;
  await dialog.getByLabel("Folder").fill(missing);
  await dialog.getByLabel("Prompt").fill("Report the folder that is not there.");
  await dialog.getByLabel("Start Agent Lane").tap();

  const error = dialog.getByTestId("factory-new-lane-error");
  await expect(error).toBeVisible();
  const message = await hui.textOf(error);
  expect(message).toContain("No such directory: /");
  expect(message).toContain(missing.slice(2, -1));
  expect(message).not.toContain("~/");
  await expect(dialog).toBeVisible();
});
