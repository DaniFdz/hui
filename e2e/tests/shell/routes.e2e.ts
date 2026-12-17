/** Home, the rail's destinations, pages and sessions opened by their address, unknown and old addresses, Back and Forward, and leaving Settings (SHELL-001 to SHELL-007). */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

const soul = "# Who I am\nA bot that only answers by address.\n";

/** The open conversation's name: the chat header's title on the wide layout, and on a phone the panel chooser that takes
 * that title's place in the header (SHELL-047). The header is the one control that names the conversation either way. */
const names = (hui: Hui, screen: Screen, title: string) =>
  expect.poll(() => hui.textOf(screen.getByTestId("chat-header"))).toContain(title);

test("Home shows the new-session form with the icon rail, the Agents sidebar and no tabs", { tags: ["SHELL-001"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.createSession({ title: "Not selected" });
  await hui.open("/");
  await hui.sessionList();
  await expect(screen.getByTestId("new-session-composer")).toBeVisible();
  await expect(screen.getByRole("button", "Start session")).toBeVisible();
  await expect(screen.getByLabel(/^Not selected, status idle/u)).toBeVisible();
  await expect(screen.getByTestId("session-title")).toBeHidden();
  const rail = screen.getByLabel("Primary navigation");
  for (const name of ["PI", "Agents", "Bots", "Dashboard", "Connectors", "Usage", "Settings"]) {
    await expect(rail.getByLabel(name, { exact: true })).toBeVisible();
  }
  await expect(rail.getByLabel("Sessions", { exact: true })).toHaveCount(0);
  await expect(rail.getByLabel("Agents", { exact: true })).toHaveAttribute("aria-current", "page");
  await expect(screen.getByRole("tab")).toHaveCount(0);
  const header = screen.getByTestId("sidebar-header");
  await expect(header.getByLabel("Collapse sidebar")).toHaveCount(1);
  await expect(header).toHaveText("Agents");
  await expect(screen.getByPlaceholder("Search sessions")).toBeVisible();
  expect(await hui.url()).toMatch(/:\d+\/$/u);
});

test("the rail opens Dashboard, Connectors and Usage as the current page, Settings on the page last shown, and a reload keeps each", { tags: ["SHELL-002"], platforms: ["web"] }, async ({ screen, hui }) => {
  const heading = screen.getByTestId("page-title");
  const rail = screen.getByLabel("Primary navigation");
  const item = (name: string) => rail.getByLabel(name, { exact: true });
  const settings = item("Settings");
  const settingsTitle = screen.getByTestId("settings-page-title");

  await hui.open("/");
  for (const [name, path] of [["Dashboard", "/dashboard"], ["Connectors", "/connectors"], ["Usage", "/usage"]] as const) {
    await hui.sessionList();
    await item(name).tap();
    if (name === "Dashboard") await expect(screen.getByTestId("dashboard")).toBeVisible();
    else if (name === "Connectors") await expect(screen.getByRole("heading", { name: "Connectors", exact: true })).toBeVisible();
    else await expect(heading).toHaveText(name);
    await expect(item(name)).toHaveAttribute("aria-current", "page");
    expect(await hui.url()).toMatch(new RegExp(`${path}$`, "u"));
    await hui.reload();
    if (name === "Dashboard") await expect(screen.getByTestId("dashboard")).toBeVisible();
    else if (name === "Connectors") await expect(screen.getByRole("heading", { name: "Connectors", exact: true })).toBeVisible();
    else await expect(heading).toHaveText(name);
    await expect(item(name)).toHaveAttribute("aria-current", "page");
    expect(await hui.url()).toMatch(new RegExp(`${path}$`, "u"));
  }
  await expect(item("Connectors")).toHaveAttribute("aria-current", "false");

  await hui.sessionList();
  await settings.tap();
  await expect(settingsTitle).toHaveText("Appearance");
  await expect(item("Settings")).toHaveAttribute("aria-current", "page");
  expect(await hui.url()).toMatch(/\/settings\/appearance$/u);
  await hui.settingsPages();
  await screen.getByTestId("settings-page-link").filter({ hasText: "Diagnostics" }).tap();
  await expect(settingsTitle).toHaveText("Diagnostics");
  await hui.sessionList();
  await item("Usage").tap();
  await expect(heading).toHaveText("Usage");
  expect(await hui.url()).toMatch(/\/usage$/u);
  await hui.sessionList();
  await settings.tap();
  await expect(settingsTitle).toHaveText("Diagnostics");
  await hui.reload();
  await expect(settingsTitle).toHaveText("Diagnostics");
  expect(await hui.url()).toMatch(/\/settings\/diagnostics$/u);
});

test("pages outside the rail open by their address and survive a reload, old addresses are rewritten, and unknown ones land on Home", { tags: ["SHELL-003", "SHELL-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  const heading = screen.getByTestId("page-title");
  for (const [path, name] of [["/activity", "Activity"], ["/logs", "Logs"], ["/about", "About"], ["/cron", "Automations"], ["/skills", "Skills"]] as const) {
    await hui.open(path);
    await expect(heading).toHaveText(name);
    await hui.reload();
    await expect(heading).toHaveText(name);
    expect(await hui.url()).toMatch(new RegExp(`${path}$`, "u"));
  }

  await hui.open("/worktrees");
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Worktrees");
  await expect.poll(() => hui.url()).toMatch(/\/settings\/worktrees$/u);
  await hui.open("/settings/sessions");
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Sessions");
  await expect.poll(() => hui.url()).toMatch(/\/settings\/sessions$/u);

  for (const path of ["/agents", "/approvals", "/channels", "/sessions/one/two", "/settings/no-such-page"]) {
    await hui.open(path);
    await expect(screen.getByRole("button", "Start session")).toBeVisible();
    await expect.poll(() => hui.url()).toMatch(/:\d+\/$/u);
    await expect(heading).toBeHidden();
  }
});

test("a session's address opens its conversation, also after a reload, the Bots destination opens its landing and a bot's its chat, and a deleted session's lands on Home", { tags: ["SHELL-005"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const rail = screen.getByLabel("Primary navigation");
  const session = await hui.createSession({ title: "Opened by address" });
  await hui.prompt(session, "Hello by address");
  const gone = await hui.createSession({ title: "Deleted before opening" });
  await hui.api("DELETE", `/__hui/sessions/${gone.id}`);
  const { bot } = await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Address Bot", title: "Answers by address", soul });

  try {
    await hui.open(`/sessions/${session.id}`);
    await names(hui, screen, "Opened by address");
    await expect(transcript.getByText("Hello by address")).toBeVisible();
    await expect(transcript.getByText("Fixture response.")).toBeVisible();
    await hui.reload();
    await names(hui, screen, "Opened by address");
    await expect(transcript.getByText("Hello by address")).toBeVisible();
    expect(await hui.url()).toMatch(new RegExp(`/sessions/${session.id}$`, "u"));
    await hui.sessionList();
    await expect(rail.getByLabel("Agents", { exact: true })).toHaveAttribute("aria-current", "page");

    await hui.open("/bots");
    await hui.sessionList();
    await expect(rail.getByLabel("Bots", { exact: true })).toHaveAttribute("aria-current", "page");
    await expect(screen.getByPlaceholder("Search bots")).toBeVisible();
    const board = screen.getByTestId("bots-board");
    await expect(board).toBeVisible();
    await expect(board.getByRole("link", { name: /^Open Address Bot's chat, Answers by address: /u })).toHaveAttribute("href", `/bots/${bot.id}`);

    await hui.open(`/bots/${bot.id}`);
    await hui.sessionList();
    await expect(rail.getByLabel("Bots", { exact: true })).toHaveAttribute("aria-current", "page");
    await expect(transcript.getByText("Say hi to Address Bot")).toBeVisible();
    expect(await hui.url()).toMatch(new RegExp(`/bots/${bot.id}$`, "u"));

    await hui.open(`/sessions/${gone.id}`);
    await expect(screen.getByRole("button", "Start session")).toBeVisible();
    await expect.poll(() => hui.url()).toMatch(/:\d+\/$/u);
  } finally {
    await hui.api("DELETE", `/__hui/bots/${bot.id}?permanent=1`);
  }
});

test("Back and Forward return the address and the screen of each page, Settings page and session visited", { tags: ["SHELL-006"], platforms: ["web"] }, async ({ screen, hui }) => {
  const heading = screen.getByTestId("page-title");
  const settingsTitle = screen.getByTestId("settings-page-title");
  const rail = screen.getByLabel("Primary navigation");
  const item = (name: string) => rail.getByLabel(name, { exact: true });
  const session = await hui.createSession({ title: "Visited in history" });
  await hui.prompt(session, "Remember this visit");

  await hui.open("/");
  await expect(screen.getByRole("button", "Start session")).toBeVisible();
  await hui.sessionList();
  await item("Usage").tap();
  await expect(heading).toHaveText("Usage");
  await hui.sessionList();
  await item("Agents").tap();
  await hui.sessionList();
  await screen.getByLabel(/^Visited in history, status idle/u).tap();
  await names(hui, screen, "Visited in history");
  await expect(screen.getByTestId("transcript").getByText("Remember this visit")).toBeVisible();
  await hui.sessionList();
  await item("Settings").tap();
  await expect(settingsTitle).toHaveText("Appearance");
  await hui.settingsPages();
  await screen.getByTestId("settings-page-link").filter({ hasText: "Models" }).tap();
  await expect(settingsTitle).toHaveText("Models");

  const steps: [RegExp, () => Promise<void>][] = [
    [/\/settings\/models$/u, () => expect(settingsTitle).toHaveText("Models")],
    [/\/settings\/appearance$/u, () => expect(settingsTitle).toHaveText("Appearance")],
    [new RegExp(`/sessions/${session.id}$`, "u"), async () => {
      await names(hui, screen, "Visited in history");
      await expect(screen.getByTestId("transcript").getByText("Remember this visit")).toBeVisible();
    }],
    [/\/$/u, () => expect(screen.getByRole("button", "Start session")).toBeVisible()],
    [/\/usage$/u, async () => {
      await expect(heading).toHaveText("Usage");
      await hui.sessionList();
      await expect(item("Usage")).toHaveAttribute("aria-current", "page");
    }],
    [/\/$/u, () => expect(screen.getByRole("button", "Start session")).toBeVisible()],
  ];
  for (const [path, shown] of steps.slice(1)) {
    await hui.back();
    await expect.poll(() => hui.url()).toMatch(path);
    await shown();
  }
  for (const [path, shown] of steps.slice(0, -1).reverse()) {
    await hui.forward();
    await expect.poll(() => hui.url()).toMatch(path);
    await shown();
  }
});

test("Settings is left from the rail, and Back returns to the Settings page it showed", { tags: ["SHELL-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  const heading = screen.getByTestId("page-title");
  const settingsTitle = screen.getByTestId("settings-page-title");
  const settings = screen.getByLabel("Primary navigation").getByLabel("Settings", { exact: true });
  const rail = screen.getByLabel("Primary navigation");
  const home = screen.getByRole("button", "Start session");
  const session = await hui.createSession({ title: "Settings opened here" });

  await hui.open("/usage");
  await expect(heading).toHaveText("Usage");
  await hui.open("/activity");
  await expect(heading).toHaveText("Activity");
  await hui.sessionList();
  await settings.tap();
  await expect(settingsTitle).toHaveText("Appearance");
  await expect(screen.getByRole("button", "Exit Settings")).toHaveCount(0);
  await hui.settingsPages();
  await screen.getByTestId("settings-page-link").filter({ hasText: "Models" }).tap();
  await expect(settingsTitle).toHaveText("Models");
  await hui.sessionList();
  await rail.getByLabel("Usage", { exact: true }).tap();
  await expect(heading).toHaveText("Usage");
  expect(await hui.url()).toMatch(/\/usage$/u);
  await hui.back();
  await expect(settingsTitle).toHaveText("Models");
  expect(await hui.url()).toMatch(/\/settings\/models$/u);

  await hui.open("/settings/models");
  await expect(settingsTitle).toHaveText("Models");
  await hui.settingsPages();
  await rail.getByLabel("Agents", { exact: true }).tap();
  await expect(home).toBeVisible();
  expect(await hui.url()).toMatch(/:\d+\/$/u);
  await hui.back();
  await expect(settingsTitle).toHaveText("Models");
  await expect(screen.getByRole("button", "Exit Settings")).toHaveCount(0);
  await hui.open(`/sessions/${session.id}`);
  await hui.sessionList();
  await settings.tap();
  await expect(settingsTitle).toHaveText("Appearance");
  await hui.sessionList();
  await rail.getByLabel("Agents", { exact: true }).tap();
  await expect(home).toBeVisible();
  await expect.poll(() => hui.url()).toMatch(/:\d+\/$/u);
  await hui.back();
  await expect(settingsTitle).toHaveText("Appearance");
  await hui.back();
  await names(hui, screen, "Settings opened here");
});
