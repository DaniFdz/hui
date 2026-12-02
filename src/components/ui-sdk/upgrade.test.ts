/**
 * The upgrade HUI's controls run — seven controls, all waiting on `onFirstView`, of which this file proves the slider, the
 * date range, the switch and the progress bar: the entry is downloaded, and only then is the focus read and the swap drawn
 * and given the focus back — the order that keeps a keyboard operator's focus across the swap. The date, time and colour
 * fields prove the same two orders of their own upgrade in `date-field.test.ts`, `time-field.test.ts` and
 * `color-field.test.ts`, each with a render its test resolves, so a restore put before the `updateComplete` await fails
 * there too. The progress bar is the one entry with no focus to keep — nothing in it takes one — so its test here proves
 * only that the swap comes after the download.
 *
 * The DOM here is the minimum that order needs: a control whose native range or fields exist only once the download has
 * landed, a document whose active element is one of them, and a render the test draws itself. A read before the download
 * would find nothing, which is exactly what the old order did, so this file fails if the two are put back in that order;
 * a restore before the swap's render would put the focus on an element the page does not hold yet, so this file fails if
 * that is put back before the `updateComplete` await too. The floor and the entries are mocked: Node has neither the
 * browser's form association nor the DOM the library is written for.
 */
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

/** What the download and the native controls share: the native control exists once the entry has landed. */
const stage = vi.hoisted(() => ({ drawn: false }));

vi.mock("./support.ts", () => ({ supportsUiSdkControls: () => true }));
vi.mock("./loader.ts", () => ({
  loadSlider: async () => { stage.drawn = true; },
  loadSwitch: async () => { stage.drawn = true; },
  loadDatePicker: async () => { stage.drawn = true; },
  loadProgress: async () => { stage.drawn = true; },
}));

const { HuiSlider } = await import("./slider.ts");
const { HuiSwitch } = await import("./switch.ts");
const { HuiDateRange } = await import("./date-range.ts");
const { HuiProgress } = await import("./progress.ts");

beforeEach(() => {
  stage.drawn = false;
});

/** The static text a Lit render writes, without a DOM: enough to see which path's tags a control drew. */
function tags(value: unknown): string {
  return (value as { strings?: readonly string[] }).strings?.join("") ?? "";
}

/** One element that can take the focus, and the options it was given. */
type Focusable = { focus: (options?: FocusOptions) => void; focused: (FocusOptions | undefined)[] };

function focusable(): Focusable {
  const focused: (FocusOptions | undefined)[] = [];
  return { focused, focus: (options?: FocusOptions) => void focused.push(options) };
}

/**
 * The render a swap waits for. The shim has no DOM tree, so Lit would resolve `updateComplete` at once and a restore put
 * before that await would look the same as one put after it. This hands the test both: the swap's own update promise,
 * which only the test resolves, and the moment it does. What ran before that moment ran before the render, which is what
 * a restore must not do — the SDK element it reaches exists only once that render is drawn.
 */
function renderGate(): { drawn: Promise<boolean>; draw: () => void } {
  let draw!: () => void;
  const drawn = new Promise<boolean>((resolve) => { draw = () => resolve(true); });
  return { drawn, draw };
}

/** A control with Lit's render replaced by nothing: the shim has no DOM tree, so the elements the swap would have drawn
 * are handed over by the test instead, and its update is the gate's. */
function withoutRender<T extends object>(element: T, render: { drawn: Promise<boolean> }): T {
  (element as unknown as { scheduleUpdate: () => void }).scheduleUpdate = () => {};
  Object.defineProperty(element, "updateComplete", { configurable: true, get: () => render.drawn });
  return element;
}

test("the slider reads the focus after the download and puts it on the range the swap drew", async () => {
  const swapped = focusable();
  const replaced = focusable();
  const render = renderGate();
  const element = withoutRender(new HuiSlider(), render);
  const host = element as unknown as {
    querySelector: (selector: string) => unknown;
    ownerDocument: { activeElement: unknown };
    contains: (node: unknown) => boolean;
    upgraded: boolean;
  };
  // The native range exists once Lit has drawn it — after the download — and the operator's focus is in it. After the
  // swap the same query reaches the range inside the SDK's thumb, which is where the focus has to go back.
  host.querySelector = () => (host.upgraded ? swapped : stage.drawn ? replaced : null);
  Object.defineProperty(host, "ownerDocument", { get: () => ({ activeElement: stage.drawn ? replaced : null }) });
  host.contains = (node: unknown) => node === replaced;

  element.connectedCallback();
  await vi.waitFor(() => assert.equal(host.upgraded, true, "the swap asks the page for its render"));
  assert.deepEqual(swapped.focused, [], "the focus is not put back before the render that draws the element it goes to");
  render.draw();
  await vi.waitFor(() => assert.deepEqual(swapped.focused, [{ preventScroll: true }], "the new range takes the focus back"));
  assert.deepEqual(replaced.focused, [], "the range that was replaced never takes it");
});

test("the switch reads the focus after the download and puts it on the box the swap drew", async () => {
  const swapped = focusable();
  const replaced = focusable();
  const render = renderGate();
  const element = withoutRender(new HuiSwitch(), render);
  const host = element as unknown as {
    querySelector: (selector: string) => unknown;
    ownerDocument: { activeElement: unknown };
    contains: (node: unknown) => boolean;
    upgraded: boolean;
  };
  // The native checkbox exists once Lit has drawn it — after the download — and the operator's focus is in it. After the
  // swap the same query reaches the library's root, which is where the focus has to go back.
  host.querySelector = () => (host.upgraded ? swapped : stage.drawn ? replaced : null);
  Object.defineProperty(host, "ownerDocument", { get: () => ({ activeElement: stage.drawn ? replaced : null }) });
  host.contains = (node: unknown) => node === replaced;

  element.connectedCallback();
  await vi.waitFor(() => assert.equal(host.upgraded, true, "the swap asks the page for its render"));
  assert.deepEqual(swapped.focused, [], "the focus is not put back before the render that draws the box it goes to");
  render.draw();
  await vi.waitFor(() => assert.deepEqual(swapped.focused, [{ preventScroll: true }], "the new box takes the focus back"));
  assert.deepEqual(replaced.focused, [], "the checkbox that was replaced never takes it");
});

test("the progress bar draws HUI's own track until the download lands, and the library's parts after it", async () => {
  // The shim has no DOM tree, so the render is neutralised as it is for the focus tests: this test reads the upgrade's
  // order, and the templates both paths return, never a drawn page.
  const element = withoutRender(new HuiProgress(), renderGate());
  const host = element as unknown as { upgraded: boolean };
  assert.match(tags(element.render()), /hui-progress__track/u, "HUI's track is the bar before anything is downloaded");
  assert.equal(stage.drawn, false, "nothing is downloaded for a bar no page has drawn yet");

  element.connectedCallback();
  // The entry is asked for on connect, and the swap has not happened: an upgrade that did not await the download would
  // already be the library's here. A bar has no focus to read or restore, so the order that matters is only this one.
  assert.equal(stage.drawn, true, "a bar on screen downloads its entry");
  assert.equal(host.upgraded, false, "the swap waits for that download");
  await vi.waitFor(() => assert.equal(host.upgraded, true, "the library's parts replace HUI's track once it lands"));
  assert.match(tags(element.render()), /<ui-progress/u, "the swapped bar is the library's");
  assert.doesNotMatch(tags(element.render()), /hui-progress__track/u, "HUI's own track is gone");

  element.disconnectedCallback();
  assert.match(tags(element.render()), /<ui-progress/u, "a discarded bar keeps the path it upgraded to");
});

test("the date range reads the focused field after the download and restores that same end", async () => {
  const from = focusable();
  const to = focusable();
  const sdkFrom = focusable();
  const sdkTo = focusable();
  const render = renderGate();
  const element = withoutRender(new HuiDateRange(), render);
  const host = element as unknown as {
    querySelectorAll: (selector: string) => unknown[];
    ownerDocument: { activeElement: unknown };
    upgraded: boolean;
  };
  // The two native fields are drawn after the download, and the operator was tabbing in the second one.
  host.querySelectorAll = (selector: string) => {
    if (selector === "input") return stage.drawn ? [from, to] : [];
    return selector === "ui-date-picker-input input" ? [sdkFrom, sdkTo] : [];
  };
  Object.defineProperty(host, "ownerDocument", { get: () => ({ activeElement: stage.drawn ? to : null }) });

  element.connectedCallback();
  await vi.waitFor(() => assert.equal(host.upgraded, true, "the swap asks the page for its render"));
  assert.deepEqual(sdkTo.focused, [], "the focus is not put back before the render that draws the fields it goes to");
  render.draw();
  await vi.waitFor(() => assert.deepEqual(sdkTo.focused, [{ preventScroll: true }], "the same end takes the focus back"));
  assert.deepEqual(sdkFrom.focused, [], "the other end is not the one that was focused");
  assert.deepEqual([from.focused, to.focused], [[], []], "the fields that were replaced never take it");
});
