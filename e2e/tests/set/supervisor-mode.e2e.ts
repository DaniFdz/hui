/** Tools → Supervisor chooses whether HUI's supervisor asks a model or keeps to its own rules, and which mode a new session starts in, and keeps both across a reload (SET-107). */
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

  await expect(hui.picker(page, "Autonomous mode for new sessions: Off")).toBeVisible();
  await hui.picker(page, "Autonomous mode for new sessions: Off").tap();
  await screen.getByTestId("picker-list", { visible: true }).getByText("Full-auto", { exact: true }).tap();
  const autonomy = hui.picker(page, "Autonomous mode for new sessions: Full-auto");
  await expect(autonomy).toBeVisible();
  expect((await hui.api<{ sessions: { autonomousDefault: string } }>("GET", "/__hui/settings")).sessions.autonomousDefault).toBe("full-auto");

  await hui.reload();
  await expect(autonomy).toBeVisible();

  const settings = await hui.api<{ sessions: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, sessions: { ...settings.sessions, autonomousDefault: "off" } });
});
