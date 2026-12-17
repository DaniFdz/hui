/** The chat's model chip names the model and the thinking level it runs at, opens the session's models with a search
 * that reaches every provider's, switches the session without losing its transcript, is remembered, switches again while
 * a run is held, reports a refusal and says when the runtime has no catalog (CHAT-053). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const REFUSED = "The fixture refused this model switch.";

/** A catalog on two providers, as PI reports one: the picker then has providers to choose between, each with its own
 * models. The fixture's own catalog is one provider's, so this is the shape the drill-down is read on. */
const MULTI_PROVIDER = JSON.stringify({ models: [
  { provider: "anthropic", id: "claude-sonnet-5", name: "Claude Sonnet", contextWindow: 200_000 },
  { provider: "anthropic", id: "claude-haiku-5", name: "Claude Haiku", contextWindow: 200_000 },
  { provider: "openai-codex", id: "gpt-6-codex", name: "GPT-6 Codex", contextWindow: 200_000 },
] });

test("the model chip opens the session's models, searches every provider, switches, is remembered, switches during a run and reports a refusal", { tags: ["CHAT-053"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const message = screen.getByLabel("Message");
  const idle = screen.getByLabel("Session status: Idle");
  const chip = screen.getByTestId("chat-model-chip");
  const picker = chip.getByTestId("model-picker-trigger");
  const popover = screen.getByTestId("model-picker-popover");
  const list = () => popover.getByRole("listbox", { name: "Model" });
  const search = () => popover.getByLabel("Search models");
  const option = (name: string) => list().getByRole("option", { name: new RegExp(name, "u") });

  const session = await hui.createSession({ title: "Model picker" });
  await hui.open(`/sessions/${session.id}`);
  // The header's chip is where the session says what it runs on: the model, then the level its reasoning is set to.
  await expect(picker).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: High$/u);
  await message.fill("A turn to keep");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(idle).toBeVisible();

  await picker.tap();
  await expect(search()).toBeVisible();
  // One provider needs no step of its own: the picker opens on that provider's models.
  await expect(popover).toHaveAttribute("data-model-step", "models");
  await expect(popover.getByRole("listbox", { name: "Providers" })).toBeHidden();
  await expect(popover.getByRole("button", { name: "Back to providers" })).toHaveCount(0);
  await expect(list().getByRole("option")).toHaveCount(3);
  // The reasoning controls live in the same popover, below the list.
  await expect(popover.getByRole("region", { name: "Reasoning" }).getByLabel("Thinking effort")).toBeVisible();
  // Every typed word must match the name, provider or id, across the whole catalog.
  await search().fill("opus anthropic");
  await expect(popover).toHaveAttribute("data-model-step", "search");
  await expect(option("Opus fixture")).toBeVisible();
  await expect(option("HUI SDK Fixture")).toBeHidden();
  await expect(option("HUI Route Fixture")).toBeHidden();
  await search().fill("route hui-e2e");
  await expect(option("HUI Route Fixture")).toBeVisible();
  await expect(option("Opus fixture")).toBeHidden();
  await search().fill("");
  await expect(popover).toHaveAttribute("data-model-step", "models");
  await option("HUI Route Fixture").tap();

  // Choosing a model closes the picker and keeps the conversation.
  await expect(popover).toBeHidden();
  await expect(picker).toHaveAccessibleName(/^Model: HUI Route Fixture · Thinking: High$/u);
  await expect(transcript.getByText("A turn to keep")).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await hui.reload();
  await expect(picker).toHaveAccessibleName(/^Model: HUI Route Fixture · Thinking: High$/u);

  // A run does not take the choice away: the popover still opens, every model in it stays enabled, and choosing one
  // switches the session under the turn still running.
  await message.fill("E2E_REPLAY");
  await screen.getByRole("button", "Send message").tap();
  await hui.provider.held();
  await picker.tap();
  await expect(option("Opus fixture")).toBeEnabled();
  await expect(option("HUI Route Fixture")).toBeEnabled();
  await option("Opus fixture").tap();
  await expect(popover).toBeHidden();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);
  await hui.provider.release();
  await expect(idle).toBeVisible();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u, { timeout: 15_000 });
  await hui.reload();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);

  // A switch the gateway refuses says why, and keeps the session on its model.
  const held = await hui.intercept("POST", /\/__hui\/sessions\/[^/]+\/model$/u);
  await picker.tap();
  await option("HUI Route Fixture").tap();
  await held.reject(500, REFUSED);
  await expect(screen.getByText(REFUSED, { exact: true })).toBeVisible();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);
  await screen.getByRole("button", "Dismiss notification").tap();

  // Without a catalog the chip names the model, says the runtime reported none, and the popover offers only reasoning.
  const stub = await hui.answerAll("GET", /\/__hui\/sessions\/[^/]+\/models$/u, JSON.stringify({ models: [] }));
  await hui.reload();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture\. No model catalog available · Thinking: High$/u);
  await picker.tap();
  await expect(popover.getByText("PI has not reported a model catalog", { exact: true })).toBeVisible();
  await expect(search()).toHaveCount(0);
  await expect(popover.getByRole("region", { name: "Reasoning" })).toBeVisible();
  await picker.tap();
  await stub.stop();
});

test("a catalog on several providers lists them, opens one provider's models in place and leads back to the providers", { tags: ["CHAT-053"], platforms: ["web"] }, async ({ screen, hui }) => {
  const catalog = await hui.answerAll("GET", /\/__hui\/sessions\/[^/]+\/models$/u, MULTI_PROVIDER);
  const session = await hui.createSession({ title: "Provider picker" });
  await hui.open(`/sessions/${session.id}`);
  const picker = screen.getByTestId("model-picker-trigger");
  const popover = screen.getByTestId("model-picker-popover");
  const providers = popover.getByRole("listbox", { name: "Providers" });
  const models = popover.getByRole("listbox", { name: "Model" });
  const back = popover.getByRole("button", { name: "Back to providers" });

  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await picker.tap();
  // Several providers open on the providers step, each row saying how many models it holds.
  await expect(popover).toHaveAttribute("data-model-step", "providers");
  await expect(providers.getByRole("option")).toHaveCount(2);
  await expect(providers.getByRole("option", { name: /^Anthropic\b/u })).toContainText("2 models");
  await expect(providers.getByRole("option", { name: /^OpenAI Codex\b/u })).toContainText("1 model");
  await expect(models.getByRole("option")).toHaveCount(0);

  // A provider opens its own models in place: the popover stays open, one click from any of them.
  await providers.getByRole("option", { name: /^Anthropic\b/u }).tap();
  await expect(popover).toHaveAttribute("data-model-step", "models");
  await expect(models.getByRole("option")).toHaveCount(2);
  await expect(models.getByRole("option", { name: "Claude Sonnet", exact: true })).toBeVisible();
  await expect(models.getByRole("option", { name: "Claude Haiku", exact: true })).toBeVisible();
  await expect(models.getByRole("option", { name: /^GPT-6 Codex/u })).toHaveCount(0);
  await expect(providers).toBeHidden();

  // The models step leads back to the providers.
  await back.tap();
  await expect(popover).toHaveAttribute("data-model-step", "providers");
  await expect(providers.getByRole("option")).toHaveCount(2);
  await expect(back).toBeHidden();

  // A search leaves the steps: it answers from every provider's models at once, and says when none matches.
  await popover.getByLabel("Search models").fill("gpt");
  await expect(popover).toHaveAttribute("data-model-step", "search");
  await expect(models.getByRole("option")).toHaveCount(1);
  await expect(models.getByRole("option", { name: /^GPT-6 Codex\b/u })).toBeVisible();
  await popover.getByLabel("Search models").fill("no such model");
  await expect(models.getByRole("option")).toHaveCount(0);
  await expect(popover.getByText("No model matches that search.", { exact: true })).toBeVisible();
  await popover.getByLabel("Search models").fill("");
  await expect(popover).toHaveAttribute("data-model-step", "providers");
  await catalog.stop();
});
