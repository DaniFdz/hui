/**
 * `<hui-slider>` in Node: the native range every browser below the form-associated-custom-elements floor — and every
 * test here — draws, and the SDK markup the upgrade swaps in. The library itself never loads in Node, so nothing below
 * asserts the library's internals; the shape HUI hands it, its value and its events are what is proven.
 *
 * The shim Lit loads in Node has no DOM tree, so the one range `focus()` reaches, and the host's own style, are stubbed
 * where a test needs them: which element carries the focus in the real SDK thumb is proven in the browser.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import { HuiSlider } from "./slider.ts";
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

/** Every value bound to a static part ending with `part`, such as `@input=` or `.value=`, in drawing order. */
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

function slider(properties: Partial<HuiSlider> = {}): HuiSlider {
  const element = new HuiSlider();
  Object.assign(element, properties);
  return element;
}

/** The SDK branch, forced here: only a browser with `attachInternals` reaches it by itself, which Node is not. */
function upgraded(element: HuiSlider): HuiSlider {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/** The events an element dispatched while `act` ran. */
function dispatched(element: HuiSlider, act: () => void): { type: string; detail: unknown }[] {
  const events: { type: string; detail: unknown }[] = [];
  const record = (event: Event) => events.push({ type: event.type, detail: (event as CustomEvent).detail });
  element.addEventListener("hui-input", record);
  element.addEventListener("hui-change", record);
  act();
  element.removeEventListener("hui-input", record);
  element.removeEventListener("hui-change", record);
  return events;
}

/** A range for the element to reach, since the Node shim has no tree to query. `present` false stands for no range yet. */
type Range = { focused: (FocusOptions | undefined)[] };

function withRange(element: HuiSlider, present = true): Range {
  const range: Range = { focused: [] };
  const control = { focus: (options?: FocusOptions) => void range.focused.push(options) };
  (element as unknown as { querySelector: (selector: string) => unknown }).querySelector = (selector: string) =>
    present && selector === "input[type=\"range\"]" ? control : null;
  return range;
}

/** The host's style, which the Node shim does not have: only the custom properties this control writes. */
function withStyle(element: HuiSlider): Map<string, string> {
  const values = new Map<string, string>();
  (element as unknown as { style: unknown }).style = {
    getPropertyValue: (name: string) => values.get(name) ?? "",
    setProperty: (name: string, value: string) => values.set(name, value),
  };
  return values;
}

/** The library's root a test hands the host, since the Node shim has no tree: what it holds, and every write to it. */
function withRoot(element: HuiSlider, value: number): { writes: number; value: number } {
  const root = { writes: 0 } as { writes: number; value: number };
  let held = value;
  Object.defineProperty(root, "value", {
    get: () => held,
    set: (next: number) => {
      held = next;
      root.writes += 1;
    },
  });
  (element as unknown as { querySelector: (selector: string) => unknown }).querySelector = (selector: string) =>
    selector === "ui-slider" ? root : null;
  return root;
}

test("Node has no form-associated custom elements, so it always draws HUI's native range", () => {
  assert.equal(supportsUiSdkControls(), false, "the library must never load in a Node test");
  const native = markup(slider({ value: 40, min: 10, max: 90, step: 5 }).render());
  assert.equal(native.match(/type="range"/gu)?.length, 1, "one native range");
  assert.match(native, /min=10/u);
  assert.match(native, /max=90/u);
  assert.match(native, /step=5/u);
  assert.match(native, /40/u, "the value HUI holds");
  assert.doesNotMatch(native, /ui-slider/u, "nothing of the library is drawn before it loads");
});

test("a caller's name reaches the range, and disabled mirrors onto it", () => {
  const named = markup(slider({ label: "Thinking effort", disabled: true }).render());
  assert.match(named, /aria-label=Thinking effort/u);
  assert.match(named, /\?disabled=true/u);
  const labelled = markup(slider({ labelledby: "question-title" }).render());
  assert.match(labelled, /aria-labelledby=question-title/u, "a question's own title names the thumb");
  assert.doesNotMatch(markup(slider().render()), /\?disabled=true|aria-label=[^\s]|aria-labelledby=[^\s]/u, "nothing is named or disabled by default");
});

test("the number a caller sets is a number, and so is what an attribute carries", () => {
  assert.equal(slider({ value: 40 }).value, 40);
  // The converter each of these is read with, which is what turns an attribute's "7.5" into 7.5.
  for (const name of ["value", "min", "max", "step"]) {
    assert.equal(HuiSlider.elementProperties.get(name)?.type, Number, `${name} is a number, never the string an attribute carries`);
  }
  // The library reads a number, never the string a page wrote into the markup.
  assert.deepEqual(bound(upgraded(slider({ value: 40, min: 0, max: 100, step: 1 })).render(), ".value="), [40]);
});

test("a native range re-reports itself as hui-input and hui-change, so a caller never sees a second contract", () => {
  const element = slider({ value: 40 });
  const [input] = handlers(element.render(), "@input=");
  const [change] = handlers(element.render(), "@change=");
  assert.equal(typeof input, "function");
  assert.equal(typeof change, "function");

  assert.deepEqual(dispatched(element, () => input?.({ currentTarget: { value: "45" } })), [{ type: "hui-input", detail: { value: 45 } }]);
  assert.deepEqual(dispatched(element, () => change?.({ currentTarget: { value: "45" } })), [{ type: "hui-change", detail: { value: 45 } }]);
});

test("the events bubble and compose, so a page's own listener above the host hears them", () => {
  const element = slider();
  const seen: Event[] = [];
  element.addEventListener("hui-input", (event) => seen.push(event));
  handlers(element.render(), "@input=")[0]?.({ currentTarget: { value: "1" } });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.bubbles, true, "a shadow host or a template must not stop it");
  assert.equal(seen[0]?.composed, true);
});

test("the upgraded slider hands the library one thumb, the indicator and the track, and HUI's own bounds", () => {
  const sdk = flat(upgraded(slider({ value: 40, min: 10, max: 90, step: 5, largeStep: 25, disabled: true })).render());
  assert.match(sdk, /<ui-slider min=10 max=90 step=5 large-step=25 \?disabled=true /u, "the bounds and both steps");
  assert.match(sdk, /<ui-slider-control> <ui-slider-track> <ui-slider-indicator><\/ui-slider-indicator>/u, "the control, the track and its fill");
  assert.equal(sdk.match(/<ui-slider-thumb/gu)?.length, 1, "one thumb, since this slider holds one number");
  assert.doesNotMatch(sdk, /<ui-slider-value/u, "the page draws the value it reads, not the library");
  // Without a large step the library keeps its own ten, so HUI writes none.
  assert.doesNotMatch(flat(upgraded(slider()).render()), /large-step=[^\s]/u);
});

test("the thumb takes the caller's label, and the caller's format is what a screen reader reads", () => {
  const value = upgraded(slider({ value: 3, min: 0, max: 5, valueText: (at: number) => ["Off", "Minimal", "Low", "Medium", "High", "Ultra"][at]! }));
  assert.match(flat(upgraded(slider({ label: "Thinking effort" })).render()), /<ui-slider-thumb aria-label=Thinking effort /u);
  assert.match(flat(upgraded(slider({ labelledby: "question-title" })).render()), /<ui-slider-thumb aria-label= aria-labelledby=question-title>/u);
  // A function of the value, which the library formats each thumb's announced value with.
  assert.deepEqual(bound(value.render(), ".format="), [value.valueText]);
  assert.equal((value.valueText as (at: number) => string)(5), "Ultra", "the effort word, never the index");
});

test("the library's valuechange and valuecommit are re-reported, and a value that is not a number is ignored", () => {
  const element = upgraded(slider({ value: 2, min: 0, max: 5 }));
  const [valuechange, valuecommit] = handlers(element.render(), "@valuechange=").concat(handlers(element.render(), "@valuecommit="));
  assert.equal(typeof valuechange, "function");
  assert.equal(typeof valuecommit, "function");

  assert.deepEqual(dispatched(element, () => valuechange?.({ detail: { value: 4, reason: "drag" } })), [{ type: "hui-input", detail: { value: 4 } }]);
  assert.deepEqual(dispatched(element, () => valuecommit?.({ detail: { value: 4, reason: "drag" } })), [{ type: "hui-change", detail: { value: 4 } }]);
  // The library's detail is `unknown`: a multi-thumb range's array, or nothing, is not this control's value.
  assert.deepEqual(dispatched(element, () => valuechange?.({ detail: { value: [1, 4] } })), []);
  assert.deepEqual(dispatched(element, () => valuecommit?.({ detail: undefined })), []);
});

test("focus reaches the range, on either side of the upgrade", () => {
  const native = slider();
  const nativeRange = withRange(native);
  native.focus({ preventScroll: true });
  assert.deepEqual(nativeRange.focused, [{ preventScroll: true }], "the native range takes the caller's focus");

  const sdk = upgraded(slider());
  const sdkRange = withRange(sdk);
  sdk.focus();
  assert.deepEqual(sdkRange.focused, [undefined], "the SDK's own range, inside the thumb, takes it after the upgrade");
});

test("a fill is one custom property on the host, which its parts inherit", () => {
  const element = slider({ fill: 0.5 });
  withRange(element, false);
  const style = withStyle(element);
  (element as unknown as { updated(): void }).updated();
  assert.equal(style.get("--effort-fill"), "0.5");
  element.fill = 1;
  (element as unknown as { updated(): void }).updated();
  assert.equal(style.get("--effort-fill"), "1");
  // Nothing is written for a slider that has no fill: only the control that paints one asks for it.
  const plain = slider();
  withRange(plain, false);
  const untouched = withStyle(plain);
  (plain as unknown as { updated(): void }).updated();
  assert.equal(untouched.size, 0);
});

test("a value that arrived while the bounds were narrower is said again, so the thumb follows it", () => {
  // The library clamps a value to the bounds it holds at that moment and never widens it: a caller whose scale grew
  // says the value again, and the drawn thumb leaves the level the narrower scale allowed.
  const clamped = upgraded(slider({ value: 4, min: 0, max: 5 }));
  const root = withRoot(clamped, 3);
  withStyle(clamped);
  (clamped as unknown as { updated(): void }).updated();
  assert.equal(root.value, 4, "the caller's 4 stands");
  // A value the root already holds is not written again: every write is a change the page restyles for.
  const settled = upgraded(slider({ value: 2, min: 0, max: 5 }));
  const held = withRoot(settled, 2);
  withStyle(settled);
  (settled as unknown as { updated(): void }).updated();
  assert.equal(held.writes, 0);
});

test("a thumb a pointer holds keeps the position the pointer gave it, and adopts the parent's value only when the pointer left it alone", () => {
  // The parent re-renders with a new value while the pointer holds the thumb: the draw waits for the drag to end rather
  // than pulling the thumb out from under the pointer.
  const element = upgraded(slider({ value: 2, min: 0, max: 5 }));
  const root = withRoot(element, 2);
  withStyle(element);
  handlers(element.render(), "@pointerdown=")[0]?.({});
  element.value = 3;
  assert.deepEqual(bound(element.render(), ".value="), [2], "the library is handed the value the drag began at, not the parent's");
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual([root.value, root.writes], [2, 0], "and the draw writes nothing while the pointer holds the thumb");
  handlers(element.render(), "@pointerup=")[0]?.({});
  assert.deepEqual([root.value, root.writes], [3, 1], "letting go adopts the value the parent set during the drag");
  // The pointer moved the thumb to 4 before the parent set its own 3: letting go leaves the position the pointer chose,
  // because the library's own commit that follows is the value the session settled on.
  const moved = upgraded(slider({ value: 2, min: 0, max: 5 }));
  const pointed = withRoot(moved, 4);
  withStyle(moved);
  handlers(moved.render(), "@pointerdown=")[0]?.({});
  moved.value = 3;
  handlers(moved.render(), "@pointerup=")[0]?.({});
  assert.deepEqual([pointed.value, pointed.writes], [4, 0], "the pointer's position stands, for the commit that follows");
  // A drag the parent never moved during keeps its own position: only a value that changed is adopted.
  const steady = upgraded(slider({ value: 2, min: 0, max: 5 }));
  const quiet = withRoot(steady, 4);
  withStyle(steady);
  handlers(steady.render(), "@pointerdown=")[0]?.({});
  handlers(steady.render(), "@pointerup=")[0]?.({});
  assert.deepEqual([quiet.value, quiet.writes], [4, 0]);
});
