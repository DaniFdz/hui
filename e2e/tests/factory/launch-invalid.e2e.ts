/** The New Agent Lane modal refuses a repository pipeline whose stage names a missing node skill, keeping the modal
 * open with the gateway's sentence (FACTORY-018). */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("a lane whose pipeline names a missing node skill is refused in the New Agent Lane modal", { tags: ["FACTORY-018"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const repository = await hui.repository();
  const pipelineFile = join(repository.path, ".hui", "factory.yaml");
  await mkdir(dirname(pipelineFile), { recursive: true });
  await writeFile(pipelineFile, [
    "name: default-sdlc",
    "worktree: false",
    "stages:",
    "  - id: a",
    "    skill: factory-typo",
    "",
  ].join("\n"), "utf8");

  const before = (await hui.api<{ lanes: unknown[] }>("GET", "/__hui/factory/lanes")).lanes.length;
  await hui.open("/factory");
  await screen.getByTestId("factory-new-lane").tap();
  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Folder").fill(repository.path);
  await dialog.getByLabel("Prompt").fill("Ship a lane whose pipeline names a missing node skill.");
  await dialog.getByLabel("Start Agent Lane").tap();

  const error = dialog.getByTestId("factory-new-lane-error");
  await expect(error).toBeVisible();
  const message = await hui.textOf(error);
  expect(message).toContain(pipelineFile);
  expect(message).toContain("stages[0].skill");
  expect(message).toContain('"a"');
  expect(message).toContain("factory-typo");
  await expect(dialog).toBeVisible();
  const after = (await hui.api<{ lanes: unknown[] }>("GET", "/__hui/factory/lanes")).lanes.length;
  expect(after).toBe(before);
});
