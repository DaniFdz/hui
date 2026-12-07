/**
 * `<hui-switch>` in Node: the native checkbox every browser below the form-associated-custom-elements floor — and every
 * test here — draws, and the SDK markup the upgrade swaps in. The library itself never loads in Node, so nothing below
 * asserts the library's internals; the shape HUI hands it, its state and its events are what is proven.
 *
 * The shim Lit loads in Node has no DOM tree, so the one box `focus()` reaches, and the host's attributes, are stubbed
 * where a test needs them: which element carries the focus in the real library root is proven in the browser.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import { HuiSwitch } from "./switch.ts";
import { supportsUiSdkControls } from "./support.ts";

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, in order. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  // Lit's own "draw nothing": a symbol, which an empty attribute or a removed part is bound to.
  if (typeof value === "symbol") return "";
  if (typeof value !== "object" || value === null) return value === null || value === undefined || value === false ? "" : String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  // A directive renders what it was given, such as `live()`'s value.
  return template.values ? markup(template.values) : "";
}

/** The SDK's own markup on one line, so its parts read as one shape. */
function flat(value: unknown): string {
  return markup(value).replace(/\s+/gu, " ");
}

/** Every value bound to a static part ending with `part`, such as `@change=` or `.checked=`, in drawing order. */
function bound(value: unknown, part: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    for (const child of value) bound(child, part, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      if (text.endsWith(part)) found.push(template.values?.[index]);
    });
    for (const child of template.values) bound(child, part, found);
  }
  return found;
}

/** The handlers bound to `part`, which is what the rendered events are proven through. */
function handlers(value: unknown, part: string): ((event: unknown) => void)[] {
  return bound(value, part).filter((entry): entry is (event: unknown) => void => typeof entry === "function");
}

function toggle(properties: Partial<HuiSwitch> = {}): HuiSwitch {
  const element = new HuiSwitch();
  Object.assign(element, properties);
  return element;
}

/** The SDK branch, forced here: only a browser with `attachInternals` reaches it by itself, which Node is not. */
function upgraded(element: HuiSwitch): HuiSwitch {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/** The events an element dispatched while `act` ran. */
function dispatched(element: HuiSwitch, act: () => void): { type: string; detail: unknown; bubbles: boolean; composed: boolean }[] {
  const events: { type: string; detail: unknown; bubbles: boolean; composed: boolean }[] = [];
  const record = (event: Event) => events.push({ type: event.type, detail: (event as CustomEvent).detail, bubbles: event.bubbles, composed: event.composed });
  element.addEventListener("input", record);
  element.addEventListener("change", record);
  act();
  element.removeEventListener("input", record);
  element.removeEventListener("change", record);
  return events;
}

/** The one box for the element to reach, since the Node shim has no tree to query. `present` false stands for no box yet. */
type Control = { focused: (FocusOptions | undefined)[] };

function withControl(element: HuiSwitch, present = true): Control {
  const control: Control = { focused: [] };
  const box = { focus: (options?: FocusOptions) => void control.focused.push(options) };
  (element as unknown as { querySelector: (selector: string) => unknown }).querySelector = () => (present ? box : null);
  return control;
}

/** The host's attributes, which the Node shim does not have: the two state markers `updated()` writes. */
function withAttributes(element: HuiSwitch): Map<string, boolean> {
  const attributes = new Map<string, boolean>();
  (element as unknown as { toggleAttribute: (name: string, on: boolean) => void }).toggleAttribute = (name: string, on: boolean) => {
    attributes.set(name, on);
  };
  return attributes;
}

test("Node has no form-associated custom elements, so it always draws HUI's own box", () => {
  assert.equal(supportsUiSdkControls(), false, "the library must never load in a Node test");
  const native = markup(toggle({ checked: true }).render());
  assert.equal(native.match(/type="checkbox"/gu)?.length, 1, "one native checkbox");
  assert.match(native, /role="switch"/u, "the checkbox is the switch the operator hears");
  assert.match(native, /class="hui-switch__input"/u);
  assert.match(native, /class="hui-switch__track"/u);
  assert.match(native, /class="hui-switch__thumb"/u);
  assert.match(native, /\.checked=true/u, "the checkedness HUI holds");
  assert.doesNotMatch(native, /<ui-switch/u, "nothing of the library is drawn before it loads");
});

test("a caller's name reaches the box, and disabled mirrors onto it", () => {
  const named = markup(toggle({ label: "GitHub link previews", disabled: true }).render());
  assert.match(named, /aria-label=GitHub link previews/u);
  assert.match(named, /\?disabled=true/u);
  assert.doesNotMatch(markup(toggle().render()), /\?disabled=true|\.checked=true|aria-label=[^\s]/u, "nothing is named, checked or disabled by default");
});

test("the checkedness a caller sets is a boolean, and so is what an attribute carries", () => {
  assert.equal(toggle({ checked: true }).checked, true);
  assert.equal(HuiSwitch.elementProperties.get("checked")?.type, Boolean);
  assert.equal(HuiSwitch.elementProperties.get("disabled")?.type, Boolean);
  assert.equal(HuiSwitch.elementProperties.get("disabled")?.reflect, true, "a row restyles around the host's own attribute");
  // The library reads a boolean, never the string a page wrote into the markup.
  assert.match(flat(upgraded(toggle({ checked: true })).render()), /<ui-switch \.checked=true/u);
});

test("a native press takes the new state on the host and lets the input's own change through", () => {
  const element = toggle();
  const [change] = handlers(element.render(), "@change=");
  assert.equal(typeof change, "function");
  // HUI dispatches nothing itself on this path: the native change that reached the handler bubbles on to the caller,
  // whose `currentTarget` is the host it reads `checked` from.
  const events = dispatched(element, () => change?.({ currentTarget: { checked: true } }));
  assert.deepEqual(events, [], "no second change");
  assert.equal(element.checked, true, "the host reports the state the input took");
});

test("the upgraded switch hands the library one thumb and the host's state, and stops the library's own pair", () => {
  const sdk = flat(upgraded(toggle({ checked: true, disabled: true, label: "Browser tool" })).render());
  assert.match(sdk, /<ui-switch \.checked=true \?disabled=true aria-label=Browser tool /u, "the state and the name it reads");
  assert.equal(sdk.match(/<ui-switch-thumb>/gu)?.length, 1, "one thumb");
  assert.equal(handlers(upgraded(toggle()).render(), "@checkedchange=").length, 1, "the library's change is heard");
  // The library dispatches its own `input` and `change` from the root on a press; both stop there, so the caller hears
  // one pair from the host and never the same press twice.
  for (const part of ["@input=", "@change="]) {
    const [stop] = handlers(upgraded(toggle()).render(), part);
    assert.equal(typeof stop, "function", `the root's ${part.slice(1, -1)} is captured`);
    let stopped = 0;
    stop?.({ stopPropagation: () => { stopped += 1; } });
    assert.equal(stopped, 1, `the library's own ${part.slice(1, -1)} never reaches the caller`);
  }
});

test("a press on the library's root is re-reported as the one input and change pair, from the host", () => {
  const element = upgraded(toggle());
  const [checkedchange] = handlers(element.render(), "@checkedchange=");
  assert.equal(typeof checkedchange, "function");

  // The detail is `unknown` until this control narrows it: only a boolean is this control's state.
  assert.deepEqual(dispatched(element, () => checkedchange?.({ detail: { value: "true", reason: "press" } })), []);
  const events = dispatched(element, () => checkedchange?.({ detail: { value: true, reason: "press" } }));
  assert.deepEqual(events.map((event) => event.type), ["input", "change"], "one contract either path");
  assert.equal(element.checked, true);
  assert.equal(events.every((event) => event.bubbles && event.composed), true, "a shadow host or a template must not stop it");
});

test("a value the page wrote back is not echoed to the caller as a second change", () => {
  const element = upgraded(toggle());
  const [checkedchange] = handlers(element.render(), "@checkedchange=");
  // The library reports its own script writes too. The host follows them — that is the value the page set — but the
  // caller made no change, so it hears none.
  assert.deepEqual(dispatched(element, () => checkedchange?.({ detail: { value: false, reason: "imperative" } })), []);
  assert.equal(element.checked, false);
});

test("the host carries the state both paths are painted from", () => {
  const element = toggle({ checked: true, disabled: true });
  const attributes = withAttributes(element);
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual(Object.fromEntries(attributes), { "data-checked": true, "data-disabled": true });
  element.checked = false;
  element.disabled = false;
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual(Object.fromEntries(attributes), { "data-checked": false, "data-disabled": false }, "and drops both when they clear");
});

test("focus reaches the drawn box, on either side of the upgrade", () => {
  const native = toggle();
  const input = withControl(native);
  native.focus({ preventScroll: true });
  assert.deepEqual(input.focused, [{ preventScroll: true }], "the native checkbox takes the caller's focus");

  const sdk = upgraded(toggle());
  const root = withControl(sdk);
  sdk.focus();
  assert.deepEqual(root.focused, [undefined], "the library's root takes it after the upgrade");
  // A control whose box has not been drawn yet takes nothing, instead of throwing at the page.
  const empty = upgraded(toggle());
  withControl(empty, false);
  empty.focus();
});
