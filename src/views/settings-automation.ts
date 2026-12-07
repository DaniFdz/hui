/**
 * Automation settings region. The scheduler, its tasks and its run history are
 * owned by HUI (`server/automation.ts`); PI has no scheduler contract to reuse.
 * Rendering stays free of fetches: every mutation is a prop callback.
 */
import { html, nothing } from "lit";
import { SETTINGS_COPY } from "../lib/settings/pages.ts";
import type {
  AutomationRun,
  AutomationSchedule,
  AutomationSnapshot,
  AutomationTask,
  AutomationTaskInput,
} from "../api/schema/automation.ts";
import type { SessionView } from "../api/sessions.ts";
import { routineCadenceSummary, routineFacts } from "../lib/bots/routines.ts";
import { automationRunLabel, automationRunRecoveryDetail } from "../lib/automation-recovery.ts";
import { icons } from "../lib/icons.ts";
import { labelDropdown, closeDropdownOnEscape } from "../lib/web-awesome.ts";
import "../components/ui-sdk/menu.ts";
import {
  renderSettingsChoice,
  renderSettingsForm,
  renderSettingsInput,
  renderSettingsIntro,
  renderSettingsMuted,
  renderSettingsRow,
  renderSettingsSection,
  renderSettingsState,
  renderSettingsStatus,
  renderSettingsSwitch,
  renderSettingsTextarea,
} from "./settings-layout.ts";

export type AutomationProps = {
  /** `undefined` while loading, so an empty task list is never shown as "none". */
  automation: AutomationSnapshot | undefined;
  automationError: string;
  automationPending: boolean;
  /** Rejected form input, reported next to the create form. */
  automationFormError: string;
  /** A refused task or run action, reported next to the list that owns it. */
  automationActionError: string;
  /** Every registered session. Bot chats label their routines but are not
   * offered as targets: a bot's routines are added from its own panel. */
  sessions: readonly SessionView[];
  onRetryAutomation: () => void;
  /** Resolves `true` once the scheduler accepted the task, so the form clears. */
  onCreateAutomationTask: (input: AutomationTaskInput) => Promise<boolean>;
  automationEditingId: string;
  onEditAutomationTask: (task: AutomationTask) => void;
  onCancelAutomationEdit: () => void;
  onUpdateAutomationTask: (task: AutomationTask, input: AutomationTaskInput) => Promise<boolean>;
  onAutomationFormError: (message: string) => void;
  onSetAutomationEnabled: (task: AutomationTask, enabled: boolean) => void;
  onDeleteAutomationTask: (task: AutomationTask) => void;
  onRunAutomationTask: (task: AutomationTask) => void;
  onCancelAutomationRun: (run: AutomationRun) => void;
};

export type AutomationState = "loading" | "error" | "ready";

export function automationState(
  props: Pick<AutomationProps, "automation" | "automationError">,
): AutomationState {
  if (props.automation) return "ready";
  return props.automationError ? "error" : "loading";
}

/** A run is only cancellable while the scheduler still owns it. */
export function runIsActive(run: AutomationRun): boolean {
  return run.status === "queued" || run.status === "running";
}

export function describeSchedule(schedule: AutomationSchedule): string {
  if (schedule.kind === "at") return `Once at ${formatTimestamp(schedule.at)}`;
  if (schedule.kind === "every") {
    const minutes = Math.round(schedule.everyMs / 60_000);
    if (minutes % 1440 === 0) {
      const days = minutes / 1440;
      return `Every ${days === 1 ? "day" : `${days} days`}`;
    }
    if (minutes % 60 === 0) {
      const hours = minutes / 60;
      return `Every ${hours === 1 ? "hour" : `${hours} hours`}`;
    }
    return `Every ${minutes === 1 ? "minute" : `${minutes} minutes`}`;
  }
  return `Cron ${schedule.expression} (${schedule.timezone})`;
}

/** A bot routine's schedule as its panel wrote it ("Daily at 08:00",
 * "Mondays at 09:30"); anything else as the scheduler's own kinds. */
export function describeRoutineSchedule(schedule: AutomationSchedule): string {
  return routineCadenceSummary(schedule) ?? describeSchedule(schedule);
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString();
}

export class AutomationFormError extends Error {}

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Local browser time, because `datetime-local` carries no offset. */
function localDateTimeToIso(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new AutomationFormError("Run at must be a valid date and time.");
  return new Date(parsed).toISOString();
}

export function scheduleFromForm(form: FormData): AutomationSchedule {
  const kind = field(form, "scheduleKind");
  if (kind === "at") {
    const at = field(form, "at");
    if (!at) throw new AutomationFormError("Choose the date and time to run once.");
    return { kind: "at", at: localDateTimeToIso(at) };
  }
  if (kind === "every") {
    const minutes = Number(field(form, "everyMinutes"));
    if (!Number.isInteger(minutes) || minutes < 1) {
      throw new AutomationFormError("Repeat interval must be a whole number of minutes, at least 1.");
    }
    return { kind: "every", everyMs: minutes * 60_000 };
  }
  if (kind === "cron") {
    const expression = field(form, "cronExpression");
    if (!expression) throw new AutomationFormError("Enter a five-field cron expression.");
    const timezone = field(form, "cronTimezone") || localTimezone();
    return { kind: "cron", expression, timezone };
  }
  throw new AutomationFormError("Choose a schedule kind.");
}

export function taskInputFromForm(form: FormData): AutomationTaskInput {
  const name = field(form, "name");
  if (!name) throw new AutomationFormError("Name the task.");
  const sessionId = field(form, "sessionId");
  if (!sessionId) throw new AutomationFormError("Choose the session the task runs in.");
  // What the task does: a prompt, or a script that sends its own. A script task sends no prompt of its own.
  const kind: AutomationTaskInput["kind"] = field(form, "kind") === "script" ? "script" : "prompt";
  const prompt = field(form, "prompt");
  const script = field(form, "script");
  if (kind === "script" ? !script : !prompt) {
    throw new AutomationFormError(kind === "script" ? "Write the script the task runs." : "Write the prompt the task sends.");
  }
  const timeoutSeconds = Number(field(form, "timeoutSeconds") || "900");
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 86_400) {
    throw new AutomationFormError("Timeout must be a whole number between 10 and 86400 seconds.");
  }
  return {
    name,
    description: field(form, "description"),
    sessionId,
    kind,
    ...(kind === "script" ? { script } : {}),
    prompt: kind === "script" ? "" : prompt,
    schedule: scheduleFromForm(form),
    timeoutSeconds,
  };
}

export function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function sessionLabel(props: AutomationProps, sessionId: string): string {
  const session = props.sessions.find((item) => item.id === sessionId);
  if (!session) return `${sessionId} (missing)`;
  if (session.bot) return `Bot · ${session.bot.name}`;
  return session.group ? `${session.group} — ${session.title}` : session.title;
}

function renderTask(props: AutomationProps, task: AutomationTask) {
  const lastRun = props.automation?.runs.find((run) => run.taskId === task.id);
  const retryAt = lastRun?.status === "queued" ? lastRun.retryAt : undefined;
  // Bot routines read as their bot's panel shows them; other tasks keep the generic summary.
  const routine = props.sessions.some((session) => session.id === task.sessionId && session.bot);
  // Who made it when a bot did, by its handle now, and a temporary task's limits.
  const facts = [
    ...(task.kind === "script" ? ["script"] : []),
    ...routineFacts(task, { handle: (botId) => props.sessions.find((session) => session.bot?.id === botId)?.bot?.handle }),
  ];
  return html`
    <article class="cron-table__row ${task.enabled ? "" : "cron-table__row--paused"}" data-task=${task.id}>
      <button type="button" class="cron-table__name" @click=${() => props.onEditAutomationTask(task)} aria-label=${`Edit ${task.name}`}>
        <span class="cron-table__state" aria-hidden="true"><span class="cron-table__state-dot"></span></span>
        <span class="cron-table__name-copy"><span class="cron-table__name-line"><span class="cron-table__name-text">${task.name}</span></span>
          <span class="cron-table__name-meta"><span class="cron-table__description">${task.description || sessionLabel(props, task.sessionId)}</span>${facts.map((fact) => html`<span class="cron-table__meta-separator" aria-hidden="true">·</span><span class="cron-table__fact">${fact}</span>`)}</span>
        </span>
      </button>
      <span class="cron-table__cell cron-table__schedule"><span class="cron-table__cell-label">Schedule</span><span class="cron-table__cell-value">${routine ? describeRoutineSchedule(task.schedule) : describeSchedule(task.schedule)}</span></span>
      <span class="cron-table__cell cron-table__next"><span class="cron-table__cell-label">${retryAt ? "Next retry" : "Next run"}</span><span class="cron-table__cell-value" data-hui-tooltip=${retryAt ? `Next retry ${formatTimestamp(retryAt)}` : nothing}>${formatTimestamp(retryAt ?? task.nextRunAt)}</span></span>
      <span class="cron-table__cell cron-table__last"><span class="cron-table__cell-label">Last run</span><span class="cron-table__cell-value" data-hui-tooltip=${lastRun ? [automationRunLabel(lastRun), automationRunRecoveryDetail(lastRun, formatTimestamp), lastRun.error].filter(Boolean).join(" · ") : nothing}>${lastRun ? automationRunLabel(lastRun) : "—"}</span></span>
      <span class="cron-table__actions">
        <button type="button" class="btn btn--sm btn--ghost cron-row-run" ?disabled=${props.automationPending} @click=${() => props.onRunAutomationTask(task)} data-hui-tooltip="Run now" aria-label=${`Run now: ${task.name}`}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg>
        </button>
        ${renderSettingsSwitch({ label: `Enable ${task.name}`, checked: task.enabled, onChange: (checked) => props.onSetAutomationEnabled(task, checked), disabled: props.automationPending })}
        <hui-menu class="cron-job-menu" placement="bottom-end" @wa-show=${labelDropdown} @keydown=${closeDropdownOnEscape}
          @wa-select=${(event: CustomEvent<{ item: { value: string } }>) => {
            if (props.automationPending) return;
            if (event.detail.item.value === "edit") props.onEditAutomationTask(task);
            if (event.detail.item.value === "delete") props.onDeleteAutomationTask(task);
          }}>
          <button slot="trigger" type="button" class="btn btn--sm btn--ghost cron-job-menu__trigger" aria-label=${`Actions for ${task.name}`}>${icons.moreHorizontal}</button>
          <hui-menu-item value="edit" class="cron-job-menu__item" ?disabled=${props.automationPending}><span class="session-menu__text">Edit</span></hui-menu-item>
          <hui-menu-item value="delete" class="cron-job-menu__item danger" ?disabled=${props.automationPending}><span class="session-menu__text">Delete</span></hui-menu-item>
        </hui-menu>
      </span>
    </article>
  `;
}

function renderRun(props: AutomationProps, run: AutomationRun) {
  const recovery = automationRunRecoveryDetail(run, formatTimestamp);
  return html`
    <article class="cron-run-entry" data-run=${run.id} data-testid="automation-run">
      <div class="cron-run-entry__header">
        <span class="cron-run-entry__title">${run.taskName}</span>
        ${renderSettingsStatus({ tone: "muted", label: automationRunLabel(run), role: "note", dot: false })}
      </div>
      <p class="cron-run-entry__facts">
        ${run.source === "manual" ? "Manual" : "Scheduled"} · started ${formatTimestamp(run.startedAt ?? run.createdAt)}
        ${run.finishedAt ? html` · finished ${formatTimestamp(run.finishedAt)}` : nothing}
      </p>
      ${run.kind === "script"
        ? html`<p class="cron-run-entry__facts">${run.delivery ? "Prompt sent" : "No prompt sent"}</p>`
        : nothing}
      ${recovery ? html`<p class="cron-run-entry__body">${recovery}</p>` : nothing}
      ${run.summary ? html`<p class="cron-run-entry__body">${run.summary}</p>` : nothing}
      ${run.kind === "script" && run.output
        ? html`<div class="cron-run-entry__body"><pre class="cron-script-output" data-testid="automation-script-output">${run.output}</pre></div>`
        : nothing}
      ${run.error ? html`<p class="cron-run-entry__body" role="alert">${run.error}</p>` : nothing}
      ${runIsActive(run)
        ? html`<div class="automation-actions cron-detail-actions">
            <button
              type="button"
              class="btn"
              ?disabled=${props.automationPending}
              @click=${() => props.onCancelAutomationRun(run)}
            >Cancel</button>
          </div>`
        : nothing}
    </article>
  `;
}

function localDateTimeValue(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.valueOf() - offset).toISOString().slice(0, 16);
}

function scheduleValue(task: AutomationTask | undefined, kind: AutomationSchedule["kind"]): string {
  if (!task || task.schedule.kind !== kind) return "";
  if (kind === "cron" && task.schedule.kind === "cron") return task.schedule.expression;
  if (kind === "every" && task.schedule.kind === "every") return String(task.schedule.everyMs / 60_000);
  if (kind === "at" && task.schedule.kind === "at") return localDateTimeValue(task.schedule.at);
  return "";
}

function renderTaskForm(props: AutomationProps) {
  const editing = props.automation?.tasks.find((task) => task.id === props.automationEditingId);
  // Bot chats are not offered as targets, except the one a bot routine being edited already uses.
  const targets = props.sessions.filter((session) => !session.bot || session.id === editing?.sessionId);
  const initialKind = editing?.schedule.kind ?? "cron";
  // What the task does: a prompt, or a codemode script that sends its own. A new task sends a prompt.
  const initialTaskKind = editing?.kind ?? "prompt";
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    try {
      const input = taskInputFromForm(new FormData(form));
      // Keeps rejected input on screen: only an accepted task clears the form.
      const mutation = editing
        ? props.onUpdateAutomationTask(editing, { ...input, enabled: editing.enabled })
        : props.onCreateAutomationTask(input);
      void mutation.then((created) => {
        if (!created) return;
        if (editing) {
          props.onCancelAutomationEdit();
          return;
        }
        form.reset();
        // Property bindings do not establish HTML default values. Restore the
        // actual defaults explicitly after an accepted create.
        const timezone = form.elements.namedItem("cronTimezone");
        if (timezone instanceof HTMLInputElement) timezone.value = localTimezone();
        const timeout = form.elements.namedItem("timeoutSeconds");
        if (timeout instanceof HTMLInputElement) timeout.value = "900";
        form.setAttribute("data-schedule", "cron");
        syncScheduleVisibility(form, "cron");
        form.setAttribute("data-task-kind", "prompt");
        syncTaskKindVisibility(form, "prompt");
      });
    } catch (error) {
      props.onAutomationFormError(
        error instanceof AutomationFormError ? error.message : "Could not read the task form.",
      );
    }
  };
  // Keep inactive fields hidden in the DOM as well as in the fallback CSS.
  const selectSchedule = (value: string, select: HTMLElement) => {
    const form = select.closest("form");
    form?.setAttribute("data-schedule", value);
    if (form) syncScheduleVisibility(form, value);
  };
  const selectTaskKind = (value: string, select: HTMLElement) => {
    const form = select.closest("form");
    form?.setAttribute("data-task-kind", value);
    if (form) syncTaskKindVisibility(form, value);
  };
  // One labelled row whose control is the form's own cluster: the row slot stays the row slot, and the kind
  // classes `syncScheduleVisibility`, `syncTaskKindVisibility` and the fallback CSS address stay on the row.
  const field = (args: {
    title: string;
    control: unknown;
    kind?: AutomationSchedule["kind"] | AutomationTask["kind"];
    stacked?: boolean;
  }) =>
    renderSettingsRow({
      as: "label",
      className: args.kind === undefined ? "automation-field" : `automation-field automation-field--${args.kind}`,
      stacked: args.stacked,
      title: args.title,
      hidden: args.kind === undefined
        ? undefined
        : args.kind === "prompt" || args.kind === "script" ? initialTaskKind !== args.kind : initialKind !== args.kind,
      control: html`<span class="cron-control">${args.control}</span>`,
    });
  return renderSettingsSection({
    heading: editing ? "Edit task" : "New task",
    description: targets.length
      ? "The task sends its prompt to an existing session on the schedule you pick."
      : "Start a session first: automation runs inside a session HUI already owns.",
    // The form is the card: its rows and its actions share one surface, and it stays one form element.
    card: "none",
    reason: "the create form is the card, so its rows and actions share one surface and it stays one form",
    body: renderSettingsForm({
      className: "hui-automation-form",
      data: { id: "automation-task-form", "data-schedule": initialKind, "data-task-kind": initialTaskKind },
      novalidate: true,
      onSubmit: submit,
      body: html`
        ${field({ title: "Name", control: renderSettingsInput({ label: "Name", name: "name", maxLength: 200, placeholder: "Nightly review", value: editing?.name ?? "" }) })}
        ${field({ title: "Description", control: renderSettingsInput({ label: "Description", name: "description", maxLength: 500, placeholder: "Optional", value: editing?.description ?? "" }) })}
        ${field({ title: "Session", control: renderSettingsChoice({
          label: "Session",
          name: "sessionId",
          placeholder: "Choose a session",
          value: editing?.sessionId ?? "",
          disabled: !targets.length,
          options: targets.map((session) => ({ value: session.id, label: sessionLabel(props, session.id) })),
          showOptionTooltips: false,
        }) })}
        ${field({ title: "Schedule", control: renderSettingsChoice({
          label: "Schedule",
          name: "scheduleKind",
          value: initialKind,
          options: [
            { value: "cron", label: "Cron expression" },
            { value: "every", label: "Repeat interval" },
            { value: "at", label: "Once" },
          ],
          onChangeTarget: selectSchedule,
          showOptionTooltips: false,
        }) })}
        ${field({ kind: "cron", title: "Cron expression", control: renderSettingsInput({ label: "Cron expression", name: "cronExpression", spellcheck: false, placeholder: "0 9 * * 1-5", value: scheduleValue(editing, "cron") }) })}
        ${field({ kind: "cron", title: "Cron timezone", control: renderSettingsInput({ label: "Cron timezone", name: "cronTimezone", spellcheck: false, value: editing?.schedule.kind === "cron" ? editing.schedule.timezone : localTimezone() }) })}
        ${field({ kind: "every", title: "Repeat every (minutes)", control: renderSettingsInput({ label: "Repeat every (minutes)", name: "everyMinutes", type: "number", min: 1, step: 1, placeholder: "60", value: scheduleValue(editing, "every") }) })}
        ${field({ kind: "at", title: "Run once at", control: renderSettingsInput({ label: "Run once at", name: "at", type: "datetime-local", value: scheduleValue(editing, "at") }) })}
        ${field({ title: "Task kind", control: renderSettingsChoice({
          label: "Task kind",
          name: "kind",
          value: initialTaskKind,
          options: [
            { value: "prompt", label: "Prompt" },
            { value: "script", label: "Script" },
          ],
          onChangeTarget: selectTaskKind,
          showOptionTooltips: false,
        }) })}
        ${field({ stacked: true, kind: "prompt", title: "Prompt", control: renderSettingsTextarea({ label: "Prompt", name: "prompt", maxLength: 20000, placeholder: "What should the session do?", value: editing?.prompt ?? "" }) })}
        ${field({ stacked: true, kind: "script", title: "Script", control: renderSettingsTextarea({ label: "Script", className: "automation-script", name: "script", maxLength: 20000, spellcheck: false, placeholder: "await hui.prompt(\"Summarise today\")", value: editing?.script ?? "" }) })}
        ${field({ title: "Timeout (seconds)", control: renderSettingsInput({ label: "Timeout (seconds)", name: "timeoutSeconds", type: "number", min: 10, max: 86400, step: 1, value: String(editing?.timeoutSeconds ?? 900) }) })}
        <div class="automation-actions cron-editor-actions">
          <button type="submit" class="btn" ?disabled=${props.automationPending || !targets.length}>${editing ? "Update task" : "Create task"}</button>
          ${editing ? html`<button type="button" class="btn" ?disabled=${props.automationPending} @click=${props.onCancelAutomationEdit}>Cancel edit</button>` : nothing}
        </div>
        ${props.automationFormError
          ? renderSettingsState({ kind: "error", content: props.automationFormError })
          : nothing}
      `,
    }),
  });
}

function syncScheduleVisibility(form: HTMLFormElement, kind: string) {
  for (const schedule of ["cron", "every", "at"]) {
    for (const field of form.querySelectorAll<HTMLElement>(`.automation-field--${schedule}`)) {
      field.hidden = schedule !== kind;
    }
  }
}

function syncTaskKindVisibility(form: HTMLFormElement, kind: string) {
  for (const taskKind of ["prompt", "script"]) {
    for (const row of form.querySelectorAll<HTMLElement>(`.automation-field--${taskKind}`)) {
      row.hidden = taskKind !== kind;
    }
  }
}

export function renderAutomationPage(props: AutomationProps) {
  const state = automationState(props);
  if (state !== "ready") {
    return html`
      ${renderSettingsIntro(SETTINGS_COPY.intros.automation)}
      ${renderSettingsState({
        kind: state === "error" ? "error" : "loading",
        content: state === "error" ? props.automationError : "Reading automation state…",
        retry: state === "error" ? { label: "Retry", onClick: props.onRetryAutomation } : undefined,
      })}
    `;
  }
  const snapshot = props.automation as AutomationSnapshot;
  const { tasks, runs, scheduler: { nextWakeAt } } = snapshot;
  return html`<div class="cron-page settings-stack">
    ${renderSettingsIntro(SETTINGS_COPY.intros.automation)}
    ${renderSettingsSection({
      heading: "Scheduler",
      description: snapshot.scheduler.activeRuns
        ? `${snapshot.scheduler.activeRuns} run${snapshot.scheduler.activeRuns === 1 ? "" : "s"} in flight`
        : "Idle.",
      body: renderSettingsRow({
        title: "Next wake",
        description: "When the scheduler next checks for due tasks.",
        control: renderSettingsMuted(formatTimestamp(nextWakeAt)),
      }),
    })}
    ${props.automationActionError
      ? renderSettingsState({
          kind: "error",
          content: props.automationActionError,
          className: "automation-action-error",
          data: { "data-automation-action-error": true },
        })
      : nothing}
    ${renderSettingsSection({
      heading: "Tasks",
      description: tasks.length ? `${tasks.length} task${tasks.length === 1 ? "" : "s"} configured` : "No tasks configured.",
      body: tasks.length
        ? html`<div class="cron-table"><div class="cron-table__head"><span>Task</span><span>Schedule</span><span>Next run</span><span>Last run</span><span></span></div>${tasks.map((task) => renderTask(props, task))}</div>`
        : renderSettingsRow({
            title: "Nothing scheduled",
            description: "Create a task below to run a prompt on a schedule.",
            control: renderSettingsMuted("—"),
          }),
    })}
    ${renderTaskForm(props)}
    ${renderSettingsSection({
      heading: "Run history",
      description: runs.length ? `${runs.length} recorded run${runs.length === 1 ? "" : "s"}` : "No runs recorded yet.",
      body: runs.length
        ? html`<div class="cron-runs cron-history"><div class="cron-runs__list">${runs.map((run) => renderRun(props, run))}</div></div>`
        : renderSettingsRow({
            title: "No runs",
            description: "Manual and scheduled runs appear here with their outcome.",
            control: renderSettingsMuted("—"),
          }),
    })}
    ${props.automationError
      ? renderSettingsState({ kind: "error", content: html`Refresh failed: ${props.automationError}` })
      : nothing}
  </div>`;
}
