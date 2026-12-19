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

test("Settings → Factory keeps every layer that resolved beside a repository file it refuses", { tags: ["FACTORY-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  // Two session groups, each naming its own repository: `Repo Layers` at the workspace under test and `Other Repo`
  // in a directory of its own below it, with two `.hui/factory.yaml` files under those directories. Both groups and
  // both directories are removed again whatever happens below.
  const file = join(hui.workspace, ".hui", "factory.yaml");
  const otherRepo = join(hui.workspace, "other-repo");
  const otherFile = join(otherRepo, ".hui", "factory.yaml");
  await mkdir(dirname(file), { recursive: true });
  await mkdir(dirname(otherFile), { recursive: true });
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
    await writeFile(otherFile, [
      "name: other-flow",
      "description: The other repository's own lane",
      "stages:",
      "  - id: plan",
      "    skill: factory-plan",
      "",
    ].join("\n"), "utf8");
    await hui.api("POST", "/__hui/session-groups", { name: "Repo Layers", cwd: hui.workspace });
    await hui.api("POST", "/__hui/session-groups", { name: "Other Repo", cwd: otherRepo });

    await hui.open("/settings/factory");
    await hui.settingsPages();
    const page = screen.getByTestId("settings-page");
    // Both repositories' documents are listed with their own source, which only a read carrying each group's
    // repository gets, beside the built-in layers every screen resolves.
    await expect.poll(async () => hui.textOf(page)).toContain("sandbox-audit");
    await expect.poll(async () => hui.textOf(page)).toContain("other-flow");
    const listed = await hui.measure("[data-testid='settings-page'] [data-factory-pipeline='sandbox-audit']");
    expect(listed.length).toBe(1);
    expect(listed[0]!.text).toContain("repo");

    // One broken repository file is refused naming the file, the field and the group that names that repository —
    // and every pipeline the other layers resolved is still drawn, never an empty list.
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
    const refused = () => hui.measure("[data-testid='settings-page'] [data-factory-pipeline-error]");
    await expect.poll(async () => (await refused())[0]?.text ?? "")
      .toContain('unknown key "typo_key" in stages[1]');
    const refusals = await refused();
    expect(refusals.length).toBe(1);
    expect(refusals[0]!.text).toContain(file);
    expect(refusals[0]!.text).toContain("Repo Layers");
    expect((await hui.measure("[data-testid='settings-page'] [data-factory-pipeline='default-sdlc']")).length).toBe(1);
    expect((await hui.measure("[data-testid='settings-page'] [data-factory-pipeline='other-flow']")).length).toBe(1);
    expect(await hui.measure("[data-testid='settings-page'] [data-factory-pipeline='sandbox-audit']")).toEqual([]);
    // The group whose repository refused says so under its own Pipeline row, so the fallback its picker shows is
    // explained where the operator reads it.
    const explained = await hui.measure("[data-testid='settings-page'] [data-factory-group-pipeline-error='Repo Layers']");
    expect(explained.length).toBe(1);
    expect(explained[0]!.text).toContain('unknown key "typo_key" in stages[1]');
  } finally {
    await rm(otherRepo, { recursive: true, force: true });
    await rm(dirname(file), { recursive: true, force: true });
    // Cleanup must never mask the test's own result, so a group already gone is not a failure.
    try {
      await hui.api("DELETE", `/__hui/session-groups/${encodeURIComponent("Repo Layers")}`);
    } catch {
      // The group was never created, or is gone already.
    }
    try {
      await hui.api("DELETE", `/__hui/session-groups/${encodeURIComponent("Other Repo")}`);
    } catch {
      // The group was never created, or is gone already.
    }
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
