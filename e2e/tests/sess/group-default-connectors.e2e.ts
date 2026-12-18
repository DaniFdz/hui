/** A group's New session defaults draw each connector as a switch row that follows its global default, save the group's
 * override for chats in it, and keep every row and action inside the modal card while the dialog scrolls (SESS-085). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("a group's default connectors are switches inside the scrolling modal", { tags: ["SESS-085"] }, async ({ screen, hui }) => {
  const group = "Connector defaults";
  const listed = async () => (await hui.api<{ groups: { label: string; connectors?: Record<string, boolean> }[] }>("GET", "/__hui/sessions")).groups;
  const created: { id: string }[] = [];
  try {
    await hui.api("POST", "/__hui/session-groups", { name: group, cwd: hui.workspace });
    for (let index = 1; index <= 6; index += 1) {
      const { connector } = await hui.api<{ connector: { id: string } }>("POST", "/__hui/connectors", {
        id: `e2e-group-default-${index}`, name: `Extra connector ${index}`, transport: "http", url: "http://127.0.0.1:1/mcp",
      });
      created.push(connector);
    }

    const openDefaults = async () => {
      await hui.sessionList();
      await screen.getByRole("button", `Group options for ${group}`).tap();
      await screen.getByText("New session defaults", { visible: true }).tap();
      await expect(screen.getByText(`New session defaults for “${group.toUpperCase()}”`)).toBeVisible();
    };

    // Phone width proves the modal keeps its rows and actions inside the card while its dialog scrolls.
    await hui.phoneScreen();
    await hui.open("/");
    await openDefaults();

    // Each connector is one row with its logo tile and one switch, following its global default until changed.
    const github = screen.getByRole("switch", "Default connector GitHub for group");
    await expect(github).not.toBeChecked();
    await expect(screen.getByText(/Global default: off/u).first()).toBeVisible();
    await expect(screen.getByRole("button", "Reset default connectors")).toBeHidden();
    const rows = await hui.measure(".group-connectors-row", [".connector-tile", "hui-switch"]);
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.every((row) => row.drawn && row.parts[0] === 1 && row.parts[1] === 1), "every row draws one tile and one switch").toBe(true);

    // The long list scrolls inside the dialog while the card holds its rows and its actions in its own background.
    const [dialog] = await hui.scrolls(".group-action-dialog");
    expect(dialog!.scroll, "the dialog scrolls its list").toBeGreaterThan(dialog!.client);
    const card = (await hui.rect(".group-action-dialog .exec-approval-card"))!;
    const actions = (await hui.rect(".group-action-dialog .exec-approval-actions"))!;
    expect(actions.y + actions.height, "the actions stay inside the card").toBeLessThanOrEqual(card.y + card.height + 0.5);

    // An override reads as one and offers Reset; switching back to the global default drops it again.
    await hui.flip(github);
    await expect(github).toBeChecked();
    await expect(screen.getByText(/Group override · global default: off/u)).toBeVisible();
    await expect(screen.getByRole("button", "Reset default connectors")).toBeVisible();
    await hui.flip(github);
    await expect(github).not.toBeChecked();
    await expect(screen.getByRole("button", "Reset default connectors")).toBeHidden();

    // Save the override: the group stores it, and a chat in the group inherits GitHub on without its own override.
    await hui.flip(github);
    await screen.getByRole("button", "Save").tap();
    await expect(screen.getByText(`New session defaults for “${group.toUpperCase()}”`)).toBeHidden();
    await expect.poll(async () => (await listed()).find((entry) => entry.label === group)?.connectors).toEqual({ github: true });
    const session = await hui.createSession({ title: "Group connector defaults chat", group });
    await hui.open(`/sessions/${session.id}`);
    await screen.getByLabel("Add attachment").first().tap();
    await screen.getByText("Connectors", { exact: true }).last().tap();
    await expect(screen.getByRole("menuitemcheckbox", { name: "GitHub" })).toHaveAttribute("aria-checked", "true");

    // The override survives a reload, and Reset clears it so the group follows the global default again.
    await hui.reload();
    await openDefaults();
    await expect(screen.getByRole("switch", "Default connector GitHub for group")).toBeChecked();
    await expect(screen.getByText(/Group override · global default: off/u)).toBeVisible();
    await screen.getByRole("button", "Reset default connectors").tap();
    await expect(screen.getByRole("switch", "Default connector GitHub for group")).not.toBeChecked();
    await expect(screen.getByRole("button", "Reset default connectors")).toBeHidden();
    await screen.getByRole("button", "Save").tap();
    await expect(screen.getByText(`New session defaults for “${group.toUpperCase()}”`)).toBeHidden();
    await expect.poll(async () => (await listed()).find((entry) => entry.label === group)?.connectors).toBeUndefined();
  } finally {
    for (const connector of created) await hui.api("DELETE", `/__hui/connectors/${connector.id}`).catch(() => undefined);
  }
});
