/**
 * `<hui-color-field>` in Node: the native colour input every browser below the form-associated-custom-elements floor —
 * and every test here — draws, the trigger and panel the upgrade swaps in, and the one colour both sides report.
 *
 * The library itself never loads here, so nothing below asserts the picker's internals; the shape HUI hands it, the value
 * it reports and the events it lets through are what is proven. The panel's anchor and its position are the browser's,
 * proven in the Browser-tool check the release notes carry, not here.
 */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import { HuiColorField, normalizeHexColor } from "./color-field.ts";
import { ENTRIES, pendingDownloads } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** The colour entry a test swaps for a stub, put back so every test in this file sees the registry it shipped with. */
const shippedColorPicker = ENTRIES["color-picker"];

afterEach(() => {
  ENTRIES["color-picker"] = shippedColorPicker;
  pendingDownloads.clear();
});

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

function field(properties: Partial<HuiColorField> = {}): HuiColorField {
  const element = new HuiColorField();
  Object.assign(element, properties);
  return element;
}

/**
 * The platform `support.ts` asks for, which Node does not have: form-associated custom elements and `:has()`. Only the
 * swap test needs it, because only the swap asks whether the browser can draw the library's control at all.
 */
function aboveTheFloor(): void {
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("ElementInternals", class { setFormValue(): void {} });
  // The one selector `support.ts` probes, so this stub is the floor check's own question answered "yes".
  vi.stubGlobal("CSS", { supports: (condition: string) => condition === "selector(:has(*))" });
}

/** The SDK branch, forced by a test: only a browser with `attachInternals` reaches it by itself, which Node is not. */
function upgraded(element: HuiColorField): HuiColorField {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/** The panel's open state, which is a private property the markup and the events are proven through. */
function isOpen(element: HuiColorField): boolean {
  return (element as unknown as { open: boolean }).open;
}

/** A document that records what an open panel listens for, since Node has none. */
function documentStub(): { added: { type: string; listener: (event: unknown) => void }[]; removed: string[]; document: unknown } {
  const added: { type: string; listener: (event: unknown) => void }[] = [];
  const removed: string[] = [];
  return {
    added,
    removed,
    document: {
      addEventListener: (type: string, listener: (event: unknown) => void) => void added.push({ type, listener }),
      removeEventListener: (type: string) => void removed.push(type),
    },
  };
}

test("Node has no form-associated custom elements, so the swatch it draws keeps the native colour input", () => {
  assert.equal(supportsUiSdkControls(), false, "the library must never load in a Node test");
  const native = markup(field({ label: "Custom accent color", value: "#ff5c5c" }).render());
  assert.equal(native.match(/type="color"/gu)?.length, 1, "one native colour input");
  assert.match(native, /class="settings-accent-swatch__input"/u, "the class the pinned sheet positions and keeps invisible");
  assert.match(native, /aria-label=Custom accent color/u);
  assert.match(native, /#ff5c5c/u);
  assert.doesNotMatch(native, /ui-color-picker/u, "nothing of the library is drawn before it loads");
  assert.doesNotMatch(native, /aria-haspopup/u, "a native colour input opens the browser's own picker");
});

test("the colour HUI stores is #rrggbb in lowercase, whatever alpha the picker reported", () => {
  assert.equal(normalizeHexColor("#FF5C5C"), "#ff5c5c", "the picker and the native input differ only in case");
  assert.equal(normalizeHexColor("#ff5c5cff"), "#ff5c5c", "an opaque alpha is the colour itself");
  assert.equal(normalizeHexColor("#ff5c5c80"), "#ff5c5c", "the accent is opaque, so alpha drops to its RGB");
  assert.equal(normalizeHexColor("#ff5c5"), undefined, "half a colour is not a colour");
  assert.equal(normalizeHexColor("ff5c5c"), undefined);
  assert.equal(normalizeHexColor("rgb(255, 92, 92)"), undefined);
  assert.equal(normalizeHexColor(""), undefined);
  assert.equal(normalizeHexColor(undefined), undefined);
});

test("the upgraded swatch draws the trigger the page already styles, and the panel it announces", () => {
  const sdk = markup(upgraded(field({ label: "Custom accent color", value: "#ff5c5c" })).render());
  assert.match(sdk, /<button\s*type="button"\s*class="settings-accent-swatch__input"/u, "the trigger is a button HUI writes, in the class the swatch's focus ring is keyed on");
  assert.match(sdk, /aria-label=Custom accent color/u);
  assert.match(sdk, /aria-haspopup="dialog"/u);
  assert.match(sdk, /aria-expanded=false/u, "the panel starts closed");
  assert.match(sdk, /<wa-popup/u, "the panel is anchored by the same popup seam hui-select-picker uses");
  assert.match(sdk, /role="dialog" aria-label=Custom accent color/u, "a non-modal dialog: no aria-modal, the page behind stays usable");
  assert.match(sdk, /<ui-color-picker[^>]*format="hex"/u, "the value it reports is the one HUI stores");
  assert.match(sdk, /<ui-color-picker[^>]*space="hsv"/u, "hue, saturation and brightness");
  assert.match(sdk, /<ui-color-picker-area>/u);
  assert.match(sdk, /<ui-color-picker-slider channel="hue">/u);
  assert.match(sdk, /<input class="settings-input" aria-label="Custom accent color value" \/>/u, "the hex field is HUI's own input, labelled by HUI");
});

test("the trigger opens the panel, and a commit keeps it open so every channel can be adjusted", () => {
  const element = upgraded(field({ label: "Custom accent color" }));
  assert.equal(isOpen(element), false);

  const [toggle] = handlers(element.render(), "@click=");
  assert.equal(typeof toggle, "function");
  toggle?.({});
  assert.equal(isOpen(element), true);
  assert.match(markup(element.render()), /aria-expanded=true/u);

  const [commit] = handlers(element.render(), "@valuecommit=");
  commit?.({ detail: { value: "#00ff88" } });
  assert.equal(isOpen(element), true, "a hue, then a slider, then a hex value are one visit");
  assert.equal(element.value, "#00ff88");
});

test("Escape closes the panel and returns the focus to the swatch", () => {
  const element = upgraded(field({ label: "Custom accent color" }));
  const focused: string[] = [];
  (element as unknown as { querySelector: (selector: string) => unknown }).querySelector = () => ({ focus: () => void focused.push("trigger") });

  handlers(element.render(), "@click=")[0]?.({});
  assert.equal(isOpen(element), true);

  // Both the trigger and the panel hear the key: the operator may still be on the swatch when the panel is open.
  const keydowns = handlers(element.render(), "@keydown=");
  assert.equal(keydowns.length, 2, "the trigger and the panel");
  let prevented = false;
  keydowns[1]?.({ key: "Escape", defaultPrevented: false, preventDefault: () => { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true, "the page behind does not also close something");
  assert.equal(isOpen(element), false);
  assert.deepEqual(focused, ["trigger"], "the focus goes back to the swatch the panel was opened from");

  // A part that took the same key first — the hex field reverting its text — keeps the panel open.
  handlers(element.render(), "@click=")[0]?.({});
  keydowns[1]?.({ key: "Escape", defaultPrevented: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(isOpen(element), true, "a key the picker already answered does not close the panel");
});

test("a pointer down outside closes the panel, and one inside it does not", () => {
  const element = upgraded(field({ label: "Custom accent color" }));
  const stub = documentStub();
  Object.defineProperty(element, "ownerDocument", { configurable: true, get: () => stub.document });

  handlers(element.render(), "@click=")[0]?.({});
  assert.equal(stub.added.length, 1, "an open panel watches the page it floats over");
  assert.equal(stub.added[0]?.type, "pointerdown");

  stub.added[0]?.listener({ composedPath: () => [element] });
  assert.equal(isOpen(element), true, "a press on the trigger or the panel is not outside it");

  stub.added[0]?.listener({ composedPath: () => [{ tagName: "MAIN" }] });
  assert.equal(isOpen(element), false);
  assert.deepEqual(stub.removed, ["pointerdown"], "a closed panel stops watching");
});

test("a control that leaves the page closes its panel and stops watching the document", () => {
  const element = upgraded(field({ label: "Custom accent color" }));
  const stub = documentStub();
  Object.defineProperty(element, "ownerDocument", { configurable: true, get: () => stub.document });

  handlers(element.render(), "@click=")[0]?.({});
  assert.equal(isOpen(element), true);
  assert.equal(stub.added.length, 1, "the open panel watches the page");

  element.disconnectedCallback();
  assert.equal(isOpen(element), false, "a panel cannot outlive the control that anchors it");
  assert.deepEqual(stub.removed, ["pointerdown"], "and neither can its listener");
});

test("a swap puts the focus the native input had on the trigger", async () => {
  aboveTheFloor();
  ENTRIES["color-picker"] = async () => ({ entry: "color-picker" });
  pendingDownloads.clear();
  const focused: string[] = [];
  const element = field({});
  const host = element as unknown as {
    querySelector: (selector: string) => unknown;
    contains: (node: unknown) => boolean;
    upgraded: boolean;
    hasUpdated: boolean;
    scheduleUpdate: () => void;
  };
  // The native input is what the operator reached; the trigger only exists once the swap has been drawn, so a focus read
  // before the download would find nothing and a restore before the render would reach nothing.
  const native = { focus: () => void focused.push("native") };
  const trigger = { focus: () => void focused.push("trigger") };
  // The trigger is drawn by the swap's own render, which only the test resolves: a restore put before that await would
  // find nothing here and stay on a swatch the page no longer shows, so this fails if the order is put back.
  let drawn = false;
  host.querySelector = (selector) => (selector === "button" && drawn ? trigger : native);
  host.contains = (node: unknown) => node === native;
  Object.defineProperty(element, "ownerDocument", { configurable: true, get: () => ({ activeElement: native }) });
  // The wait for the swatch to be seen starts after the first render, and Lit's update is the test's own: the shim has no
  // DOM, so the render that draws the trigger is what this resolves.
  host.hasUpdated = true;
  host.scheduleUpdate = () => {};
  let draw!: () => void;
  const rendered = new Promise<boolean>((resolve) => { draw = () => resolve(true); });
  Object.defineProperty(element, "updateComplete", { configurable: true, get: () => rendered });

  element.connectedCallback();
  await vi.waitFor(() => assert.equal(host.upgraded, true, "the swap asks the page for its render"));
  assert.deepEqual(focused, [], "the focus is not put back before the render that draws the trigger it goes to");
  drawn = true;
  draw();
  await vi.waitFor(() => assert.deepEqual(focused, ["trigger"], "the trigger takes the focus the native input had"));
});

test("a commit adopts the picker's colour, and a value that is not a colour keeps the one the host had", () => {
  const element = upgraded(field({ value: "#112233" }));
  const [commit] = handlers(element.render(), "@valuecommit=");
  assert.equal(typeof commit, "function");

  commit?.({ detail: { value: "#FF5C5C" } });
  assert.equal(element.value, "#ff5c5c", "the picker's colour is adopted in the format HUI stores");

  commit?.({ detail: { value: "not a colour" } });
  assert.equal(element.value, "#ff5c5c", "half-typed text never clears the accent");

  commit?.({ detail: { value: "#ff5c5c80" } });
  assert.equal(element.value, "#ff5c5c", "and alpha never reaches the stored appearance");
});

test("the native colour input reports through this control, in the one format it stores", () => {
  const element = field({ value: "#112233" });
  const [nativeChange] = handlers(element.render(), "@change=");
  assert.equal(typeof nativeChange, "function");
  nativeChange?.({ currentTarget: { value: "#ABCDEF" } });
  assert.equal(element.value, "#abcdef", "the value is current when the page's own change handler reads it");
  nativeChange?.({ currentTarget: { value: "" } });
  assert.equal(element.value, "#abcdef", "a colour that is not one keeps the previous value");
});

test("the picker's own text field never reports as this control's input or change", () => {
  const element = upgraded(field({}));
  const template = element.render();
  const [stopInput] = handlers(template, "@input=");
  const [stopChange] = handlers(template, "@change=");
  assert.equal(typeof stopInput, "function");
  assert.equal(typeof stopChange, "function");

  const stopped: string[] = [];
  const stop = (event: string) => () => void stopped.push(event);
  const root = {};
  stopInput?.({ target: "the hex input", currentTarget: root, stopPropagation: stop("input") });
  stopChange?.({ target: "the hex input", currentTarget: root, stopPropagation: stop("change") });
  assert.deepEqual(stopped, ["input", "change"], "the picker's inner field is not this swatch");

  // The picker's own pair is the control's: target and current target are the same element, so a page hears one change.
  stopChange?.({ target: root, currentTarget: root, stopPropagation: stop("picker change") });
  assert.deepEqual(stopped, ["input", "change"]);
});
