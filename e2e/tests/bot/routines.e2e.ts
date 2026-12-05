/** A bot's routines: the Routines page's Add routine form with its names and refusals, and a routine paused, resumed and deleted from its page and the overview (BOT-040, BOT-042). */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { panelOverview } from "./bot-panel.ts";

async function openRoutines(screen: Screen, hui: Hui, bot: { id: string; name: string }) {
  await hui.open(`/bots/${bot.id}`);
  await panelOverview(screen, bot.name);
  await screen.getByRole("button", "Add routine").tap();
}

/**
 * Fills one of the form's segmented date and time fields the way a keyboard operator does: the field by the label the
 * page gives its group, then each segment by its own name, in the order the locale writes them (en-US here).
 */
async function typeSegments(screen: Screen, field: string, segments: readonly (readonly [segment: string, typed: string])[]) {
  const group = screen.getByRole("group", { name: field });
  await expect(group).toBeVisible();
  for (const [segment, typed] of segments) await group.getByRole("spinbutton", { name: segment }).pressSequentially(typed);
}

/**
 * Taps the row's own “On” label: a label's activation reaches the host HUI draws, which has no box to focus, so the field
 * hands it to the first segment — the month, in en-US.
 */
async function tapTheOnceLabel(screen: Screen) {
  await expect(screen.getByRole("group", { name: "Run once at" })).toBeVisible();
  await screen.getByText("On", { exact: true }).tap();
  await expect(screen.getByRole("spinbutton", { name: "month" })).toBeFocused();
}

const makeBot = async (hui: Hui, name: string) =>
  (await hui.api<{ bot: { id: string; name: string; sessionId: string } }>("POST", "/__hui/bots", { name, soul: "# Who I am\nA terse fixture bot.\n" })).bot;

test("Add routine takes a name, a prompt and a cadence, refuses an empty name or prompt and keeps what was typed when the gateway refuses", { tags: ["BOT-040"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = await makeBot(hui, "Scheduler");
  await openRoutines(screen, hui, bot);
  for (const cadence of ["Every", "Daily", "Weekly", "Once"]) await expect(screen.getByText(cadence, { exact: true }).first()).toBeVisible();
  await hui.flip(screen.getByText("Every", { exact: true }).first());
  await expect(screen.getByLabel("Repeat every")).toBeVisible();
  // The unit is a picker: its choices are the rows of the list it opens, never a closed native select's text.
  await hui.picker(screen, { prefix: "Interval unit" }).tap();
  const units = await hui.textOf(screen.getByTestId("picker-list", { visible: true }));
  for (const unit of ["minutes", "hours", "days"]) expect(units).toContain(unit);
  await screen.getByTestId("picker-list", { visible: true }).getByRole("option", { name: "hours", exact: true }).tap();
  const zone = await hui.zone();
  await expect(screen.getByText(`Times are in ${zone}.`)).toBeVisible();

  await screen.getByRole("button", "Add routine").tap();
  await expect(screen.getByText("Name the routine.")).toBeVisible();
  await screen.getByPlaceholder("Inbox digest").fill("Inbox digest");
  await screen.getByRole("button", "Add routine").tap();
  await expect(screen.getByText("Write what the routine sends to the bot.")).toBeVisible();

  await screen.getByPlaceholder("What should the bot do each time?").fill("Summarize my inbox for the day.");
  await hui.flip(screen.getByText("Daily", { exact: true }).first());
  await typeSegments(screen, "Daily time", [["hour", "08"], ["minute", "00"], ["AM/PM", "a"]]);
  await screen.getByRole("button", "Add routine").tap();

  await expect(screen.getByText("Inbox digest", { exact: true })).toBeVisible();
  await expect(screen.getByText(/^Daily at 08:00 · next /u)).toBeVisible();
  await expect(screen.getByRole("switch", "Enable Inbox digest")).toBeChecked();
  const tasks = async () => (await hui.api<{ tasks: { sessionId: string; name: string; schedule: { kind: string; expression: string; timezone: string }; enabled: boolean; prompt: string }[] }>("GET", "/__hui/automation")).tasks.filter((task) => task.sessionId === bot.sessionId);
  const scheduled = (await tasks()).find((task) => task.name === "Inbox digest")!;
  expect(scheduled).toEqual(expect.objectContaining({ enabled: true, prompt: "Summarize my inbox for the day." }));
  expect(scheduled.schedule).toEqual(expect.objectContaining({ kind: "cron", expression: "0 8 * * *", timezone: zone }));

  await screen.getByPlaceholder("Inbox digest").fill("Weekly digest");
  await screen.getByPlaceholder("What should the bot do each time?").fill("Summarize the week.");
  await hui.flip(screen.getByText("Weekly", { exact: true }).first());
  // A weekday other than the form's Monday default proves the picker's hidden field is what the routine reads.
  await hui.picker(screen, { prefix: "Day of the week" }).tap();
  await screen.getByTestId("picker-list", { visible: true }).getByRole("option", { name: "Wednesday", exact: true }).tap();
  await typeSegments(screen, "Weekly time", [["hour", "09"], ["minute", "30"], ["AM/PM", "a"]]);
  await screen.getByRole("button", "Add routine").tap();
  await expect(screen.getByText(/^Wednesdays at 09:30 · next /u)).toBeVisible();
  expect((await tasks()).find((task) => task.name === "Weekly digest")!.schedule).
    toEqual(expect.objectContaining({ kind: "cron", expression: "30 9 * * 3", timezone: zone }));

  await screen.getByPlaceholder("Inbox digest").fill("Interval digest");
  await screen.getByPlaceholder("What should the bot do each time?").fill("Summarize what changed.");
  await hui.flip(screen.getByText("Every", { exact: true }).first());
  await screen.getByLabel("Repeat every").fill("2");
  // Minutes are not the form's hours default, so the schedule proves the unit picker's own field is read.
  await hui.picker(screen, { prefix: "Interval unit" }).tap();
  await screen.getByTestId("picker-list", { visible: true }).getByRole("option", { name: "minutes", exact: true }).tap();
  await screen.getByRole("button", "Add routine").tap();
  await expect(screen.getByText("Interval digest", { exact: true })).toBeVisible();
  expect((await tasks()).find((task) => task.name === "Interval digest")!.schedule).toEqual(expect.objectContaining({ kind: "every", everyMs: 120_000 }));

  await screen.getByPlaceholder("Inbox digest").fill("One-off digest");
  await screen.getByPlaceholder("What should the bot do each time?").fill("Summarize once.");
  await hui.flip(screen.getByText("Once", { exact: true }).first());
  await tapTheOnceLabel(screen);
  await typeSegments(screen, "Run once at", [["month", "01"], ["day", "02"], ["year", "2030"], ["hour", "08"], ["minute", "15"], ["AM/PM", "a"]]);
  await screen.getByRole("button", "Add routine").tap();
  await expect(screen.getByText("One-off digest", { exact: true })).toBeVisible();
  expect((await tasks()).find((task) => task.name === "One-off digest")!.schedule).toEqual(expect.objectContaining({ kind: "at", at: new Date(2030, 0, 2, 8, 15).toISOString() }));

  const refusal = await hui.intercept("POST", /\/__hui\/automation\/tasks$/u);
  await screen.getByPlaceholder("Inbox digest").fill("Second digests");
  await screen.getByPlaceholder("What should the bot do each time?").fill("Summarize again.");
  await screen.getByRole("button", "Add routine").tap();
  await refusal.reject(400, "The gateway refused this routine.");
  await expect(screen.getByText("The gateway refused this routine.")).toBeVisible();
  expect(await screen.getByPlaceholder("Inbox digest").inputValue()).toBe("Second digests");
  expect(await screen.getByPlaceholder("What should the bot do each time?").inputValue()).toBe("Summarize again.");
});

test("a routine's switch pauses and resumes it on its page and the overview, and Delete removes it from both and from Automations", { tags: ["BOT-042"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = await makeBot(hui, "Routine owner");
  await hui.api("POST", "/__hui/automation/tasks", {
    name: "Weekly digest", sessionId: bot.sessionId, prompt: "Summarize the week.", enabled: true,
    schedule: { kind: "cron", expression: "0 9 * * 1", timezone: "UTC" },
  });
  const tasks = async () => (await hui.api<{ tasks: { sessionId: string; enabled: boolean }[] }>("GET", "/__hui/automation")).tasks.filter((task) => task.sessionId === bot.sessionId);
  await hui.open("/cron");
  await expect(screen.getByTestId("page-title")).toHaveText("Automations");
  await expect(screen.getByRole("button", "Edit Weekly digest")).toBeVisible();
  await openRoutines(screen, hui, bot);
  await expect(screen.getByText(/^Mondays at 09:00 · next /u)).toBeVisible();

  await hui.flip(screen.getByRole("switch", "Enable Weekly digest"));
  await expect(screen.getByText(/^Mondays at 09:00 · paused$/u)).toBeVisible();
  await expect(screen.getByRole("switch", "Enable Weekly digest")).toBeChecked({ checked: false });
  await hui.flip(screen.getByRole("switch", "Enable Weekly digest"));
  await expect(screen.getByText(/^Mondays at 09:00 · next /u)).toBeVisible();
  await expect(screen.getByRole("switch", "Enable Weekly digest")).toBeChecked();

  await screen.getByRole("button", "Back to Routine owner").tap();
  const overviewSwitch = screen.getByRole("switch", "Enable Weekly digest");
  await expect(overviewSwitch).toBeChecked();
  await hui.flip(overviewSwitch);
  await expect(screen.getByText(/^Mondays at 09:00 · paused$/u)).toBeVisible();
  await expect.poll(async () => (await tasks()).map((task) => task.enabled)).toEqual([false]);
  await expect(overviewSwitch).toBeChecked({ checked: false });
  await hui.flip(overviewSwitch);
  await expect(screen.getByText(/^Mondays at 09:00 · next /u)).toBeVisible();
  await expect(overviewSwitch).toBeChecked();
  await hui.flip(overviewSwitch);
  await expect(screen.getByText(/^Mondays at 09:00 · paused$/u)).toBeVisible();

  await screen.getByText("Weekly digest", { exact: true }).tap();
  await expect(screen.getByText(/^Mondays at 09:00 · paused$/u)).toBeVisible();
  await hui.flip(screen.getByRole("switch", "Enable Weekly digest"));
  await expect(screen.getByText(/^Mondays at 09:00 · next /u)).toBeVisible();

  await screen.getByRole("button", "Delete Weekly digest").tap();
  await expect(screen.getByText("Weekly digest", { exact: true })).toBeHidden();
  await expect(screen.getByText(/^No routines yet\./u)).toBeVisible();
  await screen.getByRole("button", "Back to Routine owner").tap();
  await expect(screen.getByText(/^No routines yet\. Ask Routine owner to do something on a schedule, or add one\.$/u)).toBeVisible();
  await expect.poll(async () => await tasks()).toEqual([]);
  await hui.open("/cron");
  await expect(screen.getByTestId("page-title")).toHaveText("Automations");
  await expect(screen.getByRole("button", "Edit Weekly digest")).toBeHidden();
});