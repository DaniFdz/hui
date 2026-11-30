/**
 * The upgrade both HUI controls run, in Node: the entry is downloaded, and only then is the focus read and the swap
 * drawn — the order that keeps a keyboard operator's focus across the swap.
 *
 * The DOM here is the minimum that order needs: a control whose native range or fields exist only once the download has
 * landed, and a document whose active element is one of them. A read before the download would find nothing, which is
 * exactly what the old order did, so this file fails if the two are put back in that order. The floor and the entries
 * are mocked: Node has neither the browser's form association nor the DOM the library is written for.
 */
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

/** What the download and the native controls share: the native control exists once the entry has landed. */
const stage = vi.hoisted(() => ({ drawn: false }));

vi.mock("./support.ts", () => ({ supportsUiSdkControls: () => true }));
vi.mock("./loader.ts", () => ({
  loadSlider: async () => { stage.drawn = true; },
  loadDatePicker: async () => { stage.drawn = true; },
}));

const { HuiSlider } = await import("./slider.ts");
const { HuiDateRange } = await import("./date-range.ts");

beforeEach(() => {
  stage.drawn = false;
});

/** One element that can take the focus, and the options it was given. */
type Focusable = { focus: (options?: FocusOptions) => void; focused: (FocusOptions | undefined)[] };

function focusable(): Focusable {
  const focused: (FocusOptions | undefined)[] = [];
  return { focused, focus: (options?: FocusOptions) => void focused.push(options) };
}

/**
 * A control with Lit's render replaced by nothing: the shim has no DOM tree, so the update is never drawn and the
 * elements it would have drawn are handed over by the test instead.
 */
function withoutRender<T extends object>(element: T): T {
  (element as unknown as { scheduleUpdate: () => void }).scheduleUpdate = () => {};
  return element;
}

test("the slider reads the focus after the download and puts it on the range the swap drew", async () => {
  const swapped = focusable();
  const replaced = focusable();
  const element = withoutRender(new HuiSlider());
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
  await vi.waitFor(() => assert.deepEqual(swapped.focused, [{ preventScroll: true }], "the new range takes the focus back"));
  assert.deepEqual(replaced.focused, [], "the range that was replaced never takes it");
  assert.equal(host.upgraded, true);
});

test("the date range reads the focused field after the download and restores that same end", async () => {
  const from = focusable();
  const to = focusable();
  const sdkFrom = focusable();
  const sdkTo = focusable();
  const element = withoutRender(new HuiDateRange());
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
  await vi.waitFor(() => assert.deepEqual(sdkTo.focused, [{ preventScroll: true }], "the same end takes the focus back"));
  assert.deepEqual(sdkFrom.focused, [], "the other end is not the one that was focused");
  assert.deepEqual([from.focused, to.focused], [[], []], "the fields that were replaced never take it");
});
