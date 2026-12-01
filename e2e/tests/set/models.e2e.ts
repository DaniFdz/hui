/** Settings → Models chooses the primary, fallback and utility models and the default reasoning, and the utility model names sessions and answers /btw in the Side chat Work view (SET-045, SET-047). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { hideWork } from "../work/work-views.ts";

test("Primary, Fallback, Utility and Default reasoning choose their values, say when each runs and keep the choice after a reload", { tags: ["SET-045"] }, async ({ screen, hui }) => {
  await hui.open("/settings/models");
  await expect(screen.getByText("Saved by HUI. Model choices apply to new sessions; retries apply to every Durable session.")).toBeVisible({ timeout: 60_000 });
  await expect(screen.getByText("The smartest model you have. Speed doesn't matter: it does the real work of new sessions and bots.")).toBeVisible();
  await expect(screen.getByText("Tried when the primary fails before producing useful output. Example: Anthropic Sonnet when OpenAI is unavailable.")).toBeVisible();
  await expect(screen.getByText(/^The fastest model you have, ideally a cheap one\. It names sessions and branches/u)).toBeVisible();
  await expect(screen.getByText("The effort new sessions and new bots start with. A model that supports fewer levels uses the closest one it has. PI's own default applies while this is unset.")).toBeVisible();

  for (const [route, model] of [["Primary model", "Opus fixture"], ["Fallback model", "HUI SDK Fixture"], ["Utility model", "Opus fixture"]] as const) {
    await screen.getByLabel(new RegExp(`^${route}: Use PI default$`)).tap();
    await expect.poll(() => hui.textOf(screen.getByLabel(route, { exact: true }))).toMatch(/^\s*Use PI default\s*HUI SDK Fixture\s*HUI Route Fixture\s*Opus fixture\s*$/u);
    await screen.getByLabel(route, { exact: true }).getByText(model, { exact: true }).tap();
    await expect(screen.getByLabel(new RegExp(`^${route}: ${model}$`))).toBeVisible();
  }
  await screen.getByLabel("Provider retries: 3", { exact: true }).tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText("2", { exact: true }).tap();
  await expect(screen.getByLabel("Provider retries: 2", { exact: true })).toBeVisible();
  await screen.getByLabel("Default reasoning: PI default", { exact: true }).tap();
  await screen.getByLabel("Thinking effort").fill("4");
  await expect(screen.getByLabel("Default reasoning: High", { exact: true })).toBeVisible();
  // Subagent routes are the staff pack's business: this test only saves the models, the retries and the default reasoning.
  await expect.poll(async () => {
    const { routes: _routes, ...models } = (await hui.api<{ models: Record<string, unknown> }>("GET", "/__hui/settings")).models;
    return models;
  }).toEqual({ primary: "hui-e2e/anthropic/claude-opus-5-5", fallback: "hui-e2e/fixture", utility: "hui-e2e/anthropic/claude-opus-5-5", thinking: "high", retryAttempts: 2 });
  await hui.reload();
  await expect(screen.getByLabel("Primary model: Opus fixture", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Fallback model: HUI SDK Fixture", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Utility model: Opus fixture", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Provider retries: 2", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Default reasoning: High", { exact: true })).toBeVisible();
  await screen.getByLabel("Default reasoning: High", { exact: true }).tap();
  await screen.getByRole("button", "Use PI default").tap();
  await expect(screen.getByLabel("Default reasoning: PI default", { exact: true })).toBeVisible();
  await expect.poll(async () => (await hui.api<{ models: Record<string, unknown> }>("GET", "/__hui/settings")).models.thinking).toBe("");
});

test("the utility model names a new session from its first prompt and answers /btw in the Side chat Work view without touching the transcript", { tags: ["SET-047"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const settings = await hui.api<{ models: Record<string, string> }>("GET", "/__hui/settings");
  const start = async (utility: string, title: string) => {
    await hui.api("PUT", "/__hui/settings", { ...settings, models: { primary: "hui-e2e/fixture", fallback: "", utility } });
    await hui.open("/");
    await screen.getByPlaceholder("~/").fill(hui.workspace);
    await screen.getByPlaceholder("What should this session work on?").fill("Plan the release notes");
    await screen.getByRole("button", "Start session").tap();
    await expect(transcript.getByText("Fixture response.")).toBeVisible();
    // A phone replaces the conversation's title with its panel picker, so the row that names the session is the check
    // both widths can make.
    await hui.sessionList();
    await expect(screen.getByTestId("session-row").filter({ hasText: title })).toBeVisible();
    // The drawer makes the page behind it inert, so the conversation is opened again for the steps that follow.
    await hui.open(new URL(await hui.url()).pathname);
  };
  await start("", "Plan the release notes");
  await start("hui-e2e/anthropic/claude-opus-5-5", "Improve session naming");

  await screen.getByLabel("Message").fill("/btw which model answers this?");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByText("Ephemeral · hui-e2e/anthropic/claude-opus-5-5")).toBeVisible();
  await expect(screen.getByText("which model answers this?")).toBeVisible();
  // The question and the answer stay outside the conversation, which keeps its one reply.
  await expect(transcript.getByText("Fixture response.")).toHaveCount(1);
  await expect(screen.getByText("Fixture response.")).toHaveCount(2);
  // A phone answers in a full-screen Work destination, so the transcript is read once it is back on screen.
  await hideWork(screen);
  await expect(transcript.getByText("Plan the release notes")).toBeVisible();
  await expect(transcript.getByText("which model answers this?")).toBeHidden();
});
