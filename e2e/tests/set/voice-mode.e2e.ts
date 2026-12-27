/** Settings → Voice shows the speech service's setup state and saves voice preferences; a session's microphone points there when the service is not set up (SET-111). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("Settings → Voice shows the speech service's setup state and saves voice preferences", { tags: ["SET-111"] }, async ({ screen, hui }) => {
  await hui.open("/settings/voice");
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Voice");
  const page = () => screen.getByTestId("settings-page");
  await expect(page().getByText("Not set up", { exact: true })).toBeVisible();
  await expect(page().getByText(/The voices are Supertonic 3 by Supertone/)).toBeVisible();
  await expect(page().getByRole("button", "Accept and download 1.1 GB")).toBeVisible();
  await expect(page().getByRole("button", "Play voice")).toBeDisabled();

  await hui.picker(page(), "Speed: 1.05×").tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText("1.25×", { exact: true }).tap();
  await expect(hui.picker(page(), "Speed: 1.25×")).toBeVisible();
  await hui.picker(page(), "Pause before sending: 0.8 s").tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText("1.2 s", { exact: true }).tap();
  await expect.poll(async () => (await hui.api<{ voice: { speed: number; pause: number } }>("GET", "/__hui/settings")).voice)
    .toMatchObject({ speed: 1.25, pause: 1.2 });

  await hui.reload();
  await expect(hui.picker(screen.getByTestId("settings-page"), "Speed: 1.25×")).toBeVisible();
  await expect(hui.picker(screen.getByTestId("settings-page"), "Pause before sending: 1.2 s")).toBeVisible();

  const session = await hui.createSession({ title: "Voice entry" });
  await hui.open(`/sessions/${session.id}`);
  await screen.getByRole("button", "Turn voice mode on").tap();
  await expect(screen.getByText("Voice mode isn't set up yet: accept and download the speech models in Settings → Voice.")).toBeVisible();
  await screen.getByRole("button", "Voice settings").tap();
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Voice");
  await expect(screen.getByTestId("settings-page").getByText("Not set up", { exact: true })).toBeVisible();
});
