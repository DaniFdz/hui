/** Settings → Tools opens on At a glance: one card per built-in tool carrying what it is set to now, a card that follows its switch and jumps to its section, and a link to the Tool catalog that holds the inventory (SET-108). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("Settings → Tools opens on one card per tool, a card follows its switch and jumps to its section, and the catalog is one link away", { tags: ["SET-108"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/settings/tools");
  const page = screen.getByTestId("settings-page");
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Tools");

  const card = (name: string) => page.getByRole("link", { name });
  await expect(page.getByRole("heading", { name: "At a glance" })).toBeVisible();
  await expect(card("Browser: On · headless")).toBeVisible();
  await expect(card("Screen: Off")).toBeVisible();
  await expect(card("Codemode: On")).toBeVisible();
  await expect(card("Notification tool: Off")).toBeVisible();
  await expect(card("Question timeout: Off")).toBeVisible();
  await expect(card("VS Code: Automatic")).toBeVisible();

  const codemode = page.getByRole("switch", "Codemode tool");
  await expect(codemode).toBeChecked();
  await hui.flip(codemode);
  await expect(codemode).toBeChecked({ checked: false });
  await expect(card("Codemode: Off")).toBeVisible();
  await hui.flip(codemode);
  await expect(codemode).toBeChecked();
  await expect(card("Codemode: On")).toBeVisible();

  await card("Question timeout: Off").tap();
  await expect(page.getByRole("heading", { name: "Questions", level: 2 })).toBeFocused();

  await expect(page.getByRole("heading", { name: /^Shipped tools/u })).toHaveCount(0);
  await expect(page.getByLabel("Search tools")).toHaveCount(0);
  await page.getByRole("link", { name: "Tool catalog" }).tap();
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Tool catalog");
  await expect(page.getByRole("heading", { name: /^Shipped tools · /u })).toBeVisible();
});
