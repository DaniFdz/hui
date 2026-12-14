/**
 * The call card's shape and its two voice lanes (CALL-034): the bot's name heads it, the turn row says
 * *Voice call* before a turn starts, both sides' words carry their hints, the caller's and the bot's lanes
 * are named beside the waves, and no latency number is claimed before a reply was measured.
 *
 * The call here is the surface before it connects (`hui.allowMedia()` with the gateway's start held), which
 * is the only call a browser without a ChatGPT login can have. What the waves draw with audio, and the pause
 * they measure, are the call's own samples: `src/lib/voice/live-call.test.ts`,
 * `src/components/call-lanes.test.ts` and `src/views/bots.test.ts` prove them.
 */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** What the gateway answers when a ChatGPT login exists, which is what offers Call at all. */
const SIGNED_IN = JSON.stringify({
  model: "gpt-live-1-codex",
  voices: ["cove", "arbor", "breeze", "ember", "juniper", "maple", "sol", "spruce", "vale"],
  chatgpt: { signedIn: true, account: { name: "Personal" } },
  active: 0,
  limit: 2,
});

async function connecting(hui: Hui, screen: Screen, name: string) {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name, soul: "# Who I am\nA fixture bot.\n" })).bot;
  await hui.open(`/bots/${bot.id}`);
  await hui.allowMedia();
  const start = await hui.intercept("POST", /\/__hui\/bots\/[^/]+\/calls$/u);
  await screen.getByTestId("chat-header").getByRole("button", `Call ${name}`).tap();
  const view = screen.getByLabel(`Call with ${name}`);
  await expect(view).toBeVisible();
  await start.arrived();
  return { start, view };
}

test("the call card names both voices beside their lanes and claims no latency before a reply was measured", { tags: ["CALL-034"], platforms: ["web"] }, async ({ screen, hui }) => {
  const signedIn = await hui.answerAll("GET", /\/__hui\/calls$/u, SIGNED_IN);
  try {
    const { start, view } = await connecting(hui, screen, "Juno");
    // The bot's name heads the card, and the turn row says what this is before a turn has started.
    await expect(view.getByRole("heading", "Juno")).toBeVisible();
    await expect(view.getByText("Voice call")).toBeVisible();
    await expect(view.getByRole("status")).toHaveText("Connecting…");

    // Both sides' lines carry their hints before anything is said.
    await expect(view.getByText("Talk whenever you like; you can interrupt.")).toBeVisible();
    await expect(view.getByText("…", { exact: true })).toBeVisible();

    // Each lane names its voice: the caller's *You* and the bot's own name, once in the lines and once by its wave.
    expect(await view.getByText("You", { exact: true }).count()).toBe(2);
    expect(await view.getByText("Juno", { exact: true }).count()).toBe(3);

    // Nothing has been measured, so no latency number is claimed.
    expect(await view.getByText("voice to voice").count()).toBe(0);
    expect(await view.getByText(/^\d+ ms$/u).count()).toBe(0);

    await start.deliver();
    await expect(view.getByText("Call failed")).toBeVisible();
  } finally {
    await signedIn.stop();
  }
});
