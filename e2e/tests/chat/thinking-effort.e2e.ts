/** The thinking picker offers the current model's levels plus a Durable session's Ultra, applies a choice live, keeps it across a reload and shows the level a model without that level fits to (CHAT-054). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the effort slider offers the model's levels and Ultra, applies a choice live, keeps it across a reload and fits it to the next model", { tags: ["CHAT-054"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Thinking effort" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  await expect(screen.getByLabel("Thinking: high", { exact: true })).toBeVisible();
  await screen.getByLabel("Thinking: high", { exact: true }).tap();
  const slider = screen.getByLabel("Thinking effort");
  await expect(slider).toBeVisible();
  await expect(screen.getByText("Faster", { exact: true })).toBeVisible();
  await expect(screen.getByText("Smarter", { exact: true })).toBeVisible();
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
  const fastest = (await screen.getByText("Faster", { exact: true }).boundingBox())!;
  const smartest = (await screen.getByText("Smarter", { exact: true }).boundingBox())!;
  const lane = smartest.x + smartest.width - fastest.x;
  expect(lane, "the lane the slider fills is a few hundred pixels wide").toBeGreaterThan(200);
  const off = await thumbAt("0", "Off");
  const ultra = await thumbAt("5", "Ultra");
  expect(ultra.x - off.x, "the thumb travels the rail as the level rises").toBeGreaterThan(lane * 0.6);
  expect(off.x, "the thumb starts at the rail's own left end").toBeGreaterThanOrEqual(fastest.x - 1);
  expect(ultra.x + ultra.width, "and ends at its right end").toBeLessThanOrEqual(smartest.x + smartest.width + 1);

  await slider.fill("3");
  await expect(screen.getByLabel("Thinking: medium", { exact: true })).toBeVisible();
  await hui.reload();
  await expect(screen.getByLabel("Thinking: medium", { exact: true })).toBeVisible();

  // The highest level is Ultra, which a Durable session adds to the model's own.
  await screen.getByLabel("Thinking: medium", { exact: true }).tap();
  await screen.getByLabel("Thinking effort").fill("5");
  await expect(screen.getByLabel("Thinking: ultra", { exact: true })).toBeVisible();
  // The picker holds the level it fitted to: its slider's value reads it, and the panel draws the same text beside its
  // Effort heading. A phone folds the chip's own label beside the gauge, so this value is what both layouts share.
  await expect(screen.getByLabel("Thinking effort")).toHaveAttribute("aria-valuetext", "Ultra");

  // The Opus fixture has no Minimal: a session left there shows the level it fits to.
  await screen.getByLabel("Thinking effort").fill("1");
  await expect(screen.getByLabel("Thinking: minimal", { exact: true })).toBeVisible();
  await screen.getByLabel("Thinking: minimal", { exact: true }).tap();
  await expect(screen.getByLabel("Thinking effort")).toBeHidden();
  await screen.getByLabel("Model: HUI SDK Fixture", { exact: true }).tap();
  await screen.getByRole("listbox", "Model").getByRole("option", { name: /Opus fixture/u }).tap();
  await expect(screen.getByLabel("Model: Opus fixture", { exact: true })).toBeVisible();
  await screen.getByLabel(/^Thinking: /u).tap();
  await expect(screen.getByLabel("Thinking effort")).toHaveAttribute("aria-valuetext", "Low");
});
