/** Tools → Questions sets how long a question card waits before the agent continues, and keeps it across a reload (SET-056). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("Tools sets how long a question card waits and keeps it after a reload", { tags: ["SET-056"], platforms: ["web"] }, async ({ screen, hui }) => {
  const page = screen.getByTestId("settings-page");

  await hui.open("/settings/tools");
  await expect(hui.picker(page, "Question timeout: Off")).toBeVisible();
  await hui.picker(page, "Question timeout: Off").tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText("15 minutes", { exact: true }).tap();
  const chosen = hui.picker(page, "Question timeout: 15 minutes");
  await expect(chosen).toBeVisible();
  // The picker shows the choice as it is patched locally; the gateway's copy lands when the queued write does.
  await expect.poll(async () => (await hui.api<{ questions: { timeoutMinutes: number } }>("GET", "/__hui/settings")).questions.timeoutMinutes).toBe(15);

  await hui.reload();
  await expect(chosen).toBeVisible();
});
