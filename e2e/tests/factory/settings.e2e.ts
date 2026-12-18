/** Settings → Factory: the pools it reads and writes through the factory's own routes, the pipelines it names, and a
 * group's Factory defaults (FACTORY-007). Every route here is the isolated fixture gateway's real one. */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("Settings → Factory reads the pools, saves one and names the pipelines it resolves", { tags: ["FACTORY-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/settings/factory");
  await hui.settingsPages();
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Factory");
  await expect(screen.getByText("Worker pools, pipelines and the defaults a lane starts from. The pools are written to workers.yaml on this gateway.")).toBeVisible();

  // The isolated gateway is seeded with two pools (default and heavy) through HUI_FACTORY_DIR.
  await expect.poll(async () => hui.textOf(screen.getByTestId("settings-page"))).toContain("default");
  await expect.poll(async () => hui.textOf(screen.getByTestId("settings-page"))).toContain("local");
  await expect.poll(async () => hui.textOf(screen.getByTestId("settings-page"))).toContain("least-loaded");

  // A new pool is typed into the blank card and saved; the list drawn after is the gateway's answer.
  const name = screen.getByLabel("Pool 3 name");
  await name.fill("wide");
  await screen.getByLabel("Pool 3 workers").fill("local");
  await screen.getByLabel("Pool 3 strategy").fill("split-evenly");
  await screen.getByRole("button", "Save pools").tap();
  await expect(screen.getByText("Worker pools saved.")).toBeVisible();
  await expect.poll(async () => (await hui.api<{ pools: { name: string; strategy: string }[] }>("GET", "/__hui/factory/worker-pools")).pools)
    .toEqual(expect.arrayContaining([expect.objectContaining({ name: "wide", strategy: "split-evenly" })]));

  // The pipelines the factory resolves are named with their stages and source.
  const text = () => hui.textOf(screen.getByTestId("settings-page"));
  await expect.poll(text).toContain("default-sdlc");
  await expect.poll(text).toContain("Plan → Impl → Verify → Review → PR → Shepherd");
  await expect.poll(text).toContain("builtin");

  // The node routes offer the pipeline's own route and every configured model route.
  await expect(screen.getByText("Node routes", { exact: true })).toBeVisible();
  await expect(hui.picker(screen, { prefix: "Plan route" })).toBeVisible();
});

test("Settings → Factory lists a group's own repository pipeline and refuses a broken file with the gateway's sentence", { tags: ["FACTORY-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  // The workspace is the one the launcher seeds for every test, so this file is removed again whatever happens below.
  const file = join(hui.workspace, ".hui", "factory.yaml");
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(file, [
      "name: sandbox-audit",
      "description: The repository's own lane",
      "stages:",
      "  - id: plan",
      "    skill: factory-plan",
      "  - id: implement",
      "    skill: factory-implement",
      "",
    ].join("\n"), "utf8");
    await hui.api("POST", "/__hui/session-groups", { name: "Repo Layers", cwd: hui.workspace });

    await hui.open("/settings/factory");
    await hui.settingsPages();
    const page = screen.getByTestId("settings-page");
    // The repository's document is listed with its own source, which only a read carrying the group's repository gets.
    await expect.poll(async () => hui.textOf(page)).toContain("sandbox-audit");
    await expect.poll(async () => hui.textOf(page)).toContain("The repository's own lane");
    const listed = await hui.measure("[data-testid='settings-page'] [data-factory-pipeline='sandbox-audit']");
    expect(listed.length).toBe(1);
    expect(listed[0]!.text).toContain("repo");

    // A broken repository file is refused naming the file and the field, never drawn as an empty list.
    await writeFile(file, [
      "name: sandbox-audit",
      "stages:",
      "  - id: plan",
      "    skill: factory-plan",
      "  - id: implement",
      "    skill: factory-implement",
      "    typo_key: 1",
      "",
    ].join("\n"), "utf8");
    await screen.getByTestId("settings-pipelines-refresh").tap();
    await expect.poll(async () => (await hui.measure("[data-testid='settings-page'] [data-settings-state='error']"))[0]?.text ?? "")
      .toContain('unknown key "typo_key" in stages[1]');
    const refused = await hui.measure("[data-testid='settings-page'] [data-settings-state='error']");
    expect(refused[0]!.text).toContain(join(hui.workspace, ".hui", "factory.yaml"));
    expect(await hui.measure("[data-testid='settings-page'] [data-factory-pipeline]")).toEqual([]);
  } finally {
    await rm(file, { force: true });
    await rm(join(hui.workspace, ".hui"), { recursive: true, force: true });
  }
});

test("a group's Factory defaults save through the session-group route and say so", { tags: ["FACTORY-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.api("POST", "/__hui/session-groups", { name: "E2E Factory", cwd: hui.workspace });
  await hui.open("/settings/factory");
  await hui.settingsPages();

  await expect.poll(async () => hui.textOf(screen.getByTestId("settings-page"))).toContain("E2E Factory");
  await expect(screen.getByLabel("E2E Factory repository")).toBeVisible();

  // The pipeline picker saves the group's own default through PATCH /__hui/session-groups/:name.
  await hui.picker(screen, { prefix: "E2E Factory pipeline" }).tap();
  await screen.getByTestId("picker-list", { visible: true }).getByRole("option").filter({ hasText: "default-sdlc" }).tap();
  await expect(screen.getByText("Saved E2E Factory's Factory defaults.")).toBeVisible();
  await expect.poll(async () => {
    const groups = await hui.api<{ groups: { label: string; factory?: { pipeline?: string } }[] }>("GET", "/__hui/sessions");
    return groups.groups.find((each) => each.label === "E2E Factory")?.factory?.pipeline;
  }).toBe("default-sdlc");
});
