/** The Work pane and the bot panel share one header, title, icon controls, resizer and surface (SHELL-059). */
import { expect } from "e2e";
import { showBotPanel } from "../bot/bot-panel.ts";
import { test } from "../../fixtures/hui.ts";
import { showWork } from "./work-views.ts";

const soul = "# Who I am\nA terse fixture bot.\n";

test("the Work pane and the bot panel share the same header height, title style, control size and surface", { tags: ["SHELL-059"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Shared panel chrome" });
  await hui.open(`/sessions/${session.id}`);
  await showWork(screen);
  const workHeader = screen.getByTestId("side-panel-header");
  await expect(screen.getByTestId("side-panel-title")).toHaveText("Work");
  await expect(workHeader).toBeVisible();
  const workHeaderBox = (await workHeader.boundingBox())!;
  const workHeaderLook = await hui.look(workHeader);
  // A wide pane collapses with Hide and maximizes; a phone destination leaves with Back to chat and has no Maximize.
  const wide = await screen.getByRole("button", "Hide Work pane").isVisible();
  const workControl = (await screen.getByRole("button", wide ? "Hide Work pane" : "Back to chat").boundingBox())!;
  const workMaximize = wide ? (await screen.getByRole("button", "Maximize Work pane").boundingBox())! : undefined;

  const { bot } = await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Scout", soul });
  await hui.open(`/bots/${bot.id}`);
  await showBotPanel(screen, "Scout");
  const botHeader = screen.getByTestId("side-panel-header");
  await expect(screen.getByTestId("side-panel-title")).toHaveText("Overview");
  await expect(botHeader).toBeVisible();
  const botHeaderBox = (await botHeader.boundingBox())!;
  const botHeaderLook = await hui.look(botHeader);
  const botControl = (await botHeader.getByRole("button", "Close the bot panel").boundingBox())!;
  const botExpand = wide ? (await botHeader.getByRole("button", "Expand the panel").boundingBox())! : undefined;

  expect(Math.round(workHeaderBox.height)).toBe(48);
  expect(Math.round(botHeaderBox.height)).toBe(Math.round(workHeaderBox.height));
  expect(workHeaderLook.background).toEqual(botHeaderLook.background);
  expect(workHeaderLook.color).toEqual(botHeaderLook.color);
  expect(workHeaderLook.fonts).toEqual(botHeaderLook.fonts);
  // A phone's touch layout gives the shared icon control a 44px target; the wide desktop header uses 28px.
  const controlSize = wide ? 28 : 44;
  expect(Math.round(workControl.width)).toBe(controlSize);
  expect(Math.round(workControl.height)).toBe(controlSize);
  expect(Math.round(botControl.width)).toBe(Math.round(workControl.width));
  expect(Math.round(botControl.height)).toBe(Math.round(workControl.height));
  if (workMaximize && botExpand) {
    expect(Math.round(workMaximize.width)).toBe(Math.round(botExpand.width));
    expect(Math.round(workMaximize.height)).toBe(Math.round(botExpand.height));
  }
  if (wide) await expect(screen.getByLabel("Resize the bot panel")).toBeVisible();
});
