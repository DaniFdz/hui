/**
 * `<hui-color-field>`: HUI's custom accent swatch, drawn with a native `<input type="color">` filling the swatch and,
 * once the UI SDK's color-picker entry has loaded, with a `<button>` trigger that opens `<ui-color-picker>` in a panel.
 *
 * The host is not form-associated: the accent is a device preference, not a form field, so nothing submits it. It draws
 * the trigger and the panel and owns the colour; the page owns the swatch's box and its pipette.
 *
 * It upgrades only where the browser has form-associated custom elements and `:has()` — Chrome 105, Firefox 121, Safari
 * 16.4 (see support.ts) — and never in Node or jsdom, so the native colour input stays the fallback: a change reports a
 * `change` and the host holds the colour either way, and the trigger button carries the class the swatch's focus ring is
 * keyed on.
 *
 * The panel is a non-modal `role="dialog"` anchored by the same popup seam `hui-select-picker` uses, because an absolutely
 * positioned panel is clipped by the swatch that rounds it. The popup element is registered here, by the value import
 * `hui-select-picker` and `anchored-overlay.ts` already share, so the panel never depends on another module loading it
 * first. It stays open across a commit — a hue, then a slider, then a hex value — and closes on Escape, a pointer down
 * outside it, or when the control leaves the page, returning the focus to the trigger when the operator was inside it.
 *
 * A colour is `#rrggbb` in lowercase, which is what the native input, the picker and the stored appearance all speak.
 * Alpha is dropped rather than carried: the accent is opaque, and an `#rrggbbaa` value would not match the page's
 * `--accent`.
 *
 * The download waits until this swatch is first seen (first-view.ts), so the Appearance page registers nothing for a
 * theme section the operator never opens. It owns no page layout: `styles/ui-sdk-controls.css` sizes and paints the
 * parts.
 */
import { LitElement, html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import WaPopup from "@awesome.me/webawesome/dist/components/popup/popup.js";
import { configureAnchoredPopup, observePickerAnchor } from "../../lib/anchored-overlay.ts";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadColorPicker } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** What the library reports: the colour as CSS text, in the picker's own format. */
type ValueChangeDetail = { value: string };

/**
 * The one colour HUI stores: `#rrggbb`, lowercase. Alpha is dropped — an opaque accent is what the rest of the page
 * reads — and text that is not a hex colour at all is `undefined`, so a caller keeps the colour it had instead of
 * clearing the accent on a half-typed value.
 */
export function normalizeHexColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/u.exec(value.trim().toLowerCase());
  return match ? `#${match[1]}` : undefined;
}

export class HuiColorField extends LitElement {
  /** No decorators: this module also loads in Node tests (see `src/components/questionnaire-card.ts`). */
  static override properties = {
    value: {},
    label: {},
    upgraded: { state: true },
    open: { state: true },
  };
  /** The colour this control holds, in `#rrggbb`; the picker and the native input show it. */
  declare value: string;
  /** The trigger's accessible name, and the panel's. */
  declare label: string;
  /** True once the library's elements are registered, so this render is the SDK's. */
  declare private upgraded: boolean;
  /** Whether the picker panel is open. */
  declare private open: boolean;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded control. */
  #connected = false;
  /** The wait for this swatch to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;
  /** The trigger watcher an open panel keeps, so a panel that closes stops watching an anchor nobody uses. */
  #stopAnchor: (() => void) | undefined;

  constructor() {
    super();
    this.value = "#ff5c5c";
    this.label = "";
    this.upgraded = false;
    this.open = false;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    // Nothing is downloaded for a swatch nobody can see yet: the appearance page's swatch upgrades when it is drawn.
    // The host itself has no box to be seen by (`display: contents`), so the first render starts the wait on the control
    // it draws — see `#watch`.
    if (!this.upgraded && this.hasUpdated) this.#watch();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.#view?.stop();
    this.#view = undefined;
    // A panel cannot outlive the control that anchors it, and its listeners must not either.
    this.#dismiss(false);
  }

  /** The first render is the first moment the swatch has a box to be seen by: the native input inside this host. */
  protected override firstUpdated(): void {
    this.#watch();
  }

  /**
   * Waits until the swatch is on screen, then upgrades it. An element with `display: contents` has no box, and an
   * IntersectionObserver has nothing to intersect there: it never reports the host as visible, so the control inside it —
   * the box a page actually shows and hides — is what is watched. The host keeps its `display: contents`.
   */
  #watch(): void {
    if (this.#view || this.upgraded) return;
    this.#view = onFirstView(this.querySelector<HTMLElement>("input") ?? this, () => void this.#upgrade());
  }

  /**
   * Replaces the native colour input with the trigger and its panel once the entry is registered. The focus is read
   * before the swap and put on the trigger after it, since the input the operator reached is gone.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkControls()) return;
    this.#starting = true;
    try {
      await loadColorPicker();
      // The control may have left the page, or another connect may have upgraded it, while the entry downloaded.
      if (!this.#connected || this.upgraded) return;
      const focused = this.#holdsFocus();
      this.upgraded = true;
      await this.updateComplete;
      if (!this.#connected) return;
      if (focused) this.#focusTrigger();
    } catch {
      // The entry did not load: the native colour input is still the control, and the swatch still reports a colour.
      // Only a reload retries a failed import (see loader.ts); a swatch that connects again asks for it again.
    } finally {
      this.#starting = false;
    }
  }

  /** Whether the focus a swap would drop is inside this control. */
  #holdsFocus(): boolean {
    const active = this.ownerDocument?.activeElement;
    return Boolean(active) && active !== this && this.contains(active as Node);
  }

  #focusTrigger(): void {
    this.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }

  /** Anchors the panel to the swatch and keeps it there while the page scrolls or the trigger moves. */
  #position(): void {
    const popup = this.querySelector<WaPopup>("wa-popup");
    const trigger = this.querySelector<HTMLElement>("button");
    // Both are tested as the elements they are: a name in a template is not a registered control, and only a real
    // `wa-popup` has the anchor and position API the panel is placed with.
    if (!(popup instanceof WaPopup) || !trigger) {
      this.#stopWatching();
      return;
    }
    configureAnchoredPopup(popup, trigger, "bottom", "start");
    this.#stopWatching();
    if (!this.open) return;
    popup.reposition();
    this.#stopAnchor = observePickerAnchor(trigger, () => popup.reposition());
  }

  #stopWatching(): void {
    this.#stopAnchor?.();
    this.#stopAnchor = undefined;
  }

  /**
   * Lit's update is where the popup exists: the panel is positioned after the render that drew it, never before, and an
   * open panel is re-anchored on every later render.
   */
  protected override updated(): void {
    this.#position();
  }

  #show(): void {
    if (!this.open) {
      this.open = true;
      this.ownerDocument?.addEventListener("pointerdown", this.#outsidePointer, true);
    }
  }

  /**
   * Closes the panel. An Escape or a commit leaves the focus on the trigger when the operator was inside the panel; a
   * pointer down outside it is going somewhere else, and moving the focus back would take it from there.
   */
  #dismiss(returnFocus: boolean): void {
    this.ownerDocument?.removeEventListener("pointerdown", this.#outsidePointer, true);
    this.#stopWatching();
    if (!this.open) return;
    this.open = false;
    if (returnFocus) this.#focusTrigger();
  }

  #outsidePointer = (event: PointerEvent) => {
    if (!event.composedPath().includes(this)) this.#dismiss(false);
  };

  #toggle = () => {
    if (this.open) this.#dismiss(true);
    else this.#show();
  };

  /** Escape closes the panel, unless a part of the picker took the same key first (the hex field reverts its text). */
  #onKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !this.open || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    this.#dismiss(true);
  };

  /**
   * The library's committed colour, in the one format HUI stores. A commit ends the interaction — a drag released, a key
   * pressed, the hex text committed — so this is where the host adopts the value the picker now holds.
   */
  #valueCommit = (event: Event) => {
    const value = normalizeHexColor((event as CustomEvent<ValueChangeDetail>).detail?.value);
    if (value !== undefined) this.value = value;
  };

  /**
   * The picker's hex field is a native input HUI authors, and its `input` and `change` would otherwise reach the page as
   * this control's own. Only the picker's own `input` and `change` — target and current target are the root — pass.
   */
  #stopInnerEvents = (event: Event) => {
    if (event.target !== event.currentTarget) event.stopPropagation();
  };

  /** The native input's own change: the value is read here, so it is current when it reaches the page. */
  #nativeValue = (event: Event) => {
    const value = normalizeHexColor((event.currentTarget as HTMLInputElement).value);
    if (value !== undefined) this.value = value;
  };

  /** HUI's current control: the native colour input filling the swatch. */
  #native() {
    return html`<input
      class="settings-accent-swatch__input"
      type="color"
      aria-label=${this.label || nothing}
      .value=${live(this.value)}
      @change=${this.#nativeValue}
    />`;
  }

  /**
   * The same swatch, with the trigger an operator presses and the library's picker behind it. The trigger carries the
   * class the pinned sheet already keys the swatch's focus ring on, so the ring stays on the round box it surrounds.
   */
  #sdk() {
    return html`<button
        type="button"
        class="settings-accent-swatch__input"
        aria-label=${this.label || nothing}
        aria-haspopup="dialog"
        aria-expanded=${String(this.open)}
        @click=${this.#toggle}
        @keydown=${this.#onKeydown}
      ></button>
      <wa-popup ?active=${this.open}>
        <div class="hui-color-field__panel" role="dialog" aria-label=${this.label || nothing} @keydown=${this.#onKeydown}>
          <ui-color-picker
            format="hex"
            space="hsv"
            .value=${this.value}
            @valuecommit=${this.#valueCommit}
            @input=${this.#stopInnerEvents}
            @change=${this.#stopInnerEvents}
          >
            <ui-color-picker-area><ui-color-picker-area-thumb></ui-color-picker-area-thumb></ui-color-picker-area>
            <ui-color-picker-slider channel="hue"><ui-color-picker-slider-thumb></ui-color-picker-slider-thumb></ui-color-picker-slider>
            <ui-color-picker-input>
              <input class="settings-input" aria-label="Custom accent color value" />
            </ui-color-picker-input>
          </ui-color-picker>
        </div>
      </wa-popup>`;
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#native();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-color-field")) customElements.define("hui-color-field", HuiColorField);
