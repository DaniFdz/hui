/** Tools → Supervisor chooses whether HUI's supervisor asks a model or keeps to its own rules, and keeps it across a reload (SET-107). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("Tools chooses how HUI's supervisor decides and keeps it after a reload", { tags: ["SET-107"], platforms: ["web"] }, async ({ screen, hui }) => {
  const page = screen.getByTestId("settings-page");

  await hui.open("/settings/tools");
  await expect(hui.picker(page, "How HUI's supervisor decides: Auto")).toBeVisible();

  await hui.picker(page, "How HUI's supervisor decides: Auto").tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText("Rules only", { exact: true }).tap();
  const chosen = hui.picker(page, "How HUI's supervisor decides: Rules only");
  await expect(chosen).toBeVisible();
  expect((await hui.api<{ sessions: { supervisorMode: string } }>("GET", "/__hui/settings")).sessions.supervisorMode).toBe("rules-only");

  await hui.reload();
  await expect(chosen).toBeVisible();
});
