/**
 * `<hui-slider>`: one number along a scale, drawn with a native `<input type="range">` and, once the UI SDK's slider entry
 * has loaded, with `<ui-slider>` and its parts.
 *
 * It upgrades only where the browser has form-associated custom elements and `:has()` — Chrome 105, Firefox 121, Safari
 * 16.4 (see support.ts) — and never in Node or jsdom, so HUI's native range stays the fallback: the same number, bounds
 * and step, the same accessible name, and the same `hui-input` and `hui-change` events either way. A caller reads one
 * contract whichever side it gets, and `focus()` reaches the range that now takes it.
 *
 * The download waits until this slider is first seen (first-view.ts): a slider inside a closed popover registers nothing
 * while the panel is shut, and the native range is the control until then.
 *
 * It owns no page layout: the host keeps its caller's class, and `styles/ui-sdk-controls.css` sizes the parts, with a
 * page's own look in that page's stylesheet.
 */
import { LitElement, html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadSlider } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** What either path reports: the slider's number. */
export type SliderChange = { value: number };
/** What the library reports; its value is `unknown` until this control narrows it. */
type SliderDetail = { value: unknown };
/** The library's root, as much as HUI reads of it: what it holds. */
type UiSliderRoot = HTMLElement & { value: number | number[] };

export class HuiSlider extends LitElement {
  /** No decorators: this module also loads in Node tests (see `src/components/questionnaire-card.ts`). */
  static override properties = {
    value: { type: Number },
    min: { type: Number },
    max: { type: Number },
    step: { type: Number },
    largeStep: { type: Number },
    disabled: { type: Boolean },
    label: {},
    labelledby: {},
    valueText: { attribute: false },
    fill: { type: Number },
    upgraded: { state: true },
  };
  declare value: number;
  declare min: number;
  declare max: number;
  declare step: number;
  /** How far Page Up, Page Down and Shift with an arrow move: the library's own ten steps when unset. */
  declare largeStep: number | undefined;
  declare disabled: boolean;
  /** The thumb's `aria-label`, for a control named on its own. */
  declare label: string;
  /** The id of the text that names the thumb, for a question's own title. */
  declare labelledby: string;
  /**
   * How a value reads: the library's `format`. A screen reader then announces the answer rather than its index — the
   * effort word rather than `3`.
   */
  declare valueText: ((value: number) => string) | undefined;
  /** 0..1 along the scale, written as `--effort-fill` on the host for the page CSS that paints it. */
  declare fill: number | undefined;
  /** True once the library's elements are registered, so this render is the SDK's. */
  declare private upgraded: boolean;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded control. */
  #connected = false;
  /** The wait for this slider to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;
  /**
   * The value the parent held when a pointer took the thumb, while it is held. The parent's own re-renders must not move a
   * thumb the operator is dragging: the pointer owns the position until it lifts.
   */
  #drag: number | undefined;

  constructor() {
    super();
    this.value = 0;
    this.min = 0;
    this.max = 100;
    this.step = 1;
    this.largeStep = undefined;
    this.disabled = false;
    this.label = "";
    this.labelledby = "";
    this.valueText = undefined;
    this.fill = undefined;
    this.upgraded = false;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    // Nothing is downloaded for a slider nobody can see yet: a closed popover's slider upgrades when it opens.
    if (!this.upgraded) this.#view = onFirstView(this, () => void this.#upgrade());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.#view?.stop();
    this.#view = undefined;
  }

  /**
   * Replaces HUI's native range with the SDK's once its entry is registered. The focus is read once the download has
   * landed and Lit has drawn the native range, so a keyboard operator who reached it keeps it across the swap; reading
   * it before the first render would always find nothing.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkControls()) return;
    this.#starting = true;
    try {
      await loadSlider();
      // The control may have left the page, or another connect may have upgraded it, while the entry downloaded.
      if (!this.#connected || this.upgraded) return;
      const focused = this.#holdsFocus();
      this.upgraded = true;
      await this.updateComplete;
      if (!this.#connected) return;
      if (focused) this.focus({ preventScroll: true });
    } catch {
      // The entry did not load: the native range is still the control. Only a reload retries a failed import (see
      // loader.ts); a slider that connects again asks for it again.
    } finally {
      this.#starting = false;
    }
  }

  /**
   * The range that takes focus in whichever control is drawn: HUI's own below the floor, the library's thumb input
   * above it. It is the one element either side has, so `focus()`, `tabIndex` and the upgrade all reach the same box.
   */
  #range(): HTMLInputElement | undefined {
    return this.querySelector<HTMLInputElement>("input[type=\"range\"]") ?? undefined;
  }

  /** Whether the focus a swap would drop is inside this control. */
  #holdsFocus(): boolean {
    const active = this.ownerDocument?.activeElement;
    return Boolean(active) && active !== this && this.contains(active);
  }

  /** Moves focus to the range, as calling `focus()` on the native input did. */
  override focus(options?: FocusOptions): void {
    this.#range()?.focus(options);
  }

  #emit(type: "hui-input" | "hui-change", value: number): void {
    this.dispatchEvent(new CustomEvent<SliderChange>(type, { detail: { value }, bubbles: true, composed: true }));
  }

  /** The library's number, narrowed: a range's array or nothing at all is not this control's value. */
  #reported(detail: unknown): number | undefined {
    const value = (detail as SliderDetail | undefined)?.value;
    return typeof value === "number" ? value : undefined;
  }

  /** A native range moved: the same two events the SDK path reports, so a caller sees one contract. */
  #nativeInput = (event: Event) => {
    this.#emit("hui-input", Number((event.currentTarget as HTMLInputElement).value));
  };

  #nativeChange = (event: Event) => {
    this.#emit("hui-change", Number((event.currentTarget as HTMLInputElement).value));
  };

  /** The library's own change: every step of a drag or a key. */
  #valueChange = (event: Event) => {
    const value = this.#reported((event as CustomEvent<SliderDetail>).detail);
    if (value !== undefined) this.#emit("hui-input", value);
  };

  /** The interaction ended: the pointer lifted, the key came up, a screen reader adjusted it. */
  #valueCommit = (event: Event) => {
    const value = this.#reported((event as CustomEvent<SliderDetail>).detail);
    if (value !== undefined) this.#emit("hui-change", value);
    this.#endDrag();
  };

  #dragStart = () => {
    this.#drag = this.value;
  };

  /**
   * The pointer let go of the thumb. A value the parent sent during the drag is adopted now, unless the pointer moved the
   * thumb to a position of its own: that one waits for the library's commit, which says what the session settled on.
   */
  #endDrag = () => {
    const held = this.#drag;
    if (held === undefined) return;
    this.#drag = undefined;
    if (held !== this.value && this.querySelector<UiSliderRoot>("ui-slider")?.value === held) this.#resync();
  };

  /** HUI's current control: one native range, named by its caller. */
  #native() {
    return html`<input
      type="range"
      min=${this.min}
      max=${this.max}
      step=${this.step}
      ?disabled=${this.disabled}
      aria-label=${this.label || nothing}
      aria-labelledby=${this.labelledby || nothing}
      .value=${live(String(this.value))}
      @input=${this.#nativeInput}
      @change=${this.#nativeChange}
    />`;
  }

  /**
   * The same slider in the library's parts. A single thumb is named by the `aria-label` or `aria-labelledby` it carries,
   * which the library moves onto the range input inside it, and `format` is what a screen reader reads as the value.
   */
  #sdk() {
    const value = this.#drag ?? this.value;
    return html`<ui-slider
      min=${this.min}
      max=${this.max}
      step=${this.step}
      large-step=${this.largeStep ?? nothing}
      ?disabled=${this.disabled}
      .value=${value}
      .format=${this.valueText}
      @pointerdown=${this.#dragStart}
      @pointerup=${this.#endDrag}
      @pointercancel=${this.#endDrag}
      @lostpointercapture=${this.#endDrag}
      @valuechange=${this.#valueChange}
      @valuecommit=${this.#valueCommit}
    >
      <ui-slider-control>
        <ui-slider-track>
          <ui-slider-indicator></ui-slider-indicator>
          <ui-slider-thumb aria-label=${this.label || nothing} aria-labelledby=${this.labelledby || nothing}></ui-slider-thumb>
        </ui-slider-track>
      </ui-slider-control>
    </ui-slider>`;
  }

  /**
   * The library clamps the value it is handed against the bounds it holds at that moment, and it never widens it again.
   * A caller whose bounds grow (a new question, a model with more levels) therefore has to say the value again, so the
   * drawn thumb is never left on the level a narrower scale allowed.
   */
  #resync(): void {
    if (this.#drag !== undefined) return;
    const root = this.querySelector<UiSliderRoot>("ui-slider");
    if (root && root.value !== this.value) root.value = this.value;
  }

  protected override updated(): void {
    // The fill is the page's, not the library's: one custom property the host hands to its parts and its wrapper.
    if (typeof this.fill === "number") {
      const fill = String(this.fill);
      if (this.style.getPropertyValue("--effort-fill") !== fill) this.style.setProperty("--effort-fill", fill);
    }
    this.#resync();
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#native();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-slider")) customElements.define("hui-slider", HuiSlider);
