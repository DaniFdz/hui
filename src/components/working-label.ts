/**
 * `<hui-working-label>`: the status line of a working turn, which rolls from one phase to the next instead of snapping
 * ("Reading files…" → "Writing response…"). Two lines share one box: the outgoing text travels up and fades while the
 * incoming one arrives from below, in one cross-fade per label, and a label that arrives mid-roll cancels the one
 * before it. The outgoing line is hidden from assistive technology and only the incoming one carries text, so the live
 * region around this element announces the current label once and never both. A reader who asked for no motion gets
 * the new text where it is, and the stylesheet's shimmer is gated off for them too.
 *
 * No decorators: the chat view (and so this module) also loads in Node tests.
 */
import { html, type PropertyValues } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import type { WorkingPhase } from "../lib/chat-projection.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

loadViewAssets(() => import("../styles/working-label.css"));

export class HuiWorkingLabel extends HuiElement {
  static override properties = {
    label: { attribute: false },
    phase: { attribute: false },
  };
  declare label: string;
  /** The phase the label came from, kept on the box as `data-phase`. */
  declare phase: WorkingPhase;

  /** The label the box shows now, so a render that hands back the same one draws nothing. */
  #shown: string | undefined;
  #roll: Animation[] = [];

  override render() {
    return html`<span class="hui-working-label" data-phase=${this.phase}
      ><span class="hui-working-label__line hui-working-label__line--from" aria-hidden="true"
      ></span><span class="hui-working-label__line hui-working-label__line--to"></span
    ></span>`;
  }

  protected override updated(changed: PropertyValues<this>) {
    if (changed.has("label")) this.#rollTo(this.label);
  }

  /** One cross-fade from the label on screen to the new one, or the new one alone when there is nothing to leave. */
  #rollTo(label: string) {
    if (label === this.#shown) return;
    const previous = this.#shown;
    this.#shown = label;
    const from = this.querySelector<HTMLElement>(".hui-working-label__line--from");
    const to = this.querySelector<HTMLElement>(".hui-working-label__line--to");
    if (!from || !to) return;
    for (const animation of this.#roll) animation.cancel();
    this.#roll = [];
    to.textContent = label;
    if (previous === undefined || prefersReducedMotion()) {
      from.textContent = "";
      return;
    }
    from.textContent = previous;
    const options: KeyframeAnimationOptions = { duration: 220, easing: "cubic-bezier(0.16, 1, 0.3, 1)" };
    const leaving = from.animate([{ transform: "translateY(0)", opacity: 1 }, { transform: "translateY(-0.4em)", opacity: 0 }], options);
    const entering = to.animate([{ transform: "translateY(0.4em)", opacity: 0 }, { transform: "translateY(0)", opacity: 1 }], options);
    // The faded text is dropped once the animation has ended, in the same frame, so no stopped animation is left behind.
    leaving.addEventListener("finish", () => {
      for (const animation of this.#roll) animation.cancel();
      this.#roll = [];
      from.textContent = "";
    });
    this.#roll = [leaving, entering];
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-working-label")) customElements.define("hui-working-label", HuiWorkingLabel);

declare global {
  interface HTMLElementTagNameMap {
    "hui-working-label": HuiWorkingLabel;
  }
}
