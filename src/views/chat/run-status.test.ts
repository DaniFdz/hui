/**
 * The Run status panel's two overlays: the box a page draws, the entry's one download at the operator's first press, and
 * the points HUI's fold draws between on either path — below the overlay floor and after an entry that never arrived.
 *
 * The view's markup is a Lit template and the morph is measured boxes and animations: neither is a Node fact, and the
 * browser check covers them. What is proven here is the seam either side of them, with its floor and its entry injected,
 * so a test never imports the library.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { pinRunStatusPanel, RunStatusOverlaySeam } from "./run-status.ts";

/** A download a test resolves or rejects itself, counted so the one-download contract is visible. */
function download() {
  let calls = 0;
  let settle: { resolve: () => void; reject: (error: Error) => void } | undefined;
  const start = () => {
    calls += 1;
    return new Promise<unknown>((resolve, reject) => {
      settle = { resolve: () => resolve({}), reject };
    });
  };
  return { start, calls: () => calls, resolve: () => settle?.resolve(), reject: () => settle?.reject(new Error("the entry did not load")) };
}

test("below the overlay floor the page draws Web Awesome's box and nothing is downloaded", async () => {
  const entry = download();
  const seam = new RunStatusOverlaySeam({ aboveFloor: () => false, download: entry.start });
  assert.equal(seam.mode, "wa");
  // The press that opens the panel there is Web Awesome's own, through its trigger: the seam has nothing to fetch.
  assert.equal(await seam.open(), "open");
  assert.equal(entry.calls(), 0);
});

test("above the floor the first press downloads the entry once, and every press while it lands shares that download", async () => {
  const entry = download();
  const seam = new RunStatusOverlaySeam({ aboveFloor: () => true, download: entry.start });
  assert.equal(seam.mode, "sdk");
  const first = seam.open();
  const second = seam.open();
  assert.equal(entry.calls(), 1, "one entry, one download");
  entry.resolve();
  assert.deepEqual(await Promise.all([first, second]), ["open", "open"]);
  assert.equal(await seam.open(), "open");
  assert.equal(entry.calls(), 1, "a landed entry is never downloaded again");
});

test("an entry that never arrives hands the panel back to today's box, which the next render draws", async () => {
  const entry = download();
  const seam = new RunStatusOverlaySeam({ aboveFloor: () => true, download: entry.start });
  const opening = seam.open();
  entry.reject();
  assert.equal(await opening, "fallback");
  assert.equal(seam.mode, "wa", "the box is Web Awesome's until the page is loaded again");
  assert.equal(await seam.open(), "open", "and the press then costs nothing");
  assert.equal(entry.calls(), 1);
});

test("Web Awesome's four reports pass through as the points a fold draws between", () => {
  const seam = new RunStatusOverlaySeam({ aboveFloor: () => false });
  assert.deepEqual(seam.heard("wa-show"), { type: "show" });
  assert.deepEqual(seam.heard("wa-after-show"), { type: "after-show" });
  assert.deepEqual(seam.heard("wa-hide"), { type: "hide", refuse: false });
  assert.deepEqual(seam.heard("wa-after-hide"), { type: "after-hide" });
  assert.equal(seam.heard("wa-select"), undefined, "an event that is not this panel's is not reported");
});

test("the library's openchange and openchangecomplete are the same four, and a focus-out dismissal is refused", () => {
  const seam = new RunStatusOverlaySeam({ aboveFloor: () => true });
  assert.deepEqual(seam.heard("openchange", { value: true }), { type: "show" });
  assert.deepEqual(seam.heard("openchange", { value: false, reason: "escape-key" }), { type: "hide", refuse: false });
  assert.deepEqual(seam.heard("openchange", { value: false, reason: "outside-press" }), { type: "hide", refuse: false });
  assert.deepEqual(seam.heard("openchange", { value: false, reason: "imperative" }), { type: "hide", refuse: false });
  // Web Awesome's popover has never closed because the focus went somewhere else, and the panel the operator is reading
  // must not fold under them when they click another control.
  assert.deepEqual(seam.heard("openchange", { value: false, reason: "focus-out" }), { type: "hide", refuse: true });
  assert.deepEqual(seam.heard("openchangecomplete", { value: true }), { type: "after-show" });
  assert.deepEqual(seam.heard("openchangecomplete", { value: false }), { type: "after-hide" });
});

/** A box a page would lay out: the trigger's height and right edge, and the actions group's. */
function boxes(triggerRight = 92, groupRight = 378.28125) {
  const trigger = {
    offsetHeight: 28,
    getBoundingClientRect: () => ({ x: triggerRight - 80, y: 100, width: 80, height: 28, right: triggerRight }),
  };
  const group = { getBoundingClientRect: () => ({ x: groupRight - 46, y: 100, width: 46, height: 28, right: groupRight }) };
  return { trigger, group };
}

test("the panel is pinned by the same two measurements on either box: the pill's height and the travel to the group", () => {
  const { trigger, group } = boxes();
  // Web Awesome's popup, below the floor: floating-ui's main-axis distance and cross-axis skidding.
  const popover = { open: false, distance: 0, skidding: 0 };
  pinRunStatusPanel({ mode: "wa", element: popover as never, content: null, trigger: trigger as never }, group as unknown as Element);
  assert.equal(popover.distance, -28, "the panel's top lands on the pill's top");
  assert.equal(popover.skidding, 286.28125, "its right edge travels to the actions group's");

  // The library's placement box, above it: the same pair, in its own names.
  const content: Record<string, unknown> = {};
  pinRunStatusPanel({ mode: "sdk", element: { open: false } as never, content: content as never, trigger: trigger as never }, group as unknown as Element);
  assert.equal(content["anchor"], trigger, "the pill's own box is the anchor");
  assert.equal(content["side"], "bottom");
  assert.equal(content["align"], "end");
  assert.equal(content["sideOffset"], -28);
  assert.equal(content["alignOffset"], -286.28125);
});

test("a header with no actions group pins the panel's own edge, and 0 in the library's inward count", () => {
  const { trigger } = boxes();
  const popover = { open: false, distance: 4, skidding: 9 };
  pinRunStatusPanel({ mode: "wa", element: popover as never, content: null, trigger: trigger as never }, null);
  assert.equal(popover.skidding, 0);
  const content: Record<string, unknown> = {};
  pinRunStatusPanel({ mode: "sdk", element: { open: false } as never, content: content as never, trigger: trigger as never }, null);
  assert.equal(content["alignOffset"], 0);
});
