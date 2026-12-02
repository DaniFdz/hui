/**
 * The one vocabulary every Settings page draws through: a page intro, a section header, a section, a group, a row, a
 * value, a status, a state slot, and the controls Settings owns (choice, switch, text, action). It writes every
 * `.settings-*` layout class, so a page passes content and never a class name; `scripts/settings-patterns.test.mjs`
 * fails when one tries. The presentation stays in the pinned OpenClaw sheets (`openclaw-reference/settings.css` and
 * `settings-controls.css`), whose anatomy comment names a helper module as the only supported way to build a page.
 * The shell's drawer, nav, focus and `inert` toggle are not here, and neither is a page's own body (a table, a form,
 * a toolbar), which goes in a section's `body` and is the only place a page composes freely.
 */
import { html, nothing, type TemplateResult } from "lit";
import { Directive, PartType, directive, type ElementPart, type PartInfo } from "lit/directive.js";
import { renderPicker, type PickerParams } from "./settings-picker.ts";
import { renderSettingsToggle } from "./settings-toggle.ts";
// Registered here, because this helper is the only module that draws them.
import "../components/ui-sdk/date-field.ts";
import "../components/ui-sdk/time-field.ts";

/** The tones the pinned sheets give a status dot; `muted` and `idle` are the base dot, so they add no class. */
export type SettingsTone = "ok" | "warn" | "danger" | "accent" | "muted" | "idle";
export type SettingsStateKind = "loading" | "empty" | "error" | "notice";
export type SettingsAttributes = Readonly<Record<string, string | number | boolean | undefined>>;

/** The values a spread element last wrote, so a page that mutates one keeps its change across a re-render. */
export type SettingsAttributeState = ReadonlyMap<string, string>;

/** One attributes object spread onto the element the helper builds (`data-worker`, `data-extensions-empty`, …). */
class SpreadDirective extends Directive {
  #written: SettingsAttributeState = new Map();

  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.ELEMENT) throw new Error("Settings attributes belong in an element position.");
  }

  override render(_attributes: SettingsAttributes): typeof nothing {
    return nothing;
  }

  override update(part: ElementPart, [attributes]: [SettingsAttributes]): typeof nothing {
    this.#written = applySettingsAttributes(part.element, attributes, this.#written);
    return nothing;
  }
}

const spread = directive(SpreadDirective);

/**
 * The directive's whole behaviour, pure enough to prove without a DOM: write the names given, drop the ones gone, and
 * leave a value alone when it is the one this helper wrote last — the same rule a plain Lit binding follows, so a page
 * that moves one of these attributes itself (the Automation form's `data-schedule`) is not reset by a poll's re-render.
 */
export function applySettingsAttributes(element: Element, attributes: SettingsAttributes, previous: SettingsAttributeState = new Map()): Map<string, string> {
  for (const name of previous.keys()) if (!(name in attributes)) element.removeAttribute(name);
  const next = new Map<string, string>();
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === false) {
      element.removeAttribute(name);
      continue;
    }
    const written = value === true ? "" : String(value);
    if (previous.get(name) !== written) element.setAttribute(name, written);
    next.set(name, written);
  }
  return next;
}

function classes(...values: readonly (string | false | undefined)[]): string {
  return values.filter(Boolean).join(" ");
}

/** The page's own introduction, above its first section. */
export function renderSettingsIntro(content: unknown): TemplateResult {
  return html`<p class="settings-page__intro">${content}</p>`;
}

export type SettingsHeaderArgs = {
  /** Absent only for a section whose body draws its own header (`hui-provider-settings`); everything else names itself. */
  heading?: unknown;
  description?: unknown;
  actions?: unknown;
  data?: SettingsAttributes;
};

/**
 * A section's heading, description and actions, outside the card. Exported for the one element that must draw its own
 * header inside itself to keep focus restoration working (`hui-provider-settings`).
 */
export function renderSettingsHeader({ heading, description, actions, data }: SettingsHeaderArgs): TemplateResult {
  return html`<div class="settings-section__header" ${spread(data ?? {})}>
    <div class="settings-section__copy">
      <h2 class="settings-section__heading">${heading}</h2>
      ${description ? html`<p class="settings-section__desc">${description}</p>` : nothing}
    </div>
    ${actions ? html`<div class="settings-section__actions">${actions}</div>` : nothing}
  </div>`;
}

/** A page-owned card's own description, with the section description's typography and no header around it. */
export function renderSettingsDescription(content: unknown): TemplateResult {
  return html`<p class="settings-section__desc">${content}</p>`;
}

export type SettingsSectionArgs = SettingsHeaderArgs & {
  /** The `data-settings-section` slug a test or a page script addresses; empty when the page names none, because every section is addressable. */
  section?: string;
  /** A page's own class on the section, when a stylesheet keys off the page rather than the anatomy. */
  className?: string;
  body: unknown;
} & ({ card?: "group" } | { card: "none"; reason: string });

/** One section: typography outside, exactly one level of elevation inside unless the card is declined with a reason. */
export function renderSettingsSection(args: SettingsSectionArgs): TemplateResult {
  const header =
    args.heading !== undefined || args.description !== undefined || args.actions !== undefined
      ? renderSettingsHeader({ heading: args.heading, description: args.description, actions: args.actions })
      : nothing;
  return html`<section class="${classes("settings-section", args.className)}" data-settings-section="${args.section ?? ""}" ${spread(args.data ?? {})}>
    ${header}
    ${args.card === "none" ? args.body : html`<div class="settings-group">${args.body}</div>`}
  </section>`;
}

export type SettingsGroupArgs = {
  body: unknown;
  className?: string;
  data?: SettingsAttributes;
};

/** The card itself, for a page that draws several of them (one per worker, one per installed package). */
export function renderSettingsGroup({ body, className, data }: SettingsGroupArgs): TemplateResult {
  return html`<div class="${classes("settings-group", className)}" ${spread(data ?? {})}>${body}</div>`;
}

export type SettingsFormArgs = {
  body: unknown;
  onSubmit?: (event: SubmitEvent) => void;
  className?: string;
  data?: SettingsAttributes;
  novalidate?: boolean;
};

/** A card that is a form, so its rows still sit on one elevation and its fields stay form-associated. */
export function renderSettingsForm({ body, onSubmit, className, data, novalidate }: SettingsFormArgs): TemplateResult {
  return html`<form class="${classes("settings-group", className)}" novalidate="${novalidate ? "true" : nothing}"
    ${spread(data ?? {})} @submit="${(event: SubmitEvent) => onSubmit?.(event)}">${body}</form>`;
}

export type SettingsRowArgs = {
  title?: unknown;
  description?: unknown;
  control?: unknown;
  stacked?: boolean;
  /** A label row makes its title focus the field its control holds, and keeps the field form-associated. A form row
   * submits the field cluster it holds without taking a card of its own. An article row is a listing whose own reader
   * or detail belongs to the row. */
  as?: "div" | "label" | "form" | "article";
  onSubmit?: (event: SubmitEvent) => void;
  className?: string;
  /** A page's own class on the control slot, for a cluster a stylesheet lays out. */
  controlClassName?: string;
  /** Content under both slots, for a row that carries a preview or a disclosure under its label. */
  below?: unknown;
  data?: SettingsAttributes;
  hidden?: boolean;
};

/** One row: what it says on the left, the one control it owns on the right, or above it when stacked. */
export function renderSettingsRow(args: SettingsRowArgs): TemplateResult {
  const text =
    args.title !== undefined || args.description !== undefined
      ? html`<span class="settings-row__text"
          >${args.title !== undefined ? html`<span class="settings-row__title">${args.title}</span>` : nothing}${args.description !== undefined
            ? html`<span class="settings-row__desc">${args.description}</span>`
            : nothing}</span
        >`
      : nothing;
  const control = args.control !== undefined ? html`<span class="${classes("settings-row__control", args.controlClassName)}">${args.control}</span>` : nothing;
  const below = args.below !== undefined ? args.below : nothing;
  const className = classes("settings-row", args.stacked && "settings-row--stacked", args.className);
  const attributes = spread(args.data ?? {});
  if (args.as === "form") {
    return html`<form class="${className}" ?hidden="${args.hidden ?? false}" ${attributes}
      @submit="${(event: SubmitEvent) => args.onSubmit?.(event)}">${text}${control}${below}</form>`;
  }
  if (args.as === "article") {
    return html`<article class="${className}" ?hidden="${args.hidden ?? false}" ${attributes}>${text}${control}${below}</article>`;
  }
  return args.as === "label"
    ? html`<label class="${className}" ?hidden="${args.hidden ?? false}" ${attributes}>${text}${control}${below}</label>`
    : html`<div class="${className}" ?hidden="${args.hidden ?? false}" ${attributes}>${text}${control}${below}</div>`;
}

/** A run of rows in one card, in the order they are given. */
export function renderSettingsRows(rows: readonly SettingsRowArgs[]): TemplateResult {
  return html`${rows.map((row) => renderSettingsRow(row))}`;
}

export type SettingsStatusArgs = {
  tone: SettingsTone;
  label: unknown;
  /** A page's own emphasis on the shared anatomy (`gateway-status gateway-status--ok`). */
  className?: string;
  role?: "status" | "note";
  /** Off only where the label is not a status of the thing beside it (a run's outcome word). */
  dot?: boolean;
  data?: SettingsAttributes;
};

/** Status is a dot and plain text, never a coloured pill. */
export function renderSettingsStatus({ tone, label, className, role = "status", dot = true, data }: SettingsStatusArgs): TemplateResult {
  const modifier = tone === "ok" || tone === "warn" || tone === "danger" || tone === "accent" ? `settings-status--${tone}` : undefined;
  return html`<span class="${classes("settings-status", modifier, className)}" role="${role}" ${spread(data ?? {})}
    >${dot ? html`<span class="settings-status__dot" aria-hidden="true"></span>` : nothing}${label}</span
  >`;
}

export type SettingsValueOptions = {
  mono?: boolean;
  /** HUI's own tooltip, never a native `title`. */
  tooltip?: string;
  className?: string;
  testId?: string;
  data?: SettingsAttributes;
};

/** A plain right-aligned value ("Default", "2d 3h", a count). */
export function renderSettingsValue(content: unknown, options: SettingsValueOptions = {}): TemplateResult {
  return html`<span
    class="${classes("settings-row__value", options.mono && "settings-row__value--mono", options.className)}"
    data-hui-tooltip="${options.tooltip ?? nothing}"
    data-testid="${options.testId ?? nothing}"
    ${spread(options.data ?? {})}
    >${content}</span
  >`;
}

/** The status dot on its own, for the shell's save indicator, which has its own label and state. */
export function renderSettingsStatusDot(options: { data?: SettingsAttributes } = {}): TemplateResult {
  return html`<span class="settings-status__dot" aria-hidden="true" ${spread(options.data ?? {})}></span>`;
}

/** Secondary text that carries no layout class of its own: a dash, a note, a hint. */
export function renderSettingsMuted(content: unknown): TemplateResult {
  return html`<span>${content}</span>`;
}

export type SettingsActionArgs = {
  label: unknown;
  onClick?: (event: Event) => void;
  variant?: "default" | "primary" | "ghost" | "danger" | "icon";
  size?: "sm" | "xs";
  icon?: unknown;
  disabled?: boolean;
  testId?: string;
  /** HUI's own tooltip, never a native `title`. */
  tooltip?: string;
  submit?: boolean;
  className?: string;
  data?: SettingsAttributes;
};

/** One action: `.btn`, in the variant the page means, at the shared control height. */
export function renderSettingsAction(args: SettingsActionArgs): TemplateResult {
  const variant =
    args.variant === "primary" ? "primary"
    : args.variant === "danger" ? "danger"
    : args.variant === "ghost" ? "btn--ghost"
    : args.variant === "icon" ? "btn--icon"
    : undefined;
  return html`<button
    type="${args.submit ? "submit" : "button"}"
    class="${classes("btn", variant, args.size && `btn--${args.size}`, args.className)}"
    ?disabled="${args.disabled ?? false}"
    data-testid="${args.testId ?? nothing}"
    data-hui-tooltip="${args.tooltip ?? nothing}"
    ${spread(args.data ?? {})}
    @click="${(event: Event) => args.onClick?.(event)}"
  >${args.icon ?? nothing}${args.label}</button>`;
}

/** A run of actions, in the order they are given. */
export function renderSettingsActions(actions: readonly SettingsActionArgs[]): TemplateResult {
  return html`${actions.map((action) => renderSettingsAction(action))}`;
}

export type SettingsStateArgs = {
  kind: SettingsStateKind;
  content: unknown;
  retry?: SettingsActionArgs;
  className?: string;
  data?: SettingsAttributes;
};

/** One state language: loading, empty, error and notice say the same kind of sentence in the same slot. */
export function renderSettingsState({ kind, content, retry, className, data }: SettingsStateArgs): TemplateResult {
  return html`<div
    class="${classes("settings-page__intro", className)}"
    role="${kind === "error" ? "alert" : "status"}"
    data-settings-state="${kind}"
    ${spread(data ?? {})}
  >${content}${retry ? renderSettingsAction(retry) : nothing}</div>`;
}

export type SettingsInputArgs = {
  /** The accessible name: a settings input has no visible label of its own, its row does. */
  label: string;
  value?: string;
  name?: string;
  type?: "text" | "url" | "number" | "search" | "email" | "password" | "datetime-local" | "date" | "time" | "tel";
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  spellcheck?: boolean;
  autocomplete?: string;
  min?: string | number;
  max?: string | number;
  /** The native field's step. The SDK's date and time fields show minutes and ignore it; the native fallback honours it. */
  step?: string | number;
  maxLength?: number;
  inputmode?: "none" | "text" | "url" | "email" | "numeric" | "decimal" | "search" | "tel";
  id?: string;
  className?: string;
  data?: SettingsAttributes;
  onInput?: (value: string, event: Event) => void;
  onChange?: (value: string, event: Event) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onBlur?: (event: FocusEvent) => void;
};

/**
 * Whether a `focusout` on a host is the field being left. The SDK's date and time fields are one control made of
 * segments, so moving between them is a `focusout` whose related target is inside the host; that is not a blur, and a
 * caller told about it would save or validate on every segment move. A null related target — the window losing the
 * focus — is the field being left.
 */
function leavesHost(event: FocusEvent): boolean {
  const host = event.currentTarget as Element | null;
  const next = event.relatedTarget as Node | null;
  return next === null || !host?.contains(next);
}

/** A text field: `.settings-input`, one height, one focus ring. */
export function renderSettingsInput(args: SettingsInputArgs): TemplateResult {
  // A date and a time are HUI's own controls, not the browser's: the host is the box the page laid out, and the field
  // inside it is the SDK's once it has loaded and the browser's own until then (src/components/ui-sdk/date-field.ts and
  // time-field.ts). Every other type stays the native input below.
  if (args.type === "date" || args.type === "datetime-local") {
    return html`<hui-date-field
      class="${classes("settings-input", args.className)}"
      label="${args.label}"
      .value="${args.value ?? ""}"
      name="${args.name ?? nothing}"
      granularity="${args.type === "date" ? "day" : "minute"}"
      min="${args.min ?? nothing}"
      max="${args.max ?? nothing}"
      step="${args.step ?? nothing}"
      ?disabled="${args.disabled ?? false}"
      ?required="${args.required ?? false}"
      id="${args.id ?? nothing}"
      ${spread(args.data ?? {})}
      @input="${(event: Event) => args.onInput?.((event.currentTarget as HTMLElement & { value: string }).value, event)}"
      @change="${(event: Event) => args.onChange?.((event.currentTarget as HTMLElement & { value: string }).value, event)}"
      @keydown="${(event: KeyboardEvent) => args.onKeyDown?.(event)}"
      @focusout="${(event: FocusEvent) => { if (leavesHost(event)) args.onBlur?.(event); }}"
    ></hui-date-field>`;
  }
  if (args.type === "time") {
    return html`<hui-time-field
      class="${classes("settings-input", args.className)}"
      label="${args.label}"
      .value="${args.value ?? ""}"
      name="${args.name ?? nothing}"
      min="${args.min ?? nothing}"
      max="${args.max ?? nothing}"
      step="${args.step ?? nothing}"
      ?disabled="${args.disabled ?? false}"
      ?required="${args.required ?? false}"
      id="${args.id ?? nothing}"
      ${spread(args.data ?? {})}
      @input="${(event: Event) => args.onInput?.((event.currentTarget as HTMLElement & { value: string }).value, event)}"
      @change="${(event: Event) => args.onChange?.((event.currentTarget as HTMLElement & { value: string }).value, event)}"
      @keydown="${(event: KeyboardEvent) => args.onKeyDown?.(event)}"
      @focusout="${(event: FocusEvent) => { if (leavesHost(event)) args.onBlur?.(event); }}"
    ></hui-time-field>`;
  }
  return html`<input
    class="${classes("settings-input", args.className)}"
    type="${args.type ?? "text"}"
    aria-label="${args.label}"
    name="${args.name ?? nothing}"
    id="${args.id ?? nothing}"
    .value="${args.value ?? ""}"
    placeholder="${args.placeholder ?? nothing}"
    ?disabled="${args.disabled ?? false}"
    ?required="${args.required ?? false}"
    spellcheck="${args.spellcheck === undefined ? nothing : String(args.spellcheck)}"
    autocomplete="${args.autocomplete ?? nothing}"
    min="${args.min ?? nothing}"
    max="${args.max ?? nothing}"
    step="${args.step ?? nothing}"
    maxlength="${args.maxLength ?? nothing}"
    inputmode="${args.inputmode ?? nothing}"
    ${spread(args.data ?? {})}
    @input="${(event: Event) => args.onInput?.((event.currentTarget as HTMLInputElement).value, event)}"
    @change="${(event: Event) => args.onChange?.((event.currentTarget as HTMLInputElement).value, event)}"
    @keydown="${(event: KeyboardEvent) => args.onKeyDown?.(event)}"
    @blur="${(event: FocusEvent) => args.onBlur?.(event)}"
  />`;
}

export type SettingsTextareaArgs = Omit<SettingsInputArgs, "type" | "min" | "max" | "step" | "onKeyDown"> & { rows?: number };

/** A multi-line field: the same `.settings-input`, usually in a stacked row. */
export function renderSettingsTextarea(args: SettingsTextareaArgs): TemplateResult {
  return html`<textarea
    class="${classes("settings-input", args.className)}"
    aria-label="${args.label}"
    name="${args.name ?? nothing}"
    id="${args.id ?? nothing}"
    .value="${args.value ?? ""}"
    placeholder="${args.placeholder ?? nothing}"
    ?disabled="${args.disabled ?? false}"
    ?required="${args.required ?? false}"
    spellcheck="${args.spellcheck === undefined ? nothing : String(args.spellcheck)}"
    maxlength="${args.maxLength ?? nothing}"
    rows="${args.rows ?? nothing}"
    ${spread(args.data ?? {})}
    @input="${(event: Event) => args.onInput?.((event.currentTarget as HTMLTextAreaElement).value, event)}"
    @change="${(event: Event) => args.onChange?.((event.currentTarget as HTMLTextAreaElement).value, event)}"
    @blur="${(event: FocusEvent) => args.onBlur?.(event)}"
  ></textarea>`;
}

export type SettingsChoiceArgs = {
  label: string;
  value: string | null;
  options: readonly { value: string; label: string; description?: string; style?: string; labelStyle?: string; disabled?: boolean }[];
  /** The pick. Omitted for a field a form reads through `name` instead. */
  onChange?: (value: string) => void;
  /** The form field this choice submits under, when a page reads it with `FormData`. */
  name?: string;
  /** The text the trigger shows while no option is chosen; the label stays the accessible name. */
  placeholder?: string;
  /** Kept because Notifications saves its link from inside the picker's own display. */
  onChangeTarget?: PickerParams["onChangeTarget"];
  /** Offer the typed text as a row, for a picker whose value is not a fixed list (a font family). */
  customOption?: PickerParams["customOption"];
  onQuery?: PickerParams["onQuery"];
  disabled?: boolean;
  id?: string;
  className?: string;
  placement?: PickerParams["placement"];
  searchable?: boolean;
  searchPlaceholder?: string;
  showOptionTooltips?: boolean;
};

/** The picker parameters, pure, so the forwarding of `onChangeTarget` is provable without a DOM. */
export function settingsChoiceParams(args: SettingsChoiceArgs): PickerParams {
  return {
    label: args.label,
    value: args.value,
    options: args.options.map(({ style, ...option }) => (style === undefined ? option : { ...option, labelStyle: style })),
    ...(args.onChange ? { onChange: args.onChange } : {}),
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.placeholder !== undefined ? { placeholder: args.placeholder } : {}),
    ...(args.onChangeTarget ? { onChangeTarget: args.onChangeTarget } : {}),
    ...(args.customOption ? { customOption: args.customOption } : {}),
    ...(args.onQuery ? { onQuery: args.onQuery } : {}),
    ...(args.disabled !== undefined ? { disabled: args.disabled } : {}),
    ...(args.id !== undefined ? { id: args.id } : {}),
    ...(args.className !== undefined ? { className: args.className } : {}),
    ...(args.placement !== undefined ? { placement: args.placement } : {}),
    ...(args.searchable !== undefined ? { searchable: args.searchable } : {}),
    ...(args.searchPlaceholder !== undefined ? { searchPlaceholder: args.searchPlaceholder } : {}),
    ...(args.showOptionTooltips !== undefined ? { showOptionTooltips: args.showOptionTooltips } : {}),
  };
}

/** A choice: `hui-select-picker`, never a native `<select>`. */
export function renderSettingsChoice(args: SettingsChoiceArgs): TemplateResult {
  return renderPicker(settingsChoiceParams(args));
}

export type SettingsSwitchArgs = {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
};

/** A boolean: the shared switch, which keeps the checked state live across re-renders. */
export function renderSettingsSwitch({ label, checked, onChange, disabled }: SettingsSwitchArgs): TemplateResult {
  return renderSettingsToggle(label, checked, onChange, disabled);
}
