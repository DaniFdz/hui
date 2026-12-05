/**
 * A live call from a normal conversation's composer (CALL-033): beside the dictation microphone, the primary round
 * button starts a live call with the conversation — not with a bot — and the call it places is the one a bot's chat
 * already draws: the same full view, the same minimized strip, the same controls and the same sentence when it fails.
 *
 * The gateway's start is held, so the call keeps the surface it has before it connects; the browser engine carries no
 * audio and no GPT-Live session, so what this cannot prove is a real conversation. `src/hui-app.test.ts` proves what a
 * send does while a call hears it, and CALL-033's entry keeps the phone on the backlog for the microphone's reason.
 */
import assert from "node:assert/strict";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** WCAG relative contrast between two resolved colours, either `rgb()/rgba()` or `color(srgb …)`. */
function contrast(a: string, b: string): number {
  const channels = (value: string) => {
    const numbers = (value.match(/[\d.]+/gu) ?? []).map(Number);
    return value.startsWith("color(") ? numbers.slice(0, 3).map((part) => part * 255) : numbers;
  };
  const luminance = (value: string) => {
    const [r, g, bl] = channels(value).slice(0, 3).map((part) => {
      const channel = part / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [first, second] = [luminance(a), luminance(b)];
  return Math.round(((Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)) * 100) / 100;
}

test("A normal conversation's composer places the live call, draws the same view and strip, and says why it failed", { tags: ["CALL-033"], platforms: ["web"] }, async ({ screen, hui }) => {
  const created = await hui.createSession({ title: "Fix the parser" });
  await hui.open(`/sessions/${created.id}`);
  await hui.allowMedia();
  await hui.controllableClock();
  // The chat is drawn before its composer acts: the header belongs to a loaded session, not to the boot screen.
  await expect(screen.getByTestId("chat-header")).toBeVisible();
  await expect(screen.getByRole("combobox", { name: "Message" })).toBeVisible();

  // Both controls sit in the composer's action row: the microphone, and the conversation's call as the primary one.
  const dictate = screen.getByTestId("dictate-button");
  await expect(dictate).toBeVisible();
  const live = screen.getByTestId("live-voice-button");
  await expect(live).toBeVisible();
  await expect(live).toHaveAttribute("aria-label", "Start a live call");
  // Its own pair, not the composer chrome's: --bg on --text, the page's strongest. The composer's base rule paints an
  // input button's icon at a 65% secondary mix, which on this fill measured about 2:1; the ratio is what must hold.
  const iconColor = await hui.styleOf('[data-testid="live-voice-button"]', "color");
  const fillColor = await hui.styleOf('[data-testid="live-voice-button"]', "background-color");
  assert.ok(contrast(iconColor, fillColor) >= 4.5, `the conversation control's icon on its fill reads ${contrast(iconColor, fillColor)}:1 (${iconColor} on ${fillColor})`);

  const start = await hui.intercept("POST", /\/__hui\/sessions\/[^/]+\/live$/u);
  await live.tap();
  await start.arrived();
  // The offer that reached the gateway is this conversation's, and it is an audio offer with HUI's data channel.
  const request = start.request();
  expect(request.url).toContain(`/__hui/sessions/${created.id}/live`);
  const offer = JSON.parse(request.body) as { sdp?: string };
  expect(offer.sdp).toContain("m=audio ");
  expect(offer.sdp).toContain("webrtc-datachannel");

  // The call a bot's chat draws, over this conversation: its own title as the name, the timer, the privacy line.
  const view = screen.getByLabel("Call with Fix the parser");
  await expect(view).toBeVisible();
  await expect(view.getByText("Voice call")).toBeVisible();
  await expect(view.getByRole("status")).toHaveText("Connecting…");
  await expect(view.getByLabel("Call time 0:00")).toBeVisible();
  await expect(view.getByText(/GPT-Live through your ChatGPT account/u)).toBeVisible();

  // The same minimized strip, with the conversation's title and the newest words it has.
  await view.getByRole("button", "Minimize the call").tap();
  const strip = screen.getByLabel("Call with Fix the parser, minimized");
  await expect(strip).toBeVisible();
  await expect(strip.getByText("Fix the parser")).toBeVisible();
  await expect(strip.getByText("Connecting…")).toBeVisible();
  await expect(strip.getByText("Talk whenever you like; you can interrupt.")).toBeVisible();
  // The chat under it stays usable, and the composer still offers the call it can return to.
  await screen.getByRole("combobox", { name: "Message" }).fill("A note while the call is placed");
  await expect(screen.getByRole("combobox", { name: "Message" })).toHaveValue("A note while the call is placed");
  await expect(screen.getByTestId("live-voice-button")).toHaveAttribute("aria-label", "Return to the live call");

  // Back in the full view, the held start is refused: no ChatGPT login, and the strip's own sentence says so.
  await strip.getByRole("button", "Return to the call with Fix the parser").tap();
  await expect(screen.getByLabel("Call with Fix the parser")).toBeVisible();
  await start.deliver();
  await expect(screen.getByLabel("Call with Fix the parser").getByText("Call failed")).toBeVisible();
  await expect(screen.getByLabel("Call with Fix the parser").getByText("Sign in to ChatGPT in Settings → Models → OpenAI → ChatGPT account to call bots with GPT-Live.")).toBeVisible();

  // Closing it leaves the conversation as it was, with the button ready to place another call.
  await screen.getByLabel("Call with Fix the parser").getByRole("button", "Back to the chat").tap();
  await expect(screen.getByLabel("Call with Fix the parser")).toHaveCount(0);
  await expect(screen.getByTestId("live-voice-button")).toHaveAttribute("aria-label", "Start a live call");
});
