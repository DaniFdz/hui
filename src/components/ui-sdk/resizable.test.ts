/**
 * `<hui-resizable-divider>` in Node: HUI's own divider every browser below the resizable floor — and every test here —
 * draws, the group the upgrade swaps in, the helpers it keeps as functions Node can call — the pane the handle controls,
 * the ratio a layout reports, and the pointers it holds as down until their dispatch is over — and the sheet rules that
 * keep the library's invisible parts out of the page's hit targets.
 *
 * The library itself never loads in Node, so nothing below asserts the library's internals: the shape HUI hands it, the
 * events it reports back as HUI's own, the `aria-controls` resolver and the write of it that only a committed render can
 * make are what is proven. The library shim has no DOM tree, so a test reads the template's parts and calls the handlers
 * bound to them, exactly as the slider's test does.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";

import { HuiResizableDivider, PointerHold, dividerControls, dividerRatio, paneElementId } from "./resizable.ts";
import { pendingDownloads } from "./loader.ts";
import { supportsUiSdkResizable } from "./support.ts";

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

/** Every value bound to a static part ending with `part`, such as `@layoutchange=` or `.splitRatio=`, in drawing order. */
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

/** The handler bound to `part`: the one place the rendered event is proven. */
function handler(value: unknown, part: string): (event: unknown) => void {
  const found = bound(value, part).filter((entry): entry is (event: unknown) => void => typeof entry === "function");
  assert.equal(found.length, 1, `one handler is bound to ${part}`);
  return found[0]!;
}

function divider(properties: Partial<HuiResizableDivider> = {}): HuiResizableDivider {
  const element = new HuiResizableDivider();
  Object.assign(element, properties);
  return element;
}

/** The upgraded branch, forced here: only a browser above the floor reaches it by itself, which Node is not. */
function upgraded(element: HuiResizableDivider): HuiResizableDivider {
  (element as unknown as { upgraded: boolean }).upgraded = true;
  return element;
}

/** The events an element dispatched while `act` ran. */
function dispatched(element: HuiResizableDivider, act: () => void): { type: string; detail: unknown }[] {
  const events: { type: string; detail: unknown }[] = [];
  const record = (event: Event) => events.push({ type: event.type, detail: (event as CustomEvent).detail });
  element.addEventListener("resize", record);
  element.addEventListener("resize-end", record);
  act();
  element.removeEventListener("resize", record);
  element.removeEventListener("resize-end", record);
  return events;
}

/** The event the library hands a HUI control: a layout in percent, and why it changed. */
const layoutEvent = (value: unknown, reason: string) => ({ detail: { value, reason } });

test("Node is below the resizable floor, so HUI's own divider is the divider", () => {
  assert.equal(supportsUiSdkResizable(), false, "the library must never load in a Node test");
  const fallback = flat(divider({ splitRatio: 0.62, minRatio: 0.2, maxRatio: 0.8, resizeExtent: 900, orientation: "horizontal", label: "Resize chat panes" }).render());
  assert.match(fallback, /<resizable-divider /u, "the fallback is the divider HUI shipped");
  assert.match(fallback, /data-testid="pane-divider"/u, "the separator keeps the test id the pane tests find it by");
  assert.doesNotMatch(fallback, /<ui-resizable/u, "no library part is drawn below the floor");
  assert.match(fallback, /splitRatio=0\.62/u);
  assert.match(fallback, /minRatio=0\.2/u);
  assert.match(fallback, /maxRatio=0\.8/u);
  assert.match(fallback, /resizeExtent=900/u);
  assert.match(fallback, /orientation=horizontal/u);
  assert.match(fallback, /label=Resize chat panes/u);
});

test("connecting below the floor never downloads the library's resizable entry", async () => {
  pendingDownloads.clear();
  const element = divider();
  // Lit's own update is the DOM render the Node shim cannot run, and below the floor this element draws the fallback
  // anyway: the gate is what this test drives, not the paint.
  (element as unknown as { scheduleUpdate: () => void }).scheduleUpdate = () => {};
  element.connectedCallback();
  // The first view arrives at once without an IntersectionObserver, which is the path this test drives.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pendingDownloads.has("resizable"), false, "a browser below the floor starts no download");
  assert.equal((element as unknown as { upgraded: boolean }).upgraded, false, "and the SDK path is never entered");
  element.disconnectedCallback();
  pendingDownloads.clear();
});

test("the group is the library's parts, sized from the split the caller holds", () => {
  const group = flat(upgraded(divider({ splitRatio: 0.25, resizeExtent: 800, minRatio: 0.2, maxRatio: 0.8, label: "Resize" })).render());
  assert.match(group, /<ui-resizable orientation=horizontal step="2" large-step="5"/u, "a vertical divider is a horizontal group stepping 2% and 5%");
  // 0.25 of 800px before, the rest after; the bounds are the caller's ratios, the after panel's the complement.
  assert.match(group, /id="hui-divider-\d+-before" default-size=200px min-size=20% max-size=80% aria-hidden="true"/u);
  assert.match(group, /id="hui-divider-\d+-after" default-size=600px min-size=20% max-size=80% aria-hidden="true"/u);
  assert.match(group, /<ui-resizable-handle data-testid="pane-divider" aria-label=Resize>/u, "the handle is the separator the tests and a screen reader find");
});

test("a row divider is the library's vertical group, and its panels' shares are the pair's", () => {
  const group = flat(upgraded(divider({ splitRatio: 0.5, resizeExtent: 400, minRatio: 0.3, maxRatio: 0.7, orientation: "horizontal" })).render());
  assert.match(group, /<ui-resizable orientation=vertical/u, "a horizontal divider stacks the group");
  // The after panel is the complement: at worst 1 - maxRatio, at best 1 - minRatio.
  assert.match(group, /-after" default-size=200px min-size=30% max-size=70%/u);
});

test("the handle's aria-controls is the real pane while the page holds it, and nothing when it does not", () => {
  const existing = (id: string) => id === paneElementId("p4");
  assert.equal(dividerControls("p4", existing), "hui-pane-p4", "the handle points at the pane before it");
  assert.equal(dividerControls("p9", existing), undefined, "a pane the page no longer holds leaves nothing to point at");
  assert.equal(dividerControls(undefined, existing), undefined, "a divider the caller gave no pane writes no attribute");
  assert.equal(paneElementId("p1"), "hui-pane-p1", "the pane's cell id is the one the multiplexer writes");
});

test("HUI's own divider names the same pane, so the contract is the same whichever path is drawn", () => {
  const element = divider({ splitRatio: 0.4, beforePaneId: "p2" });
  // The page's own lookup, handed to the element as its document: Node has no `getElementById` to ask.
  Object.defineProperty(element, "ownerDocument", { value: { getElementById: (id: string) => (id === paneElementId("p2") ? { id } : null) } });
  assert.deepEqual(bound(element.render(), "aria-controls="), ["hui-pane-p2"], "the fallback's separator controls the pane before it");
  const gone = divider({ splitRatio: 0.4, beforePaneId: "p9" });
  Object.defineProperty(gone, "ownerDocument", { value: { getElementById: (id: string) => (id === paneElementId("p2") ? { id } : null) } });
  assert.equal(typeof bound(gone.render(), "aria-controls=")[0], "symbol", "a pane the page does not hold binds Lit's `nothing`, which writes no attribute");
});

/** The fallback `<resizable-divider>` `updated()` finds, as the Node shim's tree: a child that remembers one attribute. */
function withFallback(element: HuiResizableDivider): { getAttribute: (name: string) => string | null; isConnected: boolean } {
  const attributes = new Map<string, string>();
  const separator = {
    isConnected: true,
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
  };
  (element as unknown as { querySelector: (selector: string) => unknown }).querySelector = (selector: string) =>
    selector === "resizable-divider" ? separator : null;
  return separator;
}

/** The host's style, which the Node shim does not have: only the custom properties `#measure()` writes. */
function withStyle(element: HuiResizableDivider): void {
  (element as unknown as { style: unknown }).style = { getPropertyValue: () => "", setProperty: () => undefined };
}

test("the fallback's separator names its pane after every commit, and drops an id the page no longer holds", () => {
  // The attribute follows the live page, never the template that describes it: `updated()` writes it once this commit
  // has landed, so the cell is looked up in the page as the operator now has it.
  const element = divider({ splitRatio: 0.4, beforePaneId: "p2" });
  const page = new Set([paneElementId("p2")]);
  Object.defineProperty(element, "ownerDocument", { value: { getElementById: (id: string) => (page.has(id) ? { id } : null) } });
  withStyle(element);
  const separator = withFallback(element);
  (element as unknown as { updated(): void }).updated();
  assert.equal(separator.getAttribute("aria-controls"), "hui-pane-p2", "the committed fallback controls the pane drawn before it");
  // A pane the page no longer holds takes the attribute with it, exactly as the library's handle is treated.
  page.clear();
  (element as unknown as { updated(): void }).updated();
  assert.equal(separator.getAttribute("aria-controls"), null);
  // A separator that already left the page is never written: the caller may have discarded this divider's whole tree.
  page.add(paneElementId("p2"));
  separator.isConnected = false;
  (element as unknown as { updated(): void }).updated();
  assert.equal(separator.getAttribute("aria-controls"), null);
});

test("a lift counts only after the dispatch it arrives in, so a swap never lands inside a drag's own pointerup", () => {
  // The hold's own timer is the task that ends the dispatch, so the test drives that task rather than waiting for it.
  vi.useFakeTimers();
  try {
    const hold = new PointerHold();
    let lifts = 0;
    // The fallback's `finish` is a later window listener of the same `pointerup`: a swap before it would drop its turn.
    hold.down(7);
    hold.up(7, () => { lifts += 1; });
    assert.equal(hold.size, 1, "the pointer is still down for the rest of the dispatch");
    assert.equal(lifts, 0, "and nothing is handed the lift until that dispatch is over");
    vi.advanceTimersByTime(0);
    assert.equal(hold.size, 0, "a task later the pointer is finally up");
    assert.equal(lifts, 1, "and a deferred upgrade may start there");
    // A second pointer down keeps the divider from being replaced under it.
    hold.down(8);
    hold.down(9);
    hold.up(8, () => { lifts += 1; });
    vi.advanceTimersByTime(0);
    assert.equal(hold.size, 1, "the finger still down is still counted");
    assert.equal(lifts, 1, "and the lift is not reported yet");
    hold.up(9, () => { lifts += 1; });
    vi.advanceTimersByTime(0);
    assert.equal(lifts, 2, "the last pointer up is the lift");
    // A pointer this control never counted, and a discarded control's pointers, hand nothing over.
    hold.up(10, () => { lifts += 1; });
    vi.advanceTimersByTime(0);
    assert.equal(lifts, 2);
    hold.down(11);
    hold.clear();
    assert.equal(hold.size, 0, "a control that left the page forgets the pointers it was counting");
  } finally {
    vi.useRealTimers();
  }
});

test("a press the page never saw lift keeps its pointer down, so no swap lands under it", () => {
  vi.useFakeTimers();
  try {
    const hold = new PointerHold();
    let lifts = 0;
    // A lift is scheduled and the same pointer presses again before its task runs: the page lost the first `pointerup`,
    // and the timer that lift left behind must not drop the press that came after it.
    hold.down(1);
    hold.up(1, () => { lifts += 1; });
    hold.down(1);
    vi.advanceTimersByTime(0);
    assert.equal(hold.size, 1, "the second press is still down");
    assert.equal(lifts, 0, "and the lift scheduled before it was cancelled, not delivered");
    hold.up(1, () => { lifts += 1; });
    vi.advanceTimersByTime(0);
    assert.equal(hold.size, 0, "the press that really lifted is up a task later");
    assert.equal(lifts, 1);
  } finally {
    vi.useRealTimers();
  }
});

test("a window blur is a lost pointer: the hold is cleared and its pending lift never lands", () => {
  vi.useFakeTimers();
  try {
    // The hold's own rule, which the element's window `blur` listener calls: a cleared hold delivers no lift, so a
    // `pointerup` the page never delivered cannot pin the divider down for the rest of the session.
    const hold = new PointerHold();
    let lifts = 0;
    hold.down(3);
    hold.up(3, () => { lifts += 1; });
    hold.clear();
    vi.advanceTimersByTime(0);
    assert.equal(hold.size, 0, "the pointer is not held any more");
    assert.equal(lifts, 0, "and the lift the missed pointerup scheduled never lands");
    // The element listens for the window blur that ends the fallback's own drag, and stops listening when it leaves.
    const listeners = new Set<string>();
    const element = divider();
    Object.defineProperty(element, "ownerDocument", { value: { defaultView: {
      addEventListener: (type: string) => listeners.add(type),
      removeEventListener: (type: string) => listeners.delete(type),
    } } });
    (element as unknown as { scheduleUpdate: () => void }).scheduleUpdate = () => {};
    element.connectedCallback();
    assert.equal(listeners.has("blur"), true, "a window that loses the focus drops the pointers it was holding");
    element.disconnectedCallback();
    assert.equal(listeners.has("blur"), false, "and a divider that left the page listens for nothing");
  } finally {
    vi.useRealTimers();
  }
});

test("the group and its panels are painted nothing and hit nothing, and the handle takes both back", () => {
  // This sheet is a boundary a browser's own node lookup reads: `DOM.getNodeForLocation` with `ignorePointerEventsNone`
  // skips `pointer-events: none` but not `visibility: hidden`, which is how an invisible panel came to be reported as
  // covering a control inside a split pane. The wrapper's own six pixels start nothing once the group is drawn, so the
  // strip a row divider lays over the column divider before it belongs to the column.
  const styles = readFileSync(new URL("../../styles/ui-sdk-controls.css", import.meta.url), "utf8");
  assert.match(styles, /hui-resizable-divider:has\(> ui-resizable\)\s*\{\s*pointer-events: none;\s*\}/u,
    "the wrapper takes no press where its handle gives way to a column divider");
  assert.match(styles, /hui-resizable-divider > ui-resizable,\s*hui-resizable-divider > ui-resizable > ui-resizable-panel\s*\{\s*visibility: hidden;\s*pointer-events: none;\s*\}/u,
    "the group and its panels are neither drawn nor hit, for a lookup that ignores pointer-events too");
  assert.match(styles, /hui-resizable-divider ui-resizable-handle\s*\{\s*position: absolute;\s*visibility: visible;\s*pointer-events: auto;/u,
    "and the handle is the one part the page draws and the pointer hits");
});

test("the library's layout is the before pane's share, narrowed to the range HUI holds", () => {
  assert.equal(dividerRatio([52, 48], 0.15, 0.85), 0.52);
  assert.equal(dividerRatio([2, 98], 0.15, 0.85), 0.15, "a ratio below the minimum is the minimum");
  assert.equal(dividerRatio([99, 1], 0.15, 0.85), 0.85, "and above the maximum, the maximum");
  assert.equal(dividerRatio([Number.NaN, 100], 0.15, 0.85), undefined);
  assert.equal(dividerRatio([], 0.15, 0.85), undefined);
  assert.equal(dividerRatio(undefined, 0.15, 0.85), undefined);
});

test("a layout the library reports is HUI's resize, and only a drag or a key commits it", () => {
  const element = upgraded(divider({ minRatio: 0.2, maxRatio: 0.8 }));
  const rendered = element.render();
  const change = handler(rendered, "@layoutchange=");
  const commit = handler(rendered, "@layoutcommit=");
  assert.deepEqual(dispatched(element, () => {
    change(layoutEvent([60, 40], "drag"));
    commit(layoutEvent([60, 40], "drag"));
  }), [{ type: "resize", detail: { splitRatio: 0.6 } }, { type: "resize-end", detail: { splitRatio: 0.6 } }]);
  // HUI's own write of the split is already on screen, and a fitted layout is not an interaction to persist.
  assert.deepEqual(dispatched(element, () => {
    change(layoutEvent([70, 30], "imperative"));
    change(layoutEvent([70, 30], "resize"));
    commit(layoutEvent([70, 30], "resize"));
    commit(layoutEvent([70, 30], "imperative"));
  }), [{ type: "resize", detail: { splitRatio: 0.7 } }], "one fitted layout is one live report, never a commit");
});
