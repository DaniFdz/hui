/**
 * The composer's microphone (CHAT-101): holding Dictate records, letting go sends the recording through the gateway to
 * the fixture provider and puts its text in the draft at the caret, and nothing is ever sent. Escape drops a dictation,
 * a failure says so and keeps the draft, and a gateway with no provider disables the microphone with its reason.
 *
 * Only the capture device is not real: the web target's Chromium records Chromium's own fake microphone
 * (`web-browser.ts`), granted with `hui.allowMedia()`. The gateway route, the provider's multipart upload and the
 * composer are the shipped ones. The page clock is frozen so a hold lasts as long as a test says: a press under a third
 * of a second is a tap, and no test waits on the wall clock.
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { DICTATION_FIXTURE_TEXT } from "../../fixtures/dictation-fixture.mjs";

const TRANSCRIPTIONS = /\/__hui\/transcriptions$/u;
/** Longer than the third of a second under which a press is only a tap. */
const A_REAL_HOLD_MS = 1_000;

/** How many transcriptions the fixture provider has been asked for, which is what a dropped recording never adds to. */
async function providerRequests(providerUrl: string): Promise<number> {
  const response = await fetch(`${providerUrl}/control/dictation`);
  return ((await response.json()) as { requests: number }).requests;
}

test("holding the microphone records, letting go puts the transcript at the caret, and nothing is sent", { tags: ["CHAT-101"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message", { visible: true });
  // The draft's source: the form field takes the transcript; the visible editor draws the Slack markers away.
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const dictate = screen.getByRole("button", "Dictate", { visible: true });
  const status = screen.getByTestId("dictation-status");
  const send = screen.getByRole("button", "Send message", { visible: true });
  const transcript = screen.getByTestId("transcript", { visible: true });

  const session = await hui.createSession({ title: "Dictated prompt" });
  await hui.allowMedia();
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.controllableClock();
  await message.fill("Please");
  await expect(dictate).toBeEnabled();
  const before = await providerRequests(hui.provider.url);

  const held = await hui.holdOpen(dictate);
  await expect(screen.getByRole("button", "Stop dictation", { visible: true })).toBeVisible();
  await expect(status).toHaveText("Recording… release to transcribe");
  await hui.advanceClock(A_REAL_HOLD_MS);
  await held.release();

  // The recording becomes text beside what was typed, with the space that keeps the words apart.
  await expect(wire).toHaveValue(`Please ${DICTATION_FIXTURE_TEXT}`);
  await expect(dictate).toBeVisible();
  await expect(status).toHaveText("");
  await expect(send).toBeEnabled();
  expect(await providerRequests(hui.provider.url)).toBe(before + 1);
  // Dictating is typing: nothing was sent, so there is no user message and no reply.
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toHaveCount(0);
  await expect(transcript.getByText(DICTATION_FIXTURE_TEXT)).toHaveCount(0);
});

test("Escape drops a recording under way: nothing is transcribed and the draft stays as it was", { tags: ["CHAT-101"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message", { visible: true });
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const dictate = screen.getByRole("button", "Dictate", { visible: true });
  const status = screen.getByTestId("dictation-status");

  const session = await hui.createSession({ title: "Cancelled dictation" });
  await hui.allowMedia();
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.controllableClock();
  await message.fill("Keep this");
  const before = await providerRequests(hui.provider.url);

  const held = await hui.holdOpen(dictate);
  await expect(status).toHaveText("Recording… release to transcribe");
  await hui.advanceClock(A_REAL_HOLD_MS);
  await message.press("Escape");
  await expect(status).toHaveText("");
  await expect(dictate).toBeVisible();
  // Letting go of a hold Escape already ended starts nothing.
  await held.release();
  await expect(dictate).toBeEnabled();
  await expect(wire).toHaveValue("Keep this");
  expect(await providerRequests(hui.provider.url)).toBe(before);
});

test("a transcription the gateway refuses says so in the composer and keeps the draft", { tags: ["CHAT-101"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message", { visible: true });
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const dictate = screen.getByRole("button", "Dictate", { visible: true });
  const status = screen.getByTestId("dictation-status");

  const session = await hui.createSession({ title: "Refused dictation" });
  await hui.allowMedia();
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.controllableClock();
  await message.fill("Still here");
  const refused = await hui.intercept("POST", TRANSCRIPTIONS);

  const held = await hui.holdOpen(dictate);
  await expect(status).toHaveText("Recording… release to transcribe");
  await hui.advanceClock(A_REAL_HOLD_MS);
  await held.release();
  await refused.arrived();
  await expect(screen.getByRole("button", "Transcribing")).toBeDisabled();
  await expect(status).toHaveText("Transcribing…");
  await refused.reject(502, "The provider could not transcribe that recording.");

  await expect(status).toHaveText("The provider could not transcribe that recording.");
  await expect(wire).toHaveValue("Still here");
  // The microphone is ready for another try.
  await expect(dictate).toBeEnabled();
});

test("without a provider that can transcribe, the microphone is disabled and its tooltip says why", { tags: ["CHAT-101"], platforms: ["web"] }, async ({ screen, hui }) => {
  const reason = "No provider can transcribe. Set one up in Settings → Models.";
  const unavailable = await hui.answerAll("GET", TRANSCRIPTIONS, JSON.stringify({ available: false, reason, maxBytes: 2_097_152, languages: [] }));
  const session = await hui.createSession({ title: "No dictation" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  const dictate = screen.getByRole("button", "Dictate", { visible: true });
  await expect(dictate).toBeDisabled();
  await hui.peek(dictate);
  await expect(screen.getByRole("tooltip")).toHaveText(reason);
  await unavailable.stop();
});
