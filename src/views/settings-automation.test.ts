import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import {
  AutomationFormError,
  automationState,
  describeRoutineSchedule,
  describeSchedule,
  formatTimestamp,
  runIsActive,
  renderAutomationPage,
  type AutomationProps,
  scheduleFromForm,
  taskInputFromForm,
} from "./settings-automation.ts";
import type { AutomationRun, AutomationSnapshot, AutomationTask } from "../api/schema/automation.ts";

function form(fields: Record<string, string | undefined>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) data.set(key, value);
  return data;
}

const READY: AutomationSnapshot = {
  scheduler: { enabled: true, activeRuns: 0, nextWakeAt: null },
  tasks: [],
  runs: [],
};

function run(status: AutomationRun["status"]): AutomationRun {
  return {
    id: "run-1",
    taskId: "task-1",
    taskName: "Nightly review",
    sessionId: "session-1",
    source: "manual",
    status,
    createdAt: "2026-09-23T08:00:00.000Z",
  };
}

test("automation distinguishes loading, failure and ready states", () => {
  assert.equal(automationState({ automation: undefined, automationError: "" }), "loading");
  assert.equal(automationState({ automation: undefined, automationError: "boom" }), "error");
  // A snapshot wins: a stale refresh error must not hide known scheduler state.
  assert.equal(automationState({ automation: READY, automationError: "boom" }), "ready");
});

test("schedules read as the cadence the scheduler will actually use", () => {
  assert.equal(describeSchedule({ kind: "every", everyMs: 60_000 }), "Every minute");
  assert.equal(describeSchedule({ kind: "every", everyMs: 15 * 60_000 }), "Every 15 minutes");
  assert.equal(describeSchedule({ kind: "every", everyMs: 60 * 60_000 }), "Every hour");
  assert.equal(describeSchedule({ kind: "every", everyMs: 3 * 60 * 60_000 }), "Every 3 hours");
  assert.equal(describeSchedule({ kind: "every", everyMs: 1440 * 60_000 }), "Every day");
  assert.equal(describeSchedule({ kind: "every", everyMs: 2 * 1440 * 60_000 }), "Every 2 days");
  assert.equal(
    describeSchedule({ kind: "cron", expression: "0 9 * * 1-5", timezone: "Europe/Madrid" }),
    "Cron 0 9 * * 1-5 (Europe/Madrid)",
  );
});

test("bot routines read as their panel wrote them, with the generic summary for anything else", () => {
  assert.equal(describeRoutineSchedule({ kind: "cron", expression: "0 8 * * *", timezone: "Europe/Madrid" }), "Daily at 08:00");
  assert.equal(describeRoutineSchedule({ kind: "cron", expression: "30 9 * * 1", timezone: "Europe/Madrid" }), "Mondays at 09:30");
  assert.equal(describeRoutineSchedule({ kind: "cron", expression: "0 9 * * 1-5", timezone: "Europe/Madrid" }), "Cron 0 9 * * 1-5 (Europe/Madrid)");
  assert.equal(describeRoutineSchedule({ kind: "every", everyMs: 2 * 60 * 60_000 }), "Every 2 hours");
});

test("missing and unparseable timestamps stay honest instead of rendering as a date", () => {
  assert.equal(formatTimestamp(null), "—");
  assert.equal(formatTimestamp(undefined), "—");
  assert.equal(formatTimestamp(""), "—");
  assert.equal(formatTimestamp("not-a-date"), "not-a-date");
});

test("only queued and running runs can be cancelled", () => {
  assert.equal(runIsActive(run("queued")), true);
  assert.equal(runIsActive(run("running")), true);
  for (const status of ["completed", "failed", "skipped", "cancelled"] as const) {
    assert.equal(runIsActive(run(status)), false);
  }
});

/** Nested templates expose the same recorded state, without a browser or CSS. Booleans stay readable, so a binding
 * such as `?hidden` is inspectable: `?hidden="true"` is an attribute the browser keeps, `?hidden="false"` one it drops. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

/** The ready region, rendered: the sections, the create form and its rows, as the scheduler's snapshot draws them. */
function readyPage(overrides: Partial<AutomationProps> = {}): string {
  return markup(renderAutomationPage({
    automation: READY, sessions: [], automationEditingId: "", ...overrides,
  } as unknown as AutomationProps));
}

test("automation renders recovery details and retains cancellation for a queued retry", () => {
  const retry = { ...run("queued"), attempt: 1, retryAt: "2026-10-18T08:00:30.000Z", error: "Worker is offline" };
  const attention = { ...run("failed"), id: "r2", error: "Missing credential", failure: { kind: "configuration" as const, needsAttention: true } };
  const page = markup(renderAutomationPage({
    automation: { ...READY, runs: [retry, attention] }, sessions: [], automationEditingId: "",
  } as unknown as AutomationProps));
  assert.match(page, /Retry scheduled/);
  assert.match(page, /Attempt 1 · Next retry/);
  assert.ok(page.includes(formatTimestamp(retry.retryAt)));
  assert.match(page, /Needs attention/);
  assert.match(page, /Check the target session, model and credentials/);
  assert.match(page, /Worker is offline/);
  assert.match(page, /Missing credential/);
  assert.equal(page.match(/>Cancel<\/button>/g)?.length, 1, "only the queued retry has a Cancel action");
  // A run's outcome is a word about the run, not a status of the thing beside it: it never carries a dot.
  assert.match(page, /<span class="settings-status" role="note"/u, "the outcome is still the shared status note");
  assert.doesNotMatch(page, /settings-status__dot/u, "no run outcome grows a dot it never had");
});

test("the form builds each schedule kind in the shape the server accepts", () => {
  assert.deepEqual(
    scheduleFromForm(form({ scheduleKind: "cron", cronExpression: " 0 9 * * 1-5 ", cronTimezone: "UTC" })),
    { kind: "cron", expression: "0 9 * * 1-5", timezone: "UTC" },
  );
  assert.deepEqual(scheduleFromForm(form({ scheduleKind: "every", everyMinutes: "90" })), {
    kind: "every",
    everyMs: 5_400_000,
  });
  const once = scheduleFromForm(form({ scheduleKind: "at", at: "2027-01-02T03:04" }));
  assert.equal(once.kind, "at");
  // `datetime-local` has no offset, so the local value becomes a real instant.
  assert.equal(
    once.kind === "at" ? once.at : "",
    new Date(Date.parse("2027-01-02T03:04")).toISOString(),
  );
});

test("the form rejects schedules the scheduler could never run", () => {
  for (const fields of [
    { scheduleKind: "cron", cronExpression: "" },
    { scheduleKind: "every", everyMinutes: "0" },
    { scheduleKind: "every", everyMinutes: "1.5" },
    { scheduleKind: "every", everyMinutes: "" },
    { scheduleKind: "at", at: "" },
    { scheduleKind: "" },
  ]) {
    assert.throws(() => scheduleFromForm(form(fields)), AutomationFormError);
  }
});

test("a task input carries the trimmed fields and the default timeout", () => {
  const input = taskInputFromForm(
    form({
      name: "  Nightly review  ",
      description: "  Summarize the day  ",
      sessionId: " session-1 ",
      prompt: "  Review open work  ",
      scheduleKind: "cron",
      cronExpression: "0 9 * * *",
      cronTimezone: "Europe/Madrid",
    }),
  );
  assert.deepEqual(input, {
    name: "Nightly review",
    description: "Summarize the day",
    sessionId: "session-1",
    kind: "prompt",
    prompt: "Review open work",
    schedule: { kind: "cron", expression: "0 9 * * *", timezone: "Europe/Madrid" },
    timeoutSeconds: 900,
  });
});

test("a script task's input carries its script and an empty prompt", () => {
  const input = taskInputFromForm(form({
    name: "Logs",
    sessionId: "session-1",
    kind: "script",
    script: "  await hui.prompt('Summarise today')  ",
    scheduleKind: "cron",
    cronExpression: "0 9 * * *",
    cronTimezone: "UTC",
  }));
  assert.deepEqual(input, {
    name: "Logs",
    description: "",
    sessionId: "session-1",
    kind: "script",
    script: "await hui.prompt('Summarise today')",
    prompt: "",
    schedule: { kind: "cron", expression: "0 9 * * *", timezone: "UTC" },
    timeoutSeconds: 900,
  });
  // The prompt is the other kind's: a script task never carries one, typed or not.
  const withPrompt = taskInputFromForm(form({
    name: "Logs", sessionId: "session-1", kind: "script", script: "return {}", prompt: "typed by mistake",
    scheduleKind: "cron", cronExpression: "0 9 * * *", cronTimezone: "UTC",
  }));
  assert.equal(withPrompt.prompt, "");
  assert.throws(
    () => taskInputFromForm(form({ name: "Logs", sessionId: "session-1", kind: "script", scheduleKind: "cron", cronExpression: "0 9 * * *" })),
    (error: unknown) => error instanceof AutomationFormError && error.message === "Write the script the task runs.",
  );
});

test("a task input rejects the fields the server would reject", () => {
  const valid = {
    name: "Nightly review",
    sessionId: "session-1",
    prompt: "Review open work",
    scheduleKind: "cron",
    cronExpression: "0 9 * * *",
    cronTimezone: "UTC",
  };
  for (const override of [
    { name: "  " },
    { sessionId: "" },
    { prompt: " " },
    { timeoutSeconds: "9" },
    { timeoutSeconds: "86401" },
    { timeoutSeconds: "30.5" },
  ]) {
    assert.throws(() => taskInputFromForm(form({ ...valid, ...override })), AutomationFormError);
  }
});

test("the automation region renders real controls instead of a pending placeholder", () => {
  const settings = readFileSync(new URL("./settings.ts", import.meta.url), "utf8");
  const automation = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");

  // The page no longer injects its section helper: the region draws its own sections through the layout vocabulary.
  assert.match(settings, /case "automation": return renderAutomationPage\(props\);/u);
  assert.doesNotMatch(settings, /renderAutomationPage\(props, renderSection\)/u);
  assert.doesNotMatch(automation, /SectionRenderer/u);
  // Every piece of the anatomy comes from the module: the section, the row, the form, the state, the field, the switch.
  assert.match(automation, /from "\.\/settings-layout\.ts"/u);
  for (const helper of ["renderSettingsSection", "renderSettingsRow", "renderSettingsForm", "renderSettingsState", "renderSettingsInput", "renderSettingsSwitch"]) {
    assert.match(automation, new RegExp(`\\b${helper}\\(`, "u"), `${helper} draws the region's markup`);
  }
  // Scheduler, the task form, Tasks and Run history: every one of them through the shared section.
  assert.equal(automation.match(/renderSettingsSection\(\{/gu)?.length, 4);
  assert.doesNotMatch(automation, /class="settings-section/u);
  // Its two choices are the shared choice, so a page never draws the control itself.
  assert.match(automation, /renderSettingsChoice\(\{[\s\S]*?name: "sessionId"/u);
  assert.match(automation, /renderSettingsChoice\(\{[\s\S]*?name: "scheduleKind"/u);
  assert.doesNotMatch(automation, /<wa-(?:select|option)\b/u);
  // Dropping it from the pending summaries is what stops the placeholder copy.
  assert.doesNotMatch(settings, /automation: "Scheduled jobs/);
  assert.match(settings, /Exclude<SettingsPage, "appearance" \| "notifications" \| "skills" \| "tools" \| "tool-catalog" \| "models" \| "sessions" \| "automation" \| "security" \| "worktrees" \| "workers" \| "extensions" | "factory" | "voice">/);
});

test("the automation form's choices are the shared picker, never a Web Awesome select", () => {
  const page = readyPage();
  assert.equal(page.match(/<hui-select-picker\b/gu)?.length, 3, "the Task kind, Session and Schedule rows draw the one choice control");
  assert.doesNotMatch(page, /<wa-select\b/u, "no Web Awesome select is left in the form");
  assert.doesNotMatch(page, /<wa-option\b/u, "and none of its options");

  // The rows show a task kind, a schedule kind and a session, and a picker draws each option's value as its own native
  // `title`: hovering would read "prompt", "every", "at" or a raw session id. Every choice turns that off.
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");
  const calls = source.split("renderSettingsChoice({").slice(1).map((call) => call.slice(0, call.indexOf("}) }")));
  assert.equal(calls.length, 3, "the form draws its three choices through the layout module");
  for (const [index, call] of calls.entries()) {
    assert.ok(call.length > 0, `choice ${index + 1} is one call the slice can read`);
    assert.match(call, /showOptionTooltips: false,/u, `choice ${index + 1} keeps its option values out of a native title`);
  }
  assert.match(calls[0]!, /name: "sessionId"/u, "the session choice is still the form's own field");
  assert.ok(calls.some((call) => /name: "kind"/u.test(call)), "the task kind is one of those choices, read by the form's FormData");
});

test("automation keeps the original row-control and field-control containers separate", () => {
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");
  // The row's control slot belongs to the row helper: the page writes the cluster that sits inside it, never the slot.
  assert.doesNotMatch(source, /class="settings-row__control/u);
  // And a field row is a row, not a row that carries the cluster's classes itself.
  assert.doesNotMatch(source, /class="settings-row__control cron-control"/);
  // Every one of the form's twelve fields keeps its own cluster inside the row's control slot.
  assert.equal(readyPage().match(/class="settings-row__control"><span class="cron-control"/g)?.length, 12);
});

test("the create form opens on the task's kind and shows only that kind's fields", () => {
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles/openclaw-workspaces.css", import.meta.url), "utf8");

  // The kind the form opens with reaches the form element itself, which is what the fallback CSS keys off.
  assert.match(source, /data: \{ id: "automation-task-form", "data-schedule": initialKind, "data-task-kind": initialTaskKind \}/u);
  assert.match(source, /select\.closest\("form"\)/);
  assert.match(source, /form\?\.setAttribute\("data-schedule", value\)/);
  assert.match(source, /syncScheduleVisibility\(form, value\)/);
  assert.match(source, /field\.hidden =/);
  for (const kind of ["cron", "every", "at"]) {
    assert.match(
      css,
      new RegExp(`\\.hui-automation-form:not\\(\\[data-schedule="${kind}"\\]\\) \\.automation-field--${kind}`),
    );
  }

  // A new task opens on "cron": the other two kinds' fields are the hidden ones.
  const created = readyPage();
  for (const kind of ["cron", "every", "at"]) assert.match(created, new RegExp(`automation-field--${kind}`), `${kind} rows carry their kind`);
  assert.match(created, /class="settings-row automation-field automation-field--cron" \?hidden="false"/u);
  assert.match(created, /class="settings-row automation-field automation-field--every" \?hidden="true"/u);
  assert.match(created, /class="settings-row automation-field automation-field--at" \?hidden="true"/u);
  // Once is HUI's date field, drawn by the shared input so the page writes no field class: the host carries the name the
  // form reads, and its granularity is the minute a run-once schedule needs.
  assert.match(created, /<hui-date-field[^>]*name="at"/u);
  assert.match(created, /<hui-date-field[^>]*granularity="minute"/u);
  assert.doesNotMatch(created, /type="datetime-local"/u);
  assert.doesNotMatch(source, /class="settings-input/u);

  // Editing a repeating task opens on "every", and the two cron fields and the once field are the hidden ones.
  const repeating: AutomationTask = {
    id: "task-1", name: "Hourly review", description: "", sessionId: "session-1", prompt: "Review", kind: "prompt",
    schedule: { kind: "every", everyMs: 3_600_000 }, enabled: true, timeoutSeconds: 900,
    createdAt: "2026-09-23T08:00:00.000Z", updatedAt: "2026-09-23T08:00:00.000Z", nextRunAt: null,
  };
  const edited = readyPage({ automation: { ...READY, tasks: [repeating] }, automationEditingId: repeating.id });
  assert.match(edited, /class="settings-row automation-field automation-field--every" \?hidden="false"/u);
  assert.match(edited, /class="settings-row automation-field automation-field--cron" \?hidden="true"/u);
  assert.match(edited, /class="settings-row automation-field automation-field--at" \?hidden="true"/u);
  // The two cron fields, the once field and the script field a prompt task never shows.
  assert.equal(edited.match(/\?hidden="true"/g)?.length, 4, "the two cron fields, the once field and the script field");
});

test("choosing Script swaps the prompt row for a script row, and neither is drawn for the other kind", () => {
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles/openclaw-workspaces.css", import.meta.url), "utf8");
  // A new task sends a prompt: its row is shown and the script's is the hidden one.
  const created = readyPage();
  assert.match(source, /"data-task-kind": initialTaskKind/u, "the kind the form opens with reaches the form itself");
  assert.match(created, /class="settings-row settings-row--stacked automation-field automation-field--prompt" \?hidden="false"/u);
  assert.match(created, /class="settings-row settings-row--stacked automation-field automation-field--script" \?hidden="true"/u);
  assert.match(created, /placeholder="What should the session do\?"/u, "the prompt's own field stays");
  assert.match(created, /placeholder="await hui\.prompt\("Summarise today"\)"/u, "and a script has one of its own");
  assert.match(created, /name="script"/u);
  assert.match(created, /maxlength="20000"/u);
  assert.match(created, /class="settings-input automation-script"/u, "the script reads in the terminal's face");
  // Choosing Script moves both the form's own mark and its rows, without a re-render.
  assert.match(source, /const selectTaskKind = \(value: string, select: HTMLElement\) => \{/u);
  assert.match(source, /form\?\.setAttribute\("data-task-kind", value\)/u);
  assert.match(source, /syncTaskKindVisibility\(form, value\)/u);
  assert.match(source, /row\.hidden = taskKind !== kind/u);
  for (const kind of ["prompt", "script"]) {
    assert.match(
      css,
      new RegExp(`\\.hui-automation-form:not\\(\\[data-task-kind="${kind}"\\]\\) \\.automation-field--${kind}`),
    );
  }
  assert.match(css, /\.automation-script \{ font-family: var\(--font-mono\); /u);

  // A script task opens with its script filled in and its prompt row hidden.
  const scripted: AutomationTask = {
    id: "task-2", name: "Logs", description: "", sessionId: "session-1", prompt: "", kind: "script",
    script: "const out = await tools.bash({ command: 'ls' });\ntext(out.stdout);",
    schedule: { kind: "cron", expression: "0 9 * * *", timezone: "UTC" }, enabled: true, timeoutSeconds: 900,
    createdAt: "2026-09-23T08:00:00.000Z", updatedAt: "2026-09-23T08:00:00.000Z", nextRunAt: null,
  };
  const editing = readyPage({ automation: { ...READY, tasks: [scripted] }, automationEditingId: scripted.id });
  assert.match(editing, /class="settings-row settings-row--stacked automation-field automation-field--script" \?hidden="false"/u);
  assert.match(editing, /class="settings-row settings-row--stacked automation-field automation-field--prompt" \?hidden="true"/u);
  assert.match(editing, /const out = await tools\.bash/u, "the script the task holds is what the field shows");
  // A task row says it is a script, where the other facts are drawn.
  assert.match(editing, /<span class="cron-table__fact">script<\/span>/u);
});

test("a script run shows what it printed and whether a prompt went out", () => {
  const ran: AutomationRun = {
    ...run("completed"), id: "run-script", kind: "script", output: "exit 0\nthree files",
    delivery: { text: "Summarise today", before: 0 },
  };
  const quiet: AutomationRun = { ...run("completed"), id: "run-quiet", kind: "script", output: "nothing to report" };
  const page = markup(renderAutomationPage({
    automation: { ...READY, runs: [ran, quiet] }, sessions: [], automationEditingId: "",
  } as unknown as AutomationProps));
  assert.match(page, /<pre class="cron-script-output" data-testid="automation-script-output">exit 0\nthree files<\/pre>/u, "the run's output is drawn as code");
  assert.match(page, /<pre class="cron-script-output" data-testid="automation-script-output">nothing to report<\/pre>/u);
  assert.match(page, /cron-run-entry__body"><pre class="cron-script-output" data-testid="automation-script-output"/u, "inside the body, which scrolls");
  assert.match(page, /Prompt sent/u);
  assert.match(page, /No prompt sent/u);
  // A prompt run has none of it: its summary is what it shows.
  const prompted = markup(renderAutomationPage({
    automation: { ...READY, runs: [{ ...run("completed"), summary: "Reviewed the day" }] }, sessions: [], automationEditingId: "",
  } as unknown as AutomationProps));
  assert.doesNotMatch(prompted, /cron-script-output/u);
  assert.doesNotMatch(prompted, /No prompt sent/u);
  assert.match(prompted, /Reviewed the day/u);
});

test("a refused task action is reported next to the list, not inside the create form", () => {
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");

  assert.match(source, /data-automation-action-error/);
  // A refusal has to look like one, not like the muted notes around it.
  const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");
  assert.match(css, /\.automation-action-error\s*\{[^}]*border: 1px solid var\(--danger\);/s);
  assert.match(css, /\.automation-action-error\s*\{[^}]*background: var\(--danger-subtle\);/s);
});

test("the create form only clears once the scheduler accepted the task", () => {
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");

  assert.match(source, /if \(!created\) return;[\s\S]*?form\.reset\(\);/);
  assert.match(source, /timezone\.value = localTimezone\(\)/);
  assert.match(source, /timeout\.value = "900"/);
  assert.doesNotMatch(source, /schedule\.value = "cron"/, "the picker's own reset restores the field; the page never writes the hidden input");
  assert.match(source, /name: "scheduleKind"/);
  assert.match(source, /onChangeTarget: selectSchedule/);
  assert.match(source, /form\.setAttribute\("data-schedule", "cron"\)/);
});

test("tasks can be edited without losing their enabled state", () => {
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");

  assert.match(source, /<hui-menu-item value="edit"[^>]*><span class="session-menu__text">Edit<\/span><\/hui-menu-item>/);
  assert.doesNotMatch(source, /<wa-dropdown/u, "the routine's action menu is the overlay seam's, on both paths");
  assert.match(source, /import "\.\.\/components\/ui-sdk\/menu\.ts";/u, "and the seam is what registers it");
  assert.match(source, /editing \? "Update task" : "Create task"/);
  assert.match(source, /\{ \.\.\.input, enabled: editing\.enabled \}/);
  assert.match(source, /editing\?\.name \?\? ""/);
  assert.match(source, /editing\?\.prompt \?\? ""/);
});

test("automation validation is owned by HUI instead of native required bubbles", () => {
  const source = readFileSync(new URL("./settings-automation.ts", import.meta.url), "utf8");

  // The form carries the schedule kind it opened with and never lets the browser validate it.
  assert.match(source, /"data-schedule": initialKind/u);
  assert.match(source, /novalidate: true/u);
  assert.doesNotMatch(source, /\srequired(?:\s|>)/);
  assert.match(source, /throw new AutomationFormError\("Name the task\."\)/);
});
