/** The Software Factory's rail entry is a Labs-gated preview and its two addresses stay dormant while the key is off
 * (FACTORY-002). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** Turns the preview on or off through the gateway, as Labs' switch does. */
async function setFactory(hui: Hui, on: boolean): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: on } });
}

test("the rail offers Software Factory as a preview only while labs.factory is on, and its address survives a reload", { tags: ["FACTORY-002"], platforms: ["web"] }, async ({ screen, hui }) => {
  const rail = screen.getByLabel("Primary navigation");
  const entry = rail.getByLabel("Software Factory, Preview", { exact: true });

  await setFactory(hui, false);
  await hui.open("/");
  await hui.sessionList();
  await expect(entry).toHaveCount(0);

  await setFactory(hui, true);
  await hui.reload();
  await hui.sessionList();
  await expect(entry).toBeVisible();
  await expect(entry.getByText("Preview", { exact: true })).toHaveCount(0);
  const botEntry = rail.getByLabel("Bots", { exact: true });
  const dashboard = rail.getByLabel("Dashboard", { exact: true });
  const [entryBox, botsBox, dashboardBox] = [(await entry.boundingBox())!, (await botEntry.boundingBox())!, (await dashboard.boundingBox())!];
  expect(entryBox.y, "the Factory entry sits directly under Bots").toBeGreaterThan(botsBox.y + botsBox.height);
  expect(entryBox.y, "and above Dashboard").toBeLessThan(dashboardBox.y);
  await entry.tap();
  await expect(screen.getByTestId("factory-page")).toBeVisible();
  await expect(entry).toHaveAttribute("aria-current", "page");
  await expect(screen.getByTestId("factory-preview-badge")).toHaveText(/preview/iu);
  expect(await hui.url()).toMatch(/\/factory$/u);
  await hui.reload();
  await expect(screen.getByTestId("factory-page")).toBeVisible();
  await expect(screen.getByTestId("page-title")).toHaveText("Software Factory");
});

test("with the key off both Factory addresses draw the dormant page, name Labs, and show no refusal", { tags: ["FACTORY-002"], platforms: ["web"] }, async ({ screen, hui }) => {
  await setFactory(hui, false);
  await hui.open("/factory");
  const dormant = screen.getByTestId("factory-dormant");
  await expect(dormant).toBeVisible();
  await expect(dormant).toContainText("Software Factory is off");
  await expect(screen.getByTestId("factory-control-room")).toHaveCount(0);
  await expect(screen.getByRole("button", { name: "Send to Factory" })).toHaveCount(0);

  await screen.getByTestId("factory-open-labs").tap();
  await expect(screen.getByRole("switch", "Software Factory (Preview)")).toBeVisible();
  await expect.poll(() => hui.url()).toMatch(/\/labs$/u);

  await hui.open("/settings/factory");
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Factory");
  await expect.poll(async () => hui.textOf(screen.getByTestId("settings-page"))).toContain("The Software Factory is a preview behind one Labs key.");
  await expect(screen.getByText(/factory-disabled|The Software Factory is off\. Turn on/)).toHaveCount(0);
});
