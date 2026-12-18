/**
 * Reaching a bot's roster and its panel at either width: the wide layout keeps the roster in the sidebar and docks the
 * panel beside the chat, while a phone keeps the roster in the navigation drawer and opens the panel as a sheet over
 * the chat (BOT-024). A test calls these instead of reading a width or a platform, so one test proves its use case where
 * a desktop draws both side by side and where a phone shows one screen at a time.
 *
 * Every step waits for whichever arrangement the page settles into: `count()` and `isVisible()` answer at once, so a
 * check that ran before the page had rendered its layout would take the other width's route.
 */
import { expect, type Locator, type Screen } from "e2e";
import type { Hui } from "../../fixtures/hui.ts";

/** The bot's panel, docked or as a sheet, once it is on screen. */
export const botPanel = (screen: Screen, name: string): Locator => screen.getByLabel(`${name}: bot panel`);

/**
 * Shows the bot's panel, which a phone's chat opens without, and leaves it on the page it last showed. Closing it is the
 * caller's: the sheet covers the chat a test may go on to use.
 */
export const showBotPanel = async (screen: Screen, name: string): Promise<Locator> => {
  const panel = botPanel(screen, name);
  const show = screen.getByRole("button", "Show the bot panel");
  await expect.poll(async () => (await panel.count()) > 0 || (await show.count()) > 0).toBe(true);
  if (await panel.count() === 0) await show.tap();
  await expect(panel).toBeVisible();
  return panel;
};

/** Shows the panel and walks back to the bot's overview, whatever page the sheet last showed. */
export const panelOverview = async (screen: Screen, name: string): Promise<Locator> => {
  const panel = await showBotPanel(screen, name);
  const back = screen.getByRole("button", `Back to ${name}`);
  if (await back.count()) await back.tap();
  await expect(screen.getByLabel(`About ${name}`)).toBeVisible();
  return panel;
};

/** Closes the panel at either width, so a phone's sheet stops covering the chat a test goes on to use. */
export const hideBotPanel = async (screen: Screen): Promise<void> => {
  const close = screen.getByRole("button", "Close the bot panel");
  if (await close.count()) await close.last().tap();
  await expect(screen.getByRole("button", "Show the bot panel")).toBeVisible();
};

/** The Bots destination from the rail: the roster is in the sidebar on the web, and the drawer a phone opens
 * first. The rail item's own label carries the roster's mark while a bot has a turn nobody read. */
export const roster = async (screen: Screen, hui: Hui): Promise<void> => {
  await hui.sessionList();
  const search = screen.getByPlaceholder("Search bots");
  // A bot's chat already shows the roster; switching the rail destination would leave that chat, so only an Agents
  // sidebar needs the Bots destination.
  if (!(await search.isVisible())) {
    await screen.getByLabel("Primary navigation").getByLabel(/^Bots(?:, unread)?$/u).tap();
    await expect.poll(() => hui.url()).toMatch(/\/bots$/u);
    await hui.sessionList();
  }
  await expect(search).toBeVisible();
};

/** Opens a bot's chat from its roster, which a phone draws in the navigation drawer. */
export const openBot = async (screen: Screen, hui: Hui, name: string): Promise<void> => {
  const row = screen.getByLabel(new RegExp(`^${name},`, "u"));
  await roster(screen, hui);
  await expect(row).toBeVisible();
  await row.tap();
};
