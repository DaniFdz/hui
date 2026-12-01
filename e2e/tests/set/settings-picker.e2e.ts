/** HUI's picker is one button and one list: the chosen row marked, the arrows moving the highlight, Enter choosing, Escape closing back to the button, and a search that keeps only the rows that match (SET-103). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("HUI's picker opens as one list, chooses with the keyboard and searches, and Escape closes it back to its button", { tags: ["SET-103"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.open("/settings/appearance");
  const trigger = hui.picker(screen, { prefix: "Interface font: " });
  await expect(screen.getByRole("combobox", "Interface font: Instrument Sans")).toHaveCount(1);
  await expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");

  // The keyboard opens it, and the row the button names is the one marked.
  await trigger.focus();
  await hui.keyboard.down("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const list = screen.getByTestId("picker-list", { visible: true });
  await expect(list.getByRole("option", { name: /^Instrument Sans\b/u })).toHaveAttribute("aria-selected", "true");

  // The arrows move the highlight; Enter chooses it and returns to the button.
  await hui.keyboard.down("ArrowDown");
  await hui.keyboard.down("Enter");
  const geist = hui.picker(screen, { prefix: "Interface font: " });
  await expect(geist).toBeVisible();
  await expect(geist).toBeFocused();
  await expect(hui.picker(screen, { prefix: "Interface font: Geist$" })).toHaveCount(1);

  // Escape closes without choosing, and leaves the button as it was.
  await geist.focus();
  await hui.keyboard.down("Enter");
  await expect(geist).toHaveAttribute("aria-expanded", "true");
  await hui.keyboard.down("ArrowDown");
  await hui.keyboard.down("Escape");
  await expect(geist).toHaveAttribute("aria-expanded", "false");
  await expect(hui.picker(screen, { prefix: "Interface font: " })).toBeFocused();

  // The search keeps the rows that match, and says so when none do.
  await hui.open("/settings/appearance");
  const reopened = hui.picker(screen, { prefix: "Interface font: " });
  await reopened.tap();
  await expect(screen.getByRole("combobox", { name: "Search" })).toBeFocused();
  await hui.type("zzzz");
  await expect(screen.getByTestId("picker-empty", { visible: true })).toHaveText("No matches");
  await hui.keyboard.down("Escape");
  await expect(screen.getByTestId("picker-empty", { visible: true })).toHaveCount(0);

  // A picker with a typed custom row keeps it in the list beside the rows its query matches.
  const terminal = hui.picker(screen, { prefix: "Terminal font: " });
  await terminal.tap();
  await expect(screen.getByRole("combobox", { name: "Search or type a font name" })).toBeFocused();
  await hui.type("Lora");
  const faces = screen.getByTestId("picker-list", { visible: true });
  await expect(faces.getByRole("option", { name: /^Lora\b/u })).toBeVisible();
  await expect(faces.getByRole("option", { name: /^Geist\b/u })).toHaveCount(0);
});
