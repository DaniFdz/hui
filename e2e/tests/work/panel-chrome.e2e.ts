/** The Work pane and the bot panel share one header, title, icon controls, resizer and surface (SHELL-049). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const soul = "# Who I am\nA terse fixture bot.\n";

test("the Work pane and the bot panel share the same header height, title style, control size and surface", { tags: ["SHELL-049"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Shared panel chrome" });
  await hui.open(`/sessions/${session.id}`);
  await screen.getByRole("button", "Show Work pane").tap();
  const workHeader = screen.getByTestId("side-panel-header");
  await expect(screen.getByTestId("side-panel-title")).toHaveText("Work");
  await expect(workHeader).toBeVisible();
  const workHeaderBox = (await workHeader.boundingBox())!;
  const workHeaderLook = await hui.look(workHeader);
  const workControl = (await screen.getByRole("button", "Hide Work pane").boundingBox())!;
  const workMaximize = (await screen.getByRole("button", "Maximize Work pane").boundingBox())!;

  const { bot } = await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Scout", soul });
  await hui.open(`/bots/${bot.id}`);
  const botHeader = screen.getByTestId("side-panel-header");
  await expect(screen.getByTestId("side-panel-title")).toHaveText("Overview");
  await expect(botHeader).toBeVisible();
  const botHeaderBox = (await botHeader.boundingBox())!;
  const botHeaderLook = await hui.look(botHeader);
  const botControl = (await screen.getByRole("button", "Close the bot panel").boundingBox())!;
  const botExpand = (await screen.getByRole("button", "Expand the panel").boundingBox())!;

  expect(Math.round(workHeaderBox.height)).toBe(48);
  expect(Math.round(botHeaderBox.height)).toBe(Math.round(workHeaderBox.height));
  expect(workHeaderLook.background).toEqual(botHeaderLook.background);
  expect(workHeaderLook.color).toEqual(botHeaderLook.color);
  expect(workHeaderLook.fonts).toEqual(botHeaderLook.fonts);
  expect(Math.round(workControl.width)).toBe(28);
  expect(Math.round(workControl.height)).toBe(28);
  expect(Math.round(botControl.width)).toBe(Math.round(workControl.width));
  expect(Math.round(botControl.height)).toBe(Math.round(workControl.height));
  expect(Math.round(workMaximize.width)).toBe(Math.round(botExpand.width));
  expect(Math.round(workMaximize.height)).toBe(Math.round(botExpand.height));
  await expect(screen.getByLabel("Resize the bot panel")).toBeVisible();
});
