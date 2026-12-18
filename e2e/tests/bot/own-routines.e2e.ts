/** Asked to check something on a schedule, a bot adds its own temporary routine, the Routines page and Automations show who made it and its limits, its own turn removes it, its "Manage its own routines" switch gates it, and a script routine is added the same way (BOT-043). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { hideBotPanel, panelOverview, showBotPanel } from "./bot-panel.ts";

type Task = { id: string; name: string; sessionId: string; kind?: string; script?: string; until?: string; runsLeft?: number; createdBy?: { kind: string; handle?: string } };

/** Tool call the fixture provider replays: `E2E_CALL:<base64url of { name, input }>`. */
const call = (name: string, input: Record<string, unknown>) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

const makeBot = async (hui: Hui) =>
  (await hui.api<{ bot: { id: string; name: string; handle: string; sessionId: string } }>("POST", "/__hui/bots", { name: "Clerk", soul: "# Who I am\nA terse fixture bot.\n" })).bot;

test("Asked to check something on a schedule, a bot adds a temporary routine that both pages show with who made it and its limits, its own turn removes it, and turning its routines switch off stops it adding another", { tags: ["BOT-043"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = await makeBot(hui);
  const tasks = async () => (await hui.api<{ tasks: Task[] }>("GET", "/__hui/automation")).tasks.filter((task) => task.sessionId === bot.sessionId);
  const transcript = screen.getByTestId("transcript");
  await hui.open(`/bots/${bot.id}`);

  await showBotPanel(screen, bot.name);
  await screen.getByText("Tools & skills", { exact: true }).tap();
  await expect(screen.getByRole("switch", "Manage its own routines (routines)")).toBeChecked();
  const catalog = (await hui.api<{ tools: { name: string; powerful?: boolean }[] }>("GET", `/__hui/bots/${bot.id}/catalog`)).tools;
  expect(catalog.find((tool) => tool.name === "routines")).toEqual(expect.objectContaining({ powerful: false }));
  await expect(screen.getByText("Powerful", { exact: true })).toHaveCount(catalog.filter((tool) => tool.powerful).length);

  await screen.getByRole("button", `Back to ${bot.name}`).tap();
  await hideBotPanel(screen);
  await screen.getByLabel("Message").fill("E2E_ROUTINE_ADD check whether PR #82 is green every 5 minutes until it is");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText(/^routines answered: /u)).toBeVisible();
  const addCall = transcript.getByRole("button", /^Used routines/u);
  if (!(await addCall.isVisible())) await transcript.getByTestId("activity-trail").tap();
  await expect(addCall).toBeVisible();
  await expect.poll(async () => (await tasks()).map((task) => task.name)).toEqual(["Watch #82"]);
  const routine = (await tasks())[0]!;
  expect(routine.createdBy).toEqual(expect.objectContaining({ kind: "bot", handle: bot.handle }));
  expect(routine.runsLeft).toBe(3);
  expect(Date.parse(routine.until!)).toBeGreaterThan(Date.now());

  await panelOverview(screen, bot.name);
  await screen.getByRole("button", "Add routine").tap();
  const facts = screen.getByLabel("About Watch #82");
  await expect(facts.getByText(`made by @${bot.handle}`)).toBeVisible();
  await expect(facts.getByText(/^until /u)).toBeVisible();
  await expect(facts.getByText("3 runs left")).toBeVisible();

  await hui.open("/cron");
  await expect(screen.getByTestId("page-title")).toHaveText("Automations");
  const automationRow = screen.getByRole("button", "Edit Watch #82");
  await expect(automationRow.getByText(`made by @${bot.handle}`)).toBeVisible();
  await expect(automationRow.getByText(/^until /u)).toBeVisible();
  await expect(automationRow.getByText("3 runs left")).toBeVisible();

  await hui.open(`/bots/${bot.id}`);
  await panelOverview(screen, bot.name);
  await screen.getByRole("button", "Add routine").tap();
  await expect(facts).toBeVisible();
  await screen.getByRole("button", "Run now: Watch #82").tap();
  await expect(screen.getByText(/^No routines yet\./u)).toBeVisible();
  await expect.poll(async () => await tasks()).toEqual([]);
  await expect(screen.getByRole("button", "Delete Watch #82")).toBeHidden();

  await hui.open("/cron");
  await expect(screen.getByRole("button", "Edit Watch #82")).toBeHidden();

  await hui.open(`/bots/${bot.id}`);
  await panelOverview(screen, bot.name);
  await screen.getByText("Tools & skills", { exact: true }).tap();
  await hui.flip(screen.getByRole("switch", "Manage its own routines (routines)"));
  await expect(screen.getByRole("switch", "Manage its own routines (routines)")).toBeChecked({ checked: false });
  await expect.poll(async () => (await hui.api<{ bot: { disabledTools?: string[] } }>("GET", `/__hui/bots/${bot.id}`)).bot.disabledTools).toEqual(["routines"]);

  await hideBotPanel(screen);
  await screen.getByLabel("Message").fill("E2E_ROUTINE_ADD check whether PR #82 is green every 5 minutes again");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText(/^routines answered: /u)).toHaveCount(3);
  expect((await transcript.getByText(/^routines answered: /u).allTextContents()).at(-1)).not.toContain("Added the routine");
  expect(await tasks()).toEqual([]);

  // Turned back on, the same tool adds a script routine: what HUI keeps is a script task with that body, and the list
  // the tool prints beside it previews the script.
  const script = 'await hui.prompt("Check the nightly fixture and report back.");';
  const answered = transcript.getByText(/^tool answered: /u);
  await panelOverview(screen, bot.name);
  await screen.getByText("Tools & skills", { exact: true }).tap();
  await hui.flip(screen.getByRole("switch", "Manage its own routines (routines)"));
  await expect(screen.getByRole("switch", "Manage its own routines (routines)")).toBeChecked();
  await hideBotPanel(screen);
  await screen.getByLabel("Message").fill(call("routines", { action: "add", name: "Nightly check", kind: "script", script, every: "1d" }));
  await screen.getByRole("button", "Send message").tap();
  await expect(answered.first()).toBeVisible();
  await expect(answered.first()).toContainText('Added the routine "Nightly check"');
  const added = async () => (await tasks()).find((task) => task.name === "Nightly check");
  await expect.poll(async () => (await added())?.kind).toBe("script");
  expect((await added())?.script).toBe(script);
  expect((await added())?.createdBy).toEqual(expect.objectContaining({ kind: "bot", handle: bot.handle }));

  // The tool's own list previews the script beside the routine it prints.
  await screen.getByLabel("Message").fill(call("routines", { action: "list" }));
  await screen.getByRole("button", "Send message").tap();
  await expect.poll(() => hui.textOf(transcript)).toContain(`Script: ${script}`);
});
