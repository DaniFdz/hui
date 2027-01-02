/** A custom project group gets one Captain of its own, in the bot folder HUI keeps for it rather than in the project,
 * with the pack's skills, created by the gateway with the group; a restart never creates a second one, the group keeps
 * its own sessions, and the group's menu offers no way to create one by hand (BOT-072). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { panelOverview } from "./bot-panel.ts";

type Bots = { bots: Array<{ id: string; group?: string; name: string; cwd: string; captain?: true }> };
type Listed = { groups: Array<{ label: string; sessions: Array<{ id: string }> }> };

test("a custom group gets one Captain working in its own folder, not in the project, and no menu creates another", { tags: ["BOT-072"] }, async ({ screen, hui }) => {
  const group = "Captain Group E2E";
  // A group is a project with a directory and no sessions of its own: the gateway creates its Captain in this request.
  await hui.api("POST", "/__hui/session-groups", { name: group, cwd: hui.workspace });

  // Creating the bot also creates its conversation and writes its skills: wait for it instead of racing the request.
  const captains = async () => (await hui.api<Bots>("GET", "/__hui/bots")).bots.filter((bot) => bot.group === group);
  await expect.poll(async () => (await captains()).length, { timeout: 60_000 }).toBe(1);
  const [captain] = await captains();
  expect(captain!.name).toBe(`Captain · ${group}`);
  expect(captain!.captain).toBe(true);
  // Its chat works in the folder HUI keeps for it; the group's directory is only where the sessions it starts run.
  const ownFolder = `${hui.configDir}/bots/${captain!.id}`;
  expect(captain!.cwd).toBe(ownFolder);
  expect(captain!.cwd).not.toBe(hui.workspace);

  // Its own pack skills are installed and editable, and its Settings page names the folder it works in.
  await hui.open(`/bots/${captain!.id}`);
  const panel = await panelOverview(screen, captain!.name);
  await expect(panel.getByRole("button", /^Tools & skills/u)).toBeVisible();
  const workspaceRow = screen.getByRole("button", /^Workspace /u);
  await expect(workspaceRow).toContainText("Its own folder");
  await workspaceRow.tap();
  const workspace = panel.getByRole("region", "Workspace");
  await expect(workspace.getByText("Where it works. Can change only while it is idle.")).toBeVisible();
  await expect(workspace.getByRole("combobox", "Directory")).toHaveValue(ownFolder);

  // The project it belongs to still holds no sessions of its own.
  const groupSessions = async () => (await hui.api<Listed>("GET", "/__hui/sessions")).groups.find((entry) => entry.label === group)?.sessions ?? [];
  expect(await groupSessions()).toEqual([]);

  // The group's ⋯ menu creates no Captain by hand: the gateway seeds one and never seeds another.
  await hui.open("/");
  await hui.sessionList();
  await screen.getByRole("button", `Group options for ${group}`).tap();
  await expect(screen.getByText("Create Chief of Staff", { exact: true, visible: true })).toHaveCount(0);
  await expect(screen.getByText("New session defaults", { exact: true, visible: true }).first()).toBeVisible();

  // A restart keeps the group's one Captain.
  await hui.restartGateway();
  await expect.poll(async () => (await captains()).map((bot) => bot.id), { timeout: 60_000 }).toEqual([captain!.id]);
});
