/** A model with a fast mode offers Speed in the model chip's picker, which reads fast, and the choice stays with the session, including one made while a run is held (CHAT-055). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the model chip offers Speed only for a model with a fast mode, names itself fast and keeps the choice with the session", { tags: ["CHAT-055"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Fast mode" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  const picker = screen.getByTestId("model-picker-trigger");
  const popover = screen.getByTestId("model-picker-popover");
  const speed = () => popover.getByRole("radiogroup", { name: "Speed" });

  // The fixture model has no fast mode, so its picker holds effort and autonomy alone.
  await picker.tap();
  await expect(popover.getByLabel("Thinking effort")).toBeVisible();
  await expect(speed()).toHaveCount(0);
  await expect(popover.getByRole("radio", { name: "Fast" })).toHaveCount(0);

  // The Opus fixture has one: choosing it closes the picker, and reopening it draws Speed beside the effort slider.
  await popover.getByRole("listbox", { name: "Model" }).getByRole("option", { name: /Opus fixture/u }).tap();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);
  await picker.tap();
  await expect(speed()).toBeVisible();
  // Speed is the model's own choice: Standard until the operator picks Fast.
  await expect(speed().getByRole("radio", { name: "Standard" })).toHaveAttribute("aria-checked", "true");
  await expect(speed().getByRole("radio", { name: "Fast" })).toHaveAttribute("aria-checked", "false");
  await speed().getByRole("radio", { name: "Fast" }).tap();
  // Fast names itself on the chip and leaves the picker open for another adjustment.
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High, fast$/u);
  await expect(speed()).toBeVisible();
  await picker.tap();
  await expect(popover).toBeHidden();

  await hui.reload();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High, fast$/u);
  await screen.getByTestId("model-picker-trigger").tap();
  await expect(screen.getByRole("radiogroup", { name: "Speed" }).getByRole("radio", { name: "Fast" })).toHaveAttribute("aria-checked", "true");
  // Standard takes the mark and the name back.
  await screen.getByRole("radiogroup", { name: "Speed" }).getByRole("radio", { name: "Standard" }).tap();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);

  // A run under way does not take the speed away either: Fast chosen while the run is held reads on the chip, and the
  // session keeps it once the run ends and the page reloads.
  // The popover is open from the check above, so this tap closes it and the composer takes the message.
  await screen.getByTestId("model-picker-trigger").tap();
  await screen.getByLabel("Message").fill("E2E_REPLAY");
  await screen.getByRole("button", "Send message").tap();
  await hui.provider.held();
  await screen.getByTestId("model-picker-trigger").tap();
  const held = screen.getByRole("radiogroup", { name: "Speed" }).getByRole("radio", { name: "Fast" });
  await expect(held).toBeEnabled();
  await held.tap();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High, fast$/u);
  await hui.provider.release();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.reload();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High, fast$/u);
});
