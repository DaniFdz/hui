/**
 * `<hui-date-range>`: HUI's from/to date range, drawn with two of HUI's own native date inputs and, once the UI SDK's
 * date-picker entry has loaded, with `<ui-date-picker mode="range">`.
 *
 * It upgrades only where the browser has form-associated custom elements and `:has()` — Chrome 105, Firefox 121, Safari
 * 16.4 (see support.ts) — and never in Node or jsdom, so HUI's native control stays the fallback: the same ISO
 * `from`/`to`, the same `hui-input` and `hui-change` events, and the same accessible names either way. A caller reads one
 * contract whichever side it gets.
 *
 * The download waits until this range is first seen (first-view.ts), so a page that draws it in a closed panel registers
 * nothing until the panel opens.
 *
 * One difference the routes keep: clearing one end of the calendar clears the complete value, so the library reports both
 * ends empty, while a native field reports the other end kept.
 *
 * The host carries the value it reports as ISO `from`/`to` attributes, so a page — or a test — reads the range from the
 * control itself instead of parsing the field, whose text the SDK renders in the page's locale format.
 *
 * It owns no page layout: the host keeps its caller's class, and `styles/ui-sdk-controls.css` sizes the parts.
 */
import { LitElement, html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadDatePicker } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** The value either path reports: ISO `YYYY-MM-DD` dates, empty while a side has none. */
export type DateRangeValue = { from: string; to: string };
export type DateRangeLabels = { from: string; to: string };

/** What the SDK reports: a date, a range's two dates, or nothing yet. */
type PickerDetail = { value: [string, string] | null };

const DEFAULT_LABELS: DateRangeLabels = { from: "From", to: "To" };

export class HuiDateRange extends LitElement {
  /** No decorators: this module also loads in Node tests (see `src/components/questionnaire-card.ts`). */
  static override properties = {
    // Reflected: the host's attributes are the range this control reports, in ISO, whichever side drew the fields.
    from: { reflect: true },
    to: { reflect: true },
    labels: { attribute: false },
    min: {},
    max: {},
    required: { type: Boolean },
    disabled: { type: Boolean },
    separator: {},
    upgraded: { state: true },
  };
  declare from: string;
  declare to: string;
  declare labels: DateRangeLabels;
  declare min: string;
  declare max: string;
  declare required: boolean;
  declare disabled: boolean;
  declare separator: string;
  /** True once the library's elements are registered, so this render is the SDK's. */
  declare private upgraded: boolean;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded control. */
  #connected = false;
  /** The wait for this range to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;

  constructor() {
    super();
    this.from = "";
    this.to = "";
    this.labels = DEFAULT_LABELS;
    this.min = "";
    this.max = "";
    this.required = false;
    this.disabled = false;
    this.separator = "to";
    this.upgraded = false;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    // Nothing is downloaded for a range nobody can see yet: a closed panel's range upgrades when it opens.
    if (!this.upgraded) this.#view = onFirstView(this, () => void this.#upgrade());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.#view?.stop();
    this.#view = undefined;
  }

  /**
   * Replaces the native inputs with the SDK's once its entry is registered. The focused field is read after the download
   * has landed, when Lit has drawn the two inputs: read before the first render it would always find nothing, and a
   * keyboard operator tabbing through the fields would lose the field they were in.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkControls()) return;
    this.#starting = true;
    try {
      await loadDatePicker();
      // The control may have left the page, or another connect may have upgraded it, while the entry downloaded.
      if (!this.#connected || this.upgraded) return;
      const focused = this.#focusedField();
      this.upgraded = true;
      await this.updateComplete;
      if (!this.#connected) return;
      this.#restoreFocus(focused);
    } catch {
      // The entry did not load: the native inputs are still the control. Only a reload retries a failed import (see
      // loader.ts); a range that connects again asks for it again.
    } finally {
      this.#starting = false;
    }
  }

  /** Which of the two native inputs holds focus, if either. */
  #focusedField(): "from" | "to" | undefined {
    const active = this.ownerDocument?.activeElement;
    if (!active) return undefined;
    const inputs = [...this.querySelectorAll<HTMLInputElement>("input")];
    const index = inputs.findIndex((input) => input === active);
    return index < 0 ? undefined : index === 1 ? "to" : "from";
  }

  /** Puts focus back on the same end after the swap, on the SDK input that now holds it. */
  #restoreFocus(field: "from" | "to" | undefined): void {
    if (!field) return;
    const inputs = [...this.querySelectorAll<HTMLInputElement>("ui-date-picker-input input")];
    (field === "to" ? inputs[1] : inputs[0])?.focus({ preventScroll: true });
  }

  /**
   * Reports a value and adopts it. `from`/`to` are the range this control holds, so its attributes never disagree with
   * the fields the operator sees, and a page that hands the same range back — a preset chosen after a typed date — still
   * reaches the calendar, which ignores a value it was already given.
   */
  #emit(type: "hui-input" | "hui-change", value: DateRangeValue): void {
    this.from = value.from;
    this.to = value.to;
    this.dispatchEvent(new CustomEvent<DateRangeValue>(type, { detail: value, bubbles: true, composed: true }));
  }

  /** A native date input changed: the same two events the SDK path reports, so callers see one contract. */
  #nativeInput = (event: Event, field: "from" | "to") => {
    const typed = (event.currentTarget as HTMLInputElement).value;
    this.#emit("hui-input", field === "from" ? { from: typed, to: this.to } : { from: this.from, to: typed });
    this.#emit("hui-change", field === "from" ? { from: typed, to: this.to } : { from: this.from, to: typed });
  };

  /**
   * The calendar's own change. `valuechange` does not bubble, so it is heard on the picker element itself, and it
   * arrives committed: a typed date on Enter or blur, a day picked, a preset or a clear. A range is null until both
   * ends are set, so an empty report is what an unfinished range sends.
   */
  #valueChange = (event: Event) => {
    const value = (event as CustomEvent<PickerDetail>).detail?.value;
    const range: DateRangeValue = Array.isArray(value) ? { from: value[0] ?? "", to: value[1] ?? "" } : { from: "", to: "" };
    this.#emit("hui-input", range);
    this.#emit("hui-change", range);
  };

  /**
   * Unlike the native inputs, the SDK's value is controlled here: `from`/`to` are HUI's state, so a range the page sets
   * (a preset, a chart selection) shows in the calendar too. A new tuple every render is harmless — the library refuses
   * a value it already holds instead of rewriting the fields under the operator.
   */
  #value(): [string, string] | null {
    return this.from && this.to ? [this.from, this.to] : null;
  }

  /** HUI's current control: two native date inputs and the separator, as the Usage page drew them before the SDK. */
  #native() {
    return html`<input
        class="usage-date-input"
        type="date"
        aria-label=${this.labels.from}
        min=${this.min || nothing}
        max=${this.max || nothing}
        ?required=${this.required}
        ?disabled=${this.disabled}
        .value=${live(this.from)}
        @input=${(event: Event) => this.#nativeInput(event, "from")}
      />
      <span class="usage-separator" aria-hidden="true">${this.separator}</span>
      <input
        class="usage-date-input"
        type="date"
        aria-label=${this.labels.to}
        min=${this.min || nothing}
        max=${this.max || nothing}
        ?required=${this.required}
        ?disabled=${this.disabled}
        .value=${live(this.to)}
        @input=${(event: Event) => this.#nativeInput(event, "to")}
      />`;
  }

  /**
   * The same range in the library's parts. Each `ui-date-picker-input` wraps HUI's own `<input>`, which keeps the
   * pinned `.usage-date-input` rules; the second one is the range's `end`. The trigger is left empty on purpose: the
   * library then draws its own calendar button and names it from the value ("Choose dates" or "Choose dates, … to …"),
   * which a `<button>` HUI wrote would replace with a name that never follows the range. The content is left empty too,
   * so the library draws its calendar there.
   */
  #sdk() {
    return html`<ui-date-picker
      mode="range"
      min=${this.min || nothing}
      max=${this.max || nothing}
      ?required=${this.required}
      ?disabled=${this.disabled}
      .value=${this.#value()}
      @valuechange=${this.#valueChange}
    >
      <ui-date-picker-input><input class="usage-date-input" aria-label=${this.labels.from} /></ui-date-picker-input>
      <span class="usage-separator" aria-hidden="true">${this.separator}</span>
      <ui-date-picker-input end><input class="usage-date-input" aria-label=${this.labels.to} /></ui-date-picker-input>
      <ui-date-picker-trigger></ui-date-picker-trigger>
      <ui-date-picker-content hidden></ui-date-picker-content>
    </ui-date-picker>`;
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#native();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-date-range")) customElements.define("hui-date-range", HuiDateRange);
