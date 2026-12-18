/**
 * `<hui-date-field>`: one date, or one date and time, drawn with a native `<input type="date">` /
 * `<input type="datetime-local">` and, once the UI SDK's date-input entry has loaded, with `<ui-date-input>`.
 *
 * It upgrades only where the browser has form-associated custom elements and `:has()` — Chrome 105, Firefox 121, Safari
 * 16.4 (see support.ts) — and never in Node or jsdom, so HUI's native field stays the fallback: the same value, bounds,
 * accessible name, `input` and `change` events, and the same `name` in a submitted form.
 *
 * The host owns the form value. It is form-associated and submits its own `value` through
 * `ElementInternals.setFormValue()`, so the control it draws never submits under a second name: the SDK's inner
 * `<ui-date-input>` is drawn unnamed, and the native fallback carries the `name` only while the host submits nothing —
 * below the floor, or after a failed download. That is one `FormData` entry on every path.
 *
 * Its events are the browser's, not HUI's: the SDK root's own `input` and `change` bubble through the host, and the
 * segment edits the library makes inside itself are stopped where they start, so a caller hears one `input` and one
 * `change` per committed value. `valuechange` is heard only to adopt the value the library reports, because `el.value`
 * is stale inside it.
 *
 * The download waits until this field is first seen (first-view.ts), so a hidden Automation row or a closed bot
 * `<details>` registers nothing until it opens. A swap keeps the focus a keyboard operator already had.
 *
 * The field follows the browser's locale, as the native `<input type="date">` it replaces did. The page is written in
 * English (`lang="en"`), and the library reads that language from the document when it is given none: every language
 * would draw a 12-hour, month-first field. So the host hands the SDK the browser's own language instead — the first of
 * `navigator.languages`, which is the one the library itself prefers.
 *
 * It owns no page layout: the host keeps its caller's class, and `styles/ui-sdk-controls.css` sizes the parts.
 */
import { LitElement, html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadDateInput } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** The smallest unit the field shows: a date, or a date and a time down to the minute. */
export type DateFieldGranularity = "day" | "minute";

/** What the library reports: an ISO date, an ISO date and time, or nothing while a segment is empty. */
type ValueChangeDetail = { value: string | null };

/** The library's root, as much as HUI reads of it: the value it holds and the controller that moves focus. */
type UiDateInputRoot = HTMLElement & { value: string | null; api?: { focus?: () => void } };

export class HuiDateField extends LitElement {
  /** The host takes part in a form itself, so exactly one name submits whichever control it draws (see the header). */
  static formAssociated = true;
  /** No decorators: this module also loads in Node tests (see `src/components/questionnaire-card.ts`). */
  static override properties = {
    value: {},
    defaultValue: { attribute: "default-value" },
    name: {},
    label: {},
    locale: {},
    granularity: {},
    min: {},
    max: {},
    step: {},
    disabled: { type: Boolean },
    required: { type: Boolean },
    upgraded: { state: true },
  };
  declare value: string;
  /** The value a form reset returns to. It also goes on the SDK control, whose own reset returns there too. */
  declare defaultValue: string;
  /** The name the value submits under, on the host's own form value and on the native fallback's input. */
  declare name: string;
  /** The accessible name: the SDK root's group label, and the native field's `aria-label`. */
  declare label: string;
  /** The language the segments are written in: the browser's own, never the page's `lang="en"` (see the header). */
  declare locale: string;
  declare granularity: DateFieldGranularity;
  declare min: string;
  declare max: string;
  /** The native field's step; the SDK's control has no step, so its granularity is what narrows it. */
  declare step: string;
  declare disabled: boolean;
  declare required: boolean;
  /** True once the library's elements are registered, so this render is the SDK's. */
  declare private upgraded: boolean;
  /** Present only where the browser can take a form value from a custom element, and this host is drawn. */
  #internals: ElementInternals | undefined;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded control. */
  #connected = false;
  /** The wait for this field to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;

  constructor() {
    super();
    this.value = "";
    this.defaultValue = "";
    this.name = "";
    this.label = "";
    // Read where the field is built, so a page loaded in a language the browser speaks draws its own order and clock. The
    // library prefers `navigator.languages[0]` over `navigator.language`, so the host reads the same one. The guard is for
    // a shim without a navigator at all (Node), where there is no locale to follow and nothing is drawn.
    this.locale = globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language ?? "";
    this.granularity = "day";
    this.min = "";
    this.max = "";
    this.step = "";
    this.disabled = false;
    this.required = false;
    this.upgraded = false;
    if (supportsUiSdkControls() && typeof this.attachInternals === "function") {
      this.#internals = this.attachInternals();
      // Nothing submits under this name until the SDK's control is the one drawn: the native field carries it until then.
      this.#syncFormValue();
    }
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    this.addEventListener("click", this.#labelClick);
    // Nothing is downloaded for a field nobody can see yet: a closed panel's field upgrades when it opens.
    if (!this.upgraded) this.#view = onFirstView(this, () => void this.#upgrade());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.removeEventListener("click", this.#labelClick);
    this.#view?.stop();
    this.#view = undefined;
  }

  /**
   * A `<label>` row focuses the control it wraps, and this host is labelable — it takes part in a form — but it has no
   * box of its own to focus, so the label's activation reaches it and stops there. A click whose target is the host
   * itself is that activation (or a press on the field's own padding), and the control inside is what takes the focus;
   * `preventScroll` keeps the page still, since the box the operator pressed is already in view.
   */
  #labelClick = (event: MouseEvent) => {
    if (event.target === this) this.focus({ preventScroll: true });
  };

  /**
   * The focus the host cannot take itself, asked for by a label's activation or by a caller: the control it draws takes
   * it. The SDK root is asked first, because once it is drawn every input under this host is one of its segments.
   */
  override focus(options?: FocusOptions): void {
    if (this.querySelector<UiDateInputRoot>("ui-date-input")) {
      this.#focusSdk(options);
      return;
    }
    this.querySelector<HTMLInputElement>("input")?.focus(options);
  }

  /**
   * The form value follows the value this host holds, whichever control is drawn: nothing while the native fallback
   * carries the name, and the value itself once the SDK's control is drawn. A disabled control submits nothing, as a
   * native one does.
   */
  protected override updated(): void {
    this.#syncFormValue();
  }

  #syncFormValue(): void {
    if (!this.#internals) return;
    this.#internals.setFormValue(this.upgraded && !this.disabled ? this.value : null);
  }

  /**
   * Replaces the native field with the SDK's once its entry is registered. The focus is read after the download has
   * landed, when Lit has drawn the native field: read before the first render it would always find nothing, and a
   * keyboard operator tabbing through the form would lose the field they were in.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkControls()) return;
    this.#starting = true;
    try {
      await loadDateInput();
      // The control may have left the page, or another connect may have upgraded it, while the entry downloaded.
      if (!this.#connected || this.upgraded) return;
      const focused = this.#holdsFocus();
      this.upgraded = true;
      await this.updateComplete;
      if (!this.#connected) return;
      if (focused) this.#focusSdk({ preventScroll: true });
    } catch {
      // The entry did not load: the native field is still the control, and it still submits under this host's name.
      // Only a reload retries a failed import (see loader.ts); a field that connects again asks for it again.
    } finally {
      this.#starting = false;
    }
  }

  /** Whether the focus a swap would drop is inside this control. */
  #holdsFocus(): boolean {
    const active = this.ownerDocument?.activeElement;
    return Boolean(active) && active !== this && this.contains(active as Node);
  }

  /**
   * Moves the focus a swap kept onto the SDK control, which has no `focus()` of its own: its controller does. The
   * controller takes no options, so only the segment beside it can be held still; a swap asks for that, because the
   * control it reached replaces the field in the same place.
   */
  #focusSdk(options?: FocusOptions): void {
    const root = this.querySelector<UiDateInputRoot>("ui-date-input");
    if (!root) return;
    if (typeof root.api?.focus === "function") root.api.focus();
    else root.querySelector<HTMLInputElement>("input")?.focus(options ?? { preventScroll: true });
  }

  /**
   * The library's committed value. `valuechange` does not bubble and `el.value` is stale inside it, so it is heard on
   * the control itself and the reported value is what this host adopts. An unfinished value reports `null`, which is
   * this field's empty string.
   */
  #valueChange = (event: Event) => {
    const value = (event as CustomEvent<ValueChangeDetail>).detail?.value;
    this.value = typeof value === "string" ? value : "";
    this.#syncFormValue();
  };

  /**
   * A segment's own `input` or `change` never leaves the control: the library reports the whole value once the edit is
   * committed, and a caller would otherwise hear one event per segment. The root's own `input` and `change` — target and
   * current target are the control itself — bubble through to this host and past it.
   */
  #stopSegmentEvents = (event: Event) => {
    if (event.target !== event.currentTarget) event.stopPropagation();
  };

  /**
   * The native field's own events: the value is read here, so it is current by the time they reach the caller. The host
   * submits nothing while this field is drawn, so there is no form value to publish — the field itself is the entry.
   */
  #nativeValue = (event: Event) => {
    this.value = (event.currentTarget as HTMLInputElement).value;
  };

  /** A form reset returns to `default-value` on both sides, and the host's own form value follows. */
  formResetCallback(): void {
    this.value = this.defaultValue;
    this.#syncFormValue();
    this.requestUpdate();
  }

  /**
   * HUI's current control: one native field, carrying the name while the host submits nothing itself. The two types are
   * written out rather than computed, so the control each branch draws is the tag a reader — and
   * `scripts/ui-controls.test.mjs` — sees, not a value assembled at run time.
   */
  #native() {
    if (this.granularity === "minute") {
      return html`<input
        type="datetime-local"
        aria-label=${this.label || nothing}
        name=${this.name || nothing}
        min=${this.min || nothing}
        max=${this.max || nothing}
        step=${this.step || nothing}
        ?disabled=${this.disabled}
        ?required=${this.required}
        .value=${live(this.value)}
        @input=${this.#nativeValue}
        @change=${this.#nativeValue}
      />`;
    }
    return html`<input
      type="date"
      aria-label=${this.label || nothing}
      name=${this.name || nothing}
      min=${this.min || nothing}
      max=${this.max || nothing}
      step=${this.step || nothing}
      ?disabled=${this.disabled}
      ?required=${this.required}
      .value=${live(this.value)}
      @input=${this.#nativeValue}
      @change=${this.#nativeValue}
    />`;
  }

  /**
   * The same value in the library's parts. The control is drawn unnamed on purpose: this host submits the value (see the
   * header), and a name here would put a second entry in the form.
   */
  #sdk() {
    return html`<ui-date-input
      granularity=${this.granularity}
      locale=${this.locale || nothing}
      aria-label=${this.label || nothing}
      min=${this.min || nothing}
      max=${this.max || nothing}
      default-value=${this.defaultValue || nothing}
      ?disabled=${this.disabled}
      ?required=${this.required}
      .value=${this.value || null}
      @valuechange=${this.#valueChange}
      @input=${this.#stopSegmentEvents}
      @change=${this.#stopSegmentEvents}
    ></ui-date-input>`;
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#native();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-date-field")) customElements.define("hui-date-field", HuiDateField);
