/**
 * The composer's rewrite (CHAT-102): Rewrite hands the draft to Settings' utility model and puts the deepened draft
 * back into the same box, with the orbit and its spoken line while the call is held, and nothing is ever sent. Undo puts
 * the exact bytes back, a refusal keeps the draft and says why in the composer's error card. The gateway route is held
 * at the browser's transport so the busy state is observed while it is really in flight; the answer is the fixture's.
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const IMPROVE = /\/__hui\/prompt\/improve$/u;
/** Leading spaces and a trailing newline on purpose: Undo has to give back these exact bytes. */
const DRAFT = "  make the retry test cover the 429 case\n";
const REWRITTEN = "Cover the 429 case in server/retries.test.ts, and say what proves the fix done.";
const REFUSAL = "Choose a utility model in Settings → Models before rewriting a prompt.";

test("Rewrite deepens the draft in place and Undo restores the exact original", { tags: ["CHAT-102"] }, async ({ screen, hui }) => {
  const settings = await hui.api<{ models: Record<string, string> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, models: { ...settings.models, utility: "hui-e2e/fixture" } });
  const session = await hui.createSession({ title: "Rewrite draft" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  const message = screen.getByLabel("Message", { visible: true });
  // The draft's source: the form field holds it while the visible editor draws the Slack markers away.
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const transcript = screen.getByTestId("transcript", { visible: true });
  const rewrite = screen.getByRole("button", "Rewrite this prompt with the utility model", { visible: true });
  const send = screen.getByRole("button", "Send message", { visible: true });

  await expect(transcript.getByText("Start a conversation")).toBeVisible();
  await expect(rewrite).toBeHidden();
  await message.fill(DRAFT);
  await expect(rewrite).toBeVisible();
  await expect(send).toBeEnabled();

  const asked = await hui.intercept("POST", IMPROVE);
  await rewrite.tap();
  await asked.arrived();
  // Gated: working, still editable, and the draft not sent.
  await expect(rewrite).toHaveAttribute("aria-busy", "true");
  await expect(rewrite).toBeDisabled();
  await expect(rewrite).toHaveAttribute("data-state", "running");
  await expect(screen.getByTestId("rewrite-orbit")).toHaveCount(1);
  await expect(screen.getByRole("status").filter({ hasText: "Rewriting your prompt…" })).toBeAttached();
  await expect(wire).toBeEnabled();
  await expect(wire).toHaveValue(DRAFT);
  await expect(transcript.getByText("Start a conversation")).toBeVisible();
  const posted = JSON.parse(asked.request().body) as { prompt: string; sessionId?: string };
  expect(posted.prompt).toBe(DRAFT);
  expect(posted.sessionId).toBe(session.id);
  expect(asked.count()).toBe(1);

  await asked.answer(JSON.stringify({ prompt: REWRITTEN, model: "hui-e2e/fixture" }));
  await expect(wire).toHaveValue(REWRITTEN);
  await expect(rewrite).toHaveAttribute("aria-busy", "false");
  await expect(screen.getByText("Prompt rewritten")).toBeVisible();
  await expect(transcript.getByText("Start a conversation")).toBeVisible();
  await expect(transcript.getByText(REWRITTEN)).toBeHidden();

  // The row keeps its own shape on a phone: the button it gains stays inside the viewport.
  const viewport = await hui.viewportSize();
  const box = (await rewrite.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);

  await screen.getByRole("button", "Undo", { visible: true }).tap();
  await expect(wire).toHaveValue(DRAFT);
  await expect(screen.getByText("Prompt rewritten")).toBeHidden();

  // A refusal keeps the draft and names the fix in the composer's own error card.
  const refused = await hui.intercept("POST", IMPROVE);
  await rewrite.tap();
  await refused.arrived();
  await refused.reject(412, REFUSAL);
  await expect(screen.getByText(REFUSAL)).toBeVisible();
  await expect(wire).toHaveValue(DRAFT);
  await expect(screen.getByRole("button", "Retry", { visible: true })).toBeVisible();
  await expect(transcript.getByText("Start a conversation")).toBeVisible();
});
