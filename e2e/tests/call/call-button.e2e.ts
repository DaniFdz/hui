/**
 * Call on a bot, and what the chat, its overview and its Settings say about it (CALL-001): with a ChatGPT login the
 * bot's chat header draws no Call of its own — the chat's two entries are its composer's round live-call button and its
 * ⋯ menu's `Call <bot>` — and its overview profile offers Call too; without one the menu and the profile offer no Call,
 * and the bot's Settings tab says *Needs a ChatGPT login* beside its Calls heading, while a login status that could not
 * be read leaves Call out with no such note, since no login was reported missing.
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
  const actions = header.getByRole("button", "Actions for Juno");
  const editItem = screen.getByRole("menuitem", "Edit bot…");
  const callItem = screen.getByRole("menuitem", "Call Juno");

  await hui.open(`/bots/${bot.id}`);
  // Read the chat before the phone's panel covers it.
  await expect(header).toBeVisible();
  // Whatever a login says, the chat header draws no Call control of its own.
  await expect(header.getByRole("button", "Call Juno")).toHaveCount(0);

  // No ChatGPT login: the chat's ⋯ menu draws its other actions and no Call…
  await actions.tap();
  await expect(editItem).toBeVisible();
  await expect(callItem).toHaveCount(0);
  await editItem.press("Escape");
  await expect(editItem).toBeHidden();
  // …and neither does the overview profile.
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
  // The header still draws no Call of its own: its one call entry is the ⋯ menu's, beside the composer's.
  await expect(header.getByRole("button", "Call Juno")).toHaveCount(0);
  await expect(screen.getByRole("button", "Start a live call")).toBeVisible();
  await actions.tap();
  await expect(editItem).toBeVisible();
  await expect(callItem).toHaveCount(1);
  await editItem.press("Escape");
  await expect(editItem).toBeHidden();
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

  // The ⋯ menu's Call is the same call from the header, placed again after the last one closed.
  await actions.tap();
  await callItem.tap();
  await expect(screen.getByLabel("Call with Juno")).toBeVisible();
  await expect(screen.getByLabel("Call with Juno").getByText("Call failed")).toBeVisible();
  await screen.getByLabel("Call with Juno").getByRole("button", "Back to the chat").tap();
  await expect(screen.getByLabel("Call with Juno")).toHaveCount(0);
  await signedIn.stop();

  // A login status that cannot be read offers no call either, and no note claims a login is missing.
  const unreadable = await hui.answerAll("GET", /\/__hui\/calls$/u, JSON.stringify({ error: "The ChatGPT login could not be read." }), 500);
  await hui.reload();
  await expect(header).toBeVisible();
  await expect(header.getByRole("button", "Call Juno")).toHaveCount(0);
  await actions.tap();
  await expect(editItem).toBeVisible();
  await expect(callItem).toHaveCount(0);
  await editItem.press("Escape");
  await expect(editItem).toBeHidden();
  await panelOverview(screen, "Juno");
  await expect(panel.getByRole("button", "Call Juno")).toHaveCount(0);
  await screen.getByRole("button", /^Calls /u).tap();
  await expect(panel.getByLabel("Settings")).toBeVisible();
  await expect(panel.getByText("Needs a ChatGPT login")).toHaveCount(0);
  await unreadable.stop();
});
