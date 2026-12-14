/** The command palette's listbox marks the row its field points at: `aria-selected` follows `aria-activedescendant` after the arrow keys and after typing, while focus stays in the field (SHELL-058). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the highlighted palette result is the option aria-activedescendant names, after the arrow keys and after typing", { tags: ["SHELL-058"], platforms: ["web"] }, async ({ screen, hui }) => {
  const input = screen.getByPlaceholder("Search or jump to…");
  const option = (name: RegExp) => screen.getByRole("option", { name });

  // The row the field points at is the row the palette marks selected, and the operator's focus never leaves the field.
  const highlighted = async (name: RegExp) => {
    const row = option(name);
    const id = await row.getAttribute("id");
    expect(id, `${name} has the id the field points at`).toBeTruthy();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(input).toHaveAttribute("aria-activedescendant", id ?? "");
    await expect(input).toBeFocused();
  };

  await hui.createSession({ title: "Zebra planning" });
  await hui.open("/");
  await hui.paletteChord();
  await expect(input).toBeFocused();
  await highlighted(/^New Session/u);

  // The arrows move the highlight, and the row it left is no longer marked selected.
  await input.press("ArrowDown");
  await highlighted(/^Sessions/u);
  await expect(option(/^New Session/u)).toHaveAttribute("aria-selected", "false");
  await input.press("ArrowDown");
  await highlighted(/^Automations/u);
  await input.press("ArrowUp");
  await highlighted(/^Sessions/u);

  // Typing re-ranks the palette, and the highlight follows the row it now starts on.
  await input.fill("zebra");
  await highlighted(/^Zebra planning/u);
  await expect(option(/^Sessions/u)).toHaveCount(0);
  await input.press("Escape");
});
