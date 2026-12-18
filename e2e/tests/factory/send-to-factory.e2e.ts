/** Send to Factory from an ordinary session: the header action, the confirmation dialog and the notice it leaves
 * (FACTORY-006). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("an ordinary session drafts a spec, confirms it in one dialog and launches the lane", { tags: ["FACTORY-006"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const session = await hui.createSession({ title: "Send this to Factory" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByTestId("chat-header")).toBeVisible();

  const button = screen.getByRole("button", "Send to Factory");
  await expect(button).toBeVisible();

  const compiling = await hui.intercept("POST", /\/__hui\/factory\/draft-spec$/u);
  await button.tap();
  await expect(screen.getByTestId("send-to-factory-notice")).toContainText("Drafting the spec…");
  await compiling.arrived();
  expect(JSON.parse(compiling.request().body) as { sessionId?: string }).toEqual({ sessionId: session.id });
  await compiling.answer(JSON.stringify({
    title: "Ship the inbox",
    spec: "# Ship the inbox\n\n## Goal\n\nMake the inbox usable.",
    group: "default",
  }));

  const dialog = screen.getByTestId("factory-send-dialog");
  await expect(dialog).toBeVisible();
  await expect(screen.getByTestId("send-to-factory-notice")).toContainText("Draft ready. Review and launch it.");
  const title = dialog.getByLabel("Lane title");
  await expect(title).toHaveValue("Ship the inbox");
  await expect(dialog.getByLabel("Spec")).toHaveValue(/Make the inbox usable\./u);
  await expect(hui.picker(dialog, { prefix: "Group: " })).toBeVisible();
  await expect(hui.picker(dialog, { prefix: "Pipeline: " })).toBeVisible();
  await expect(hui.picker(dialog, { prefix: "Worker pool: " })).toBeVisible();
  await title.fill("Ship the inbox today");

  const launching = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByRole("button", "Launch lane").tap();
  await launching.arrived();
  const body = JSON.parse(launching.request().body) as { title?: string; prompt?: string; group?: string };
  expect(body.title).toBe("Ship the inbox today");
  expect(body.prompt).toContain("Make the inbox usable.");
  expect(body.group).toBe("default");
  await launching.answer(JSON.stringify({ lane: factoryLane({ id: "lane-from-session", title: "Ship the inbox today" }), decisions: [], artifacts: [] }));
  await expect(screen.getByTestId("factory-send-dialog")).toHaveCount(0);
  await expect(screen.getByTestId("send-to-factory-notice")).toContainText("Lane started");
});

test("cancelling the confirmation writes nothing, and a closed preview offers no Send to Factory at all", { tags: ["FACTORY-006"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const session = await hui.createSession({ title: "Cancel this draft" });
  await hui.open(`/sessions/${session.id}`);

  const compiling = await hui.intercept("POST", /\/__hui\/factory\/draft-spec$/u);
  await screen.getByRole("button", "Send to Factory").tap();
  await compiling.arrived();
  await compiling.answer(JSON.stringify({ title: "Do not start", spec: "Nothing starts.", group: "default" }));
  const dialog = screen.getByTestId("factory-send-dialog");
  await expect(dialog).toBeVisible();

  // Cancel closes the dialog and the notice without a lane; no create request is made.
  const launching = await hui.intercept("POST", /\/__hui\/factory\/lanes$/u);
  await dialog.getByRole("button", "Cancel").tap();
  await expect(screen.getByTestId("factory-send-dialog")).toHaveCount(0);
  await expect(screen.getByTestId("send-to-factory-notice")).toHaveCount(0);
  expect(launching.count()).toBe(0);

  // With the key off the header action is gone.
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: false } });
  await hui.reload();
  await expect(screen.getByRole("button", "Send to Factory")).toHaveCount(0);
});
