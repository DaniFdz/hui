/**
 * `<hui-date-range>` in Node: the native fallback every browser below the form-associated-custom-elements floor — and
 * every test here — draws, and the SDK markup the upgrade swaps in. The library itself never loads in Node, so nothing
 * below asserts the calendar's internals; the shape HUI hands the library, its value and its events are what is proven.
 */
import assert from "node:assert/strict";
import { ReactiveElement } from "lit";
import { test } from "vitest";

import { HuiDateRange } from "./date-range.ts";
import { supportsUiSdkControls } from "./support.ts";

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, in order. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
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

function range(properties: Partial<HuiDateRange> = {}): HuiDateRange {
  const element = new HuiDateRange();
  Object.assign(element, properties);
  return element;
}

/** The SDK branch, forced here: only a browser with `attachInternals` reaches it by itself, which Node is not. */
function upgraded(element: HuiDateRange): HuiDateRange {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/** The events an element dispatched while `act` ran. */
function dispatched(element: HuiDateRange, act: () => void): { type: string; detail: unknown }[] {
  const events: { type: string; detail: unknown }[] = [];
  const record = (event: Event) => events.push({ type: event.type, detail: (event as CustomEvent).detail });
  element.addEventListener("hui-input", record);
  element.addEventListener("hui-change", record);
  act();
  element.removeEventListener("hui-input", record);
  element.removeEventListener("hui-change", record);
  return events;
}

/**
 * Lit's own reflection step, run on its own: it copies the properties declared `reflect` onto the host's attributes, and
 * Lit does it at the head of an update, before it draws. That render needs a DOM this shim has none of, so the step is
 * called where it happens rather than through a full update.
 */
function reflect(element: HuiDateRange): void {
  const { update } = ReactiveElement.prototype as unknown as { update(this: HuiDateRange, changed: Map<PropertyKey, unknown>): void };
  update.call(element, new Map());
}

test("the host carries the range it reports as ISO attributes, so a page reads it without the fields' locale text", () => {
  const element = range({ from: "2024-01-01", to: "2024-01-31" });
  reflect(element);
  assert.equal(element.getAttribute("from"), "2024-01-01", "the host's attribute is the ISO value, never the field's formatted text");
  assert.equal(element.getAttribute("to"), "2024-01-31");

  element.from = "2024-02-01";
  element.to = "";
  reflect(element);
  assert.equal(element.getAttribute("from"), "2024-02-01", "a new range moves both attributes");
  assert.equal(element.getAttribute("to"), "", "an empty end is an empty attribute, not a stale date");
});

test("Node has no form-associated custom elements, so it always draws HUI's native range", () => {
  assert.equal(supportsUiSdkControls(), false, "the library must never load in a Node test");
  const native = markup(range({ from: "2024-01-01", to: "2024-01-31" }).render());
  assert.equal(native.match(/type="date"/gu)?.length, 2, "two native date inputs");
  assert.equal(native.match(/class="usage-date-input"/gu)?.length, 2, "both keep the pinned Usage class");
  assert.match(native, /aria-label=From/u);
  assert.match(native, /aria-label=To/u);
  assert.match(native, /2024-01-01/u);
  assert.match(native, /2024-01-31/u);
  assert.match(native, /class="usage-separator" aria-hidden="true">to</u, "the separator the Usage page drew before");
  assert.doesNotMatch(native, /ui-date-picker/u, "nothing of the library is drawn before it loads");
});

test("required and disabled mirror onto the fields, and onto the picker once it has upgraded", () => {
  const required = markup(range({ required: true, disabled: true }).render());
  assert.match(required, /\?required=true/u);
  assert.match(required, /\?disabled=true/u);
  const optional = markup(range({ required: false, disabled: false }).render());
  assert.doesNotMatch(optional, /\?required=true|\?disabled=true/u);

  const picker = markup(upgraded(range({ required: true, disabled: true, min: "2024-01-01", max: "2024-02-01" })).render());
  assert.match(picker, /<ui-date-picker[^>]*\?required=true/u);
  assert.match(picker, /<ui-date-picker[^>]*\?disabled=true/u);
  assert.match(picker, /min=2024-01-01/u);
  assert.match(picker, /max=2024-02-01/u);
});

test("a native field re-reports itself as hui-input and hui-change, so a caller never sees a second contract", () => {
  const element = range({ from: "2024-01-01", to: "2024-01-31" });
  const [from, to] = handlers(element.render(), "@input=");
  assert.equal(typeof from, "function");
  assert.equal(typeof to, "function");

  assert.deepEqual(dispatched(element, () => from?.({ currentTarget: { value: "2024-01-05" } })), [
    { type: "hui-input", detail: { from: "2024-01-05", to: "2024-01-31" } },
    { type: "hui-change", detail: { from: "2024-01-05", to: "2024-01-31" } },
  ]);
  // The control holds what it reported, so the next change reports both ends as they now stand.
  assert.equal(element.from, "2024-01-05");
  assert.deepEqual(dispatched(element, () => to?.({ currentTarget: { value: "2024-01-20" } })), [
    { type: "hui-input", detail: { from: "2024-01-05", to: "2024-01-20" } },
    { type: "hui-change", detail: { from: "2024-01-05", to: "2024-01-20" } },
  ]);
  assert.equal(element.to, "2024-01-20");
  reflect(element);
  assert.deepEqual([element.getAttribute("from"), element.getAttribute("to")], ["2024-01-05", "2024-01-20"], "and its attributes say the same range");
});

test("the events bubble and compose, so a page's own listener above the host hears them", () => {
  const element = range({ from: "2024-01-01", to: "2024-01-31" });
  const seen: Event[] = [];
  element.addEventListener("hui-change", (event) => seen.push(event));
  handlers(element.render(), "@input=")[0]?.({ currentTarget: { value: "2024-01-02" } });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.bubbles, true, "a shadow host or a template must not stop it");
  assert.equal(seen[0]?.composed, true);
});

test("the upgraded range hands the library HUI's own parts: two fields, the end marked, one trigger it draws", () => {
  const value = { from: "2024-01-01", to: "2024-01-31" };
  const sdk = markup(upgraded(range(value)).render());
  assert.match(sdk, /<ui-date-picker[^>]*mode="range"/u, "a range, never a single date");
  assert.equal(sdk.match(/<ui-date-picker-input/gu)?.length, 2, "one field per end");
  assert.equal(sdk.match(/<ui-date-picker-input end>/gu)?.length, 1, "and only the second is the range's end");
  assert.equal(sdk.match(/class="usage-date-input"/gu)?.length, 2, "each field wraps HUI's input, with its pinned class");
  assert.match(sdk, /<ui-date-picker-input><input class="usage-date-input" aria-label=From \/>/u, "the first field is named");
  assert.match(sdk, /<ui-date-picker-input end><input class="usage-date-input" aria-label=To \/>/u, "the range's second input needs its own label: a Field names only the first");
  assert.match(sdk, /class="usage-separator" aria-hidden="true">to</u);
  // An empty trigger: the library then draws the calendar button, its glyph and its name from the chosen range.
  assert.match(sdk, /<ui-date-picker-trigger><\/ui-date-picker-trigger>/u, "no button of HUI's own, so the library names the calendar from the value");
  assert.doesNotMatch(sdk, /aria-label=Choose/u, "a name HUI wrote would stop following the range");
  assert.match(sdk, /<ui-date-picker-content hidden><\/ui-date-picker-content>/u, "an empty content part, so the library draws the calendar");
  // The picker's value is HUI's own range in the shape the library takes for a range: the two ends, never one date.
  assert.deepEqual(bound(upgraded(range(value)).render(), ".value="), [["2024-01-01", "2024-01-31"]], "the range HUI holds is the value the picker shows");
  assert.deepEqual(bound(upgraded(range({ from: "2024-01-01", to: "" })).render(), ".value="), [null], "half a range is no range");
});

test("the picker's own valuechange is heard on the picker and re-reported as hui-input and hui-change", () => {
  const element = upgraded(range({ from: "2024-01-01", to: "2024-01-31" }));
  const [valuechange] = handlers(element.render(), "@valuechange=");
  assert.equal(typeof valuechange, "function");

  assert.deepEqual(dispatched(element, () => valuechange?.({ detail: { value: ["2024-02-01", "2024-02-10"] } })), [
    { type: "hui-input", detail: { from: "2024-02-01", to: "2024-02-10" } },
    { type: "hui-change", detail: { from: "2024-02-01", to: "2024-02-10" } },
  ]);
  // A picked range is the control's own range from then on: the fields, the value handed back to the picker and the
  // host's attributes all say what the operator chose.
  assert.deepEqual([element.from, element.to], ["2024-02-01", "2024-02-10"]);
  assert.deepEqual(bound(upgraded(element).render(), ".value="), [["2024-02-01", "2024-02-10"]], "the picker is handed the picked range, not the one it replaced");
  reflect(element);
  assert.deepEqual([element.getAttribute("from"), element.getAttribute("to")], ["2024-02-01", "2024-02-10"]);
  // A range is null until both ends are set, and clearing one empties the complete value.
  assert.deepEqual(dispatched(element, () => valuechange?.({ detail: { value: null } })), [
    { type: "hui-input", detail: { from: "", to: "" } },
    { type: "hui-change", detail: { from: "", to: "" } },
  ]);
  assert.deepEqual([element.from, element.to], ["", ""]);
});
