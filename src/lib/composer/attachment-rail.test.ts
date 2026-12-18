import assert from "node:assert/strict";
import { test, type TestContext } from "vitest";
import { attachmentRailState, bindAttachmentRail } from "./attachment-rail.ts";

test("a rail whose chips all fit is not scrollable and sits at both ends", () => {
  assert.deepEqual(attachmentRailState(0, 500, 500), { scrollable: false, atStart: true, atEnd: true });
  // Fewer chips than the rail is wide, and a content box narrower than the rail.
  assert.deepEqual(attachmentRailState(0, 320, 500), { scrollable: false, atStart: true, atEnd: true });
  assert.deepEqual(attachmentRailState(0, 501, 500), { scrollable: false, atStart: true, atEnd: true });
});

test("an overflowing rail reports the edge it is parked on", () => {
  // At the start: chips are hidden past the trailing edge only.
  assert.deepEqual(attachmentRailState(0, 900, 500), { scrollable: true, atStart: true, atEnd: false });
  // In the middle: chips are hidden on both sides.
  assert.deepEqual(attachmentRailState(200, 900, 500), { scrollable: true, atStart: false, atEnd: false });
  // At the end: the trailing edge is at the content end and only the leading side hides chips.
  assert.deepEqual(attachmentRailState(400, 900, 500), { scrollable: true, atStart: false, atEnd: true });
  // Past the end reads as the end.
  assert.deepEqual(attachmentRailState(460, 900, 500), { scrollable: true, atStart: false, atEnd: true });
});

test("a rail parked at both edges hides nothing, so it is never scrollable", () => {
  // Two pixels of cut-off chips, parked one pixel in: both edges are within the one pixel of slop, and no mask rule
  // matches a rail that is at both edges, so calling it scrollable would only fade the rail in and out for nothing.
  assert.deepEqual(attachmentRailState(1, 502, 500), { scrollable: false, atStart: true, atEnd: true });
  // Either end of that same rail still has a chip cut off on the far side.
  assert.deepEqual(attachmentRailState(0, 502, 500), { scrollable: true, atStart: true, atEnd: false });
  assert.deepEqual(attachmentRailState(2, 502, 500), { scrollable: true, atStart: false, atEnd: true });
  // Three pixels of overflow and a chip really is cut off, on the trailing side first and in the middle once moved.
  assert.deepEqual(attachmentRailState(1, 503, 500), { scrollable: true, atStart: true, atEnd: false });
  assert.deepEqual(attachmentRailState(2, 504, 500), { scrollable: true, atStart: false, atEnd: false });
  assert.deepEqual(attachmentRailState(3, 503, 500), { scrollable: true, atStart: false, atEnd: true });
});

test("a subpixel offset still counts as parked on its edge", () => {
  assert.deepEqual(attachmentRailState(0.6, 900, 500), { scrollable: true, atStart: true, atEnd: false });
  assert.deepEqual(attachmentRailState(399.4, 900, 500), { scrollable: true, atStart: false, atEnd: true });
  // Just past the pixel of tolerance the rail really is between the two fades.
  assert.deepEqual(attachmentRailState(2, 900, 500), { scrollable: true, atStart: false, atEnd: false });
  assert.deepEqual(attachmentRailState(398, 900, 500), { scrollable: true, atStart: false, atEnd: false });
});

test("a negative scrollLeft, as right-to-left text reports it, maps to its own distance from the start", () => {
  for (const offset of [0, 40, 200, 400]) {
    assert.deepEqual(
      attachmentRailState(-offset, 900, 500),
      attachmentRailState(offset, 900, 500),
      `scrollLeft -${offset} reads the same as ${offset}`,
    );
  }
});

function replaceGlobal(t: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.onTestFinished(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  });
}

class RailFixture extends EventTarget {
  dataset: Record<string, string> = {};
  isConnected = true;
  scrollLeft = 0;
  scrollWidth = 900;
  clientWidth = 500;
  element() { return this as unknown as HTMLElement; }
}

/** The frames the rail asked for, run by hand so a test never waits on a clock. */
function frameQueue(t: TestContext) {
  const frames = new Map<number, () => void>();
  let nextFrame = 0;
  replaceGlobal(t, "requestAnimationFrame", (callback: () => void) => { const id = ++nextFrame; frames.set(id, callback); return id; });
  replaceGlobal(t, "cancelAnimationFrame", (id: number) => frames.delete(id));
  return {
    pending: () => frames.size,
    run() {
      const due = [...frames.values()];
      frames.clear();
      for (const frame of due) frame();
    },
  };
}

class FakeResizeObserver {
  readonly targets: Element[] = [];
  disconnected = 0;
  constructor(readonly callback: ResizeObserverCallback) {}
  observe(target: Element) { this.targets.push(target); }
  unobserve() {}
  disconnect() { this.disconnected += 1; }
}

class FakeMutationObserver {
  readonly calls: { target: Node; options: MutationObserverInit | undefined }[] = [];
  disconnected = 0;
  constructor(readonly callback: MutationCallback) {}
  observe(target: Node, options?: MutationObserverInit) { this.calls.push({ target, options }); }
  takeRecords(): MutationRecord[] { return []; }
  disconnect() { this.disconnected += 1; }
}

/** Every observer the bindings of one test created, so it can invoke a mutation and count disconnects. */
function observerHarness(t: TestContext) {
  const resizes: FakeResizeObserver[] = [];
  const mutations: FakeMutationObserver[] = [];
  replaceGlobal(t, "ResizeObserver", class extends FakeResizeObserver {
    constructor(callback: ResizeObserverCallback) { super(callback); resizes.push(this); }
  });
  replaceGlobal(t, "MutationObserver", class extends FakeMutationObserver {
    constructor(callback: MutationCallback) { super(callback); mutations.push(this); }
  });
  return { resizes, mutations };
}

/** What a browser hands a `MutationObserver` or `ResizeObserver` callback, which only ever reads its second argument. */
function asObserver<T>(observer: object) { return observer as unknown as T; }

test("a bound rail measures on the next frame, coalesces its triggers and writes no render state", (t) => {
  const rail = new RailFixture();
  const frames = frameQueue(t);
  const { resizes, mutations } = observerHarness(t);
  const unbind = bindAttachmentRail(rail.element());
  assert.deepEqual(resizes[0]?.targets, [rail.element()], "the resize observer watches the rail itself");
  // What a chip change looks like on the rail: the subtree and the class that decides a chip's width. The `data-` edges
  // this module writes are not in the filter, so a measure never schedules the next one.
  assert.deepEqual(mutations[0]?.calls, [{
    target: rail.element(),
    options: { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] },
  }]);
  assert.equal(rail.dataset.scrollable, undefined, "nothing is written before the frame");

  assert.equal(frames.pending(), 1, "the first measure is one frame away");
  frames.run();
  assert.deepEqual(rail.dataset, { scrollable: "true", atStart: "true", atEnd: "false" });
  // One extra frame settles the chips for a face that loads after attach.
  assert.equal(frames.pending(), 1);
  frames.run();
  assert.equal(frames.pending(), 0, "a settled rail schedules nothing more");

  rail.scrollLeft = 400;
  rail.dispatchEvent(new Event("scroll"));
  rail.dispatchEvent(new Event("scroll"));
  assert.equal(frames.pending(), 1, "two scroll events in one frame coalesce");
  frames.run();
  assert.deepEqual(rail.dataset, { scrollable: "true", atStart: "false", atEnd: "true" });

  // A resize of the container asks for the same measure as a scroll, and the two coalesce.
  rail.scrollLeft = 0;
  rail.dispatchEvent(new Event("scroll"));
  resizes[0]?.callback([], asObserver<ResizeObserver>(resizes[0]));
  assert.equal(frames.pending(), 1, "a resize and a scroll in one frame ask for one measure");
  frames.run();
  assert.deepEqual(rail.dataset, { scrollable: "true", atStart: "true", atEnd: "false" });

  unbind();
  assert.equal(resizes[0]?.disconnected, 1, "the resize observer stops");
  assert.equal(mutations[0]?.disconnected, 1, "the chip observer stops");
});

test("chips that change width with no child arriving and no scroll still remeasure the rail", (t) => {
  const rail = new RailFixture();
  // Six image chips at 56px fit a 500px rail; six file chips at 162px do not. Nothing about the list changes between
  // them but the chips' own class, so the rail's box, its children and its scroll offset all hold still and only the
  // observer's record proves the content moved.
  rail.scrollWidth = 500;
  const frames = frameQueue(t);
  const { mutations } = observerHarness(t);
  bindAttachmentRail(rail.element());
  frames.run();
  frames.run();
  assert.deepEqual(rail.dataset, { scrollable: "false", atStart: "true", atEnd: "true" });
  const observer = mutations[0]!;
  assert.equal(frames.pending(), 0);

  rail.scrollWidth = 900;
  observer.callback([], asObserver<MutationObserver>(observer));
  assert.equal(frames.pending(), 1, "the observed change asks for a measure");
  frames.run();
  assert.deepEqual(rail.dataset, { scrollable: "true", atStart: "true", atEnd: "false" }, "the clips have a fade again");

  rail.scrollWidth = 500;
  observer.callback([], asObserver<MutationObserver>(observer));
  frames.run();
  assert.deepEqual(rail.dataset, { scrollable: "false", atStart: "true", atEnd: "true" }, "and lose it when the chips fit");
});

test("a binding stops on its own, without asking whether its rail is still in the document", (t) => {
  const rail = new RailFixture();
  const frames = frameQueue(t);
  const { resizes, mutations } = observerHarness(t);
  const unbind = bindAttachmentRail(rail.element());
  assert.equal(rail.isConnected, true, "lit reports a disconnect before it removes the node, so a dropped directive still sees it connected");
  assert.equal(frames.pending(), 1);
  unbind();
  assert.equal(resizes[0]?.disconnected, 1, "the resize observer stops");
  assert.equal(mutations[0]?.disconnected, 1, "the chip observer stops");
  assert.equal(frames.pending(), 0, "the pending frame is cancelled");
  rail.dispatchEvent(new Event("scroll"));
  assert.equal(frames.pending(), 0, "the scroll listener is gone");
  // Binding the same element again, as a reconnect does, measures from scratch.
  bindAttachmentRail(rail.element());
  assert.equal(frames.pending(), 1, "a fresh binding measures again");
});

test("two rails bound in one host keep their own state", (t) => {
  const first = new RailFixture();
  const second = new RailFixture();
  second.scrollWidth = 500;
  const frames = frameQueue(t);
  observerHarness(t);
  const unbindFirst = bindAttachmentRail(first.element());
  bindAttachmentRail(second.element());
  frames.run();
  frames.run();
  assert.deepEqual(first.dataset, { scrollable: "true", atStart: "true", atEnd: "false" });
  assert.deepEqual(second.dataset, { scrollable: "false", atStart: "true", atEnd: "true" }, "a rail whose chips fit hides nothing");

  // Dropping one rail's binding leaves the other one working.
  unbindFirst();
  second.scrollWidth = 900;
  second.dispatchEvent(new Event("scroll"));
  assert.equal(frames.pending(), 1);
  frames.run();
  assert.deepEqual(second.dataset, { scrollable: "true", atStart: "true", atEnd: "false" });
  first.scrollLeft = 400;
  first.dispatchEvent(new Event("scroll"));
  assert.equal(frames.pending(), 0, "the dropped rail listens to nothing");
});

test("a bound rail that has left the document keeps no attributes from a stale measure", (t) => {
  const rail = new RailFixture();
  const frames = frameQueue(t);
  observerHarness(t);
  bindAttachmentRail(rail.element());
  rail.isConnected = false;
  frames.run();
  assert.equal(rail.dataset.scrollable, undefined, "a detached rail has no geometry worth writing");
});
