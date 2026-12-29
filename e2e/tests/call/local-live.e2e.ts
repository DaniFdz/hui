/** A local live call needs a utility model and the local speech service, and points at Settings → Voice when the service is unset (CALL-035). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("a live call is blocked without a utility model and shows the speech setup notice when unset", { tags: ["CALL-035"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Live call gate" });
  const settings = await hui.api<Record<string, unknown> & { models: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, models: { ...settings.models, utility: "" } });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByRole("button", { name: "Start a live call" })).toBeDisabled();

  await hui.api("PUT", "/__hui/settings", { ...settings, models: { ...settings.models, utility: "hui-e2e/anthropic/claude-opus-5-5" } });
  await hui.reload();
  const live = screen.getByRole("button", { name: "Start a live call" });
  await expect(live).toBeEnabled();
  await live.tap();
  await expect(screen.getByText("Speech isn't set up yet: accept and download the speech models in Settings → Voice.")).toBeVisible();
  await screen.getByRole("button", { name: "Voice settings" }).tap();
  await expect(screen.getByTestId("settings-page-title")).toHaveText("Voice");
});
