/**
 * `<hui-count>`: a number in a view that travels to its new value instead of jumping to it. The view writes the
 * formatted number inside the element — the element expects its number as its text, and animates the first text node that
 * holds one — so the number is there before this module runs and stays the number the static markup reads; a later change
 * of `value` counts from the number before it to the new one in one loop of about 420ms, and an idle page runs none. The
 * element formats nothing itself — it calls the `format` it was handed — and writes into the view's own text node rather
 * than `textContent`, because that node belongs to the view: replacing it would leave the view writing into a node
 * detached from the page, and the number would freeze. A reader who asked for no motion gets the final value where it is,
 * with no loop started.
 */
import { prefersReducedMotion } from "../lib/motion.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

loadViewAssets(() => import("../styles/hui-count.css"));

/** How long one count travels, and the curve that slows it as it arrives. */
const DURATION_MS = 420;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const TEXT_NODE = 3;

const Base = (typeof HTMLElement === "undefined" ? class {} : HTMLElement) as typeof HTMLElement;

export class HuiCount extends Base {
  #value: number | undefined;
  #format: ((value: number) => string) | undefined;
  #frame = 0;

  /** The number to show: a change counts from the number before it, and the first one is shown where it is. */
  set value(next: number) {
    const previous = this.#value;
    if (next === previous) return;
    this.#value = next;
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    // The number the view wrote inside the element is this one already, so nothing moves on the first value.
    if (previous === undefined || !this.isConnected) return;
    const node = this.#text();
    if (!node) return;
    if (prefersReducedMotion()) {
      node.nodeValue = this.#formatted(next);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const travelled = Math.min(1, (now - start) / DURATION_MS);
      if (travelled === 1) {
        node.nodeValue = this.#formatted(next);
        this.#frame = 0;
        return;
      }
      node.nodeValue = this.#formatted(previous + (next - previous) * easeOut(travelled));
      this.#frame = requestAnimationFrame(step);
    };
    this.#frame = requestAnimationFrame(step);
    // The view writes the new number into the same node after this setter, and one painted frame of it would read as
    // a flicker before the count goes back to where it starts. The count's own start lands once that write has.
    const frame = this.#frame;
    queueMicrotask(() => {
      if (this.#frame === frame) node.nodeValue = this.#formatted(previous);
    });
  }

  set format(next: ((value: number) => string) | undefined) {
    this.#format = next;
  }

  disconnectedCallback() {
    // Moving a live subtree keeps this element and its text node, and the view writes its own number only when that
    // number changes, so a count cut short here must leave the number it was going to settle on.
    if (!this.#frame) return;
    const node = this.#text();
    if (node && this.#value !== undefined) node.nodeValue = this.#formatted(this.#value);
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** The text node the view wrote its number in: a view that draws a binding leaves its own marker before it, and a
   * newline or an indent before the number is never what a count animates. */
  #text(): Text | null {
    for (let node = this.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === TEXT_NODE && node.nodeValue?.trim()) return node as Text;
    }
    return null;
  }

  #formatted(value: number): string {
    return (this.#format ?? String)(value);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-count")) customElements.define("hui-count", HuiCount);

declare global {
  interface HTMLElementTagNameMap {
    "hui-count": HuiCount;
  }
}
