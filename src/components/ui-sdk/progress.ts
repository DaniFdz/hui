/**
 * `<hui-progress>`: how far a task has got, drawn with HUI's own track and, once the UI SDK's progress entry has loaded,
 * with `<ui-progress>` and its track, indicator, label and value parts.
 *
 * It upgrades only where the browser has form-associated custom elements and `:has()` — Chrome 105, Firefox 121, Safari
 * 16.4 (see support.ts) — and never in Node or jsdom, so HUI's own bar stays the fallback: the same role, the same
 * accessible name, the same bounds and the same value either way. `value === undefined` is the one indeterminate state,
 * and the only difference between the paths is the ARIA it draws: the browser's `role="progressbar"` without
 * `aria-valuenow` says "indeterminate", where Web Awesome wrote a `0` it knew was not the value.
 *
 * The download waits until this bar is first seen (first-view.ts): a bar inside a closed panel or below the fold
 * registers nothing until it is on screen, and HUI's own track is the bar until then.
 *
 * The host carries `data-indeterminate`, `data-progressing` and `data-complete`, so `styles/openclaw-chat.css` paints the
 * state of both paths with one set of rules. It owns no page layout otherwise: the host keeps its caller's class, and a
 * page's own look stays in that page's stylesheet.
 */
import { LitElement, html, nothing } from "lit";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadProgress } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** Where the bar sits, as the host mirrors it for the CSS that paints either path. */
type Status = "indeterminate" | "progressing" | "complete";

/** How far along 0..max a value is, in percent: the library's own arithmetic, so both paths place the indicator alike. */
function percentOf(value: number, max: number): number {
  if (max <= 0) return value >= max ? 100 : 0;
  return (Math.min(Math.max(value, 0), max) / max) * 100;
}

export class HuiProgress extends LitElement {
  /** No decorators: this module also loads in Node tests (see `src/components/questionnaire-card.ts`). */
  static override properties = {
    value: { attribute: false },
    max: { type: Number },
    label: {},
    upgraded: { state: true },
  };
  /** How far the task has got, or `undefined` while nothing can say: the one indeterminate state either path draws. */
  declare value: number | undefined;
  /** The value that fills the track, as a positive number: `aria-valuemax` and the indicator's whole width. */
  declare max: number;
  /** The accessible name. */
  declare label: string;
  /** True once the library's elements are registered, so this render is the SDK's. */
  declare private upgraded: boolean;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded bar. */
  #connected = false;
  /** The wait for this bar to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;

  constructor() {
    super();
    this.value = undefined;
    this.max = 100;
    this.label = "";
    this.upgraded = false;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    // Nothing is downloaded for a bar nobody can see yet: a panel's bar upgrades when it opens.
    if (!this.upgraded) this.#view = onFirstView(this, () => void this.#upgrade());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.#view?.stop();
    this.#view = undefined;
  }

  /**
   * Replaces HUI's own track with the SDK's once its entry is registered. A bar takes no focus and holds no state a page
   * reads back, so nothing but the swap is needed here: no focus is read and none is restored.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkControls()) return;
    this.#starting = true;
    try {
      await loadProgress();
      // The bar may have left the page, or another connect may have upgraded it, while the entry downloaded.
      if (!this.#connected || this.upgraded) return;
      this.upgraded = true;
    } catch {
      // The entry did not load: HUI's own track is still the bar. Only a reload retries a failed import (see loader.ts);
      // a bar that connects again asks for it again.
    } finally {
      this.#starting = false;
    }
  }

  /** Which of the three states this bar is in, from the one value a caller sets. */
  #status(): Status {
    if (this.value === undefined) return "indeterminate";
    return this.value >= this.max ? "complete" : "progressing";
  }

  /** HUI's own bar below the floor: one track that carries the role and the ARIA, and the indicator inside it. */
  #native() {
    const value = this.value;
    return html`<div
      role="progressbar"
      aria-label=${this.label}
      aria-valuemin="0"
      aria-valuemax=${this.max}
      aria-valuenow=${value ?? nothing}
      data-slot="progress-track"
      class="hui-progress__track"
    ><div
      data-slot="progress-indicator"
      class="hui-progress__indicator"
      style=${value === undefined ? nothing : `width:${percentOf(value, this.max)}%`}
    ></div></div>`;
  }

  /** The same bar in the library's parts. Its root takes the role and the ARIA; `value: null` is its indeterminate. */
  #sdk() {
    return html`<ui-progress
      aria-label=${this.label}
      .min=${0}
      .max=${this.max}
      .value=${this.value ?? null}
    ><ui-progress-track><ui-progress-indicator></ui-progress-indicator></ui-progress-track></ui-progress>`;
  }

  protected override updated(): void {
    // One set of CSS rules paints both paths: the host carries the state, wherever the track is drawn.
    const status = this.#status();
    this.toggleAttribute("data-indeterminate", status === "indeterminate");
    this.toggleAttribute("data-progressing", status === "progressing");
    this.toggleAttribute("data-complete", status === "complete");
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#native();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-progress")) customElements.define("hui-progress", HuiProgress);
