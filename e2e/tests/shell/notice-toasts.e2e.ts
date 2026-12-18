/** A run that retries after a provider error narrates it in a warning toast that closes when the run ends in an error card (SHELL-027). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("a retrying run warns until its error card", { tags: ["SHELL-027"], platforms: ["web"] }, async ({ screen, hui }) => {
  const settings = await hui.api<{ models: Record<string, string> }>("GET", "/__hui/settings");
  const message = screen.getByLabel("Message");
  const retryToast = screen.getByText(/^Retrying after a provider error \(attempt 1\): /u);
  const failed = screen.getByRole("button", "Copy error");

  await hui.api("PUT", "/__hui/settings", { ...settings, models: { primary: "hui-e2e/fixture", fallback: "", utility: "hui-e2e/fixture" } });
  const retrying = await hui.createSession({ title: "Retry the provider" });
  await hui.open(`/sessions/${retrying.id}`);
  await message.fill("E2E_ERROR");
  await screen.getByRole("button", "Send message").tap();
  await expect(retryToast).toBeVisible();
  await expect(failed).toBeVisible({ timeout: 60_000 });
  await expect(retryToast).toBeHidden();
});
