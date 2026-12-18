/**
 * The composer's rewrite (CHAT-102): Rewrite hands the draft to Settings' utility model and puts the deepened draft
 * back into the same box, with the orbit and its spoken line while the call is held, and nothing is ever sent. Undo puts
 * the exact bytes back, a refusal keeps the draft and says why in the composer's error card, and its Retry asks the same
 * question and lands. New Session draws the same button, and a rewrite there starts nothing. The gateway route is held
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
  const retry = screen.getByRole("button", "Retry", { visible: true });
  await expect(retry).toBeVisible();
  await expect(transcript.getByText("Start a conversation")).toBeVisible();

  // Retry is the same request again, and an answer this time lands: the same draft is asked about and replaced.
  const retried = await hui.intercept("POST", IMPROVE);
  await retry.tap();
  await retried.arrived();
  await expect(rewrite).toHaveAttribute("aria-busy", "true");
  expect(JSON.parse(retried.request().body)).toEqual({ prompt: DRAFT, sessionId: session.id });
  expect(retried.count()).toBe(1);
  await retried.answer(JSON.stringify({ prompt: REWRITTEN, model: "hui-e2e/fixture" }));
  await expect(wire).toHaveValue(REWRITTEN);
  await expect(rewrite).toHaveAttribute("aria-busy", "false");
  await expect(screen.getByText("Prompt rewritten")).toBeVisible();
  await expect(screen.getByText(REFUSAL)).toBeHidden();
  await expect(transcript.getByText("Start a conversation")).toBeVisible();

  // New Session's composer draws the same button beside the microphone, and a rewrite there starts nothing.
  await hui.open("/");
  const launchWire = screen.getByTestId("new-session-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const launchRewrite = screen.getByRole("button", "Rewrite this prompt with the utility model", { visible: true });
  await expect(launchRewrite).toBeHidden();
  await screen.getByPlaceholder("What should this session work on?").fill(DRAFT);
  await expect(launchRewrite).toBeVisible();
  const mic = (await screen.getByRole("button", "Dictate", { visible: true }).boundingBox())!;
  const beside = (await launchRewrite.boundingBox())!;
  expect(Math.round(beside.y)).toBe(Math.round(mic.y));
  expect(beside.x).toBeGreaterThanOrEqual(mic.x + mic.width);

  const listed = async () => (await hui.api<{ groups: { sessions: { id: string }[] }[] }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const before = (await listed()).length;
  const launchAsked = await hui.intercept("POST", IMPROVE);
  await launchRewrite.tap();
  await launchAsked.arrived();
  expect(JSON.parse(launchAsked.request().body)).toEqual({ prompt: DRAFT });
  await launchAsked.answer(JSON.stringify({ prompt: REWRITTEN, model: "hui-e2e/fixture" }));
  await expect(launchWire).toHaveValue(REWRITTEN);
  await expect(screen.getByText("Prompt rewritten")).toBeVisible();
  // Nothing was started: the launch form is still the page, and the gateway gained no session.
  await expect(screen.getByLabel("Project directory")).toBeVisible();
  await expect(screen.getByRole("button", "Start session")).toBeVisible();
  expect((await listed()).length).toBe(before);
});
