/**
 * `<hui-time-field>` in Node: the native time field every browser below the form-associated-custom-elements floor — and
 * every test here — draws, the SDK markup the upgrade swaps in, and the form value the host owns on both paths.
 *
 * The library itself never loads here, so nothing below asserts its internals; the shape HUI hands it, the value it
 * reports, the events it lets through and the one name its form entry carries are what is proven.
 *
 * The floor is answered the way `loader.test.ts` answers it — by defining the globals `support.ts` probes — so the real
 * check runs, and the element's own `attachInternals` is replaced by a recorder: Node's shim attaches internals that
 * take no value, and the value is exactly what these tests are about.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";

import { HuiTimeField } from "./time-field.ts";
import { ENTRIES, pendingDownloads } from "./loader.ts";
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

/**
 * What `part` is bound to, with Lit's "draw nothing" as `undefined`: an attribute the caller did not ask for is bound to a
 * symbol, which removes it, rather than to an empty string that would still be drawn.
 */
function drawn(value: unknown, part: string): unknown[] {
  return bound(value, part).map((entry) => (typeof entry === "symbol" ? undefined : entry));
}

/** Every form value the host set while the test ran, oldest first. */
const submitted: (string | null)[] = [];

/**
 * The platform's own `setFormValue`, recorded. It is attached to the class, so it runs in the constructor, where a real
 * browser attaches its internals — and only ever where `support.ts` says the browser can take a form value at all.
 */
Object.defineProperty(HuiTimeField.prototype, "attachInternals", {
  configurable: true,
  value: () => ({ setFormValue: (value: string | null) => void submitted.push(value) }),
});

/**
 * The platform `support.ts` asks for, which Node does not have: form-associated custom elements and `:has()`. Every
 * test that needs the host to own its form value — or the SDK's control to be drawn — runs above this floor.
 */
function aboveTheFloor(): void {
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("ElementInternals", class { setFormValue(): void {} });
  // The one selector `support.ts` probes, so this stub is the floor check's own question answered "yes".
  vi.stubGlobal("CSS", { supports: (condition: string) => condition === "selector(:has(*))" });
}

/** The time-input entry, replaced by a download that lands at once: the library's own elements need a DOM. */
function withoutTheLibrary(): void {
  ENTRIES["time-input"] = async () => ({ entry: "time-input" });
  pendingDownloads.clear();
}

/** The time-input entry a test swaps for a stub, put back so every test in this file sees the registry it shipped with. */
const shippedTimeInput = ENTRIES["time-input"];

beforeEach(() => {
  submitted.length = 0;
});

afterEach(() => {
  ENTRIES["time-input"] = shippedTimeInput;
  pendingDownloads.clear();
});

function field(properties: Partial<HuiTimeField> = {}): HuiTimeField {
  const element = new HuiTimeField();
  Object.assign(element, properties);
  return element;
}

/** The SDK branch, forced by a test: only a browser with `attachInternals` reaches it by itself, which Node is not. */
function upgraded(element: HuiTimeField): HuiTimeField {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

test("Node has no form-associated custom elements, so the field it draws is HUI's native one", () => {
  assert.equal(supportsUiSdkControls(), false, "the library must never load in a Node test");
  assert.deepEqual(submitted, [], "below the floor the host cannot take a form value, so it takes none");

  const native = markup(field({ label: "Daily time", name: "dailyTime", value: "08:00" }).render());
  assert.equal(native.match(/type="time"/gu)?.length, 1, "one native time field");
  assert.match(native, /aria-label=Daily time/u);
  assert.match(native, /value=08:00|08:00/u);
  assert.doesNotMatch(native, /ui-time-input/u, "nothing of the library is drawn before it loads");
});

test("the native field carries the name, so a form below the floor still submits the value under it", () => {
  assert.deepEqual(drawn(field({ name: "weeklyTime" }).render(), "name="), ["weeklyTime"], "the host takes no form value below the floor, so the field submits under its name");
  assert.deepEqual(drawn(field({}).render(), "name="), [undefined]);
});

test("the native field keeps the bounds, the step and the state the caller asked for", () => {
  const complete = field({ min: "08:00", max: "18:00", step: "60", required: true, disabled: true });
  assert.deepEqual(drawn(complete.render(), "min="), ["08:00"]);
  assert.deepEqual(drawn(complete.render(), "max="), ["18:00"]);
  assert.deepEqual(drawn(complete.render(), "step="), ["60"]);
  assert.deepEqual(drawn(complete.render(), "?required="), [true]);
  assert.deepEqual(drawn(complete.render(), "?disabled="), [true]);

  const plain = field({ required: false, disabled: false });
  assert.deepEqual(
    [drawn(plain.render(), "min="), drawn(plain.render(), "max="), drawn(plain.render(), "step="), drawn(plain.render(), "?required="), drawn(plain.render(), "?disabled=")],
    [[undefined], [undefined], [undefined], [false], [false]],
    "nothing is sent that was not asked for",
  );
});

test("the upgraded field hands the library one control, with the bounds, state and label it was given", () => {
  const sdk = markup(upgraded(field({ label: "Daily time", locale: "es-ES", name: "dailyTime", min: "08:00", max: "18:00", required: true, disabled: true })).render());
  assert.match(sdk, /<ui-time-input/u);
  assert.match(sdk, /<ui-time-input[^>]*locale=es-ES/u, "the segments are written in the browser's language, never the page's English");
  assert.match(sdk, /aria-label=Daily time/u, "the control is a group, named by the host's label");
  assert.match(sdk, /min=08:00/u);
  assert.match(sdk, /max=18:00/u);
  assert.match(sdk, /\?required=true/u);
  assert.match(sdk, /\?disabled=true/u);
  assert.doesNotMatch(sdk, /name=dailyTime/u, "the host submits the value: a name here would be a second entry in the form");
});

test("the value the host holds is the value the control shows, and an empty value is nothing at all", () => {
  assert.deepEqual(bound(upgraded(field({ value: "09:00" })).render(), ".value="), ["09:00"], "a time");
  assert.deepEqual(bound(upgraded(field({ value: "" })).render(), ".value="), [null], "an empty field is no value, not an empty string");
});

test("the library's valuechange is the value the host adopts, and its form value follows it", () => {
  aboveTheFloor();
  assert.equal(supportsUiSdkControls(), true, "the real floor check answers true above the stubs");
  const element = upgraded(field({ name: "dailyTime" }));
  assert.deepEqual(submitted, [null], "the host submits nothing while the native field carries the name");

  const [valuechange] = handlers(element.render(), "@valuechange=");
  assert.equal(typeof valuechange, "function");

  valuechange?.({ detail: { value: "08:15" } });
  assert.equal(element.value, "08:15", "the host holds what the library reports, not the stale el.value");
  assert.deepEqual(submitted, [null, "08:15"], "and that is what the form submits, once");

  // An unfinished value reports null: the field holds nothing, and the form gets an empty entry rather than a stale one.
  valuechange?.({ detail: { value: null } });
  assert.equal(element.value, "");
  assert.deepEqual(submitted, [null, "08:15", ""]);
});

test("a swap publishes the value the native field already edited, and a disabled one submits nothing", () => {
  aboveTheFloor();
  const element = field({ name: "dailyTime", value: "08:00" });
  const [nativeInput] = handlers(element.render(), "@input=");
  nativeInput?.({ currentTarget: { value: "09:45" } });
  assert.equal(element.value, "09:45");
  assert.deepEqual(submitted, [null], "the native field is still the one that submits");

  (element as unknown as { upgraded: boolean }).upgraded = true;
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual(submitted, [null, "09:45"]);

  element.disabled = true;
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual(submitted.at(-1), null, "a disabled control submits nothing, as a native one does");
});

test("a segment's own input and change stop at the control; the control's own pass through", () => {
  aboveTheFloor();
  const element = upgraded(field({ label: "Daily time" }));
  const template = element.render();
  const [stopInput] = handlers(template, "@input=");
  const [stopChange] = handlers(template, "@change=");
  assert.equal(typeof stopInput, "function");
  assert.equal(typeof stopChange, "function");

  const stopped: string[] = [];
  const stop = (event: string) => () => void stopped.push(event);
  const root = {};
  stopInput?.({ target: "a segment", currentTarget: root, stopPropagation: stop("input") });
  stopChange?.({ target: "a segment", currentTarget: root, stopPropagation: stop("change") });
  assert.deepEqual(stopped, ["input", "change"], "a segment edit never leaves the control");

  stopInput?.({ target: root, currentTarget: root, stopPropagation: stop("control input") });
  stopChange?.({ target: root, currentTarget: root, stopPropagation: stop("control change") });
  assert.deepEqual(stopped, ["input", "change"], "the control's own pair is the pair a caller hears");
});

test("a commit is one input and one change at the host, because the host mints neither", () => {
  aboveTheFloor();
  const element = upgraded(field({ name: "dailyTime" }));
  const dispatched: string[] = [];
  const record = (event: Event) => dispatched.push(event.type);
  element.addEventListener("input", record);
  element.addEventListener("change", record);
  const [valuechange] = handlers(element.render(), "@valuechange=");
  // The host reports nothing of its own: the library's committed pair is the one that bubbles through it.
  valuechange?.({ detail: { value: "08:15" } });
  element.removeEventListener("input", record);
  element.removeEventListener("change", record);
  assert.deepEqual(dispatched, []);
});

test("default-value is the reset value, on the host and on the control it draws", () => {
  aboveTheFloor();
  const element = upgraded(field({ name: "dailyTime", value: "07:00", defaultValue: "08:00" }));
  assert.deepEqual(drawn(element.render(), "default-value="), ["08:00"], "the control's own reset returns there too");

  element.formResetCallback();
  assert.equal(element.value, "08:00");
  assert.deepEqual(submitted.at(-1), "08:00", "the host's own form value returns with it");

  // A field whose reset value is nothing clears, rather than keeping the last value typed.
  const cleared = upgraded(field({ value: "07:00" }));
  assert.deepEqual(drawn(cleared.render(), "default-value="), [undefined], "no reset value is sent as an empty one");
  cleared.formResetCallback();
  assert.equal(cleared.value, "");
});

test("the field follows the browser's locale, and has none where there is no navigator to read", () => {
  // The page is written in English, and the library reads the document's `lang` when it is given no locale: a browser
  // set to Spanish would draw a 12-hour clock. The host hands it the browser's own language instead.
  assert.equal(field({ locale: "es-ES" }).locale, "es-ES");
  // Built without a locale, a field still follows the browser: the library prefers `navigator.languages[0]`, and so does
  // the host, rather than that navigator's `language` alone.
  assert.equal(field({}).locale, globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language ?? "");
  // No navigator at all — the shim a consumer may load this module in — reads the guard: no locale, nothing drawn.
  vi.stubGlobal("navigator", undefined);
  const bare = field({});
  assert.equal(bare.locale, "");
  assert.deepEqual(drawn(upgraded(bare).render(), "locale="), [undefined], "an unknown locale is not sent as an empty attribute");
});

test("a swap puts the focus the native field had on the SDK control", async () => {
  aboveTheFloor();
  withoutTheLibrary();
  const focused: string[] = [];
  const element = field({});
  const host = element as unknown as {
    querySelector: (selector: string) => unknown;
    contains: (node: unknown) => boolean;
    upgraded: boolean;
  };
  // The native field is what the operator reached; the SDK control only exists once the swap has been drawn, so a focus
  // read before the download would find nothing and a restore before the render would reach nothing.
  const native = { focus: () => void focused.push("native") };
  const control = { api: { focus: () => void focused.push("sdk") } };
  let drawn = false;
  host.querySelector = () => (host.upgraded ? (drawn ? control : null) : native);
  host.contains = (node: unknown) => node === native || node === control;
  Object.defineProperty(element, "ownerDocument", { configurable: true, get: () => ({ activeElement: native }) });
  (element as unknown as { scheduleUpdate: () => void }).scheduleUpdate = () => {};
  let draw!: () => void;
  const rendered = new Promise<boolean>((resolve) => { draw = () => resolve(true); });
  Object.defineProperty(element, "updateComplete", { configurable: true, get: () => rendered });

  element.connectedCallback();
  await vi.waitFor(() => assert.equal(host.upgraded, true, "the swap asks the page for its render"));
  assert.deepEqual(focused, [], "the focus is not put back before the render that draws the control it goes to");
  drawn = true;
  draw();
  await vi.waitFor(() => assert.deepEqual(focused, ["sdk"], "the SDK control takes the focus the native field had"));
});
