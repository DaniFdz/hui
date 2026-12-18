/** Asked in its own chat to watch for reviews, a bot adds its own trigger: its tool writes the hook's URL into the bot's folder instead of into the chat, the panel's Triggers page shows who added it, and the tool never names another bot's triggers (BOT-083). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { hideBotPanel, panelOverview } from "./bot-panel.ts";

type Bot = { id: string; name: string; handle: string };
type Trigger = { id: string; name: string; createdBy?: string; prompt?: string; delivery?: string; cooldownSeconds?: number };

/** A tool call the fixture provider replays: `E2E_CALL:<base64url of { name, input }>`. */
const call = (name: string, input: Record<string, unknown>) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

const makeBot = async (hui: Hui, name: string) =>
  (await hui.api<{ bot: Bot }>("POST", "/__hui/bots", { name, soul: "# Who I am\nA terse fixture bot.\n" })).bot;

test("a bot adds its own trigger from its chat, the answer names the file it wrote and never the URL, the Triggers page says it added it, and its list stays its own", { tags: ["BOT-083"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = await makeBot(hui, "Watcher");
  const other = await makeBot(hui, "Neighbour");
  // Another bot's trigger: the tool of this bot must never see or name it.
  await hui.api("POST", `/__hui/bots/${other.id}/triggers`, { name: "Neighbour pings", prompt: "Look at it.", cooldownSeconds: 0 });
  const triggers = async () => (await hui.api<{ triggers: Trigger[] }>("GET", `/__hui/bots/${bot.id}/triggers`)).triggers;
  const transcript = screen.getByTestId("transcript");
  const answered = transcript.getByText(/^tool answered: /u);
  /** The transcript's whole text, in order: the tool prints multi-line answers, which Markdown draws as several blocks. */
  const said = () => hui.textOf(transcript);
  await hui.open(`/bots/${bot.id}`);

  // A chat turn that adds the trigger: the URL's token goes into the bot's own folder, so the answer names that file
  // and its mode, never the URL or its token.
  await screen.getByLabel("Message").fill(call("triggers", { action: "add", name: "Reviews", prompt: "Look at it.", cooldownSeconds: 0 }));
  await screen.getByRole("button", "Send message").tap();
  await expect(answered.first()).toBeVisible();
  await expect(answered.first()).toContainText('Added the trigger "Reviews"');
  await expect(answered.first()).toContainText("trigger-hooks.json");
  await expect(answered.first()).toContainText("0600");
  const reply = (await answered.first().textContent()) ?? "";
  expect(reply).not.toContain("/__hui/hooks/");
  expect(reply).not.toMatch(/[A-Za-z0-9_-]{43}/u);

  // The next turn lists this bot's own triggers, with the whole id it can name one by, and nothing of the other bot's.
  await screen.getByLabel("Message").fill(call("triggers", { action: "list" }));
  await screen.getByRole("button", "Send message").tap();
  await expect.poll(said).toMatch(/Reviews \(id [0-9a-f-]{36}\)/u);
  expect(await said()).not.toContain("Neighbour pings");

  // The gateway recorded it as the bot's own, with only the fields its tool takes.
  await expect.poll(triggers).toEqual([expect.objectContaining({ name: "Reviews", createdBy: "bot", prompt: "Look at it." })]);

  // The panel's Triggers page draws it, saying the bot added it.
  await panelOverview(screen, bot.name);
  await screen.getByRole("button", "Add trigger").tap();
  await expect(screen.getByRole("region", "Triggers")).toBeVisible();
  const card = screen.getByRole("list", "Triggers").getByRole("listitem").filter({ hasText: "Reviews" });
  await expect(card.getByText("Any event")).toBeVisible();
  await expect(card.getByText(/^Never fired · cooldown none · steers with summaries and links · added by Watcher$/u)).toBeVisible();
  await expect(card.getByText("Look at it.")).toBeVisible();
  await hideBotPanel(screen);
});
