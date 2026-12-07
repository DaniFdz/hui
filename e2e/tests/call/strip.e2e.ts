/**
 * The call's strip (CALL-031): a running call, minimized, keeps the bot's face, the call's status and the newest words
 * in sight above a chat the operator can still read and type in.
 *
 * The gateway's start is held, so the call keeps the surface it has before it connects — the fake microphone answers and
 * no GPT-Live session is needed — which is what this outcome is about: the strip's two lines, the band it takes, and
 * the way back to the full view. A headless engine carries no audio, so no shared test can prove a live caption's text:
 * `src/views/bot-voice.test.ts` proves the newest words with a scripted platform, and CALL-005 keeps live captions on the
 * backlog. A test that opens the microphone stays off the phone's required list (`e2e/fixtures/hui.ts`, `allowMedia`).
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** What the gateway answers when a ChatGPT login exists, which is what offers Call at all. */
const SIGNED_IN = JSON.stringify({
  model: "gpt-live-1-codex",
  voices: ["cove", "arbor", "breeze", "ember", "juniper", "maple", "sol", "spruce", "vale"],
  chatgpt: { signedIn: true, account: { name: "Personal" } },
  active: 0,
  limit: 2,
});

test("The minimized call is a strip with the bot's face, status, timer and newest words over a chat that stays usable", { tags: ["CALL-031"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Juno", soul: "# Who I am\nA fixture bot.\n" })).bot;
  const signedIn = await hui.answerAll("GET", /\/__hui\/calls$/u, SIGNED_IN);
  const header = screen.getByTestId("chat-header");
  const smaller = async (size: string) => (await hui.faces()).filter((face) => face.size === size).length;
  try {
    await hui.open(`/bots/${bot.id}`);
    // The fake microphone answers, so the call opens and waits on the gateway instead of failing on the microphone.
    await hui.allowMedia();
    // The strip's timer is read on the app's own clock, so both sides of a minute are asserted instead of waited out.
    await hui.controllableClock();
    const start = await hui.intercept("POST", /\/__hui\/bots\/[^/]+\/calls$/u);
    await screen.getByRole("button", "Start a live call").tap();
    await start.arrived();

    await screen.getByLabel("Call with Juno").getByRole("button", "Minimize the call").tap();
    const strip = screen.getByLabel("Call with Juno, minimized");
    await expect(strip).toBeVisible();
    // Its first line: the bot's face, its name, the call's status and the timer.
    await expect.poll(async () => await smaller("xl")).toBe(0);
    await expect.poll(async () => await smaller("sm")).toBeGreaterThan(0);
    await expect(strip.getByText("Juno")).toBeVisible();
    await expect(strip.getByText("Connecting…")).toBeVisible();
    await expect(strip.getByText("0:00", { exact: true })).toBeVisible();
    await expect(strip.getByRole("button", "Mute microphone")).toBeVisible();
    await expect(strip.getByRole("button", "Hang up")).toBeVisible();
    // Its second line: before anything is said, the strip says how to start talking.
    await expect(strip.getByText("Talk whenever you like; you can interrupt.")).toBeVisible();

    // The strip takes a band of its own, so the chat under it is usable rather than covered.
    const band = (await strip.boundingBox())!;
    const below = (await header.boundingBox())!;
    expect(below.y).toBeGreaterThanOrEqual(band.y + band.height);
    const composer = screen.getByLabel("Message");
    // The draft's source: the form field keeps it while the visible editor draws the Slack markers away.
    const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
    await composer.fill("A note while the call runs");
    await expect(wire).toHaveValue("A note while the call runs");
    // The call goes on while it is minimized: the strip's timer counts a minute and five seconds.
    await hui.advanceClock(65_000);
    await expect(strip.getByText("1:05", { exact: true })).toBeVisible();

    // The start this test held is the real one: let through while the strip is up, it fails on the fixture's missing
    // ChatGPT login, and the strip's second line says why instead of inviting a conversation.
    await start.deliver();
    await expect(strip.getByText("Call failed")).toBeVisible();
    await expect(strip.getByText("Sign in to ChatGPT in Settings → Models → OpenAI → ChatGPT account to call bots with GPT-Live.")).toBeVisible();
    await expect(strip.getByText("Talk whenever you like; you can interrupt.")).toHaveCount(0);
    // A call that failed offers no microphone to mute; Hang up stays, and it dismisses the call.
    await expect(strip.getByRole("button", "Mute microphone")).toHaveCount(0);
    await expect(strip.getByRole("button", "Hang up")).toBeVisible();

    // Return opens the full view, where both sides' captions are, and the strip goes.
    await strip.getByRole("button", "Return to the call with Juno").tap();
    const view = screen.getByLabel("Call with Juno");
    await expect(view).toBeVisible();
    await expect(screen.getByLabel("Call with Juno, minimized")).toHaveCount(0);
    await expect(view.getByText("Talk whenever you like; you can interrupt.")).toBeVisible();
    await expect(view.getByLabel("Call time 1:05")).toBeVisible();
    await expect(view.getByText("Call failed")).toBeVisible();
    await view.getByRole("button", "Back to the chat").tap();
    await expect(screen.getByLabel("Call with Juno")).toHaveCount(0);
  } finally {
    await signedIn.stop();
  }
});
