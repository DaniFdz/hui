/**
 * `<hui-switch>`: one boolean, drawn with a native checkbox that takes `role="switch"` and, once the UI SDK's switch entry
 * has loaded, with `<ui-switch>` and its thumb.
 *
 * It upgrades only where the browser has form-associated custom elements and `:has()` — Chrome 105, Firefox 121, Safari
 * 16.4 (see support.ts) — and never in Node or jsdom, so HUI's own box stays the fallback: the same checked state, the
 * same accessible name, and the same `input` and `change` events either way. A caller reads `checked` and one event
 * contract whichever side it gets, and `focus()` reaches the box that now takes it.
 *
 * The download waits until this switch is first seen (first-view.ts): a switch in a closed panel or below the fold
 * registers nothing until it is on screen, and HUI's own box is the control until then.
 *
 * The host carries `data-checked` and `data-disabled`, so `styles/ui-sdk-controls.css` paints the state of both paths with
 * one set of rules. It owns no page layout otherwise: the host keeps its caller's class, and a page's own look stays in
 * that page's stylesheet.
 */
import { LitElement, html } from "lit";
import { live } from "lit/directives/live.js";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadSwitch } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** What the library reports; its value is `unknown` until this control narrows it. */
type SwitchDetail = { value: unknown; reason?: string };
/** The box that takes focus and the press: HUI's own input, or the library's root once it is drawn. */
const CONTROL = ".hui-switch__input, ui-switch";

export class HuiSwitch extends LitElement {
  /** No decorators: this module also loads in Node tests (see `src/components/questionnaire-card.ts`). */
  static override properties = {
    checked: { type: Boolean },
    disabled: { type: Boolean, reflect: true },
    label: {},
    upgraded: { state: true },
  };
  /** Whether the switch is on, as the caller holds it: a press reports through `checked` and one `change`. */
  declare checked: boolean;
  /** A disabled switch is drawn muted and takes no press; the host reflects it so a row can restyle around it. */
  declare disabled: boolean;
  /** The accessible name. The library's root has no label slot, so its `aria-label` is the name. */
  declare label: string;
  /** True once the library's elements are registered, so this render is the SDK's. */
  declare private upgraded: boolean;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded control. */
  #connected = false;
  /** The wait for this switch to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;

  constructor() {
    super();
    this.checked = false;
    this.disabled = false;
    this.label = "";
    this.upgraded = false;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    // Nothing is downloaded for a switch nobody can see yet: a closed panel's switch upgrades when it opens.
    if (!this.upgraded) this.#view = onFirstView(this, () => void this.#upgrade());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.#view?.stop();
    this.#view = undefined;
  }

  /**
   * Replaces HUI's own box with the SDK's once its entry is registered. The focus is read once the download has landed,
   * so a keyboard operator who reached the switch keeps it across the swap; reading it before the first render would
   * always find nothing.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkControls()) return;
    this.#starting = true;
    try {
      await loadSwitch();
      // The control may have left the page, or another connect may have upgraded it, while the entry downloaded.
      if (!this.#connected || this.upgraded) return;
      const focused = this.#holdsFocus();
      this.upgraded = true;
      await this.updateComplete;
      if (!this.#connected) return;
      if (focused) this.focus({ preventScroll: true });
    } catch {
      // The entry did not load: HUI's own box is still the control. Only a reload retries a failed import (see loader.ts);
      // a switch that connects again asks for it again.
    } finally {
      this.#starting = false;
    }
  }

  /** Whether the focus a swap would drop is inside this control. */
  #holdsFocus(): boolean {
    const active = this.ownerDocument?.activeElement;
    return Boolean(active) && active !== this && this.contains(active);
  }

  /** The box either path draws, so `focus()` reaches the same switch on both sides of the upgrade. */
  #control(): HTMLElement | undefined {
    return this.querySelector<HTMLElement>(CONTROL) ?? undefined;
  }

  /** Moves focus to the drawn control, as calling `focus()` on the native checkbox did. */
  override focus(options?: FocusOptions): void {
    this.#control()?.focus(options);
  }

  #emit(type: "input" | "change"): void {
    this.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  }

  /**
   * A press on the native checkbox: the host takes the new state at once, and the input's own `change` — which carries
   * the host as its `currentTarget` by the time a caller hears it — is the one event the caller gets. HUI dispatches no
   * second one.
   */
  #nativeChange = (event: Event): void => {
    this.checked = (event.currentTarget as HTMLInputElement).checked;
  };

  /**
   * The library's change: a press, or a value the page wrote back. The host takes the value either way, but only a press
   * is a change the caller made, so a value the page set is never echoed to it as a second save.
   */
  #sdkChange = (event: Event): void => {
    const detail = (event as CustomEvent<SwitchDetail>).detail;
    if (typeof detail?.value !== "boolean") return;
    this.checked = detail.value;
    if (detail.reason !== "press") return;
    // One contract either path: the pair a native checkbox fires, reported from the host.
    this.#emit("input");
    this.#emit("change");
  };

  /**
   * The library dispatches its own `input` and `change` on the root for a press — without `composed`, on its own timing.
   * They stop here, so a caller hears this control's one pair above and never the same press twice.
   */
  #sdkPress = (event: Event): void => {
    event.stopPropagation();
  };

  /** HUI's own box below the floor: a native checkbox that takes the role, with the track painted beside it. */
  #native() {
    return html`<input
        type="checkbox"
        role="switch"
        class="hui-switch__input"
        aria-label=${this.label}
        .checked=${live(this.checked)}
        ?disabled=${this.disabled}
        @change=${this.#nativeChange}
      /><span class="hui-switch__track" aria-hidden="true"><span class="hui-switch__thumb"></span></span>`;
  }

  /** The same switch in the library's parts: its root takes the role, the focus and the press, and its thumb slides. */
  #sdk() {
    return html`<ui-switch
      .checked=${live(this.checked)}
      ?disabled=${this.disabled}
      aria-label=${this.label}
      @checkedchange=${this.#sdkChange}
      @input=${this.#sdkPress}
      @change=${this.#sdkPress}
    ><ui-switch-thumb></ui-switch-thumb></ui-switch>`;
  }

  protected override updated(): void {
    // One set of CSS rules paints both paths: the host carries the state, wherever the box is drawn.
    this.toggleAttribute("data-checked", this.checked);
    this.toggleAttribute("data-disabled", this.disabled);
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#native();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-switch")) customElements.define("hui-switch", HuiSwitch);
