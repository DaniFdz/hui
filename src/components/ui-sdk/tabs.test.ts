/**
 * `<hui-tabs>` in Node: the fallback strip every browser below the form-associated-custom-elements floor — and every
 * test here — draws, the markup it hands the library once the tabs entry has landed, and the one event both paths report.
 * The library itself never loads in Node, so nothing below asserts its internals; the shape HUI hands it, the values and
 * handlers it binds and the tab each key picks are what is proven.
 *
 * The floor is answered the way `loader.test.ts` answers it — by defining the globals `support.ts` probes — so the real
 * check runs, and the library's entry is a stub in the registry: its own definitions need a DOM no Node test has.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test, vi } from "vitest";

import { applyTabAttributes, HuiTabs, type HuiTab } from "./tabs.ts";
import { ENTRIES, loadTabs, pendingDownloads } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, in order. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  // Lit's own "draw nothing": a symbol, which an empty attribute or a removed part is bound to.
  if (typeof value === "symbol") return "";
  if (typeof value !== "object" || value === null) return value === null || value === undefined || value === false ? "" : String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  // A directive renders what it was given, such as the tab box's attribute map.
  return template.values ? markup(template.values) : "";
}

/** Every value bound to a static part ending with `part`, such as `@click=` or `.value=`, in drawing order. */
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

/** The two tabs of a Working pane's strip, in the shape `components/work-pane.ts` hands over. */
const TABS: HuiTab[] = [
  {
    value: "terminal",
    label: "Terminal 1",
    icon: "icon",
    boxClass: "work-pane__tab work-pane__tab--active",
    boxAttributes: { "data-key": "terminal" },
    buttonClass: "work-pane__tab-select",
    labelClass: "work-pane__tab-label",
    closeClass: "work-pane__tab-close",
    tooltip: "Terminal 1",
    shortcut: "Delete",
    closeLabel: "Close Terminal 1",
    draggable: true,
    onClose: () => {},
  },
  {
    value: "files",
    label: "Files",
    icon: "icon",
    boxClass: "work-pane__tab ",
    boxAttributes: { "data-key": "files" },
    buttonClass: "work-pane__tab-select",
    labelClass: "work-pane__tab-label",
    closeClass: "work-pane__tab-close",
    tooltip: "Files",
    shortcut: "Delete",
    closeLabel: "Close Files",
    draggable: true,
    onClose: () => {},
  },
];

function strip(properties: Partial<HuiTabs> = {}): HuiTabs {
  const element = new HuiTabs();
  Object.assign(element, { label: "Work views", value: "terminal", tabs: TABS, ...properties });
  return element;
}

/** The library's branch, forced by a test: only a browser above the floor reaches it by itself, which Node is not. */
function upgraded(element: HuiTabs): HuiTabs {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/**
 * Lit's own step after a render, run on its own: the shim draws no DOM, so a test hands it the update it would have run
 * and reads what the element writes on itself.
 */
function rendered(element: HuiTabs): HuiTabs {
  (element as unknown as { updated: () => void }).updated();
  return element;
}

/** The platform `support.ts` asks for, which Node does not have: form-associated custom elements and `:has()`. */
function aboveTheFloor(): void {
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("ElementInternals", class { setFormValue(): void {} });
  // The one selector `support.ts` probes, so this stub is the floor check's own question answered "yes".
  vi.stubGlobal("CSS", { supports: (condition: string) => condition === "selector(:has(*))" });
}

/** The tabs entry, replaced by a download that lands at once: the library's own elements need a DOM. */
function withoutTheLibrary(): void {
  ENTRIES.tabs = async () => ({ entry: "tabs" });
  pendingDownloads.clear();
}

const shippedTabs = ENTRIES.tabs;

afterEach(() => {
  ENTRIES.tabs = shippedTabs;
  pendingDownloads.clear();
  vi.unstubAllGlobals();
});

/** A keydown as the strip hears it: the key, the chord, whether it was answered and whether it was stopped. */
function key(name: string, chord: Partial<KeyboardEvent> = {}): KeyboardEvent {
  const event = {
    key: name,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    defaultPrevented: false,
    preventDefault: () => { event.defaultPrevented = true; },
    ...chord,
  };
  return event as unknown as KeyboardEvent;
}

/** The tab values the strip reported while `act` ran. */
function picks(element: HuiTabs, act: () => void): string[] {
  const values: string[] = [];
  const record = (event: Event) => values.push((event as CustomEvent<{ value: string }>).detail.value);
  element.addEventListener("hui-tab-select", record);
  act();
  element.removeEventListener("hui-tab-select", record);
  return values;
}

test("the loader's tabs entry is the one a strip asks for, once", async () => {
  assert.equal(typeof ENTRIES.tabs, "function", "the loader registers a tabs entry");
  const calls: string[] = [];
  withoutTheLibrary();
  ENTRIES.tabs = async () => { calls.push("tabs"); return { entry: "tabs" }; };
  // The real floor check, never a stub of it: Node has no form-associated custom elements, so nothing is downloaded.
  assert.equal(supportsUiSdkControls(), false);
  await loadTabs();
  assert.deepEqual(calls, [], "a browser below the floor downloads no entry");

  aboveTheFloor();
  assert.equal(supportsUiSdkControls(), true, "the real floor check answers true above the stubs");
  const first = loadTabs();
  assert.equal(loadTabs(), first, "two strips that upgrade together share one download");
  assert.deepEqual(await first, { entry: "tabs" });
  assert.deepEqual(calls, ["tabs"], "one download for the entry, never one per strip");
});

test("HUI's strip is one tab per view, with the selected one holding the only tab stop", () => {
  const native = markup(strip().render());
  assert.equal(native.match(/role="tab"/gu)?.length, 2, "one tab control per view");
  assert.match(native, /aria-selected=true[^>]*tabindex=0/u, "the selected tab is the tab stop");
  assert.match(native, /aria-selected=false[^>]*tabindex=-1/u, "and the others are reachable with the arrows only");
  assert.doesNotMatch(native, /ui-tabs/u, "nothing of the library is drawn before it loads");
  // The surfaces' own markup is what the fallback keeps: the box class says which tab shows, and the controls keep the
  // classes their sheets find.
  assert.match(native, /class=work-pane__tab work-pane__tab--active /u);
  assert.match(native, /class=work-pane__tab-select/u);
  assert.match(native, /class=work-pane__tab-label>Terminal 1</u);
  assert.match(native, /class=work-pane__tab-close tabindex="-1" aria-label=Close Terminal 1/u);
  assert.match(native, /data-hui-tooltip=Terminal 1/u, "the tab's own tooltip, on the control that selects it");
  assert.match(native, /aria-keyshortcuts=Delete/u, "the surface's action keys, which the strip does not answer");
  assert.match(native, /data-hui-tooltip="Close tab"/u, "and the close button's");

  // A surface that names its control or points at its panel keeps both: the library writes neither on the fallback.
  const pointed = markup(strip({
    tabs: [{ value: "diff", label: "Diff", buttonId: "work-tab-diff", controls: "work-view-diff", onClose: () => {} }],
  }).render());
  assert.match(pointed, /id=work-tab-diff role="tab"/u);
  assert.match(pointed, /aria-controls=work-view-diff/u);
});

test("the fallback's boxes carry the surface's own handle on each tab, which is how a drop finds it", () => {
  // The attribute map is a directive: what it writes is the whole set, so a name a tab no longer holds is removed.
  const written = new Map<string, string>();
  const element = {
    getAttribute: (name: string) => written.get(name) ?? null,
    setAttribute: (name: string, value: string) => void written.set(name, value),
    removeAttribute: (name: string) => void written.delete(name),
  };
  let state = applyTabAttributes(element as unknown as Element, { "data-key": "files", "data-testid": "tab" });
  assert.deepEqual([...written], [["data-key", "files"], ["data-testid", "tab"]]);
  state = applyTabAttributes(element as unknown as Element, { "data-key": "diff" }, state);
  assert.deepEqual([...written], [["data-key", "diff"]], "a name the tab leaves out is dropped");
});

test("arrows, Home, End, Enter and Space pick a tab and report it; a chord is the surface's", () => {
  const element = strip();
  const keys = handlers(element.render(), "@keydown=");
  assert.equal(keys.length, 2, "one handler per tab");

  assert.deepEqual(picks(element, () => keys[0]?.(key("ArrowRight"))), ["files"], "the right arrow picks the next tab");
  assert.deepEqual(picks(element, () => keys[1]?.(key("ArrowRight"))), ["terminal"], "and wraps around the end");
  assert.deepEqual(picks(element, () => keys[0]?.(key("ArrowLeft"))), ["files"], "the left arrow wraps to the last tab");
  assert.deepEqual(picks(element, () => keys[1]?.(key("Home"))), ["terminal"], "Home is the first tab");
  assert.deepEqual(picks(element, () => keys[0]?.(key("End"))), ["files"], "End is the last one");
  assert.deepEqual(picks(element, () => keys[0]?.(key("Enter"))), ["terminal"], "Enter picks the tab it is on");
  assert.deepEqual(picks(element, () => keys[1]?.(key(" "))), ["files"], "and so does Space");

  for (const chord of [{ altKey: true, shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
    const event = key("ArrowRight", chord);
    assert.deepEqual(picks(element, () => keys[0]?.(event)), [], "a chord belongs to the surface, which reorders with it");
    assert.equal(event.defaultPrevented, false, "and the press is left for it");
  }
  // A press something nearer already answered (`defaultPrevented`) is not the strip's either.
  assert.deepEqual(picks(element, () => keys[0]?.(key("ArrowRight", { defaultPrevented: true }))), []);
  // A key the strip has no use for changes nothing at all.
  const ignored = key("a");
  assert.deepEqual(picks(element, () => keys[0]?.(ignored)), []);
  assert.equal(ignored.defaultPrevented, false, "and it is left for what the surface does with it");
});

test("the close button closes its tab, stops the press there and never selects", () => {
  const closed: string[] = [];
  const element = strip({ tabs: TABS.map((tab) => ({ ...tab, onClose: (value: string) => void closed.push(value) })) });
  const clicks = handlers(element.render(), "@click=");
  assert.equal(clicks.length, 4, "a select control and a close button per tab");
  const press = { stopped: false, stopPropagation() { this.stopped = true; } };
  assert.deepEqual(picks(element, () => clicks[1]?.(press)), [], "closing is not a selection");
  assert.deepEqual(closed, ["terminal"], "the tab's own close handler runs, with its value");
  assert.equal(press.stopped, true, "and the press does not reach whatever holds the tab box");
  assert.deepEqual(picks(element, () => clicks[3]?.(press)), []);
  assert.deepEqual(closed, ["terminal", "files"], "each tab has its own close button");
  assert.deepEqual(picks(element, () => clicks[0]?.({})), ["terminal"], "while the select control still reports its tab");
});

test("the library's strip draws the same tabs as its parts, and the close button comes after the select control", () => {
  const sdk = markup(upgraded(strip({ rootId: "work-tabs" })).render());
  assert.match(sdk, /<ui-tabs id=work-tabs/u, "the root names itself for a panel drawn outside the strip");
  assert.match(sdk, /<ui-tabs-list aria-label=Work views>/u, "the list carries the name the host's tablist wore");
  assert.equal(sdk.match(/<ui-tabs-tab value=/gu)?.length, 2, "one tab part per view");
  assert.match(sdk, /<ui-tabs-tab value=terminal\s+class=work-pane__tab work-pane__tab--active /u, "with the surface's own box class");
  assert.match(sdk, /<ui-tabs-tab value=terminal[^>]*\sdraggable=true/u, "a draggable tab stays draggable, so its surface still drags it");
  // The library owns the roles, the ids, the tab stop and the selection state: none of them is written here.
  assert.doesNotMatch(sdk, /role="tab"|aria-selected|tabindex="0"|aria-controls/u);
  // The library binds the first button inside a tab, so the tab's own control comes first and the close button, which
  // must not take a press meant for the tab, is the wrapper's second child.
  const at = sdk.indexOf("<ui-tabs-tab value=terminal");
  const tab = sdk.slice(at, sdk.indexOf("</ui-tabs-tab>", at));
  const select = tab.indexOf("<button");
  const close = tab.indexOf("<button", select + 1);
  assert.ok(select >= 0 && close > select, "the tab wraps its own button and then the close button");
  assert.match(tab.slice(select, close), /class=work-pane__tab-select[\s\S]*aria-keyshortcuts=Delete\s*>icon<span class=work-pane__tab-label>Terminal 1<\/span><\/button>/u,
    "the first button is the tab's own, with its icon, its label, its tooltip and the surface's keys");
  assert.match(tab.slice(close), /^<button type="button" class=work-pane__tab-close tabindex="-1" aria-label=Close Terminal 1/u);

  // The root takes no id unless its caller names one: a strip whose panels live inside it needs none.
  assert.equal(typeof bound(upgraded(strip()).render(), "id=")[0], "symbol", "an unnamed root lets the library pick its id");
});

test("the library's own selection is forwarded as this strip's event", () => {
  const element = upgraded(strip());
  const [valuechange] = handlers(element.render(), "@valuechange=");
  assert.equal(typeof valuechange, "function");
  assert.deepEqual(picks(element, () => valuechange?.({ detail: { value: "files" } })), ["files"]);
  // Nothing is selected here: an empty report is not a tab.
  assert.deepEqual(picks(element, () => valuechange?.({ detail: { value: null } })), []);
});

test("the host is the tablist until the library draws one", () => {
  const element = rendered(strip());
  assert.equal(element.getAttribute("role"), "tablist", "the fallback's boxes are a tablist, as the surface's div was");
  // The caller writes the strip's name as the host's own `aria-label`, which is the property the library's list reads.
  assert.equal(HuiTabs.elementProperties.get("label")?.attribute, "aria-label", "the name the caller writes is the strip's label");
  rendered(upgraded(element));
  assert.equal(element.getAttribute("role"), null, "the library's list is the tablist once it is there");
});

test("a strip that leaves the page before its entry lands keeps HUI's own markup", async () => {
  aboveTheFloor();
  withoutTheLibrary();
  const element = strip();
  // The shim has no DOM tree to draw into, so the update the connect schedules is dropped: the upgrade's own order is
  // what this test proves.
  (element as unknown as { scheduleUpdate: () => void }).scheduleUpdate = () => {};
  element.connectedCallback();
  const downloading = loadTabs();
  element.disconnectedCallback();
  await downloading;
  await Promise.resolve();
  assert.equal((element as unknown as { upgraded: boolean }).upgraded, false, "a discarded strip never swaps late");
});

test("the strip draws the library only through the loader, never in a static import", () => {
  const source = readFileSync(new URL("./tabs.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /(?:^|[\s;])(?:import|export)\s*(?:[^;]*?\bfrom\s*)?["'`]@ui-sdk\//mu, "the library is downloaded at the point of use");
  assert.match(source, /import \{ loadTabs \} from "\.\/loader\.ts";/u, "the entry comes from the one module allowed to import the library");
});
