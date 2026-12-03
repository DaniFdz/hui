/**
 * `onFirstView` in Node: a browser without `IntersectionObserver` upgrades at once, a browser with one upgrades only
 * once the control is on screen and then stops watching, and a stopped wait upgrades nothing — which is what a control
 * that left the page needs, so a discarded one is never upgraded late.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import { onFirstView } from "./first-view.ts";

/** An `IntersectionObserver` a test drives itself: the entries are what the browser would have delivered. */
class FakeObserver {
  static made: FakeObserver[] = [];
  readonly observed: Element[] = [];
  disconnects = 0;
  readonly #callback: (entries: { isIntersecting: boolean }[]) => void;

  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.#callback = callback;
    FakeObserver.made.push(this);
  }

  observe(element: Element): void {
    this.observed.push(element);
  }

  disconnect(): void {
    this.disconnects += 1;
  }

  /** What the observer would report for the watched element. */
  report(...entries: { isIntersecting: boolean }[]): void {
    this.#callback(entries);
  }
}

/** An element as this module reads one: the view the observer comes from is its document's. */
function host(view: object): Element {
  return { ownerDocument: { defaultView: view } } as unknown as Element;
}

test("without an IntersectionObserver the control upgrades at once", () => {
  let upgrades = 0;
  const element = host({});
  const view = onFirstView(element, () => { upgrades += 1; });
  assert.equal(upgrades, 1, "Node, jsdom and an old browser have no observer to wait for");
  // There is nothing watching, so stopping is a no-op and never a second upgrade.
  view.stop();
  assert.equal(upgrades, 1);
});

test("with an observer it upgrades on the first intersection and stops watching", () => {
  FakeObserver.made = [];
  let upgrades = 0;
  const element = host({ IntersectionObserver: FakeObserver });
  const view = onFirstView(element, () => { upgrades += 1; });

  const observer = FakeObserver.made[0];
  assert.ok(observer, "the control is watched");
  assert.deepEqual(observer.observed, [element]);
  assert.equal(upgrades, 0, "a closed popover's control downloads nothing");

  // The observer's first delivery says where the control is: off screen, so nothing happens yet.
  observer.report({ isIntersecting: false });
  assert.equal(upgrades, 0);

  observer.report({ isIntersecting: true });
  assert.equal(upgrades, 1, "the control is on screen now, so it upgrades");
  assert.equal(observer.disconnects, 1, "one upgrade is all it waits for");

  // A delivery that was already queued when the observer disconnected cannot upgrade a second time.
  observer.report({ isIntersecting: true });
  assert.equal(upgrades, 1);

  view.stop();
  assert.equal(upgrades, 1, "stopping a finished wait upgrades nothing");
});

test("a stopped wait never upgrades the control it was watching", () => {
  FakeObserver.made = [];
  let upgrades = 0;
  const view = onFirstView(host({ IntersectionObserver: FakeObserver }), () => { upgrades += 1; });
  const observer = FakeObserver.made[0];
  assert.ok(observer);

  view.stop();
  assert.equal(observer.disconnects, 1, "the control that left the page is no longer watched");
  observer.report({ isIntersecting: true });
  assert.equal(upgrades, 0);
});
