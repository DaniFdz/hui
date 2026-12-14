/**
 * `<hui-select-picker>` in Node: the picker HUI draws below the UI SDK's floor (every test here), the value it keeps
 * and reports, the one form entry a named choice submits, and the SDK markup the upgrade swaps in.
 *
 * The library itself never loads here, so nothing below asserts its internals: the shape HUI hands it, the value it
 * reports and the classes it keeps are what is proven. The SDK branch is reached by forcing the element's own
 * `upgraded` state, the way `date-field.test.ts` reaches its SDK branch, so both templates are read without a browser.
 */
import assert from "node:assert/strict";
import { nothing } from "lit";
import { test, vi } from "vitest";

import { SelectPicker } from "./select-picker.ts";
import type { PickerParams } from "../views/settings-picker.ts";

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

/** Every value bound to a static part ending with `part`, such as `@valuechange=` or `.value=`, in drawing order. */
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

/** The handlers bound to `part`, which is what a pick is proven through. */
function handlers(value: unknown, part: string): ((event: unknown) => void)[] {
  return bound(value, part).filter((entry): entry is (event: unknown) => void => typeof entry === "function");
}

const OPTIONS = [
  { value: "fact", label: "Fact" },
  { value: "preference", label: "Preference" },
  { value: "decision", label: "Decision" },
];

/** A picker whose state is what a first update would have given it: the caller's value adopted. */
function picker(params: Partial<PickerParams> = {}, upgraded = false): SelectPicker {
  const element = new SelectPicker();
  const complete: PickerParams = { label: "Kind", value: "fact", options: OPTIONS, ...params };
  element.params = complete;
  (element as unknown as { paramValue: string | null }).paramValue = complete.value ?? null;
  (element as unknown as { chosen: string | null }).chosen = complete.value ?? null;
  (element as unknown as { upgraded: boolean }).upgraded = upgraded;
  return element;
}

/** A picker that names its form field. Node has no form to attach to, so the reset handler is driven directly. */
function named(params: Partial<PickerParams>): SelectPicker {
  return picker(params);
}

test("Node draws HUI's picker, never the library's select", () => {
  const drawn = markup(picker().render());
  assert.match(drawn, /class="picker-select__trigger"/u);
  assert.match(drawn, /role="listbox"/u);
  assert.match(drawn, /data-testid="picker-list"/u);
  assert.equal(drawn.match(/data-value=/gu)?.length, 3, "one row per option");
  assert.match(drawn, /aria-selected=true/u, "the chosen row is marked");
  assert.match(drawn, /aria-label=Kind: Fact/u, "the trigger reads the label and the chosen row");
  assert.doesNotMatch(drawn, /ui-select/u, "nothing of the library is drawn before it loads");
  assert.doesNotMatch(drawn, /<select/u, "and never a native select");
});

test("a choice shows at once, even when the caller does not write the value back", () => {
  const heard: string[] = [];
  const element = picker({ onChange: (value) => void heard.push(value) });
  (element as unknown as { pick(value: string): void }).pick("preference");
  assert.deepEqual(heard, ["preference"]);
  const drawn = markup(element.render());
  assert.match(drawn, /aria-label=Kind: Preference/u, "the trigger shows the pick on its own");
  const row = drawn.slice(drawn.indexOf("data-value=preference"));
  assert.match(row.slice(0, row.indexOf("data-value=decision")), /aria-selected=true/u, "and marks its row");
});

test("a parent render with the same value leaves an uncontrolled choice alone; a new caller value takes over", () => {
  const element = picker();
  (element as unknown as { pick(value: string): void }).pick("decision");
  element.params = { label: "Kind", value: "fact", options: OPTIONS };
  (element as unknown as { willUpdate(): void }).willUpdate();
  assert.match(markup(element.render()), /aria-label=Kind: Decision/u, "a re-render with the caller's unchanged value keeps the operator's pick");

  element.params = { label: "Kind", value: "preference", options: OPTIONS };
  (element as unknown as { willUpdate(): void }).willUpdate();
  assert.match(markup(element.render()), /aria-label=Kind: Preference/u, "a value the caller changed is adopted");
});

test("onChangeTarget receives the picker itself, the element the caller saves from", () => {
  const calls: [string, HTMLElement][] = [];
  const element = picker({ onChangeTarget: (value, select) => void calls.push([value, select]) });
  (element as unknown as { pick(value: string): void }).pick("preference");
  assert.deepEqual(calls.map(([value]) => value), ["preference"]);
  assert.equal(calls[0]?.[1], element);
});

test("the name is one hidden form entry, and a form reset returns it to the caller's value", () => {
  const element = named({ name: "kind", value: "fact" });
  const shown = markup(element.render());
  assert.match(shown, /type="hidden"/u);
  assert.match(shown, /name=kind/u);
  assert.match(shown, /value=fact/u);

  (element as unknown as { pick(value: string): void }).pick("preference");
  assert.match(markup(element.render()), /\.value=preference|value=preference/u, "the entry carries the pick");
  (element as unknown as { handleFormReset(): void }).handleFormReset();
  assert.match(markup(element.render()), /aria-label=Kind: Fact/u, "a reset returns the picker to what the caller drew");
});

test("a short list has no search field; a custom row or a server query searches", () => {
  const opened = (element: SelectPicker) => {
    (element as unknown as { mode: string }).mode = "search";
    return markup(element.render());
  };
  assert.doesNotMatch(markup(picker({ searchable: true }).render()), /picker-select__search/u, "eight options or fewer need no field");
  assert.match(opened(picker({ customOption: () => null })), /picker-select__search/u, "typed text needs somewhere to type");
  assert.match(opened(picker({ onQuery: () => {} })), /picker-select__search/u, "a server query needs somewhere to type");
  const many = Array.from({ length: 9 }, (_, index) => ({ value: `v${index}`, label: `Value ${index}` }));
  assert.match(opened(picker({ searchable: true, options: many })), /picker-select__search/u, "a list too long to scan searches");
});

test("the SDK path draws the library's select around HUI's own classes", () => {
  const drawn = markup(picker({ value: "preference", placement: "top" }, true).render());
  assert.match(drawn, /<ui-select/u);
  assert.match(drawn, /<ui-select-trigger>/u);
  assert.match(drawn, /<button[^>]*class="picker-select__trigger"/u);
  assert.match(drawn, /<ui-select-value class="picker-select__label">/u);
  assert.match(drawn, /<ui-select-content[^>]*class="picker-select__menu"[^>]*side=top/u, "the caller's placement is the content's side");
  assert.match(drawn, /<ui-select-list[^>]*class="picker-select__options"[^>]*data-testid="picker-list"/u);
  assert.equal(drawn.match(/<ui-select-item/gu)?.length, 3, "one item per option");
  assert.match(drawn, /<ui-select-item[^>]*value=fact[^>]*label=Fact/u);
  assert.match(drawn, /<ui-select-item[^>]*data-value=fact/u);
  assert.match(drawn, /<ui-select-empty class="picker-select__empty" data-testid="picker-empty">/u, "No matches is the library's own part");
  assert.match(drawn, /default-value=preference/u, "a form reset restores the caller's value, not an empty one");
  assert.doesNotMatch(drawn, /role="listbox"/u, "the library writes the role, not HUI");
  assert.doesNotMatch(drawn, /wa-popup/u, "the SDK path does not draw the fallback's popup");
});

test("the library's valuechange is the one change, and it shows at once", () => {
  const heard: string[] = [];
  const element = picker({ onChange: (value) => void heard.push(value) }, true);
  const [change] = handlers(element.render(), "@valuechange=");
  assert.ok(change, "the SDK select's valuechange is heard");
  change({ detail: { value: "preference" } });
  assert.deepEqual(heard, ["preference"]);
  assert.match(markup(element.render()), /<ui-select[^>]*\.value=preference/u, "the root follows the pick");
});

test("a server query hears typing only while the list is open, never the empty query a close clears", () => {
  const queries: string[] = [];
  const element = picker({ onQuery: (query) => void queries.push(query) }, true);
  const [query] = handlers(element.render(), "@querychange=");
  assert.ok(query, "the SDK search field's querychange is heard");
  query({ detail: { value: "" } });
  assert.deepEqual(queries, [], "a closed list's emptied query is not the caller's search");

  (element as unknown as { sdkOpen: boolean }).sdkOpen = true;
  query({ detail: { value: "pref" } });
  query({ detail: { value: "" } });
  assert.deepEqual(queries, ["pref", ""], "an open list reports its search, including the clear");
});

test("a choice with no value shows its placeholder and keeps its label as the accessible name", () => {
  const drawn = markup(picker({ label: "Session", value: "", placeholder: "Choose a session" }).render());
  assert.match(drawn, /class="picker-select__label">Choose a session</u, "the trigger shows the placeholder while nothing is chosen");
  assert.match(drawn, /aria-label=Session\b/u, "the label stays the name a screen reader reads");
  const sdk = picker({ label: "Session", value: "", placeholder: "Choose a session" }, true).render();
  assert.match(markup(sdk), /<ui-select[^>]*placeholder=Choose a session/u, "the library's select takes the same placeholder");
  assert.deepEqual(
    bound(sdk, ".value="),
    [null],
    "an empty choice is no value to the library, which would otherwise read '' as a chosen key and drop its placeholder",
  );
  assert.deepEqual(
    bound(sdk, "default-value="),
    [nothing],
    "and no default is handed over, so a reset has no empty key to return to either",
  );
  const chosen = picker({ label: "Session", value: "fact" }, true).render();
  assert.deepEqual(bound(chosen, ".value="), ["fact"], "a real choice is still the library's value");
  assert.deepEqual(bound(chosen, "default-value="), ["fact"], "and still the value a reset returns to");
  assert.match(markup(picker({ label: "Session", value: "" }, true).render()), /<ui-select[^>]*placeholder=Session/u,
    "a picker without one keeps its label there");
});

test("an empty value one of the options names is the library's chosen key, not its placeholder", async () => {
  // "Run on: Local" is the shape many pickers have: the empty string is a real choice, and it is the one a group's
  // default worker holds, so the library has to receive it and draw that row.
  const options = [{ value: "", label: "Local" }, { value: "worker-1", label: "Build box" }];
  const sdk = picker({ label: "Run on", value: "", options }, true).render();
  assert.deepEqual(bound(sdk, ".value="), [""], "the library receives the empty key, so it draws the Local row it names");
  assert.deepEqual(bound(sdk, "default-value="), [""], "and a reset returns to that key, not to no value");
  const fallback = markup(picker({ label: "Run on", value: "", options }).render());
  assert.match(fallback, /aria-label=Run on: Local/u, "the trigger names the option the group chose");
  assert.match(fallback, /class="picker-select__label">Local</u, "and shows its label instead of a placeholder");
  assert.equal(fallback.match(/aria-selected=true/gu)?.length, 1, "only the Local row is marked as the chosen one");

  // The reset write-back goes through the same rule: the empty key comes back to the library.
  const reset = picker({ name: "worker", label: "Run on", value: "", options }, true);
  const root = { value: "worker-1" as string | null };
  Object.defineProperty(reset, "querySelector", { configurable: true, value: () => root });
  Object.defineProperty(reset, "updateComplete", { configurable: true, get: () => Promise.resolve(true) });
  (reset as unknown as { handleFormReset(): void }).handleFormReset();
  await (reset as unknown as { updateComplete: Promise<boolean> }).updateComplete;
  assert.equal(root.value, "", "a reset hands the library the empty option back, so the trigger keeps reading Local");

  // A picker with no empty option still hands the library nothing there: `""` is no choice, not a key.
  const placeholder = picker({ label: "Session", value: "", placeholder: "Choose a session" }, true).render();
  assert.deepEqual(bound(placeholder, ".value="), [null], "no option names the empty string, so it is no value to the library");
  assert.deepEqual(bound(placeholder, "default-value="), [nothing], "and no default is handed over either");
  assert.match(markup(picker({ label: "Session", value: "", placeholder: "Choose a session" }).render()),
    /class="picker-select__label">Choose a session</u, "while the fallback trigger keeps its placeholder");
});

test("a reset hands the library no value for an empty choice, so its placeholder comes back", async () => {
  // Node has no DOM: the library root the reset writes back, and the update it waits for, are this test's own.
  const reset = (element: SelectPicker, root: { value: string | null }) => {
    Object.defineProperty(element, "querySelector", { configurable: true, value: () => root });
    Object.defineProperty(element, "updateComplete", { configurable: true, get: () => Promise.resolve(true) });
    (element as unknown as { handleFormReset(): void }).handleFormReset();
    return (element as unknown as { updateComplete: Promise<boolean> }).updateComplete;
  };

  const empty = picker({ name: "session", label: "Session", value: "", placeholder: "Choose a session" }, true);
  const emptyRoot = { value: "fact" as string | null };
  await reset(empty, emptyRoot);
  assert.equal(emptyRoot.value, null, "an emptied choice clears the library's value, so it draws its placeholder again");

  const chosen = picker({ name: "session", label: "Session", value: "fact" }, true);
  const chosenRoot = { value: "preference" as string | null };
  await reset(chosen, chosenRoot);
  assert.equal(chosenRoot.value, "fact", "a reset to a real choice still writes that value back");
});

test("a press on a fallback option cancels the label's activation and picks the row", () => {
  const heard: string[] = [];
  const element = picker({ value: "", onChange: (value) => void heard.push(value) });
  // Node has no document to close the list against, so the close's three browser calls are all this test supplies; the
  // handler, the row it names and the pick it reports are the picker's own.
  Object.assign(element as unknown as Record<string, unknown>, {
    ownerDocument: { removeEventListener: () => {} },
    querySelectorAll: () => [],
    querySelector: () => null,
  });
  (element as unknown as { mode: string }).mode = "compact";
  const [trigger, menu, ...rows] = handlers(element.render(), "@click=");
  assert.ok(trigger, "the trigger's press is the first handler the template binds");
  assert.ok(menu, "then the menu's own press, which every target but the search field cancels");
  assert.equal(rows.length, 3, "then one per option row");
  let prevented = 0;
  rows[1]?.({
    preventDefault: () => void (prevented += 1),
  });
  assert.equal(prevented, 1, "a picker inside a `<label>` row must not let the label activate its trigger again");
  assert.deepEqual(heard, ["preference"], "and the row's pick still reaches the caller");
});

test("a press on the fallback menu itself is cancelled, while the search field keeps its press", () => {
  // The menu's padding and its empty status row are not option rows, so only the menu's own handler can stop them from
  // bubbling to the `<label>` row and pressing the trigger again. `HTMLInputElement` is Node's missing global.
  class FakeInput {}
  vi.stubGlobal("HTMLInputElement", FakeInput);
  const element = picker({ value: "", searchable: true, options: [] });
  (element as unknown as { mode: string }).mode = "search";
  const drawn = markup(element.render());
  assert.match(drawn, /<div class="picker-select__menu"/u, "the fallback's menu is what hears the press");
  assert.match(drawn, /class="picker-select__search settings-input"/u, "and it holds the search field the press must reach");
  const [trigger, menu] = handlers(element.render(), "@click=");
  assert.ok(trigger && menu, "the trigger's press, then the menu's");
  let prevented = 0;
  const preventDefault = () => void (prevented += 1);
  menu({ preventDefault, target: {} });
  assert.equal(prevented, 1, "the menu's padding or its empty row must not activate the label's trigger");
  menu({ preventDefault, target: new FakeInput() });
  assert.equal(prevented, 1, "the search field keeps its press, so a click into it still focuses and places the caret");
});

test("a custom row is selectable like an option, and its value comes back", () => {
  const heard: string[] = [];
  const element = picker({
    value: null,
    customOption: (query) => ({ value: query, label: query }),
    onChange: (value) => void heard.push(value),
  });
  const search = (element as unknown as { query: string });
  search.query = "feature/x";
  const drawn = markup(element.render());
  assert.match(drawn, /data-value=feature\/x/u, "the typed text is a row");
  (element as unknown as { pick(value: string): void }).pick("feature/x");
  assert.deepEqual(heard, ["feature/x"]);
});

test("a new SDK option fires onChange once even when its click bubbles after valuechange, while re-picking the chosen row still fires", () => {
  const heard: string[] = [];
  const element = picker({
    value: "pane:1",
    options: [
      { value: "pane:1", label: "Chat" },
      { value: "launch:diff", label: "Diff" },
    ],
    onChange: (value) => void heard.push(value),
  });
  const priv = element as unknown as {
    handleSdkOpenChange(event: Event): void;
    handleSdkValueChange(event: Event): void;
    handleSdkItemClick(event: { target: { closest(sel: string): { getAttribute(name: string): string } } }): void;
  };
  const clickTarget = (val: string) => ({
    target: { closest: () => ({ getAttribute: () => val }) },
    stopPropagation() {},
  });

  priv.handleSdkOpenChange(new CustomEvent("openchange", { detail: { value: true } }));
  priv.handleSdkValueChange(new CustomEvent("valuechange", { detail: { value: "launch:diff" } }));
  priv.handleSdkItemClick(clickTarget("launch:diff"));
  assert.deepEqual(heard, ["launch:diff"], "the bubbling click after valuechange does not launch a second view");

  priv.handleSdkOpenChange(new CustomEvent("openchange", { detail: { value: true } }));
  priv.handleSdkItemClick(clickTarget("launch:diff"));
  assert.deepEqual(heard, ["launch:diff", "launch:diff"], "re-opening and pressing the already-chosen row still picks it");
});
