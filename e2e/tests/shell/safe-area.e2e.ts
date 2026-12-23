/**
 * SHELL-050: the header, tappable menu and composer clear the display's unsafe bands on every target, and so do the
 * phone's fixed drawers and top-layer dialogs: the navigation drawer, a bot panel's sheet, the connector details
 * drawer and its add dialog. SHELL-053: the composer sits on the phone's soft keyboard, with the native backdrop
 * following the page.
 * Browsers retain exact synthetic 47/34 CSS insets; Android uses a real system cutout overlay and independently
 * measured system-bar bounds and native WebView origin. Native page tokens stay shell-owned (zero), not injected.
 * Effective before/after bounds account for Android's already-fitted bars and its unchanged navigation-bar inset.
 */
import { expect, type Locator } from "e2e";
import { test } from "../../fixtures/hui.ts";
import type { DisplayArea } from "../../fixtures/display-area.ts";

const TOP = 47;
const BOTTOM = 34;

const contained = async (area: DisplayArea, target: Locator) => {
  const box = await area.box(target);
  expect(box.x).toBeGreaterThanOrEqual(area.left - 1);
  expect(box.y).toBeGreaterThanOrEqual(area.top - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(area.right + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(area.bottom + 1);
  return box;
};

test("the phone's status bar and home indicator never cover HUI's header or composer", { tags: ["SHELL-050"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Clear of the cutout" });
  await hui.phoneScreen();
  await hui.open(`/sessions/${session.id}`);

  const header = screen.getByTestId("chat-header");
  const menu = header.getByRole("button").first();
  const composer = screen.getByLabel("Message");
  await expect(header).toBeVisible();
  await expect(menu).toBeVisible();
  await expect(composer).toBeVisible();

  const plainArea = await hui.safeDisplay();
  const plain = { header: await contained(plainArea, header), menu: await contained(plainArea, menu), composer: await contained(plainArea, composer) };
  expect(plain.header.y - plainArea.top).toBeLessThan(TOP);
  expect(plainArea.bottom - (plain.composer.y + plain.composer.height)).toBeLessThan(BOTTOM + 40);

  const cutout = await hui.safeDisplay({ top: TOP, bottom: BOTTOM });
  // A positive change at the top is mandatory, including on Android: an ineffective overlay cannot pass.
  const topChange = cutout.top - plainArea.top;
  const bottomChange = plainArea.bottom - cutout.bottom;
  expect(topChange).toBeGreaterThan(0);
  expect(cutout.height - cutout.bottom).toBeGreaterThan(0);
  await expect.poll(async () => Math.round((await cutout.box(header)).y)).toBeGreaterThanOrEqual(Math.round(cutout.top));
  const cutoutHeader = await contained(cutout, header);
  const cutoutMenu = await contained(cutout, menu);
  expect(Math.round(cutoutHeader.y)).toBeGreaterThanOrEqual(Math.round(cutout.top));
  expect(cutoutMenu.y).toBeGreaterThanOrEqual(cutout.top);
  expect(plain.menu.y).toBeLessThan(cutout.top);
  // Exact effective movement also catches double-padding; browsers still require the original 47px movement.
  expect(cutoutHeader.y - plain.header.y).toBeGreaterThanOrEqual(topChange - 1);
  expect(cutoutHeader.y - plain.header.y).toBeLessThanOrEqual(topChange + 1);

  await expect.poll(async () => {
    const now = await cutout.box(composer);
    return Math.round((plain.composer.y + plain.composer.height) - (now.y + now.height));
  }).toBeGreaterThanOrEqual(bottomChange - 1);
  const cutoutComposer = await contained(cutout, composer);
  const gaveBack = (plain.composer.y + plain.composer.height) - (cutoutComposer.y + cutoutComposer.height);
  expect(gaveBack).toBeLessThanOrEqual(bottomChange + 2);
  expect(cutoutComposer.y + cutoutComposer.height).toBeLessThanOrEqual(cutout.bottom + 1);
  expect(await hui.overflowsSideways()).toBe(false);
  expect(await hui.reachable(menu)).toBe(true);
  expect(await hui.reachable(composer)).toBe(true);
});

test("the phone's navigation drawer, bot side sheet, connector drawer and add dialog clear the status bar, cutout and home indicator", { tags: ["SHELL-050"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Solo", title: "Fixture helper", soul: "# Who I am\nA fixture bot.\n" })).bot;
  await hui.phoneScreen();
  await hui.open("/");

  // The navigation drawer is fixed to the viewport, so the shell's padding does not reach it: its rail and sidebar
  // must keep clear of the inset themselves.
  const area = await hui.safeDisplay({ top: TOP, bottom: BOTTOM });
  await screen.getByRole("button", "Open navigation").tap();
  const drawer = screen.getByTestId("shell-sidebar");
  const rail = screen.getByLabel("Primary navigation");
  await expect(drawer).toBeVisible();
  await expect(rail).toBeVisible();
  // Both pieces slide in from offscreen: wait until each has reached its open position before reading its box.
  await expect.poll(async () => Math.round((await area.box(rail)).x)).toBeGreaterThanOrEqual(Math.round(area.left));
  await expect.poll(async () => Math.round((await area.box(drawer)).x)).toBeGreaterThan(Math.round(area.left));
  const drawerBox = await contained(area, drawer);
  expect(drawerBox.y).toBeGreaterThanOrEqual(area.top - 1);
  await contained(area, rail);
  await contained(area, screen.getByPlaceholder("Search sessions"));

  // A bot's side panel opens as its own fixed sheet on a phone: its header, Close and scrollable body clear the
  // same bands instead of sitting under the notch or the home indicator.
  await hui.open(`/bots/${bot.id}`);
  const sheetArea = await hui.safeDisplay({ top: TOP, bottom: BOTTOM });
  const show = screen.getByRole("button", "Show the bot panel");
  await expect(show).toBeVisible();
  await show.tap();
  const panel = screen.getByLabel("Solo: bot panel");
  await expect(panel).toBeVisible();
  await contained(sheetArea, panel.getByTestId("side-panel-header"));
  await contained(sheetArea, panel.getByRole("button", { name: "Close the bot panel" }));
  await contained(sheetArea, panel.getByLabel("About Solo"));

  // The Connectors page's slide-over detail drawer and its top-layer add dialog keep their controls off the same
  // bands: a bottom sheet on a phone, the full-height drawer in landscape, and a modal in both.
  await hui.open("/connectors");
  const connectorsArea = await hui.safeDisplay({ top: TOP, bottom: BOTTOM });
  await screen.getByText("Atlassian", { exact: true }).tap();
  const details = screen.getByRole("dialog", { name: "Connector details" });
  await expect(details).toBeVisible();
  await contained(connectorsArea, details.getByRole("button", { name: "Close connector details" }));
  await contained(connectorsArea, details.getByRole("heading", { name: "Atlassian" }));
  await contained(connectorsArea, details.getByRole("button", { name: "Edit config" }));
  await details.getByRole("button", { name: "Close connector details" }).tap();
  await expect(details).toBeHidden();
  await screen.getByRole("button", { name: "Add connector" }).first().tap();
  const connectorDialog = screen.getByRole("dialog", { name: "Add connector" });
  await expect(connectorDialog).toBeVisible();
  await contained(connectorsArea, connectorDialog);
  await contained(connectorsArea, connectorDialog.getByRole("button", { name: "Close connector dialog" }));
  expect(await hui.overflowsSideways()).toBe(false);
});

test("every route's own chrome starts below the status bar, not only the shell's", { tags: ["SHELL-050"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.phoneScreen();
  const starts = [
    { route: "/", chrome: "Open navigation" },
    { route: "/sessions", chrome: "Open navigation" },
    { route: "/dashboard", chrome: "Open navigation" },
    { route: "/usage", chrome: "Open navigation" },
    { route: "/settings/appearance", chrome: "Open navigation" },
    { route: "/settings/integrations", chrome: "Open navigation" },
  ];
  for (const { route, chrome } of starts) {
    await hui.open(route);
    const area = await hui.safeDisplay({ top: TOP });
    expect(area.top).toBeGreaterThan(0);
    const control = screen.getByRole("button", chrome).first();
    await expect(control).toBeVisible();
    await expect.poll(async () => Math.round((await area.box(control)).y)).toBeGreaterThanOrEqual(Math.round(area.top));
    await contained(area, control);
    expect(await hui.overflowsSideways()).toBe(false);
    expect(await hui.reachable(control)).toBe(true);
  }
});

test("the phone's soft keyboard replaces the home-indicator gap under the composer", { tags: ["SHELL-053"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Sits on the keyboard" });
  await hui.phoneScreen();
  await hui.open(`/sessions/${session.id}`);
  const composer = screen.getByTestId("chat-composer-shell");
  await expect(composer).toBeVisible();

  const resting = await composer.boundingBox();
  expect(resting).not.toBeNull();
  const restingGap = Math.round(844 - (resting!.y + resting!.height));
  expect(restingGap).toBeGreaterThan(0);

  await hui.softKeyboard(true);
  await expect.poll(async () => {
    const box = await composer.boundingBox();
    return box ? Math.round(box.y + box.height) : -1;
  }).toBe(664);

  await hui.softKeyboard(false);
  await expect.poll(async () => {
    const box = await composer.boundingBox();
    return box ? Math.round(844 - (box.y + box.height)) : -1;
  }).toBeGreaterThan(0);

  // New Session centres its hero and recent chats around the composer; with the keyboard up the draft owns the
  // bottom and those recent chats, now under the keys, make way.
  await hui.open("/new-session");
  const draft = screen.getByRole("combobox", { name: "What should this session work on?" });
  const newSessionComposer = screen.getByTestId("new-session-composer-shell");
  const recents = screen.getByRole("region", { name: "Recent chats" });
  await expect(draft).toBeVisible();
  await expect(recents).toBeVisible();

  await draft.focus();
  await hui.softKeyboard(true);
  await expect.poll(async () => {
    const box = await newSessionComposer.boundingBox();
    return box ? Math.round(box.y + box.height) : -1;
  }).toBe(664);
  await expect(recents).toBeHidden();
  expect(await hui.overflowsSideways()).toBe(false);
  await expect(draft).toBeFocused();
});
