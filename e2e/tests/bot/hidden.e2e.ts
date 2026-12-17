/** A row's ⋯ → Hide takes a bot out of the roster, Show hidden (N) lists it with a Hidden tag and Unhide puts it back, and with every bot hidden the roster says so (BOT-013). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

type ListedBot = { id: string; handle: string; hidden?: boolean };

test("Hide takes a bot off the roster, Show hidden lists it with a Hidden tag, Unhide puts it back and its toggle goes, and every bot hidden says so", { tags: ["BOT-013"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bots = async () => (await hui.api<{ bots: ListedBot[] }>("GET", "/__hui/bots")).bots;
  const napper = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Napper", soul: "# Who I am\nA terse fixture bot.\n" })).bot;
  // HUI ships a bot of its own, so this gateway never starts with an empty roster: the others are put away for the
  // empty case and left as they were afterwards.
  const others = (await bots()).filter((bot) => bot.id !== napper.id);
  try {
    await hui.open("/");
    await screen.getByLabel("Primary navigation").getByLabel(/^Bots(?:, unread)?$/u).tap();
    const row = screen.getByLabel(/^Napper,/u);
    const menu = screen.getByRole("button", "Actions for Napper");
    await expect(row).toBeVisible();

    await hui.peek(row);
    await menu.tap();
    await screen.getByText("Hide", { exact: true, visible: true }).tap();
    await expect(screen.getByText("Napper is hidden. Show hidden lists it again.")).toBeVisible();
    await expect(row).toBeHidden();
    const toggle = screen.getByRole("button", "Show hidden (1)");
    await expect(toggle).toBeVisible();

    await toggle.tap();
    await expect(row).toBeVisible();
    await expect(row.getByText("Hidden")).toBeVisible();

    await hui.peek(row);
    await menu.tap();
    await screen.getByText("Unhide", { exact: true, visible: true }).tap();
    await expect(screen.getByText("Napper is back in the roster.")).toBeVisible();
    await expect.poll(async () => screen.getByText(/^Show hidden/u).count()).toBe(0);
    await hui.peek(row);
    await menu.tap();
    await screen.getByText("Hide", { exact: true, visible: true }).tap();
    await expect(screen.getByText("Napper is hidden. Show hidden lists it again.")).toBeVisible();
    // The bots HUI ships (its bot maker and the seeded Chief of Staff) are bots too: hide them before the roster can say
    // every bot is hidden, and count them in the toggle.
    for (const other of others) await hui.api("PATCH", `/__hui/bots/${other.id}`, { hidden: true });
    await expect(screen.getByText("Every bot is hidden.")).toBeVisible();
    await expect(screen.getByRole("button", `Show hidden (${others.length + 1})`)).toBeVisible();
    await expect(row).toBeHidden();
  } finally {
    // The roster is shared by the suite: every bot this test put away is back as it was, Napper included.
    for (const other of others) await hui.api("PATCH", `/__hui/bots/${other.id}`, { hidden: other.hidden ?? false });
    await hui.api("PATCH", `/__hui/bots/${napper.id}`, { hidden: false });
  }
});
