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
 *
 * A second, higher floor covers the library's overlay surfaces — the tooltip today, dialogs, drawers, menus, popovers and
 * hover cards next: `supportsUiSdkOverlays()` asks for the native Popover API, `HTMLElement.prototype.showPopover` and
 * `togglePopover` (Chrome 114, Firefox 125, Safari 17). It is a second floor rather than a raised first one: it sits above
 * the form-association floor above, and it may not raise it, because the library's overlays and its controls fail in
 * different ways. A page below the Popover API keeps HUI's own top-layer card and still upgrades its date, time, colour
 * and range controls; a page below the form floor keeps HUI's native controls and its overlay surfaces have nothing to
 * show anyway. So an overlay asks this function, never the other one, and nothing here widens what
 * `supportsUiSdkControls()` documents.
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

/**
 * Whether this browser has the Popover API the library's overlays are built on: it puts the content it places in the top
 * layer with `showPopover()` and takes it out again with `hidePopover()`, and `togglePopover()` backs its own toggle. A
 * `typeof` read of both prototype methods, so a page without `HTMLElement` — Node, jsdom, an old browser — answers false
 * instead of throwing, and the overlay keeps HUI's own path.
 */
export function supportsUiSdkOverlays(): boolean {
  const element = globalThis.HTMLElement as typeof HTMLElement | undefined;
  const prototype = element?.prototype;
  return typeof prototype?.showPopover === "function" && typeof prototype?.togglePopover === "function";
}

/**
 * Whether this browser can be handed a hover card: the card's floor is the Popover API top layer.
 *
 * It is `supportsUiSdkOverlays()` and nothing more, on purpose. The library's `<ui-hover-card>` keeps its content in the
 * top layer with `showPopover()` and `hidePopover()` and moves it out again the same way, so a browser without the Popover
 * API has no card to draw there; a preview is also not a form control, and nothing in a card asks for the control floor.
 * Read where a card decides its surface, never once at boot, so a page below it keeps HUI's own portaled card and a page
 * below both floors downloads nothing.
 */
export function supportsUiSdkHoverCards(): boolean {
  return supportsUiSdkOverlays();
}
