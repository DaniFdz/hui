/**
 * What a browser must offer before HUI hands a control to a UI SDK component.
 *
 * Two things, because HUI's stylesheet relies on both:
 *
 * - Form-associated custom elements, which the library reaches through `ElementInternals.setFormValue()`: Chrome 77,
 *   Firefox 98 and Safari 16.4. `attachInternals` alone is not the floor — Firefox shipped it before the element could
 *   take part in a form.
 * - The `:has()` selector, which `styles/openclaw-chat.css` uses to put the effort slider's focus ring on the thumb that
 *   holds the focus: Chrome 105, Firefox 121, Safari 15.4. The form-association floor already covers Safari 16.4, so
 *   this raises the floor to Chrome 105, Firefox 121 and Safari 16.4 — and the stylesheet also carries a
 *   `:focus-within` rule, so a browser that upgrades without `:has()` would still show the ring.
 *
 * The answer is read where a control decides to upgrade itself, never once at boot: HUI's own native control stays the
 * fallback for any browser below that floor, and Node and jsdom answer false, so a test never imports the library.
 */
export function supportsUiSdkControls(): boolean {
  // A `typeof` read of the constructor, so a page without `HTMLElement` (or `ElementInternals`, or `CSS.supports`)
  // answers false instead of throwing, and jsdom, which has the element but no form association, answers false too.
  const element = globalThis.HTMLElement as typeof HTMLElement | undefined;
  const internals = globalThis.ElementInternals as typeof ElementInternals | undefined;
  const css = globalThis.CSS as typeof CSS | undefined;
  return typeof element === "function"
    && typeof internals === "function"
    && typeof internals.prototype?.setFormValue === "function"
    && typeof css?.supports === "function"
    && css.supports("selector(:has(*))");
}
