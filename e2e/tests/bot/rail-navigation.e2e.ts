/** The rail switches between the Agents sidebar and the Bots destination, which opens its roster and keeps its Bots mark on a bot's chat, on desktop and in the phone drawer (BOT-001). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const soul = "# Who I am\nA terse fixture bot.\n";

test("the rail switches the sidebar between Agents and Bots, opens the Bots destination and keeps a bot's chat under Bots", { tags: ["BOT-001"], platforms: ["web"] }, async ({ screen, hui }) => {
  const { bot } = await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Scout", soul });
  await hui.open("/");
  await hui.sessionList();
  const rail = screen.getByLabel("Primary navigation");
  const agents = rail.getByLabel("Agents", { exact: true });
  const bots = rail.getByLabel("Bots", { exact: true });

  await expect(agents).toHaveAttribute("aria-current", "page");
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  await expect(screen.getByPlaceholder("Search bots")).toBeHidden();

  await bots.tap();
  await expect.poll(() => hui.url()).toMatch(/\/bots$/u);
  await expect(bots).toHaveAttribute("aria-current", "page");
  await expect(agents).toHaveAttribute("aria-current", "false");
  await hui.sessionList();
  await expect(screen.getByPlaceholder("Search bots")).toBeVisible();
  await expect(screen.getByPlaceholder("Search sessions")).toBeHidden();
  const row = screen.getByLabel(/^Scout,/u);
  await expect(row).toBeVisible();

  await row.tap();
  await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${bot.id}$`, "u"));
  await expect(bots).toHaveAttribute("aria-current", "page");
  await hui.reload();
  await hui.sessionList();
  await expect(bots).toHaveAttribute("aria-current", "page");
  await expect(row).toBeVisible();

  await agents.tap();
  await hui.sessionList();
  await expect.poll(() => hui.url()).toMatch(/:\d+\/$/u);
  await expect(agents).toHaveAttribute("aria-current", "page");
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  await expect(screen.getByPlaceholder("Search bots")).toBeHidden();

  await hui.phoneScreen();
  await hui.open("/");
  const closeNavigation = screen.getByRole("button", { name: "Close navigation", expanded: true });
  await screen.getByRole("button", "Open navigation").tap();
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  // The rail swaps only the sidebar's list, so the drawer stays open for the operator's next tap.
  await bots.tap();
  await expect.poll(() => hui.url()).toMatch(/\/bots$/u);
  await expect(closeNavigation).toBeVisible();
  await expect(screen.getByPlaceholder("Search bots")).toBeVisible();
  await agents.tap();
  await expect.poll(() => hui.url()).toMatch(/:\d+\/$/u);
  await expect(closeNavigation).toBeVisible();
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  // Back on Bots: choosing a bot leaves the drawer, so the row closes it.
  await bots.tap();
  await expect.poll(() => hui.url()).toMatch(/\/bots$/u);
  await expect(screen.getByPlaceholder("Search bots")).toBeVisible();
  await screen.getByLabel(/^Scout,/u).tap();
  await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${bot.id}$`, "u"));
  // The bot's chat header draws an Open navigation toggle of its own beside the shell's topbar one.
  await expect(screen.getByRole("button", "Open navigation", { visible: true }).first()).toHaveAttribute("aria-expanded", "false");
  await expect(closeNavigation).toBeHidden();
  await expect(screen.getByPlaceholder("Search bots")).toBeHidden();
});
