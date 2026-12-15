/** The rail's icon-only destinations, the gateway picker and Settings at the bottom, and the Bots destination showing its roster (SHELL-001, SHELL-002, SHELL-049). */
import assert from "node:assert/strict";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** Each page destination, and a locator only its own page shows. */
const DESTINATIONS = [
  ["Dashboard", "/dashboard"],
  ["Sessions", "/new-session"],
  ["Connectors", "/connectors"],
  ["Usage", "/usage"],
] as const;

test("the rail lists compact icon destinations with the gateway picker and Settings at the bottom, and Bots opens its roster", { tags: ["SHELL-001", "SHELL-049", "smoke"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/");
  await hui.sessionList();
  const rail = screen.getByLabel("Primary navigation");
  const link = (name: string) => rail.getByLabel(name, { exact: true });

  await expect(rail).toBeVisible();
  let previous = -Infinity;
  for (const name of ["Agents", "Bots", "Dashboard", "Sessions", "Connectors", "Usage"]) {
    const item = link(name);
    await expect(item).toBeVisible();
    const box = await item.boundingBox();
    assert(box);
    expect(box.y).toBeGreaterThan(previous);
    previous = box.y;
  }
  await expect(link("PI")).toBeVisible();
  const gateway = screen.getByTestId("rail-gateway");
  await expect(gateway).toBeVisible();
  const gatewayBox = await gateway.boundingBox();
  assert(gatewayBox);
  expect(gatewayBox.y).toBeGreaterThan(previous);
  const settings = link("Settings");
  await expect(settings).toBeVisible();
  const settingsBox = await settings.boundingBox();
  assert(settingsBox);
  expect(settingsBox.y).toBeGreaterThan(gatewayBox.y);

  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  await expect(link("Agents")).toHaveAttribute("aria-current", "page");
  await link("Bots").tap();
  await expect(link("Bots")).toHaveAttribute("aria-current", "page");
  await expect(screen.getByPlaceholder("Search bots")).toBeVisible();
  await expect(screen.getByPlaceholder("Search sessions")).toBeHidden();
  await expect(settings).toBeVisible();
  await expect(gateway).toBeVisible();
  expect(await hui.url()).toMatch(/\/bots$/u);

  await link("Agents").tap();
  await expect(link("Agents")).toHaveAttribute("aria-current", "page");
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  await expect(screen.getByPlaceholder("Search bots")).toBeHidden();
});

test("a destination opens its page and keeps it across a reload", { tags: ["SHELL-002"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/");
  const rail = screen.getByLabel("Primary navigation");

  for (const [label, path] of DESTINATIONS) {
    await rail.getByLabel(label, { exact: true }).tap();
    await expect(rail.getByLabel(label, { exact: true })).toHaveAttribute("aria-current", "page");
    expect(await hui.url()).toMatch(new RegExp(`${path}$`, "u"));
    if (label === "Dashboard") await expect(screen.getByTestId("dashboard")).toBeVisible();
    else if (label === "Connectors") await expect(screen.getByRole("heading", { name: "Connectors", exact: true })).toBeVisible();
    else if (label === "Sessions") await expect(screen.getByTestId("new-session-composer")).toBeVisible();
    else await expect(screen.getByTestId("page-title")).toBeVisible();
    await hui.reload();
    await expect(rail.getByLabel(label, { exact: true })).toHaveAttribute("aria-current", "page");
    expect(await hui.url()).toMatch(new RegExp(`${path}$`, "u"));
  }

  await hui.sessionList();
  await rail.getByLabel("Settings", { exact: true }).tap();
  await expect(screen.getByText("HUI and PI preferences for this workspace.").first()).toBeVisible();
  await hui.reload();
  await expect(screen.getByText("HUI and PI preferences for this workspace.").first()).toBeVisible();
});
