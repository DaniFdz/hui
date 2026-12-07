/**
 * `<hui-progress>` in Node: the track HUI draws below the form-associated-custom-elements floor — the one every test
 * here gets — and the SDK markup the upgrade swaps in. The library itself never loads in Node, so nothing below asserts
 * the library's internals; the shape HUI hands it, and the ARIA and the state either path draws, are what is proven.
 *
 * The one difference the two paths draw is recorded here on purpose: an indeterminate bar omits `aria-valuenow`, which
 * the browser reads as "no value yet", where the Web Awesome bar this replaced wrote a `0` that was not the value.
 */
import assert from "node:assert/strict";
import { nothing } from "lit";
import { test } from "vitest";

import { HuiProgress } from "./progress.ts";
import { supportsUiSdkControls } from "./support.ts";

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, in order. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  // Lit's own "draw nothing": a symbol, which an empty attribute or a removed part is bound to.
  if (typeof value === "symbol") return "";
  if (typeof value !== "object" || value === null) return value === null || value === undefined || value === false ? "" : String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

/** The SDK's own markup on one line, so its parts read as one shape. */
function flat(value: unknown): string {
  return markup(value).replace(/\s+/gu, " ");
}

/** Every value bound to a static part ending with `part`, such as `.value=`, in drawing order. */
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

function bar(properties: Partial<HuiProgress> = {}): HuiProgress {
  const element = new HuiProgress();
  Object.assign(element, properties);
  return element;
}

/** The SDK branch, forced here: only a browser with `attachInternals` reaches it by itself, which Node is not. */
function upgraded(element: HuiProgress): HuiProgress {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/** The host's attributes, which the Node shim does not have: the three state markers `updated()` writes. */
function withAttributes(element: HuiProgress): Map<string, boolean> {
  const attributes = new Map<string, boolean>();
  (element as unknown as { toggleAttribute: (name: string, on: boolean) => void }).toggleAttribute = (name: string, on: boolean) => {
    attributes.set(name, on);
  };
  return attributes;
}

/** The markers the host holds after `updated()`, with the ones that cleared dropped. */
function markers(element: HuiProgress): Record<string, boolean> {
  const attributes = withAttributes(element);
  (element as unknown as { updated(): void }).updated();
  return Object.fromEntries([...attributes].filter(([, on]) => on));
}

test("Node has no form-associated custom elements, so it always draws HUI's own track", () => {
  assert.equal(supportsUiSdkControls(), false, "the library must never load in a Node test");
  const native = markup(bar({ value: 40, max: 100, label: "Git worktree creation progress" }).render());
  assert.match(native, /role="progressbar"/u, "the track is the bar the operator hears");
  assert.match(native, /aria-label=Git worktree creation progress/u);
  assert.match(native, /aria-valuemin="0"/u);
  assert.match(native, /aria-valuemax=100/u);
  assert.match(native, /aria-valuenow=40/u);
  assert.match(native, /class="hui-progress__track"/u);
  assert.match(native, /style=width:40%/u, "the indicator is the value's share of the track");
  assert.doesNotMatch(native, /<ui-progress/u, "nothing of the library is drawn before it loads");
});

test("an indeterminate bar has no value at all, and the ARIA says so instead of writing a zero", () => {
  const element = bar({ label: "Git worktree creation progress" });
  // Lit removes an attribute bound to `nothing`, so the drawn bar carries no `aria-valuenow` at all: no value yet is not
  // the value 0.
  assert.equal(bound(element.render(), "aria-valuenow=")[0], nothing, "no value yet is not value 0");
  assert.equal(bound(element.render(), "style=")[0], nothing, "and the indicator is drawn by the CSS, not by a width");
  assert.match(markup(element.render()), /aria-valuemax=100/u, "the bounds stand without a value");
});

test("the value is clamped to the track, and a max of nothing still fills it", () => {
  assert.match(markup(bar({ value: 150, max: 100 }).render()), /style=width:100%/u, "past the end is the whole track");
  assert.match(markup(bar({ value: -20, max: 100 }).render()), /style=width:0%/u, "before the start is none of it");
  assert.match(markup(bar({ value: 5, max: 0 }).render()), /style=width:100%/u, "an empty scale reads as complete");
  assert.match(markup(bar({ value: 33, max: 100 }).render()), /style=width:33%/u);
});

test("the bounds are numbers and the value is the caller's, never an attribute the page could write", () => {
  assert.equal(bar().max, 100, "the default scale");
  assert.equal(bar().value, undefined, "and the default state: nothing can say how far the work is");
  assert.equal(HuiProgress.elementProperties.get("max")?.type, Number);
  assert.equal(HuiProgress.elementProperties.get("value")?.attribute, false, "the value is read as a property only");
});

test("the upgraded bar hands the library its bounds, its value and the parts it draws", () => {
  const sdk = flat(upgraded(bar({ value: 40, max: 100, label: "Git worktree creation progress" })).render());
  assert.match(sdk, /<ui-progress aria-label=Git worktree creation progress \.min=0 \.max=100 \.value=40\s*>/u);
  assert.match(sdk, /<ui-progress-track><ui-progress-indicator><\/ui-progress-indicator><\/ui-progress-track>/u, "the track and the fill HUI draws for it");
  // The library's indeterminate value is `null`, not a second attribute or a number it would clamp.
  assert.deepEqual(bound(upgraded(bar()).render(), ".value="), [null]);
  assert.deepEqual(bound(upgraded(bar({ value: 40 })).render(), ".value="), [40]);
});

test("the host carries the state both paths are painted from", () => {
  assert.deepEqual(markers(bar()), { "data-indeterminate": true }, "no value is the one indeterminate state");
  assert.deepEqual(markers(bar({ value: 40 })), { "data-progressing": true });
  assert.deepEqual(markers(bar({ value: 100 })), { "data-complete": true });
  assert.deepEqual(markers(bar({ value: 120, max: 100 })), { "data-complete": true }, "past the end is complete");
  // A bar that held one state and moved to another drops the first marker: one state is drawn at a time.
  const element = bar({ value: 40 });
  const attributes = withAttributes(element);
  (element as unknown as { updated(): void }).updated();
  element.value = undefined;
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual(Object.fromEntries([...attributes].filter(([, on]) => on)), { "data-indeterminate": true }, "and the marker it left drops");
});
