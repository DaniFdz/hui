/** The interface and chat prose fonts restyle their own parts of the app, the terminal font takes a typed local family, and Text size scales the text together; all of them persist in this device's own storage (SET-009, SET-010, SET-011). */
import { expect, type Locator } from "e2e";
import { test } from "../../fixtures/hui.ts";

const FACES = ["Instrument Sans", "Geist", "DM Sans", "IBM Plex Sans", "Space Grotesk", "Atkinson Hyperlegible", "Fraunces", "Lora", "JetBrains Mono", "System"];

test("the interface font restyles navigation, settings and controls, the chat prose font the conversation, code stays monospace, and both load and persist", { tags: ["SET-009"], platforms: ["web"] }, async ({ screen, hui }) => {
  const face = async (target: Locator) => (await hui.look(target)).fonts[0];
  const loaded = async (target: Locator) => (await hui.look(target)).loaded;
  const caption = screen.getByText("HUI · A little clarity goes a long way");
  const prose = screen.getByText("Good typography makes room for the conversation. Choose a face that feels comfortable to read.");
  const transcript = screen.getByTestId("transcript");
  const transcriptFace = async (text: string, exact = true) => {
    const target = transcript.getByText(text, { exact });
    await hui.scrollTo(transcript, target);
    return face(target);
  };
  const session = await hui.createSession({ title: "Typeset" });
  await hui.prompt(session, "E2E_MARKDOWN_PARITY");

  await hui.open("/settings/appearance");
  for (const [picker, chosen, key] of [["Chat prose font", "Lora", "fontChat"], ["Interface font", "Geist", "fontUi"]] as const) {
    const faces = screen.getByTestId("picker-list", { visible: true });
    await hui.scrollTo(screen.getByTestId("settings-page"), screen.getByLabel(new RegExp(`^${picker}: Instrument Sans`)));
    await screen.getByLabel(new RegExp(`^${picker}: Instrument Sans`)).tap();
    await hui.scrollTo(screen.getByTestId("settings-page"), faces.getByText("Instrument Sans", { exact: true }));
    for (const name of FACES) await expect(faces.getByText(name, { exact: true })).toBeVisible();
    await faces.getByText(chosen, { exact: true }).tap();
    await expect(screen.getByLabel(new RegExp(`^${picker}: ${chosen}$`))).toBeVisible();
    await expect(faces.getByText("Atkinson Hyperlegible", { exact: true })).toBeHidden();
    await expect.poll(async () => (await hui.storedAppearance())?.[key]).toBe(chosen.toLowerCase());
    expect((await hui.api<Record<string, unknown>>("GET", "/__hui/settings"))[key]).toBeUndefined();
  }
  await expect.poll(() => face(caption)).toBe("Geist");
  expect(await face(prose)).toBe("Lora");
  await expect.poll(() => loaded(caption)).toContain("Geist");
  await expect.poll(() => loaded(prose)).toContain("Lora");
  expect(await face(screen.getByText("Message width", { exact: true }))).toBe("Geist");
  await hui.open(`/sessions/${session.id}`);
  await expect(transcript.getByText("Final paragraph.")).toBeVisible();
  expect(await transcriptFace("Final paragraph.")).toBe("Lora");
  expect(await transcriptFace("inline code")).toBe("JetBrains Mono");
  expect(await transcriptFace("fixture code", false)).toMatch(/Mono|monospace/u);
  expect(await face(screen.getByLabel("Message"))).toBe("Geist");
  await hui.sessionList();
  expect(await face(screen.getByTestId("session-row").filter({ hasText: "Typeset" }))).toBe("Geist");
  await hui.open(`/sessions/${session.id}`);

  await hui.reload();
  await expect(transcript.getByText("Final paragraph.")).toBeVisible();
  expect(await transcriptFace("Final paragraph.")).toBe("Lora");
  await expect.poll(() => loaded(transcript.getByText("Final paragraph."))).toContain("Lora");
  expect(await face(screen.getByLabel("Message"))).toBe("Geist");
  await hui.open("/settings/appearance");
  await expect(screen.getByLabel("Interface font: Geist", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Chat prose font: Lora", { exact: true })).toBeVisible();
  expect(await face(caption)).toBe("Geist");
  expect(await face(prose)).toBe("Lora");
  await hui.settingsPages();
  expect(await face(screen.getByText("Gateway"))).toBe("Geist");
});

test("the terminal font lists monospace and Nerd Fonts, takes a typed local family over the bundled symbols that load to draw its icons, persists, and falls back to JetBrains Mono", { tags: ["SET-010"] }, async ({ screen, hui }) => {
  const preview = screen.getByLabel("Terminal font preview");
  const families = async () => (await hui.look(preview)).fonts;
  const stack = (first: string) => [first, "HUI Nerd Font Symbols", "JetBrains Mono", "ui-monospace", "monospace"];
  const fonts = screen.getByTestId("picker-list", { visible: true });
  const search = screen.getByLabel("Search or type a font name");
  const revealPicker = async (name: string) => {
    await hui.scrollTo(screen.getByTestId("settings-page"), screen.getByLabel(new RegExp(`^Terminal font: ${name}$`)));
  };

  await hui.open("/settings/appearance");
  expect(await families()).toEqual(stack("JetBrains Mono"));
  await revealPicker("JetBrains Mono");
  await screen.getByLabel("Terminal font: JetBrains Mono", { exact: true }).tap();
  await hui.scrollTo(screen.getByTestId("settings-page"), search);
  await expect.poll(() => hui.textOf(fonts)).toMatch(/JetBrains Mono.*MesloLGS NF.*MesloLGS Nerd Font Mono.*JetBrainsMono Nerd Font Mono.*FiraCode Nerd Font Mono.*Hack Nerd Font Mono.*CaskaydiaCove Nerd Font Mono.*Menlo.*Consolas/su);
  await search.fill('Bad"Font');
  await expect(screen.getByText("No matches", { visible: true })).toBeVisible();
  await expect(fonts.getByText("Use this local font")).toBeHidden();
  await search.fill("DejaVu Sans Mono");
  await fonts.getByText("Use this local font").tap();
  await expect(screen.getByLabel("Terminal font: DejaVu Sans Mono", { exact: true })).toBeVisible();
  await expect.poll(families).toEqual(stack("DejaVu Sans Mono"));

  await hui.reload();
  await revealPicker("DejaVu Sans Mono");
  await expect(screen.getByLabel("Terminal font: DejaVu Sans Mono", { exact: true })).toBeVisible();
  expect(await families()).toEqual(stack("DejaVu Sans Mono"));
  await expect.poll(async () => (await hui.look(preview)).loaded).toContain("HUI Nerd Font Symbols");

  for (const typed of ["   ", "Mono; color: red"]) {
    await hui.saveAppearance({ fontTerminal: typed });
    await hui.reload();
    await revealPicker("JetBrains Mono");
    await expect(screen.getByLabel("Terminal font: JetBrains Mono", { exact: true })).toBeVisible();
    expect(await families()).toEqual(stack("JetBrains Mono"));
  }
});

test("Text size scales every text size in the interface together (Settings, the sessions sidebar, the conversation and the composer), and persists", { tags: ["SET-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  const sizes = screen.getByLabel("Text size");
  const transcript = screen.getByTestId("transcript");
  const session = await hui.createSession({ title: "Scaled" });
  await hui.prompt(session, "E2E_MARKDOWN_PARITY");
  // A phone keeps the page list and the session rows in drawers, so each part is read in the arrangement that shows it:
  // the drawer's own items while it is open, then the conversation and composer behind it.
  const settingsText = () => [screen.getByText("Message width", { exact: true }), screen.getByText("Controls the maximum width of the conversation and composer.")];
  const settingsList = () => [screen.getByLabel("Settings pages").getByText("Gateway")];
  const sessionText = () => [transcript.getByText("Final paragraph."), transcript.getByText("inline code"), screen.getByLabel("Message")];
  const sessionList = () => [screen.getByTestId("session-row").getByText("Scaled", { exact: true })];
  const measure = async (targets: Locator[]) => Promise.all(targets.map(async (target) => Math.round((await hui.look(target)).size * 100) / 100));
  const scaled = (sizes: number[], factor: number) => sizes.map((size) => Math.round(size * factor * 100) / 100);
  const inSettingsDrawer = async () => {
    await hui.settingsPages();
    const sizes = await measure(settingsList());
    // The open drawer covers the page, so the Settings page is opened again for the steps that follow.
    await hui.open("/settings/appearance");
    return sizes;
  };
  const inSessionDrawer = async () => {
    await hui.sessionList();
    return measure(sessionList());
  };

  await hui.open(`/sessions/${session.id}`);
  await expect(transcript.getByText("Final paragraph.")).toBeVisible();
  const chatText = await measure(sessionText());
  const chatList = await inSessionDrawer();
  await hui.open("/settings/appearance");
  for (const name of ["Small 90%", "Large 110%", "XL 125%", "XXL 140%"]) await expect(sizes.getByRole("button", { name, pressed: false })).toBeVisible();
  await expect(sizes.getByRole("button", { name: "Default 100%", pressed: true })).toBeVisible();
  const settings = await measure(settingsText());
  const pageList = await inSettingsDrawer();

  await sizes.getByRole("button", "XL 125%").tap();
  await expect(sizes.getByRole("button", { name: "XL 125%", pressed: true })).toBeVisible();
  await expect.poll(() => measure(settingsText())).toEqual(scaled(settings, 1.25));
  expect(await inSettingsDrawer()).toEqual(scaled(pageList, 1.25));
  await hui.open(`/sessions/${session.id}`);
  await expect(transcript.getByText("Final paragraph.")).toBeVisible();
  expect(await measure(sessionText())).toEqual(scaled(chatText, 1.25));
  await expect.poll(inSessionDrawer).toEqual(scaled(chatList, 1.25));

  await hui.reload();
  await expect(transcript.getByText("Final paragraph.")).toBeVisible();
  expect(await measure(sessionText())).toEqual(scaled(chatText, 1.25));
  await expect.poll(inSessionDrawer).toEqual(scaled(chatList, 1.25));
  await hui.open("/settings/appearance");
  await expect(sizes.getByRole("button", { name: "XL 125%", pressed: true })).toBeVisible();
  expect((await hui.storedAppearance())?.textScale).toBe(125);
  expect((await hui.api<Record<string, unknown>>("GET", "/__hui/settings")).textScale).toBeUndefined();

  await sizes.getByRole("button", "Small 90%").tap();
  await expect.poll(() => measure(settingsText())).toEqual(scaled(settings, 0.9));
  expect(await inSettingsDrawer()).toEqual(scaled(pageList, 0.9));
});
