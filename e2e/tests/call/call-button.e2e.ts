/**
 * Call on a bot, and what the chat, its overview and its Settings say about it (CALL-001): with a ChatGPT login the
 * bot's chat header draws no Call and no actions menu of its own — the chat's call entries are its composer's round
 * live-call button and its panel profile's Call — and its overview profile offers Call too; without one the composer's
 * slot and the profile offer no Call, and the bot's Settings tab says *Needs a ChatGPT login* beside its Calls heading,
 * while a login status that could not be read leaves Call out with no such note, since no login was reported missing.
 *
 * The shared gateway holds no ChatGPT login (the launcher seeds one only for the quota checks), so the signed-in half
 * answers `/__hui/calls` from the page: whether a call can run is the gateway's to say, and the entries' rule is the
 * UI's. A call placed here is the surface before it connects: the page is granted no microphone, so the call fails for
 * that reason (CALL-004) — what this test proves is that each entry placed the bot's call.
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { hideBotPanel, panelOverview } from "../bot/bot-panel.ts";

/** What the gateway answers when a ChatGPT login exists. */
const SIGNED_IN = JSON.stringify({
  model: "gpt-live-1-codex",
  voices: ["cove", "arbor", "breeze", "ember", "juniper", "maple", "sol", "spruce", "vale"],
  chatgpt: { signedIn: true, account: { name: "Personal" } },
  active: 0,
  limit: 2,
});

test("a bot's chat and overview profile offer Call with a ChatGPT login and nothing without one, and its Settings tab says what calls need", { tags: ["CALL-001"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Juno", soul: "# Who I am\nA fixture bot.\n" })).bot;
  const header = screen.getByTestId("chat-header");

  await hui.open(`/bots/${bot.id}`);
  // Read the chat before the phone's panel covers it.
  await expect(header).toBeVisible();
  // Whatever a login says, the chat header draws no Call control and no second menu of its own.
  await expect(header.getByRole("button", "Call Juno")).toHaveCount(0);
  await expect(header.getByRole("button", /^Actions for/u)).toHaveCount(0);

  // The composer's round button is always offered; without a login the call it places is the one the gateway refuses.
  await expect(screen.getByRole("button", "Start a live call")).toBeVisible();
  // The overview profile offers no Call without a login.
  const panel = await panelOverview(screen, "Juno");
  await expect(panel.getByRole("button", "Call Juno")).toHaveCount(0);

  // The bot's Settings tab says what a call needs, so the missing entry has a reason.
  await screen.getByRole("button", /^Calls /u).tap();
  await expect(panel.getByLabel("Settings")).toBeVisible();
  await expect(panel.getByRole("heading", "Calls")).toBeVisible();
  await expect(panel.getByText("Needs a ChatGPT login")).toBeVisible();

  // With a login, both places offer the bot's call.
  const signedIn = await hui.answerAll("GET", /\/__hui\/calls$/u, SIGNED_IN);
  await hui.reload();
  await expect(header).toBeVisible();
  // The header still draws no Call of its own: the chat's entries are the composer's and the profile's.
  await expect(header.getByRole("button", "Call Juno")).toHaveCount(0);
  await expect(screen.getByRole("button", "Start a live call")).toBeVisible();
  await panelOverview(screen, "Juno");
  await expect(panel.getByRole("button", "Call Juno")).toBeVisible();
  await expect(panel.getByText("Needs a ChatGPT login")).toHaveCount(0);

  // The composer's round button is the chat's primary call entry, and it places the bot's call.
  await hideBotPanel(screen);
  await screen.getByRole("button", "Start a live call").tap();
  const view = screen.getByLabel("Call with Juno");
  await expect(view).toBeVisible();
  await expect(view.getByText("Call failed")).toBeVisible();
  await view.getByRole("button", "Back to the chat").tap();
  await expect(screen.getByLabel("Call with Juno")).toHaveCount(0);

  // The profile's Call is the same call, placed again after the last one closed.
  await panelOverview(screen, "Juno");
  await panel.getByRole("button", "Call Juno").tap();
  await expect(screen.getByLabel("Call with Juno")).toBeVisible();
  await expect(screen.getByLabel("Call with Juno").getByText("Call failed")).toBeVisible();
  await screen.getByLabel("Call with Juno").getByRole("button", "Back to the chat").tap();
  await expect(screen.getByLabel("Call with Juno")).toHaveCount(0);
  await signedIn.stop();

  // A login status that cannot be read offers no profile Call either, and no note claims a login is missing.
  const unreadable = await hui.answerAll("GET", /\/__hui\/calls$/u, JSON.stringify({ error: "The ChatGPT login could not be read." }), 500);
  await hui.reload();
  await expect(header).toBeVisible();
  await expect(header.getByRole("button", "Call Juno")).toHaveCount(0);
  await panelOverview(screen, "Juno");
  await expect(panel.getByRole("button", "Call Juno")).toHaveCount(0);
  await screen.getByRole("button", /^Calls /u).tap();
  await expect(panel.getByLabel("Settings")).toBeVisible();
  await expect(panel.getByText("Needs a ChatGPT login")).toHaveCount(0);
  await unreadable.stop();
});
