/** A prompt can be scheduled as an automation task on a cron expression or once at a date and time, and the task survives a reload (SET-067). */
import { expect, type Screen } from "e2e";
import { test } from "../../fixtures/hui.ts";

/**
 * Fills the form's segmented “Run once at” field the way a keyboard operator does: the field by the label the page gives
 * its group, then each segment by its own name in the order the locale writes them — for en-US, month, day, year, hour,
 * minute, AM/PM.
 */
async function typeOnceAt(screen: Screen) {
  const group = screen.getByRole("group", { name: "Run once at" });
  await expect(group).toBeVisible();
  for (const [segment, typed] of [["month", "01"], ["day", "02"], ["year", "2030"], ["hour", "08"], ["minute", "15"], ["AM/PM", "a"]] as const) {
    await group.getByRole("spinbutton", { name: segment }).pressSequentially(typed);
  }
}

/**
 * Taps the row's own label above the field: a label's activation reaches the host HUI draws, which has no box to focus,
 * so the field hands it to the first segment — the month, in en-US.
 */
async function tapTheRowLabel(screen: Screen) {
  await expect(screen.getByRole("group", { name: "Run once at" })).toBeVisible();
  await screen.getByText("Run once at", { exact: true }).tap();
  await expect(screen.getByRole("spinbutton", { name: "month" })).toBeFocused();
}

test("a prompt can be scheduled as an automation task and survives a reload", { tags: ["SET-067"], platforms: ["web"] }, async ({ screen, hui }) => {
  await hui.createSession({ title: "Automation task" });

  await hui.open("/cron");
  await screen.getByPlaceholder("Nightly review").fill("Scheduled prompt");
  await screen.getByLabel("Session").first().tap();
  await screen.getByText("Automation task", { exact: true }).last().tap();
  await screen.getByPlaceholder("What should the session do?").fill("Summarise the day");
  await screen.getByPlaceholder("0 9 * * 1-5").fill("*/5 * * * *");
  await screen.getByRole("button", "Create task").tap();

  await expect(screen.getByText("Scheduled prompt", { exact: true })).toBeVisible();
  await expect(screen.getByText(/^Cron \*\/5 \* \* \* \* \(/u)).toBeVisible();
  // An accepted task clears the form: both choices go back to the rows the form opened on, never to a stale pick.
  await expect(hui.picker(screen, "Session")).toContainText("Choose a session");
  await expect(hui.picker(screen, { prefix: "Schedule" })).toContainText("Cron expression");

  await screen.getByPlaceholder("Nightly review").fill("One-off prompt");
  await screen.getByLabel("Session").first().tap();
  await screen.getByText("Automation task", { exact: true }).last().tap();
  await screen.getByPlaceholder("What should the session do?").fill("Summarise once");
  await hui.picker(screen, { prefix: "Schedule" }).tap();
  await expect(screen.getByRole("listbox", "Schedule")).toBeVisible();
  // The picker's list is the listbox it names, so the option is found inside it.
  await screen.getByRole("listbox", "Schedule").getByRole("option", { name: "Once" }).tap();
  await tapTheRowLabel(screen);
  await typeOnceAt(screen);
  await screen.getByRole("button", "Create task").tap();

  await expect(screen.getByText("One-off prompt", { exact: true })).toBeVisible();
  await expect(screen.getByText(/^Once at .*2030/u)).toBeVisible();
  const tasks = (await hui.api<{ tasks: { name: string; schedule: { kind: string; at?: string } }[] }>("GET", "/__hui/automation")).tasks;
  expect(tasks.find((task) => task.name === "One-off prompt")!.schedule).
    toEqual(expect.objectContaining({ kind: "at", at: new Date(2030, 0, 2, 8, 15).toISOString() }));

  await hui.reload();
  await expect(screen.getByText("Scheduled prompt", { exact: true })).toBeVisible();
  await expect(screen.getByText("One-off prompt", { exact: true })).toBeVisible();
});
