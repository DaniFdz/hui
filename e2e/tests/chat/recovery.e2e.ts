/** Quota exhaustion pauses an interactive Durable session without polluting context and offers a 1-click sticky fallback switch, details, and auto-resume (CHAT-105). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("quota exhaustion pauses cleanly with recovery details, auto-resume and 1-click prompt-free fallback switch", { tags: ["CHAT-105"] }, async ({ screen, hui }) => {
  const settings = await hui.api<{ models: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", {
    ...settings,
    models: { ...settings.models, primary: "hui-e2e/fixture", fallbacks: ["hui-e2e/anthropic/claude-opus-5-5"] },
  });

  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");
  const session = await hui.createSession({ title: "Quota recovery" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();

  await screen.getByLabel("Message").fill("E2E_QUOTA_MODEL");
  await screen.getByRole("button", "Send message").tap();

  await expect(screen.getByText("Quota reached on HUI SDK Fixture")).toBeVisible();
  await expect(screen.getByRole("button", "Continue with Opus fixture")).toBeVisible();
  await expect(screen.getByRole("button", "Retry now")).toBeVisible();
  await expect(screen.getByRole("button", /^Auto-resume at /u)).toBeVisible();

  await screen.getByText("Details", { exact: true }).tap();
  await expect.poll(() => hui.textOf(screen.getByLabel("Recovery details"))).toContain("insufficient_quota");

  await screen.getByRole("button", /^Auto-resume at /u).tap();
  await expect(screen.getByRole("button", "Cancel auto-resume")).toBeVisible();
  await screen.getByRole("button", "Cancel auto-resume").tap();
  await expect(screen.getByRole("button", /^Auto-resume at /u)).toBeVisible();

  await screen.getByRole("button", "Continue with Opus fixture").tap();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(transcript.getByText("E2E_QUOTA_MODEL")).toHaveCount(1);
  await expect(screen.getByLabel(/^Model: Opus fixture\b/u)).toBeVisible();
  await expect(screen.getByText("Quota reached on HUI SDK Fixture")).toBeHidden();
  await expect(idle).toBeVisible();
});
