/** Opening a bot's Settings: the Settings chord on its chat opens the panel there and pressed again closes it (BOT-025), and Edit bot… in a roster row's menu or Edit on the overview opens its chat with the panel on Settings while a Setup row opens Settings at its own section (BOT-026). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { panelOverview, roster, showBotPanel } from "./bot-panel.ts";

test("the Settings chord on a bot's chat opens the panel on Settings and pressed again closes it", { tags: ["BOT-025"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Solo", title: "Fixture helper", soul: "# Who I am\nA fixture bot.\n" })).bot;
  await hui.open(`/bots/${bot.id}`);
  const panel = screen.getByLabel("Solo: bot panel");
  const header = screen.getByTestId("chat-header");
  await expect(screen.getByLabel("About Solo")).toBeVisible();

  await hui.settingsChord();
  await expect(panel.getByLabel("Settings")).toBeVisible();
  await expect(screen.getByRole("button", "Back to Solo")).toBeVisible();
  await hui.settingsChord();
  await expect(panel).toBeHidden();
  await expect(header).toBeVisible();
  await expect(screen.getByRole("button", "Show the bot panel")).toBeVisible();
});

test("Edit bot… in a roster row's menu or Edit on the overview opens the chat with the panel on Settings, and a Setup row opens Settings at its own section", { tags: ["BOT-026"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Solo", title: "Fixture helper", soul: "# Who I am\nA fixture bot.\n" })).bot;
  await hui.open("/");
  const row = screen.getByLabel(/^Solo,/u);
  await roster(screen, hui);
  const header = screen.getByTestId("chat-header");

  // A roster row's Edit bot… opens the chat with its panel on Settings; a wide layout reveals the row's actions on hover.
  if ((await hui.viewportSize()).width >= 768) await hui.peek(row);
  await screen.getByRole("button", "Actions for Solo").tap();
  await screen.getByText("Edit bot…", { exact: true, visible: true }).tap();
  await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${bot.id}$`, "u"));
  await expect(header).toBeVisible();
  const panel = await showBotPanel(screen, "Solo");
  await expect(panel.getByLabel("Settings")).toBeVisible();
  await expect(panel.getByRole("textbox", "Name")).toHaveValue("Solo");

  // The chat header carries no actions menu any more; the panel profile's own Edit opens Settings.
  await hui.open("/");
  await roster(screen, hui);
  await screen.getByLabel(/^Solo,/u).tap();
  await expect(header).toBeVisible();
  const overview = await panelOverview(screen, "Solo");
  await expect(header.getByRole("button", /^Actions for/u)).toHaveCount(0);
  await overview.getByRole("button", "Edit Solo").tap();
  await expect(overview.getByLabel("Settings")).toBeVisible();

  await overview.getByRole("button", "Back to Solo").tap();
  await expect(overview.getByLabel("About Solo")).toBeVisible();
  await overview.getByRole("button", /^Workspace/u).tap();
  await expect(overview.getByLabel("Settings")).toBeVisible();
  await expect(overview.getByText("Workspace", { exact: true })).toBeFocused();
});
