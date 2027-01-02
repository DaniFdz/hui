/** The New group dialog sets a group's machine, project and Git defaults and the gateway creates its Captain in the
 * same submit; the dialog asks for no Captain of its own, and a group with no project directory gets none (SESS-079). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { roster } from "../bot/bot-panel.ts";

type Listed = { groups: { label: string; cwd?: string; worker?: string; workspaceMode?: string; baseRef?: string; sessions: { id: string }[] }[] };
type Bots = { bots: { id: string; name: string; group?: string; cwd: string }[] };

test("New group saves a group's machine, project and Git defaults and gets its Captain in one submit", { tags: ["SESS-079"], platforms: ["web"] }, async ({ screen, hui }) => {
  const group = "Project setup";
  const repository = await hui.repository();
  // A worker in the list, so Run on offers the machine this group's sessions and its Captain would run on.
  await hui.api("POST", "/__hui/workers", { name: "Build box", command: "ssh nowhere" });
  const stored = async () => (await hui.api<Listed>("GET", "/__hui/sessions")).groups.find((entry) => entry.label === group);
  const captains = async (label: string) => (await hui.api<Bots>("GET", "/__hui/bots")).bots.filter((bot) => bot.group === label);

  await hui.open("/");
  // The toolbar lives in the sidebar, which a phone keeps in its drawer.
  await hui.sessionList();
  await screen.getByRole("button", "New group").tap();
  const dialog = screen.getByRole("dialog", { name: "New group" });
  const directory = dialog.getByRole("combobox", "Working directory");
  const runOn = hui.picker(dialog, { prefix: "Run on" });
  await expect(directory).toBeVisible();
  // HUI seeds a Captain for every group that names a working directory: there is no checkbox to tick here.
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await runOn.tap();
  const machines = screen.getByLabel("Run on", { exact: true });
  await expect(machines.getByRole("option", { name: /^Local/u })).toBeVisible();
  await expect(machines.getByRole("option", { name: /^Build box/u })).toBeVisible();
  await machines.getByRole("option", { name: /^Local/u }).tap();
  await expect(runOn).toContainText("Local");

  // A group with no directory has nowhere to run its Captain's sessions, so the gateway creates none — and the group is
  // still created, with no session of its own.
  await dialog.getByLabel("Group name").fill("No directory yet");
  await dialog.getByRole("button", "Create group").tap();
  await expect(dialog).toBeHidden();
  const listed = async () => (await hui.api<Listed>("GET", "/__hui/sessions")).groups.map((entry) => entry.label);
  await expect.poll(async () => (await listed()).includes("No directory yet")).toBe(true);
  await expect.poll(async () => captains("No directory yet").then((found) => found.length)).toBe(0);

  // One submit saves the project and its Git choices together, and the gateway creates the Captain that works for it.
  await screen.getByRole("button", "New group").tap();
  const second = screen.getByRole("dialog", { name: "New group" });
  await second.getByLabel("Group name").fill(group);
  await second.getByRole("combobox", "Working directory").fill(repository.path);
  await expect(second.getByText("Environment", { exact: true })).toBeVisible();
  // The suggestion list the field opens would cover the choices below it: leaving the field closes it.
  await second.getByText("New group", { exact: true }).tap();
  await expect(second.getByRole("combobox", "Working directory")).toHaveAttribute("aria-expanded", "false");
  await hui.picker(second, { prefix: "Environment: " }).tap();
  await screen.getByLabel("Environment", { exact: true }).getByText("New worktree").tap();
  await expect(hui.picker(second, "Environment: New worktree · Start each session in an isolated Git worktree.")).toBeVisible();
  await hui.picker(second, { prefix: "Base branch: " }).tap();
  await screen.getByLabel("Base branch", { exact: true }).getByText("release/1.0").tap();
  await expect(hui.picker(second, "Base branch: release/1.0")).toBeVisible();
  await second.getByRole("button", "Create group").tap();
  await expect(second).toBeHidden();
  // The group holds the machine, directory and Git choices the dialog collected, and no session of its own.
  await expect.poll(async () => {
    const entry = await stored();
    return entry && { cwd: entry.cwd, worker: entry.worker, workspaceMode: entry.workspaceMode, baseRef: entry.baseRef, sessions: entry.sessions.length };
  }).toEqual({ cwd: repository.path, worker: undefined, workspaceMode: "worktree", baseRef: "release/1.0", sessions: 0 });

  // The group the dialog created is in the sidebar, and its Captain works in its own folder rather than in the project it
  // starts sessions in.
  await hui.sessionList();
  await expect(screen.getByRole("button", "PROJECT SETUP")).toBeVisible();
  await expect.poll(async () => (await captains(group)).length, { timeout: 60_000 }).toBe(1);
  const [captain] = await captains(group);
  expect(captain!.name).toBe(`Captain · ${group}`);
  expect(captain!.cwd).toBe(`${hui.configDir}/bots/${captain!.id}`);
  await roster(screen, hui);
  await expect(screen.getByLabel(new RegExp(`^Captain · ${group},`, "u"))).toBeVisible();
});
