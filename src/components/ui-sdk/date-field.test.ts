/**
 * `<hui-date-field>` in Node: the native field every browser below the form-associated-custom-elements floor — and every
 * test here — draws, the SDK markup the upgrade swaps in, and the form value the host owns on both paths.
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

import { HuiDateField } from "./date-field.ts";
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
 * symbol, which removes it, rather than to an empty string that would still submit nothing but would still be drawn.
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
Object.defineProperty(HuiDateField.prototype, "attachInternals", {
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

/** The date-input entry, replaced by a download that lands at once: the library's own elements need a DOM. */
function withoutTheLibrary(): void {
  ENTRIES["date-input"] = async () => ({ entry: "date-input" });
  pendingDownloads.clear();
}

/** The date-input entry a test swaps for a stub, put back so every test in this file sees the registry it shipped with. */
const shippedDateInput = ENTRIES["date-input"];

beforeEach(() => {
  submitted.length = 0;
});

afterEach(() => {
  ENTRIES["date-input"] = shippedDateInput;
  pendingDownloads.clear();
});

function field(properties: Partial<HuiDateField> = {}): HuiDateField {
  const element = new HuiDateField();
  Object.assign(element, properties);
  return element;
}

/** The SDK branch, forced by a test: only a browser with `attachInternals` reaches it by itself, which Node is not. */
function upgraded(element: HuiDateField): HuiDateField {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/** The events the host dispatched while `act` ran. */
function dispatched(element: HuiDateField, act: () => void): string[] {
  const events: string[] = [];
  const record = (event: Event) => events.push(event.type);
  element.addEventListener("input", record);
  element.addEventListener("change", record);
  act();
  element.removeEventListener("input", record);
  element.removeEventListener("change", record);
  return events;
}

test("Node has no form-associated custom elements, so the field it draws is HUI's native one", () => {
  assert.equal(supportsUiSdkControls(), false, "the library must never load in a Node test");
  assert.deepEqual(submitted, [], "below the floor the host cannot take a form value, so it takes none");

  const day = markup(field({ label: "Start date", name: "start", value: "2024-01-31" }).render());
  assert.equal(day.match(/type="date"/gu)?.length, 1, "a day is one native date field");
  assert.doesNotMatch(day, /datetime-local/u);
  assert.match(day, /aria-label=Start date/u);
  assert.match(day, /2024-01-31/u);
  assert.doesNotMatch(day, /ui-date-input/u, "nothing of the library is drawn before it loads");

  const minute = markup(field({ label: "Run once at", name: "at", granularity: "minute" }).render());
  assert.equal(minute.match(/type="datetime-local"/gu)?.length, 1, "a minute is a date and a time");
  assert.doesNotMatch(minute, /type="date"/u);
});

test("the native field carries the name, so a form below the floor still submits the value under it", () => {
  assert.deepEqual(drawn(field({ name: "at" }).render(), "name="), ["at"], "the host takes no form value below the floor, so the field submits under its name");
  // A field with no name submits nothing, as a native input does.
  assert.deepEqual(drawn(field({}).render(), "name="), [undefined]);
});

test("the native field keeps the bounds, the step and the state the caller asked for", () => {
  const complete = field({ min: "2024-01-01", max: "2024-12-31", step: "1", required: true, disabled: true });
  assert.deepEqual(drawn(complete.render(), "min="), ["2024-01-01"]);
  assert.deepEqual(drawn(complete.render(), "max="), ["2024-12-31"]);
  assert.deepEqual(drawn(complete.render(), "step="), ["1"]);
  assert.deepEqual(drawn(complete.render(), "?required="), [true]);
  assert.deepEqual(drawn(complete.render(), "?disabled="), [true]);

  const plain = field({ required: false, disabled: false });
  assert.deepEqual(
    [drawn(plain.render(), "min="), drawn(plain.render(), "max="), drawn(plain.render(), "step="), drawn(plain.render(), "?required="), drawn(plain.render(), "?disabled=")],
    [[undefined], [undefined], [undefined], [false], [false]],
    "nothing is sent that was not asked for",
  );
});

test("the upgraded field hands the library one control, with the granularity, bounds, state and label it was given", () => {
  const sdk = markup(upgraded(field({
    label: "Run once at",
    locale: "es-ES",
    name: "at",
    granularity: "minute",
    min: "2024-01-01T00:00",
    max: "2024-02-01T00:00",
    required: true,
    disabled: true,
  })).render());
  assert.match(sdk, /<ui-date-input[^>]*granularity=minute/u);
  assert.match(sdk, /<ui-date-input[^>]*locale=es-ES/u, "the segments are written in the browser's language, never the page's English");
  assert.match(sdk, /aria-label=Run once at/u, "the control is a group, named by the host's label");
  assert.match(sdk, /min=2024-01-01T00:00/u);
  assert.match(sdk, /max=2024-02-01T00:00/u);
  assert.match(sdk, /\?required=true/u);
  assert.match(sdk, /\?disabled=true/u);
  assert.doesNotMatch(sdk, /name=at/u, "the host submits the value: a name here would be a second entry in the form");

  const day = markup(upgraded(field({ granularity: "day" })).render());
  assert.match(day, /<ui-date-input[^>]*granularity=day/u);
});

test("the value the host holds is the value the control shows, and an empty value is nothing at all", () => {
  assert.deepEqual(bound(upgraded(field({ value: "2024-01-31", granularity: "day" })).render(), ".value="), ["2024-01-31"], "a date");
  assert.deepEqual(bound(upgraded(field({ value: "2024-01-31T09:30", granularity: "minute" })).render(), ".value="), ["2024-01-31T09:30"], "a date and a time");
  assert.deepEqual(bound(upgraded(field({ value: "" })).render(), ".value="), [null], "an empty field is no value, not an empty string");
});

test("the library's valuechange is the value the host adopts, and its form value follows it", () => {
  aboveTheFloor();
  assert.equal(supportsUiSdkControls(), true, "the real floor check answers true above the stubs");
  const element = upgraded(field({ name: "at", granularity: "minute" }));
  assert.deepEqual(submitted, [null], "the host submits nothing while the native field carries the name");

  const [valuechange] = handlers(element.render(), "@valuechange=");
  assert.equal(typeof valuechange, "function");

  valuechange?.({ detail: { value: "2024-02-01T09:30" } });
  assert.equal(element.value, "2024-02-01T09:30", "the host holds what the library reports, not the stale el.value");
  assert.deepEqual(submitted, [null, "2024-02-01T09:30"], "and that is what the form submits, once");

  // An unfinished value reports null: the field holds nothing, and the form gets an empty entry rather than a stale one.
  valuechange?.({ detail: { value: null } });
  assert.equal(element.value, "");
  assert.deepEqual(submitted, [null, "2024-02-01T09:30", ""]);
});

test("a swap publishes the value the native field already edited, and a disabled one submits nothing", () => {
  aboveTheFloor();
  const element = field({ name: "at", value: "2024-03-04T05:06" });
  const [nativeInput] = handlers(element.render(), "@input=");
  nativeInput?.({ currentTarget: { value: "2024-03-04T07:08" } });
  assert.equal(element.value, "2024-03-04T07:08");
  assert.deepEqual(submitted, [null], "the native field is still the one that submits");

  // The upgrade flips the host from nothing to the value it holds.
  (element as unknown as { upgraded: boolean }).upgraded = true;
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual(submitted, [null, "2024-03-04T07:08"]);

  element.disabled = true;
  (element as unknown as { updated(): void }).updated();
  assert.deepEqual(submitted.at(-1), null, "a disabled control submits nothing, as a native one does");
});

test("a segment's own input and change stop at the control; the control's own pass through", () => {
  aboveTheFloor();
  const element = upgraded(field({ label: "Start date" }));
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

  // The library's own events are the control's: target and current target are the same element, so they bubble on.
  stopInput?.({ target: root, currentTarget: root, stopPropagation: stop("control input") });
  stopChange?.({ target: root, currentTarget: root, stopPropagation: stop("control change") });
  assert.deepEqual(stopped, ["input", "change"], "the control's own pair is the pair a caller hears");
});

test("a commit is one input and one change at the host, because the host mints neither", () => {
  aboveTheFloor();
  const element = upgraded(field({ name: "at" }));
  const [valuechange] = handlers(element.render(), "@valuechange=");
  // The host reports nothing of its own: the library's committed pair is the one that bubbles through it.
  assert.deepEqual(dispatched(element, () => valuechange?.({ detail: { value: "2024-02-01T09:30" } })), []);
});

test("default-value is the reset value, on the host and on the control it draws", () => {
  aboveTheFloor();
  const element = upgraded(field({ name: "breakfast", value: "2024-01-01T06:00", defaultValue: "2024-01-01T08:00", granularity: "minute" }));
  assert.match(markup(element.render()), /default-value=2024-01-01T08:00/u, "the control's own reset returns there too");

  element.formResetCallback();
  assert.equal(element.value, "2024-01-01T08:00");
  assert.deepEqual(submitted.at(-1), "2024-01-01T08:00", "the host's own form value returns with it");

  // A field whose reset value is nothing clears, rather than keeping the last value typed.
  const cleared = upgraded(field({ value: "2024-01-01T06:00", granularity: "minute" }));
  assert.deepEqual(drawn(cleared.render(), "default-value="), [undefined], "no reset value is sent as an empty one");
  cleared.formResetCallback();
  assert.equal(cleared.value, "");
});

test("the field follows the browser's locale, and has none where there is no navigator to read", () => {
  // The page is written in English, and the library reads the document's `lang` when it is given no locale: a browser
  // set to Spanish would draw a 12-hour, month-first field. The host hands it the browser's own language instead.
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

test("a label's activation on the host focuses the control inside it, and the listener goes with the host", () => {
  const focused: (FocusOptions | undefined)[] = [];
  const element = field({});
  const host = element as unknown as {
    addEventListener: (type: string, listener: (event: { target: unknown }) => void) => void;
    removeEventListener: (type: string) => void;
    querySelector: (selector: string) => unknown;
  };
  let click: ((event: { target: unknown }) => void) | undefined;
  host.addEventListener = (type, listener) => { if (type === "click") click = listener; };
  const removed: string[] = [];
  host.removeEventListener = (type: string) => void removed.push(type);
  // The control the host draws: the native field below the floor, and the SDK root's own controller above it.
  const native = { focus: (options?: FocusOptions) => void focused.push(options) };
  host.querySelector = (selector) => (selector === "input" ? native : null);
  // Lit's update draws into a DOM Node does not have, and the drawing is not what this test is about: the connection
  // that registers the listener is.
  (element as unknown as { scheduleUpdate: () => void }).scheduleUpdate = () => {};
  element.connectedCallback();
  assert.equal(typeof click, "function", "the host listens for the click a label forwards to it");

  click?.({ target: element });
  assert.deepEqual(focused, [{ preventScroll: true }], "the field takes the focus the host cannot, and the page stays where the operator pressed");
  click?.({ target: native });
  assert.equal(focused.length, 1, "a click that landed in the field is already where it goes");

  element.disconnectedCallback();
  assert.deepEqual(removed, ["click"], "a host that leaves the page stops listening");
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
