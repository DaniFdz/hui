/**
 * What a browser must offer before HUI hands a control to a UI SDK component: form-associated custom elements, which
 * the library reaches through `ElementInternals.attachInternals()`. That is Chrome 77, Firefox 98 and Safari 16.4.
 *
 * The answer is read where a control decides to upgrade itself, never once at boot: HUI's own native control stays the
 * fallback for any browser below that floor, and Node and jsdom answer false, so a test never imports the library.
 */
export function supportsUiSdkControls(): boolean {
  // A `typeof` read of the constructor, so a page without `HTMLElement` answers false instead of throwing, and jsdom,
  // which has the element but not `attachInternals`, answers false too.
  const element = globalThis.HTMLElement as typeof HTMLElement | undefined;
  return typeof element === "function" && typeof element.prototype?.attachInternals === "function";
}
