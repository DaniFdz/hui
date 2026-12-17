/** On a phone the navigation drawer spends its width on the session names and keeps one trailing control per row, a drag from the chat's left edge pulls it open, and choosing Agents or Bots on the rail swaps its side list with the drawer still open (SHELL-011, SHELL-054, SHELL-055). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("a phone drawer gives a session row its name and one actions menu", { tags: ["SHELL-054"], platforms: ["web"] }, async ({ screen, hui }) => {
  const title = "Improve the phone drawer";
  await hui.createSession({ title });
  const phone = await hui.phoneScreen();
  await hui.open("/");
  await screen.getByRole("button", "Open navigation").tap();

  const drawer = screen.getByTestId("shell-sidebar");
  const row = screen.getByTestId("session-row").filter({ hasText: title });
  await expect(row).toHaveCount(1);
  const drawerWidth = (await drawer.boundingBox())!.width;
  expect(drawerWidth).toBeGreaterThan(phone.width * 0.5);
  expect(drawerWidth).toBeLessThanOrEqual(300);
  // The name gets most of the row instead of sharing it with two controls.
  await expect.poll(async () => Math.round((await row.getByTestId("session-row-title").boundingBox())!.width)).toBeGreaterThan(Math.round(drawerWidth * 0.55));
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(row.getByRole("button", "Pin session")).toBeHidden();
  expect(await hui.overflowsSideways()).toBe(false);
  await hui.sessionMenu(title);
  await expect(screen.getByText("Pin session", { visible: true })).toBeVisible();
});

test("a drag from a chat's left edge pulls the navigation drawer open, while a short or vertical drag leaves it closed", { tags: ["SHELL-055"], platforms: ["web"] }, async ({ screen, hui }) => {
  const phone = await hui.phoneScreen();
  await hui.open("/");
  const open = screen.getByRole("button", "Open navigation");
  const close = screen.getByRole("button", { name: "Close navigation", expanded: true });
  const sessions = screen.getByTestId("nav-item").filter({ hasText: "Usage" });
  const drawer = screen.getByTestId("shell-sidebar");
  await expect(open).toBeVisible();
  await expect(sessions).toBeHidden();

  // A short, slow drag springs back.
  await screen.swipe({ from: { x: 4, y: phone.height / 2 }, to: { x: 90, y: phone.height / 2 }, duration: 500 });
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(sessions).toBeHidden();

  // A vertical drag from the same edge leaves the drawer closed.
  await screen.swipe({ from: { x: 4, y: 240 }, to: { x: 8, y: 60 }, duration: 400 });
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(sessions).toBeHidden();

  // A drag past a third of the drawer opens it.
  await screen.swipe({ from: { x: 4, y: phone.height / 2 }, to: { x: 300, y: phone.height / 2 }, duration: 500 });
  await expect(close).toBeVisible();
  await expect(sessions).toBeVisible();
  expect(Math.round((await drawer.boundingBox())!.width)).toBeLessThanOrEqual(320);

  // Tapping outside closes it.
  await screen.tapAt({ x: phone.width - 12, y: phone.height / 2 });
  await expect(open).toBeFocused();
  await expect(open).toHaveAttribute("aria-expanded", "false");
});

test("a phone keeps the navigation drawer open when the rail swaps its side list under a chat's own toggle", { tags: ["SHELL-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  const title = "Swap the side list";
  const session = await hui.createSession({ title });
  await hui.phoneScreen();
  await hui.open(`/sessions/${session.id}`);
  // The chat draws the leading Open navigation toggle in its own header, and the topbar toggle stays hidden under it.
  await screen.getByTestId("chat-header").getByRole("button", "Open navigation").tap();
  const rail = screen.getByLabel("Primary navigation");
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
  // Agents keeps view home (the chat was home too), so only the drawer's own state tells the fresh topbar toggle
  // and main that the drawer is still open.
  await rail.getByLabel("Agents", { exact: true }).tap();
  await expect.poll(() => hui.url()).toMatch(/:\d+\/$/u);
  const close = screen.getByRole("button", { name: "Close navigation", expanded: true });
  await expect(close).toBeVisible();
  await expect(close).toHaveAttribute("aria-expanded", "true");
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
});

test("a phone drawer closed on the Bots board leaves no stale Close navigation on the topbar toggle the next route shows", { tags: ["SHELL-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  const phone = await hui.phoneScreen();
  await hui.open("/");
  // On the empty home route only the topbar toggle is in the shell: it opens the drawer.
  const open = screen.getByRole("button", "Open navigation");
  await expect(open).toBeVisible();
  await open.tap();
  const rail = screen.getByLabel("Primary navigation");
  await rail.getByLabel("Bots", { exact: true }).tap();
  await expect.poll(() => hui.url()).toMatch(/\/bots$/u);
  // The board draws its own toggle and the drawer stays open: both toggles must read open.
  await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
  await expect(screen.getByTestId("shell-sidebar")).toBeVisible();

  // Tapping outside closes the drawer on the board, returning focus to its toggle and closing both toggles.
  await screen.tapAt({ x: phone.width - 12, y: phone.height / 2 });
  await expect(open).toBeFocused();
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(screen.getByRole("button", { name: "Close navigation" })).toHaveCount(0);

  // The rail's Settings entry swaps in a route whose topbar toggle is the visible one: it must say Open navigation.
  await open.tap();
  await expect(screen.getByRole("button", { name: "Close navigation", expanded: true })).toBeVisible();
  await rail.getByLabel("Settings", { exact: true }).tap();
  await expect.poll(() => hui.url()).toMatch(/\/settings\/appearance$/u);
  const topbarOpen = screen.getByRole("button", "Open navigation");
  await expect(topbarOpen).toBeVisible();
  await expect(topbarOpen).toHaveAttribute("aria-expanded", "false");
  await expect(screen.getByRole("button", { name: "Close navigation" })).toHaveCount(0);
  await expect(screen.getByTestId("shell-sidebar")).toBeHidden();
});
