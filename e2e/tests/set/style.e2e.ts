/** A device's style is its own: Appearance opens on Style, Grok changes the corners, the display and label type and the two fonts and no color, HUI gives them back, the choice stays on this device across a reload, and a style this build doesn't know reads as HUI (SET-104). */
import { expect, type Locator, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** Opens the Style picker as a person does, chooses `to` in its list, and waits until the picker names it. */
async function chooseStyle(screen: Screen, hui: Hui, from: string, to: string) {
  await hui.picker(screen, `Style: ${from}`).tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText(to, { exact: true }).tap();
  await expect(hui.picker(screen, `Style: ${to}`)).toBeVisible();
}

/** The corner a node draws, by CSS selector: `10px` for the Typography preview under HUI. */
const radiusOf = async (hui: Hui, selector: string) => (await hui.cardChrome(selector))?.node.radius;

test("Grok changes the corners, the display and label type and the two fonts and no color, HUI gives them back, and the choice stays on this device across a reload", { tags: ["SET-104"], platforms: ["web"] }, async ({ screen, hui }) => {
  const title = screen.getByTestId("settings-page-title");
  const heading = screen.getByRole("heading", { name: "Style", exact: true });
  const caption = screen.getByText("HUI · A little clarity goes a long way");
  const prose = screen.getByText("Good typography makes room for the conversation. Choose a face that feels comfortable to read.");
  const face = async (target: Locator) => (await hui.look(target)).fonts[0];
  const preview = () => radiusOf(hui, ".settings-typography-preview");
  // A group's corner is drawn from a scaled superellipse where the engine has one and from the token where it has not,
  // so only how it moves is read, and that it comes back to what it was.
  const groupCorner = async () => Number.parseFloat((await radiusOf(hui, ".settings-group")) ?? "");
  const weight = async () => (await hui.look(title)).weight;
  // What the page paints in color: the title, the surface it stands on, the preview's caption and a group's card.
  const colors = async () => {
    const top = await hui.look(title);
    return {
      title: top.color,
      page: top.background,
      caption: (await hui.look(caption)).color,
      group: (await hui.cardChrome(".settings-group"))?.node.background,
    };
  };
  const stored = async () => {
    const appearance = await hui.storedAppearance();
    return [appearance?.["style"], appearance?.["fontUi"], appearance?.["fontChat"]];
  };
  // The three readings a style moves, in the order a person meets them: the corner, the type and the fonts.
  const wears = async (style: "hui" | "grok") => {
    const grok = style === "grok";
    await expect.poll(() => hui.appearanceStyle()).toBe(style);
    await expect.poll(preview).toBe(grok ? "7px" : "10px");
    await expect.poll(() => face(caption)).toBe(grok ? "Space Grotesk" : "Instrument Sans");
    expect(await face(prose)).toBe(grok ? "Geist" : "Instrument Sans");
    expect(await face(heading)).toBe(grok ? "JetBrains Mono" : "Instrument Sans");
  };

  // A fresh device opens Appearance on Style, wearing HUI's own look: the values the rest of this test gives back.
  await hui.open("/settings/appearance");
  await expect(hui.picker(screen, "Style: HUI")).toBeVisible();
  expect((await hui.measure(".settings-section__heading"))[0]?.text).toBe("Style");
  await wears("hui");
  const today = { group: await groupCorner(), weight: await weight(), colors: await colors() };
  expect(today.group).toBeGreaterThan(0);
  expect(await stored()).toEqual([undefined, undefined, undefined]);

  // Grok: the picker names it, the page wears it, and the two fonts it pairs are written as the Font settings.
  await chooseStyle(screen, hui, "HUI", "Grok (POC)");
  await expect(hui.picker(screen, "Style: HUI")).toBeHidden();
  await wears("grok");
  await expect.poll(stored).toEqual(["grok", "space-grotesk", "geist"]);
  await hui.scrollTo(screen.getByTestId("settings-page"), hui.picker(screen, "Interface font: Space Grotesk"));
  await expect(hui.picker(screen, "Interface font: Space Grotesk")).toBeVisible();
  await expect(hui.picker(screen, "Chat prose font: Geist")).toBeVisible();
  await expect.poll(groupCorner).toBeLessThan(today.group);
  expect(await weight()).toBeLessThan(today.weight);
  // A style moves type and geometry and never a color.
  expect(await colors()).toEqual(today.colors);
  // The gateway keeps none of it: the choice is this device's.
  expect((await hui.api<Record<string, unknown>>("GET", "/__hui/settings"))["style"]).toBeUndefined();

  await hui.reload();
  await expect(hui.picker(screen, "Style: Grok (POC)")).toBeVisible();
  await wears("grok");
  expect(await stored()).toEqual(["grok", "space-grotesk", "geist"]);
  await expect(hui.picker(screen, "Interface font: Space Grotesk")).toBeVisible();
  await expect(hui.picker(screen, "Chat prose font: Geist")).toBeVisible();

  // HUI again: today's corners, type and colors come back, and both fonts return to Instrument Sans.
  await chooseStyle(screen, hui, "Grok (POC)", "HUI");
  await expect(hui.picker(screen, "Style: Grok (POC)")).toBeHidden();
  await wears("hui");
  await expect.poll(stored).toEqual(["hui", "instrument-sans", "instrument-sans"]);
  await hui.scrollTo(screen.getByTestId("settings-page"), hui.picker(screen, "Interface font: Instrument Sans"));
  await expect(hui.picker(screen, "Interface font: Instrument Sans")).toBeVisible();
  await expect(hui.picker(screen, "Chat prose font: Instrument Sans")).toBeVisible();
  await expect.poll(groupCorner).toBe(today.group);
  expect(await weight()).toBe(today.weight);
  expect(await colors()).toEqual(today.colors);

  await hui.reload();
  await expect(hui.picker(screen, "Style: HUI")).toBeVisible();
  await wears("hui");
  expect(await stored()).toEqual(["hui", "instrument-sans", "instrument-sans"]);
});

test("a stored style this build does not know reads as HUI", { tags: ["SET-104"], platforms: ["web"] }, async ({ screen, hui }) => {
  const caption = screen.getByText("HUI · A little clarity goes a long way");

  // Grok first, so that HUI's corners coming back is a change the page makes rather than the state it started in.
  await hui.open("/settings/appearance");
  await chooseStyle(screen, hui, "HUI", "Grok (POC)");
  await expect.poll(() => hui.appearanceStyle()).toBe("grok");
  await expect.poll(() => radiusOf(hui, ".settings-typography-preview")).toBe("7px");

  await hui.saveAppearance({ style: "paper" });
  expect((await hui.storedAppearance())?.["style"]).toBe("paper");
  await hui.reload();
  await expect(hui.picker(screen, "Style: HUI")).toBeVisible();
  await expect.poll(() => hui.appearanceStyle()).toBe("hui");
  await expect.poll(() => radiusOf(hui, ".settings-typography-preview")).toBe("10px");
  // The fonts are their own settings, so the faces Grok paired stay until they are chosen again.
  await expect.poll(async () => (await hui.look(caption)).fonts[0]).toBe("Space Grotesk");
});
