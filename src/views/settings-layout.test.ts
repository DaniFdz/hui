/**
 * Proves the Settings layout vocabulary: the anatomy it writes, the one control per kind, and the state language.
 * The shell (drawer, nav, focus, `inert`) and the pinned sheets are not this module's, so they are not asserted here;
 * `scripts/settings-patterns.test.mjs` proves no page hand-rolls what this file builds.
 */
import assert from "node:assert/strict";
import { html } from "lit";
import { test } from "vitest";
import {
  applySettingsAttributes,
  renderSettingsAction,
  renderSettingsActions,
  renderSettingsChoice,
  renderSettingsDescription,
  renderSettingsForm,
  renderSettingsGroup,
  renderSettingsHeader,
  renderSettingsInput,
  renderSettingsIntro,
  renderSettingsMuted,
  renderSettingsRow,
  renderSettingsRows,
  renderSettingsSection,
  renderSettingsState,
  renderSettingsStatus,
  renderSettingsSwitch,
  renderSettingsTextarea,
  renderSettingsValue,
  settingsChoiceParams,
} from "./settings-layout.ts";
import { renderSettingsToggle } from "./settings-toggle.ts";

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: readonly unknown[] };
    return template.strings.map((part, index) => part + text(template.values[index])).join("");
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/**
 * The handler a helper's template binds to `attribute` — `@input=` — which is what the rendered event reaches. Read from
 * the template's own parts, so a comment or a similarly named binding proves nothing.
 */
function handlerFor(template: unknown, attribute: string): (event: unknown) => void {
  const { strings, values } = template as { strings: readonly string[]; values: readonly unknown[] };
  const index = strings.findIndex((part) => part.endsWith(`${attribute}="`));
  assert.ok(index >= 0, `the template binds ${attribute}`);
  return values[index] as (event: unknown) => void;
}

test("a page intro is the one introduction every page opens with", () => {
  assert.equal(
    text(renderSettingsIntro("Theme, chat, and sidebar preferences.")),
    '<p class="settings-page__intro">Theme, chat, and sidebar preferences.</p>',
  );
});

test("a section keeps its typography outside the card and its body on the one elevation", () => {
  const section = text(renderSettingsSection({
    heading: "Chat",
    description: "Composer preferences.",
    actions: renderSettingsAction({ label: "Reset" }),
    section: "chat",
    body: renderSettingsRow({ title: "Message width", control: "wide" }),
  }));
  assert.match(section, /^<section class="settings-section" data-settings-section="chat"/u);
  assert.match(
    section,
    /<div class="settings-section__header"[\s\S]*<div class="settings-section__copy">[\s\S]*<h2 class="settings-section__heading">Chat<\/h2>[\s\S]*<p class="settings-section__desc">Composer preferences.<\/p>[\s\S]*<div class="settings-section__actions"><button[\s\S]*>Reset<\/button><\/div>[\s\S]*<div class="settings-group"><div class="settings-row"/u,
  );
});

test("a section without a description or actions writes neither", () => {
  const section = text(renderSettingsSection({ heading: "Memory", body: "body" }));
  assert.doesNotMatch(section, /settings-section__desc|settings-section__actions/u);
  assert.match(section, /<h2 class="settings-section__heading">Memory<\/h2>[\s\S]*<div class="settings-group">body<\/div>/u);
});

test("a section can decline the card only by saying why", () => {
  const section = text(renderSettingsSection({
    heading: "Gateway extensions",
    card: "none",
    reason: "an extension list is not a card",
    body: renderSettingsRow({ title: "One", control: "on" }),
  }));
  assert.doesNotMatch(section, /settings-group/u);
  assert.match(section, /settings-section__header[\s\S]*<div class="settings-row"/u);
});

test("a section can leave the header to its body, for the element that owns its own heading", () => {
  const section = text(renderSettingsSection({ body: html`<hui-provider-settings></hui-provider-settings>` }));
  assert.doesNotMatch(section, /settings-section__header/u);
  assert.match(section, /<div class="settings-group"><hui-provider-settings>/u);
});

test("a section header can be drawn on its own, for the element that must own its focus", () => {
  assert.match(
    text(renderSettingsHeader({ heading: "Model providers", description: "Connect a provider." })),
    /^<div class="settings-section__header"[\s\S]*<h2 class="settings-section__heading">Model providers<\/h2>[\s\S]*<p class="settings-section__desc">Connect a provider.<\/p>/u,
  );
});

test("a row carries its label and its one control in the same two slots everywhere", () => {
  assert.match(
    text(renderSettingsRow({ title: "Theme", description: "This device only.", control: "Dark" })),
    /^<div class="settings-row"[\s\S]*<span class="settings-row__text"[\s\S]*<span class="settings-row__title">Theme<\/span>[\s\S]*<span class="settings-row__desc">This device only.<\/span>[\s\S]*<span class="settings-row__control">Dark<\/span><\/div>$/u,
  );
});

test("a row can be the listing itself, so its reader belongs to it", () => {
  assert.match(text(renderSettingsRow({ as: "article", className: "plugins-item", title: "pkg", control: "Read" })), /^<article class="settings-row plugins-item"/u);
});

test("a row can carry content under both slots, for a preview or a disclosure", () => {
  const row = text(renderSettingsRow({ title: "1 · Docs", control: "Refresh", below: html`<img class="browser-tab__preview" src="data:," alt="" />` }));
  assert.match(row, /<span class="settings-row__control">Refresh<\/span><img class="browser-tab__preview"/u);
});

test("a stacked row puts its control under its text, and a label row stays form-associated", () => {
  assert.match(text(renderSettingsRow({ title: "Prompt", control: "field", stacked: true })), /^<div class="settings-row settings-row--stacked"/u);
  assert.match(text(renderSettingsRow({ title: "Name", control: "field", as: "label" })), /^<label class="settings-row"/u);
});

test("a row with no label draws only its control, and a hidden row stays hidden", () => {
  assert.match(
    text(renderSettingsRow({ control: "only" })),
    /^<div class="settings-row"[\s\S]*><span class="settings-row__control">only<\/span><\/div>$/u,
  );
  assert.doesNotMatch(text(renderSettingsRow({ control: "only" })), /settings-row__text/u);
  assert.match(text(renderSettingsRow({ title: "Cron", control: "field", hidden: true })), /\?hidden="true"/u);
});

test("a run of rows keeps the order it is given", () => {
  const rows = text(renderSettingsRows([{ title: "First", control: "a" }, { title: "Second", control: "b" }]));
  assert.match(rows, /First[\s\S]*Second/u);
});

test("a group is the one card, and a form keeps its rows on that same card", () => {
  assert.equal(text(renderSettingsGroup({ body: "rows", data: { "data-worker": "devbox" } })), '<div class="settings-group" >rows</div>');
  assert.match(text(renderSettingsForm({ body: "rows", novalidate: true })), /^<form class="settings-group" novalidate="true"/u);
});

test("status is a dot and plain text, with a tone the sheets know", () => {
  const status = text(renderSettingsStatus({ tone: "ok", label: "Connected" }));
  assert.match(status, /^<span class="settings-status settings-status--ok" role="status"/u);
  assert.match(status, /<span class="settings-status__dot" aria-hidden="true"><\/span>Connected/u);
  assert.doesNotMatch(text(renderSettingsStatus({ tone: "muted", label: "Idle" })), /settings-status--muted/u);
  assert.doesNotMatch(text(renderSettingsStatus({ tone: "idle", label: "Idle" })), /settings-status--idle/u);
  assert.match(
    text(renderSettingsStatus({ tone: "warn", label: "Connecting", className: "gateway-status gateway-status--warn" })),
    /class="settings-status settings-status--warn gateway-status gateway-status--warn"/u,
  );
  assert.match(text(renderSettingsStatus({ tone: "ok", label: "2 active", role: "note" })), /role="note"/u);
});

test("a value is plain right-aligned text, and its detail is HUI's tooltip, never a native one", () => {
  const value = text(renderSettingsValue("183840", { mono: true, tooltip: "183840 seconds" }));
  assert.match(value, /class="settings-row__value settings-row__value--mono"/u);
  assert.match(value, /data-hui-tooltip="183840 seconds"/u);
  assert.doesNotMatch(value, /\btitle=/u);
});

test("muted text carries no layout class of its own", () => {
  assert.equal(text(renderSettingsMuted("—")), "<span>—</span>");
});

test("one state language: an error alerts, everything else reports, and a retry sits in the slot", () => {
  const error = text(renderSettingsState({
    kind: "error",
    content: "Could not reach gateway.",
    retry: { label: "Retry connection", onClick: () => {} },
  }));
  assert.match(error, /class="settings-page__intro"/u);
  assert.match(error, /role="alert"/u);
  assert.match(error, /data-settings-state="error"/u);
  assert.match(error, /Could not reach gateway\.<button[\s\S]*>Retry connection<\/button>/u);
  assert.match(text(renderSettingsState({ kind: "loading", content: "Reading…" })), /role="status"/u);
  assert.match(text(renderSettingsState({ kind: "empty", content: "No skills found." })), /data-settings-state="empty"/u);
  assert.match(text(renderSettingsState({ kind: "notice", content: "Read-only." })), /role="status"/u);
  assert.match(text(renderSettingsState({ kind: "error", content: "Failed", className: "gateway-error" })), /class="settings-page__intro gateway-error"/u);
  assert.doesNotMatch(error, /settings-page__note/u);
});

test("an action is a .btn in the variant the page means", () => {
  assert.match(text(renderSettingsAction({ label: "Enable on this device", variant: "primary" })), /^<button[\s\S]*class="btn primary"/u);
  assert.match(text(renderSettingsAction({ label: "Remove", variant: "danger" })), /class="btn danger"/u);
  assert.match(text(renderSettingsAction({ label: "Run", variant: "ghost", size: "sm" })), /class="btn btn--ghost btn--sm"/u);
  assert.match(text(renderSettingsAction({ label: "Refresh", variant: "icon", size: "xs" })), /class="btn btn--icon btn--xs"/u);
  assert.match(text(renderSettingsAction({ label: "Save", submit: true })), /^<button[\s\S]*type="submit"/u);
  assert.match(text(renderSettingsAction({ label: "Clean up", disabled: true })), /\?disabled="true"/u);
  assert.match(text(renderSettingsAction({ label: "Edit", testId: "worker-edit" })), /data-testid="worker-edit"/u);
  assert.match(text(renderSettingsAction({ label: "Clean up", tooltip: "Needs a merged PR" })), /data-hui-tooltip="Needs a merged PR"/u);
  assert.doesNotMatch(text(renderSettingsAction({ label: "Clean up", tooltip: "Needs a merged PR" })), /\btitle=/u);
});

test("a run of actions keeps the order it is given", () => {
  assert.deepEqual(text(renderSettingsActions([{ label: "Sync" }, { label: "Edit" }])).match(/>([A-Za-z]+)</gu), [">Sync<", ">Edit<"]);
});

test("a text field is .settings-input with its accessible name and its value", () => {
  const input = text(renderSettingsInput({ label: "Name", name: "name", value: "devbox", maxLength: 60, required: true, spellcheck: false }));
  assert.match(input, /^<input[\s\S]*class="settings-input"/u);
  assert.match(input, /type="text"/u);
  assert.match(input, /aria-label="Name"/u);
  assert.match(input, /name="name"/u);
  assert.match(input, /\.value="devbox"/u);
  assert.match(input, /\?required="true"/u);
  assert.match(input, /spellcheck="false"/u);
  assert.match(input, /maxlength="60"/u);
});

test("a date, a date and time, and a time are HUI's controls, each with the granularity it names", () => {
  const date = text(renderSettingsInput({ label: "Start", name: "start", type: "date", value: "2024-01-31", min: "2024-01-01" }));
  assert.match(date, /^<hui-date-field[\s\S]*class="settings-input"/u, "the page's `.settings-input` is the host's box");
  assert.match(date, /granularity="day"/u);
  assert.match(date, /name="start"/u, "the form submits under the name the page asked for");
  assert.match(date, /\.value="2024-01-31"/u);
  assert.match(date, /min="2024-01-01"/u);
  assert.match(date, /label="Start"/u);
  assert.doesNotMatch(date, /<input/u, "the browser's own field is the control's fallback, never the page's markup");

  const minute = text(renderSettingsInput({ label: "Run once at", name: "at", type: "datetime-local", value: "2024-01-31T09:30" }));
  assert.match(minute, /^<hui-date-field/u);
  assert.match(minute, /granularity="minute"/u);
  assert.match(minute, /name="at"/u);

  const time = text(renderSettingsInput({ label: "Daily time", name: "dailyTime", type: "time", value: "08:00" }));
  assert.match(time, /^<hui-time-field[\s\S]*class="settings-input"/u);
  assert.match(time, /name="dailyTime"/u);
  assert.match(time, /\.value="08:00"/u);
  assert.doesNotMatch(time, /<input/u);
});

test("a date or time field reports leaving it, not every segment move inside it", () => {
  for (const type of ["date", "datetime-local", "time"] as const) {
    const blurred: unknown[] = [];
    const focusout = handlerFor(renderSettingsInput({ label: "Run once at", type, onBlur: (event) => void blurred.push(event) }), "@focusout");
    const segment = { segment: type };
    const host = { contains: (node: unknown) => node === segment };
    focusout({ currentTarget: host, relatedTarget: segment });
    assert.deepEqual(blurred, [], `${type}: a segment moved inside the control is not a blur`);
    const elsewhere = { elsewhere: type };
    focusout({ currentTarget: host, relatedTarget: elsewhere });
    assert.deepEqual(blurred, [{ currentTarget: host, relatedTarget: elsewhere }], `${type}: leaving the control is one`);
    focusout({ currentTarget: host, relatedTarget: null });
    assert.equal(blurred.length, 2, `${type}: the window losing the focus leaves the control too`);
  }
});

test("a date or time field hands its callbacks the value the host holds now", () => {
  for (const type of ["date", "datetime-local", "time"] as const) {
    const typed: [string, Event][] = [];
    const committed: [string, Event][] = [];
    const template = renderSettingsInput({
      label: "Run once at",
      type,
      value: "2024-01-31",
      onInput: (value, event) => void typed.push([value, event]),
      onChange: (value, event) => void committed.push([value, event]),
    });
    // The host is the field: its `value` is the one the operator just typed, not the one this render closed over.
    const event = { currentTarget: { value: "2030-01-02T08:15" } } as unknown as Event;
    handlerFor(template, "@input")(event);
    handlerFor(template, "@change")(event);
    assert.deepEqual(typed, [["2030-01-02T08:15", event]], `${type}: input reports the host's value, with its event`);
    assert.deepEqual(committed, [["2030-01-02T08:15", event]], `${type}: change reports the host's value, with its event`);
  }
});

test("every other type stays the native field, with the attributes a text field takes", () => {
  // A number field is the browser's own: the state of every type the control layer does not own.
  const number = text(renderSettingsInput({ label: "Timeout", name: "timeout", type: "number", value: "900", min: 10, max: 86_400, step: 1 }));
  assert.match(number, /^<input[\s\S]*type="number"/u);
  assert.match(number, /name="timeout"/u);
  assert.match(number, /min="10"/u);
  assert.match(number, /max="86400"/u);
  assert.match(number, /\.value="900"/u);
});

test("a multi-line field is the same control, taller", () => {
  const textarea = text(renderSettingsTextarea({ label: "Prompt", name: "prompt", value: "Review", rows: 4 }));
  assert.match(textarea, /^<textarea[\s\S]*class="settings-input"/u);
  assert.match(textarea, /aria-label="Prompt"/u);
  assert.match(textarea, /rows="4"/u);
});

test("a choice is hui-select-picker, and its parameters keep the callback Notifications saves through", () => {
  const onChangeTarget = () => {};
  const params = settingsChoiceParams({
    label: "Opens in",
    value: "phone",
    options: [{ value: "phone", label: "HUI on my phone", style: "font-weight:600" }],
    onChange: () => {},
    onChangeTarget,
  });
  assert.equal(params.onChangeTarget, onChangeTarget);
  assert.deepEqual(params.options, [{ value: "phone", label: "HUI on my phone", labelStyle: "font-weight:600" }]);
  const choice = text(renderSettingsChoice({ label: "Message width", value: "compact", options: [{ value: "compact", label: "Compact" }], onChange: () => {} }));
  assert.match(choice, /^<hui-select-picker[\s\S]*class=settings-select picker-select /u);
  assert.doesNotMatch(choice, /<select/u);
});

test("a choice a form reads through its name carries a placeholder and no callback", () => {
  const params = settingsChoiceParams({ label: "Session", value: "", placeholder: "Choose a session", options: [] });
  assert.equal(params.placeholder, "Choose a session", "the text the trigger shows while nothing is chosen");
  assert.equal(params.onChange, undefined, "a field read through `name` needs no callback");
  // The target-only choice Notifications saves from is still the one it forwards.
  const onChangeTarget = () => {};
  assert.equal(settingsChoiceParams({ label: "Schedule", value: "cron", options: [], onChangeTarget }).onChangeTarget, onChangeTarget);
});

test("a boolean is the shared switch, with its label as the control's own name", () => {
  const args = { label: "GitHub link previews", checked: true, onChange: () => {} } as const;
  assert.equal(text(renderSettingsSwitch(args)), text(renderSettingsToggle(args.label, args.checked, args.onChange)));
  assert.match(text(renderSettingsSwitch(args)), /^<hui-switch class="settings-toggle" label=GitHub link previews/u);
  // The label is the accessible name the wrapper hands whichever control it draws; no visually hidden span is drawn
  // beside the switch, because neither path has a label slot to put one in.
  assert.doesNotMatch(text(renderSettingsSwitch(args)), /settings-control__sr-label/u, "the name is the control's, not a span");
  assert.match(text(renderSettingsSwitch({ ...args, checked: false, disabled: true })), /\?disabled=true/u);
});

test("a page-owned card's description keeps the section typography", () => {
  assert.equal(text(renderSettingsDescription("Choose the account order.")), '<p class="settings-section__desc">Choose the account order.</p>');
});

test("a status can drop its dot where the label is not a state of the thing beside it", () => {
  const outcome = text(renderSettingsStatus({ tone: "muted", label: "Failed", dot: false, role: "note" }));
  assert.doesNotMatch(outcome, /settings-status__dot/u);
  assert.match(outcome, /role="note"/u);
  assert.match(text(renderSettingsStatus({ tone: "muted", label: "Succeeded" })), /settings-status__dot/u);
});

test("an attributes object writes, updates and drops the names it is given", () => {
  const element = new FakeElement();
  const written = applySettingsAttributes(
    element as unknown as Element,
    { "data-worker": "devbox", "data-state": "connected", hidden: false },
  );
  assert.deepEqual([...written.keys()], ["data-worker", "data-state"]);
  assert.deepEqual(element.attributes, { "data-worker": "devbox", "data-state": "connected" });
  applySettingsAttributes(element as unknown as Element, { "data-worker": "loft" }, written);
  assert.deepEqual(element.attributes, { "data-worker": "loft" });
  assert.deepEqual(element.removed, ["hidden", "data-state"]);
});

test("an attribute the page moves itself survives a re-render, the way a plain binding would", () => {
  const element = new FakeElement();
  let written = applySettingsAttributes(element as unknown as Element, { "data-schedule": "cron" });
  // The page's own sync, between two renders of the same value.
  element.attributes["data-schedule"] = "at";
  written = applySettingsAttributes(element as unknown as Element, { "data-schedule": "cron" }, written);
  assert.equal(element.attributes["data-schedule"], "at", "a poll's re-render must not reset the page's choice");
  applySettingsAttributes(element as unknown as Element, { "data-schedule": "every" }, written);
  assert.equal(element.attributes["data-schedule"], "every", "a new value from the page still lands");
});

class FakeElement {
  attributes: Record<string, string> = {};
  removed: string[] = [];
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    this.removed.push(name);
    delete this.attributes[name];
  }
}
