// Owns picker collision regressions against the same Floating UI middleware as Web Awesome.
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { computePosition, flip, offset, shift, size } from "@floating-ui/core";
import { configureAnchoredPopover, observePickerAnchor, pickerAnchorInViewport } from "./anchored-overlay.ts";

function anchorFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  let reads = 0;
  let positions = 0;
  const rect = { x: 100, y: 200, width: 120, height: 32 };
  const trigger = { isConnected: true, getBoundingClientRect() { reads++; return { ...rect } as DOMRect; } };
  vi.stubGlobal("window", {
    requestAnimationFrame(callback: FrameRequestCallback) { const id = ++next; frames.set(id, callback); return id; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  });
  const stop = observePickerAnchor(trigger as Element, () => { positions++; });
  const frame = () => {
    assert.equal(frames.size, 1, "the open picker owns exactly one pending rect read");
    const [id, callback] = frames.entries().next().value!;
    frames.delete(id);
    callback(0);
  };
  return { frames, rect, trigger, stop, frame, reads: () => reads, positions: () => positions };
}

test("an open picker observes position-only anchor movement without repositioning or redrawing idle frames", () => {
  const f = anchorFrames();
  for (let i = 0; i < 5; i++) f.frame();
  assert.equal(f.reads(), 6);
  assert.equal(f.positions(), 0, "unchanged geometry causes no popup work");
  f.rect.y += 10;
  f.rect.x += 4;
  f.rect.y += 5;
  f.frame();
  assert.equal(f.positions(), 1, "position changes coalesce to one reposition with unchanged width and height");
  f.frame();
  assert.equal(f.positions(), 1);
  f.stop();
  assert.equal(f.frames.size, 0);
});

test("closing or detaching a picker cancels its pending rect observer, including an already queued callback", () => {
  for (const detach of [false, true]) {
    const f = anchorFrames();
    const pending = f.frames.values().next().value!;
    if (detach) { f.trigger.isConnected = false; f.frame(); }
    else f.stop();
    const reads = f.reads();
    pending(0);
    assert.equal(f.reads(), reads);
    assert.equal(f.positions(), 0);
    assert.equal(f.frames.size, 0);
    f.stop();
  }
});

const anchor = { x: 253.9345245361328, y: 599.15478515625, width: 121.68452453613281, height: 32 };
const menu = { width: 243.04762268066406, height: 98.51786041259766 };

async function position(height: number, clamp: boolean) {
  const reference = clamp ? pickerAnchorInViewport(anchor, { offsetTop: 0, height }) : anchor;
  return computePosition({} as Element, {} as HTMLElement, {
    placement: "bottom-end",
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 12 }), size({ padding: 8 })],
    platform: {
      getElementRects: async () => ({ reference, floating: { x: 0, y: 0, ...menu } }),
      getClippingRect: async () => ({ x: 0, y: 0, width: 412.19049072265625, height }),
      getDimensions: async () => menu,
      isRTL: async () => false,
    },
  });
}

test("the measured offscreen native picker anchor cannot push its menu under the real IME", async () => {
  const height = 578.2857055664062;
  const old = await position(height, false);
  assert.ok(old.y + menu.height > height, "the old middleware reproduces the measured native clipping");
  for (const available of [height, 564, 867.047607421875]) {
    const placed = await position(available, true);
    assert.ok(placed.y >= 8, `top ${placed.y} clears the viewport padding`);
    assert.ok(placed.y + menu.height <= available - 8, `the entire popup clears the IME: ${placed.y + menu.height} > ${available - 8}`);
  }
});

test("clamping preserves the real anchor width and horizontal position, including a panned viewport", () => {
  const visible = pickerAnchorInViewport(anchor, { offsetTop: 35, height: 410 });
  assert.equal(visible.x, anchor.x);
  assert.equal(visible.width, anchor.width);
  assert.equal(visible.top, 437);
  assert.equal(visible.bottom, 437);
  const normal = { ...anchor, y: 100 };
  const unchanged = pickerAnchorInViewport(normal, { offsetTop: 0, height: 867 });
  assert.equal(unchanged.y, normal.y);
  assert.equal(unchanged.height, normal.height);
});

test("the library's placement box carries the pill's measured pin, in the names its own placement reads", () => {
  // The Run status panel's two measurements on a 390px phone: a 28px pill and 286.28px of travel from the pill's right
  // edge to the actions group's. Web Awesome's popup takes them as `distance`/`skidding`; this is the library's pair.
  const content: Parameters<typeof configureAnchoredPopover>[0] = {};
  const trigger = { id: "pane-panel-trigger" } as Element;
  configureAnchoredPopover(content, { anchor: trigger, preferredSide: "bottom", alignment: "end", overlap: 28, skid: 286.28125 });
  assert.equal(content.anchor, trigger, "the panel hangs off the pill's own box, not a wrapper around it");
  assert.equal(content.side, "bottom");
  assert.equal(content.align, "end");
  assert.equal(content.sideOffset, -28, "the panel's top lands on the pill's top, as distance = -height did");
  assert.equal(content.alignOffset, -286.28125, "the library counts inward from the end edge: the negative of the same travel");
  assert.equal(content.collisionPadding, 8, "the viewport air Web Awesome's own shift kept");
});

test("a measurement the page could not read pins nothing, instead of NaN in a CSS property", () => {
  for (const [overlap, skid] of [[Number.NaN, Number.NaN], [Number.NaN, 12], [14, Number.POSITIVE_INFINITY]] as const) {
    const content: Parameters<typeof configureAnchoredPopover>[0] = {};
    configureAnchoredPopover(content, { anchor: {} as Element, preferredSide: "top", alignment: "start", overlap, skid });
    assert.equal(content.sideOffset, Number.isFinite(overlap) ? 0 - overlap : 0);
    assert.equal(content.alignOffset, Number.isFinite(skid) ? 0 - skid : 0);
  }
});
