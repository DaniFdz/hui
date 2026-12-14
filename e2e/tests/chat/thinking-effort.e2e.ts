/** The chat's model chip opens the reasoning controls in the same popover: the Effort slider offers the current model's
 * levels plus a Durable session's Ultra, applies a choice live without closing the popover, keeps it across a reload and
 * shows the level a model without that level fits to (CHAT-054). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the effort slider offers the model's levels and Ultra, applies a choice live, keeps it across a reload and fits it to the next model", { tags: ["CHAT-054"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Thinking effort" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  const picker = screen.getByTestId("model-picker-trigger");
  const popover = screen.getByTestId("model-picker-popover");
  const reasoning = popover.getByRole("region", { name: "Reasoning" });
  const slider = reasoning.getByLabel("Thinking effort");

  // The header's chip says the model and the level together, so a screen reader hears both without opening anything.
  await expect(picker).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: High$/u);
  await picker.tap();
  await expect(slider).toBeVisible();
  await expect(reasoning.getByText("Faster", { exact: true })).toBeVisible();
  await expect(reasoning.getByText("Smarter", { exact: true })).toBeVisible();
  // The fixture model's five PI levels, then Ultra, which only a Durable session offers.
  await expect(slider).toHaveAttribute("max", "5");

  // The control fills the lane it sits in. Laid out as a flex item nothing grew, it collapsed to the thumb's own 34 px:
  // the rail had no width and every level drew the thumb at the same place while its value still read the level, which
  // is all a value-and-attribute test can see. The two readings below are what that failure moves. "Faster" and
  // "Smarter" bracket the lane (src/views/effort-selector.ts), and the slider's own accessible node is the thumb, whose
  // box is the one that has to travel the rail.
  const thumbAt = async (value: string, level: string) => {
    await slider.fill(value);
    await expect(slider).toHaveAttribute("aria-valuetext", level);
    return (await slider.boundingBox())!;
  };
  const fastest = (await reasoning.getByText("Faster", { exact: true }).boundingBox())!;
  const smartest = (await reasoning.getByText("Smarter", { exact: true }).boundingBox())!;
  const lane = smartest.x + smartest.width - fastest.x;
  expect(lane, "the lane the slider fills is a few hundred pixels wide").toBeGreaterThan(200);
  const off = await thumbAt("0", "Off");
  const ultra = await thumbAt("5", "Ultra");
  expect(ultra.x - off.x, "the thumb travels the rail as the level rises").toBeGreaterThan(lane * 0.6);
  expect(off.x, "the thumb starts at the rail's own left end").toBeGreaterThanOrEqual(fastest.x - 1);
  expect(ultra.x + ultra.width, "and ends at its right end").toBeLessThanOrEqual(smartest.x + smartest.width + 1);

  // A level chosen here applies live and leaves the popover open, so the model and its reasoning stay one visit.
  await slider.fill("3");
  await expect(picker).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: Medium$/u);
  await expect(slider).toBeVisible();
  await hui.reload();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: Medium$/u);

  // The highest level is Ultra, which a Durable session adds to the model's own.
  await screen.getByTestId("model-picker-trigger").tap();
  await screen.getByLabel("Thinking effort").fill("5");
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: Ultra$/u);
  // The picker holds the level it fitted to: its slider's value reads it, and the panel draws the same word beside its
  // Effort heading. A phone folds the chip's own level word, so this value is what both layouts share.
  await expect(screen.getByLabel("Thinking effort")).toHaveAttribute("aria-valuetext", "Ultra");

  // The Opus fixture has no Minimal: a session left there shows the level it fits to.
  await screen.getByLabel("Thinking effort").fill("1");
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: Minimal$/u);
  // Choosing a model closes the popover, and the chip reads the level that model fits the session's choice to.
  await screen.getByRole("listbox", { name: "Model" }).getByRole("option", { name: /Opus fixture/u }).tap();
  await expect(popover).toBeHidden();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: Opus fixture · Thinking: Low$/u);
  await screen.getByTestId("model-picker-trigger").tap();
  await expect(screen.getByLabel("Thinking effort")).toHaveAttribute("aria-valuetext", "Low");

  // A run under way does not take the effort away: a level chosen while the run is held reads on the chip, and the
  // session keeps it once the run ends and the page reloads.
  // The popover is open from the check above, so this tap closes it and the composer takes the message.
  await picker.tap();
  await screen.getByLabel("Message").fill("E2E_REPLAY");
  await screen.getByRole("button", "Send message").tap();
  await hui.provider.held();
  await picker.tap();
  await expect(slider).toBeEnabled();
  await slider.fill("2");
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);
  await hui.provider.release();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.reload();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High$/u);
});
