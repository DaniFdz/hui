/** On a narrow screen one drawer holds the rail and its auxiliary sidebar (sessions, bots or Settings pages), hides what is behind it, and closes on a choice, a tap outside, Escape or a wider window; on a wide screen the sidebar collapses beside the rail and expands again (SHELL-011 to SHELL-015). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const release = { version: "99.0.0", tag: "v99.0.0", url: "https://example.com/hui/v99.0.0" };
const available = JSON.stringify({ currentVersion: "0.1.5", check: { currentVersion: "0.1.5", latest: release, status: "available", canInstall: true, message: "" }, job: null });

test("on a phone held either way Open navigation shows the rail and sidebar drawer over unreachable content and update notice, a choice or a tap outside closes it, and nothing scrolls sideways", { tags: ["SHELL-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  const open = screen.getByRole("button", "Open navigation");
  const close = screen.getByRole("button", { name: "Close navigation", expanded: true });
  const rail = screen.getByLabel("Primary navigation");
  const destination = rail.getByLabel("Usage", { exact: true });
  const railAgents = rail.getByLabel("Agents", { exact: true });
  const railBots = rail.getByLabel("Bots", { exact: true });
  const review = screen.getByRole("button", "Review update");

  for (const orientation of ["portrait", "landscape"] as const) {
    const phone = await hui.phoneScreen(orientation);
    const check = await hui.intercept("GET", /\/__hui\/update\/check$/u);
    await hui.open("/");
    await check.answer(available);
    await expect(review).toBeVisible();
    await expect(open).toBeVisible();
    await expect(destination).toBeHidden();
    await expect.poll(() => hui.reachable(screen.getByRole("button", "Start session"))).toBe(true);
    await expect.poll(() => hui.reachable(review)).toBe(true);
    expect(await hui.overflowsSideways()).toBe(false);

    await open.tap();
    await expect(close).toBeVisible();
    await expect(destination).toBeVisible();
    await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
    await expect(rail.getByLabel("Agents", { exact: true })).toBeVisible();
    await expect.poll(() => hui.reachable(screen.getByRole("button", "Start session"))).toBe(false);
    await expect.poll(() => hui.reachable(review)).toBe(false);
    expect(await hui.overflowsSideways()).toBe(false);
    // The rail's Agents and Bots entries swap the sidebar's list and keep the drawer open, so the operator picks one
    // more item with one tap; a page destination below still closes the drawer.
    await railBots.tap();
    await expect.poll(() => hui.url()).toMatch(/\/bots$/u);
    await expect(close).toBeVisible();
    await expect(screen.getByPlaceholder("Search bots")).toBeVisible();
    await railAgents.tap();
    await expect.poll(() => hui.url()).toMatch(/:\d+\/$/u);
    await expect(close).toBeVisible();
    await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
    await destination.tap();
    await expect(screen.getByTestId("page-title")).toHaveText("Usage");
    await expect(open).toBeVisible();
    await expect(destination).toBeHidden();
    expect(await hui.url()).toMatch(/\/usage$/u);
    expect(await hui.overflowsSideways()).toBe(false);

    await open.tap();
    await expect(close).toBeVisible();
    await screen.tapAt({ x: phone.width - 12, y: phone.height / 2 });
    await expect(open).toBeFocused();
    await expect(destination).toBeHidden();
    await expect.poll(() => hui.reachable(review)).toBe(true);
    expect(await hui.url()).toMatch(/\/usage$/u);
  }
});

test("on a phone Settings opens its pages in the shared navigation drawer, a chosen page closes it with focus on the heading, and a tap outside stays", { tags: ["SHELL-012"], platforms: ["web"] }, async ({ screen, hui }) => {
  const open = screen.getByRole("button", "Open navigation");
  const title = screen.getByTestId("settings-page-title");
  const width = hui.picker(screen, "Message width: Comfortable");
  const pages = screen.getByLabel("Settings pages");

  const phone = await hui.phoneScreen();
  await hui.open("/settings/appearance");
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => hui.reachable(width)).toBe(true);
  await open.tap();
  await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
  await expect(pages).toBeVisible();
  await expect(screen.getByLabel("Primary navigation").getByLabel("Settings", { exact: true })).toBeVisible();
  await expect.poll(() => hui.reachable(width)).toBe(false);
  await screen.getByTestId("settings-page-link").filter({ hasText: "Diagnostics" }).tap();
  await expect(title).toHaveText("Diagnostics");
  await expect(title).toBeFocused();
  await expect(open).toHaveAttribute("aria-expanded", "false");
  expect(await hui.url()).toMatch(/\/settings\/diagnostics$/u);

  await hui.open("/settings/appearance");
  await open.tap();
  await expect(pages).toBeVisible();
  await expect.poll(() => hui.reachable(width)).toBe(false);
  await screen.tapAt({ x: phone.width - 12, y: phone.height / 2 });
  await expect(open).toBeFocused();
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => hui.reachable(width)).toBe(true);
  await expect(title).toHaveText("Appearance");
  expect(await hui.url()).toMatch(/\/settings\/appearance$/u);
});

test("on a phone held either way Escape closes a menu in the navigation drawer back to its button, then the drawer back to Open navigation, and closes the Settings drawer without leaving Settings", { tags: ["SHELL-013"], platforms: ["web"] }, async ({ screen, hui }) => {
  const open = screen.getByRole("button", "Open navigation");
  const close = screen.getByRole("button", { name: "Close navigation", expanded: true });
  const start = screen.getByRole("button", "Start session");
  const menus = [
    { trigger: screen.getByRole("button", "Group options for Team"), item: screen.getByRole("menuitem", "Rename group") },
    { trigger: screen.getByRole("button", "Actions for Grouped"), item: screen.getByRole("menuitem", "Rename…") },
  ];
  const width = hui.picker(screen, "Message width: Comfortable");
  await hui.createSession({ title: "Grouped", group: "Team" });

  for (const orientation of ["portrait", "landscape"] as const) {
    await hui.phoneScreen(orientation);
    await hui.open("/");
    for (const { trigger, item } of menus) {
      await open.tap();
      await expect(close).toBeVisible();
      await trigger.press("Enter");
      await expect(item).toBeVisible();
      await item.press("Escape");
      await expect(item).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(close).toBeVisible();
      await hui.keyboard.down("Escape");
      await hui.keyboard.up("Escape");
      await expect(open).toBeFocused();
      await expect(trigger).toBeHidden();
      await expect.poll(() => hui.reachable(start)).toBe(true);
      expect(new URL(await hui.url()).pathname).toBe("/");
    }

    await hui.open("/settings/appearance");
    await open.tap();
    await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
    await expect.poll(() => hui.reachable(width)).toBe(false);
    await screen.getByTestId("settings-page-link").filter({ hasText: "Diagnostics" }).press("Escape");
    await expect(open).toBeFocused();
    await expect(open).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => hui.reachable(width)).toBe(true);
    await expect(screen.getByTestId("settings-page-title")).toHaveText("Appearance");
    expect(await hui.url()).toMatch(/\/settings\/appearance$/u);
  }
});

test("widening the window with the drawer open closes it and leaves the desktop layout usable", { tags: ["SHELL-014"], platforms: ["web"] }, async ({ screen, hui }) => {
  const start = screen.getByRole("button", "Start session");
  const width = hui.picker(screen, "Message width: Comfortable");

  await hui.phoneScreen();
  await hui.open("/");
  await screen.getByRole("button", "Open navigation").tap();
  await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
  await expect.poll(() => hui.reachable(start)).toBe(false);
  await hui.wideScreen();
  await expect(screen.getByRole("button", "Collapse sidebar")).toBeVisible();
  await expect.poll(() => hui.reachable(start)).toBe(true);
  await hui.phoneScreen();
  await expect(screen.getByRole("button", "Open navigation")).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => hui.reachable(start)).toBe(true);
  await hui.wideScreen();
  await screen.getByLabel("Primary navigation").getByLabel("Usage", { exact: true }).tap();
  await expect(screen.getByTestId("page-title")).toHaveText("Usage");

  await hui.phoneScreen();
  await hui.open("/settings/appearance");
  await screen.getByRole("button", "Open navigation").tap();
  await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
  await expect.poll(() => hui.reachable(width)).toBe(false);
  await hui.wideScreen();
  await expect(screen.getByLabel("Search settings")).toBeVisible();
  await expect.poll(() => hui.reachable(width)).toBe(true);
  await hui.phoneScreen();
  await expect(screen.getByRole("button", "Open navigation")).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => hui.reachable(width)).toBe(true);
  await hui.wideScreen();
  await width.tap();
  await expect(screen.getByTestId("picker-list", { visible: true })).toBeVisible();
});

test("Collapse sidebar hides the auxiliary sidebar beside the rail and Expand sidebar swaps in its spot with focus, below an update notice and clear of the chat title, and a phone has neither", { tags: ["SHELL-015"], platforms: ["web"] }, async ({ screen, hui }) => {
  const collapse = screen.getByRole("button", "Collapse sidebar");
  const expand = screen.getByRole("button", "Expand sidebar");
  const rail = screen.getByLabel("Primary navigation");
  const destination = rail.getByLabel("Usage", { exact: true });
  const search = screen.getByPlaceholder("Search sessions");
  const settled = async (target: typeof collapse) => {
    let last = "";
    await expect.poll(async () => last === (last = JSON.stringify(await target.boundingBox()))).toBe(true);
    return (await target.boundingBox())!;
  };
  const session = await hui.createSession({ title: "A title the expand control must not cover" });

  const check = await hui.intercept("GET", /\/__hui\/update\/check$/u);
  await hui.open(`/sessions/${session.id}`);
  await check.answer(available);
  const notice = screen.getByLabel("HUI update available");
  await expect(notice).toBeVisible();
  const title = screen.getByTestId("session-title", { visible: true });
  await expect(title).toHaveText("A title the expand control must not cover");

  const collapsed = await settled(collapse);
  await collapse.tap();
  await expect(expand).toBeFocused();
  await expect(search).toBeHidden();
  await expect(destination).toBeVisible();
  const heading = await settled(title);
  const restore = await settled(expand);
  expect(Math.abs(restore.x - collapsed.x)).toBeLessThan(collapsed.width);
  expect(Math.abs(restore.y - collapsed.y)).toBeLessThan(collapsed.height);
  const banner = (await notice.boundingBox())!;
  expect(restore.y).toBeGreaterThanOrEqual(banner.y + banner.height);
  expect(restore.x + restore.width <= heading.x || restore.x >= heading.x + heading.width
    || restore.y >= heading.y + heading.height || restore.y + restore.height <= heading.y).toBe(true);

  await expand.press("Enter");
  await expect(collapse).toBeFocused();
  await expect(search).toBeVisible();
  await expect(expand).toBeHidden();

  await hui.phoneScreen();
  await expect(screen.getByRole("button", "Open navigation")).toBeVisible();
  await expect(collapse).toBeHidden();
  await expect(expand).toBeHidden();
});
