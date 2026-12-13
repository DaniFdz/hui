/** Settings → Tools: At a glance and its jumps (SET-108), the browser tool turned off and on again (SET-052), and codemode turned off under a running script (SET-055). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (name: string, input: unknown, verb: "CALL" | "HOLD" = "CALL") => `E2E_${verb}:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

test("With the browser tool off, new and restarted sessions lose it, running ones are refused and Start is disabled; on offers it again", { tags: ["SET-052"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const browserTool = screen.getByRole("switch", "Browser tool");
  const unavailable = "The browser tool is not available in this session.";
  const reply = async (session: { id: string }, text: string, expected: string, timeout?: number) => {
    await hui.prompt(session, text);
    await hui.open(`/sessions/${session.id}`);
    await expect(transcript.getByText(expected, { exact: false })).toBeVisible({ timeout });
  };
  const running = await hui.createSession({ title: "Running browser" });
  await reply(running, "Hello before", "Hello before");

  await hui.open("/settings/tools");
  const browserCard = screen.getByRole("link", { name: /^Browser: /u });
  await expect(browserTool).toBeChecked();
  await expect(browserCard).toHaveAccessibleName("Browser: On · headless");
  await expect(screen.getByText("Stopped", { exact: true })).toBeVisible();
  await browserTool.press("Space");
  await expect(browserTool).toBeChecked({ checked: false });
  await expect(browserCard).toHaveAccessibleName("Browser: Off");
  await expect(screen.getByText("Stopped", { exact: true })).toBeHidden();
  await expect(screen.getByRole("button", "Start")).toBeDisabled();

  await reply(running, call("browser", { action: "tabs" }), "tool answered: <harness> [error] The browser tool is turned off in HUI Settings → Tools → Browser.");
  await reply(await hui.createSession({ title: "New without browser" }), "E2E_BROWSER", unavailable);
  await hui.restartGateway();
  await hui.open(`/sessions/${running.id}`);
  await expect(transcript.getByText("Hello before")).toBeVisible();
  await screen.getByLabel("Message").fill("E2E_BROWSER restarted");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText(unavailable)).toBeVisible();

  await hui.open("/settings/tools");
  await browserTool.press("Space");
  await expect(browserTool).toBeChecked();
  await expect(browserCard).toHaveAccessibleName("Browser: On · headless");
  await expect(screen.getByRole("button", "Start")).toBeEnabled();
  await reply(await hui.createSession({ title: "New with browser" }), "E2E_BROWSER", "The headless browser rendered: Hello, HUI agent!", 60_000);
});

test("Codemode is on by default; turned off, a running script finishes and the session's next request goes without it", { tags: ["SET-055"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");
  const codemodeTool = screen.getByRole("switch", "Codemode tool");
  const session = await hui.createSession({ title: "Codemode switch" });

  await hui.open("/settings/tools");
  await expect(codemodeTool).toBeChecked();
  expect((await hui.api<{ codemode: { enabled: boolean } }>("GET", "/__hui/settings")).codemode.enabled).toBe(true);

  await hui.prompt(session, call("codemode", { code: 'await tools.fixture_echo({ text: "held" });\nreturn "script finished";' }, "HOLD"));
  await hui.provider.held();
  await hui.flip(codemodeTool);
  await expect(codemodeTool).toBeChecked({ checked: false });
  await expect.poll(async () => (await hui.api<{ codemode: { enabled: boolean } }>("GET", "/__hui/settings")).codemode.enabled).toBe(false);
  await hui.provider.release();
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  await expect(transcript.getByText("tool answered: Script completed", { exact: false })).toBeVisible();
  await expect(transcript.getByText("script finished", { exact: true })).toBeVisible();

  await screen.getByLabel("Message").fill(call("codemode", { code: 'return "second script";' }));
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("tool answered: <harness> [error] Tool codemode is not available </harness>")).toBeVisible();
  await expect(transcript.getByText(/second script/u)).toBeHidden();
});

test("Settings → Tools opens on one card per tool, a card follows its switch and jumps to its section, and the catalog is one link away", { tags: ["SET-108"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/settings/tools");
  const page = screen.getByTestId("settings-page");
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Tools");

  const card = (name: string) => page.getByRole("link", { name });
  await expect(page.getByRole("heading", { name: "At a glance" })).toBeVisible();
  await expect(card("Browser: On · headless")).toBeVisible();
  await expect(card("Screen: Off")).toBeVisible();
  await expect(card("Codemode: On")).toBeVisible();
  await expect(card("Notification tool: Off")).toBeVisible();
  await expect(card("Question timeout: Off")).toBeVisible();
  await expect(card("VS Code: Automatic")).toBeVisible();

  const codemode = page.getByRole("switch", "Codemode tool");
  await expect(codemode).toBeChecked();
  await codemode.press("Space");
  await expect(codemode).toBeChecked({ checked: false });
  await expect(card("Codemode: Off")).toBeVisible();
  await codemode.press("Space");
  await expect(codemode).toBeChecked();
  await expect(card("Codemode: On")).toBeVisible();

  await card("Question timeout: Off").tap();
  await expect(page.getByRole("heading", { name: "Questions", level: 2 })).toBeFocused();

  await expect(page.getByRole("heading", { name: /^Shipped tools/u })).toHaveCount(0);
  await expect(page.getByLabel("Search tools")).toHaveCount(0);
  await page.getByRole("link", { name: "Tool catalog" }).tap();
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Tool catalog");
  await expect(page.getByRole("heading", { name: /^Shipped tools · /u })).toBeVisible();
});
