/** The rail's icon-only work destinations, Settings pinned at the bottom, and the Bots destination showing its roster (SHELL-001, SHELL-002). */
import assert from "node:assert/strict";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** Each page destination, and text only its own page shows. */
const DESTINATIONS = [
  ["Contributions", "Commits and pull requests of the GitHub accounts signed in to"],
  ["Kanban", "Backlog items and where each session is in development."],
  ["Sessions", "Active sessions and defaults."],
  ["Usage", "Recorded tokens and PI cost estimates."],
] as const;

test("the rail lists compact icon destinations with Settings at the bottom, and Bots opens its roster", { tags: ["SHELL-001", "smoke"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/");
  const rail = screen.getByLabel("Primary navigation");
  const link = (name: string) => rail.getByLabel(name, { exact: true });

  await expect(rail).toBeVisible();
  let previous = -Infinity;
  for (const name of ["Agents", "Bots", "Contributions", "Kanban", "Sessions", "Usage"]) {
    const item = link(name);
    await expect(item).toBeVisible();
    const box = await item.boundingBox();
    assert(box);
    expect(box.y).toBeGreaterThan(previous);
    previous = box.y;
  }
  await expect(link("New session")).toBeVisible();
  await expect(link("Settings")).toBeVisible();
  const settingsBox = await link("Settings").boundingBox();
  assert(settingsBox);
  expect(settingsBox.y).toBeGreaterThan(previous);
  // The rail is icon-only: names are accessible labels and tooltips, never rendered text.
  await expect(rail.getByText("Contributions")).toHaveCount(0);
  await expect(rail.getByText("Settings")).toHaveCount(0);

  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  await expect(link("Agents")).toHaveAttribute("aria-current", "page");
  await link("Bots").tap();
  await expect(link("Bots")).toHaveAttribute("aria-current", "page");
  await expect(screen.getByPlaceholder("Search bots")).toBeVisible();
  await expect(screen.getByPlaceholder("Search sessions")).toBeHidden();
  await expect(link("Settings")).toBeVisible();
  expect(await hui.url()).toMatch(/\/bots$/u);

  await link("Agents").tap();
  await expect(link("Agents")).toHaveAttribute("aria-current", "page");
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  await expect(screen.getByPlaceholder("Search bots")).toBeHidden();
});

test("a destination opens its page and keeps it across a reload", { tags: ["SHELL-002"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/");
  const rail = screen.getByLabel("Primary navigation");

  for (const [label, page] of DESTINATIONS) {
    await rail.getByLabel(label, { exact: true }).tap();
    await expect(screen.getByText(page, { exact: false }).first()).toBeVisible();
    await hui.reload();
    await expect(screen.getByText(page, { exact: false }).first()).toBeVisible();
  }

  await rail.getByLabel("Settings", { exact: true }).tap();
  await expect(screen.getByText("HUI and PI preferences for this workspace.").first()).toBeVisible();
  await hui.reload();
  await expect(screen.getByText("HUI and PI preferences for this workspace.").first()).toBeVisible();
});
