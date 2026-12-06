/** A bot's chat lists and runs /clear and offers Rewind to here on the operator's messages, while it never offers /compact, Compact now or a fork; its model, thinking level and speed still change from the header's chip (BOT-012). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const reply = (text: string) => `E2E_REPLY:${Buffer.from(text).toString("base64url")}`;

test("a bot's chat lists and runs /clear and offers Rewind to here, while it never offers /compact, Compact now or Fork, and its model and thinking level still change", { tags: ["BOT-012"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Solo", soul: "# Who I am\nA fixture bot.\n" })).bot;
  await hui.open(`/bots/${bot.id}`);
  await hui.api("POST", `/__hui/bots/${bot.id}/messages`, { text: reply("Ready when you are.") });
  const transcript = screen.getByTestId("transcript");
  await expect(transcript.getByText("Ready when you are.")).toBeVisible();

  const message = screen.getByLabel("Message");
  await message.fill("/");
  await expect(screen.getByText("/reload", { exact: true })).toBeVisible();
  await expect(screen.getByText("/clear", { exact: true })).toBeVisible();
  await expect(screen.getByText("/compact", { exact: true })).toHaveCount(0);
  await message.fill("");

  await message.fill("Plan the week");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await hui.messageActions(transcript.getByText("Plan the week"));
  // Both the composer's prompt and the prompt the API sent the bot are the operator's own messages, so both offer it.
  await expect(transcript.getByRole("button", "Rewind to here")).toHaveCount(2);
  await expect(transcript.getByLabel("Fork into a new session from here")).toHaveCount(0);

  await screen.getByLabel(/^Context window:/u).tap();
  await expect(screen.getByText("Bot cost")).toBeVisible();
  await expect(screen.getByText("Compact now")).toHaveCount(0);

  // A bot's chat keeps the same model chip: the model, its reasoning and its speed still change from there.
  const picker = screen.getByTestId("model-picker-trigger");
  await picker.tap();
  const popover = screen.getByTestId("model-picker-popover");
  await popover.getByLabel("Search models").fill("opus");
  await popover.getByRole("listbox", { name: "Model" }).getByRole("option", { name: /Opus fixture/u }).tap();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);
  await picker.tap();
  await popover.getByLabel("Thinking effort").fill("0");
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: Low$/u);
});
