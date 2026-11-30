/**
 * `onFirstView`: when a HUI control may upgrade itself to the UI SDK's.
 *
 * A UI SDK entry is element definitions a page may never draw, and a control that is not on screen yet — the composer's
 * closed popover, a closed `<details>`, a row scrolled out of view — must not download it: the library would otherwise
 * load at first paint for a panel the operator has not opened. So a control asks this module to call its upgrade when
 * it is first seen, and only then. A browser without `IntersectionObserver` (Node, jsdom, an old browser) upgrades at
 * once, because there is nothing to wait for and the native control has to reach its SDK form to be tested at all.
 *
 * The answer is the observer's own first entry: a control already on screen upgrades on that first delivery instead of
 * waiting for a change. A control that leaves the page stops its observer, so a discarded one is never upgraded late.
 */
export type FirstView = { stop(): void };

const NOTHING: FirstView = { stop: () => {} };

export function onFirstView(element: Element, upgrade: () => void): FirstView {
  // The element's own window, so a test can hand one an observer; the global is the same object in a browser.
  const view = element.ownerDocument?.defaultView ?? globalThis;
  const Observer = (view as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
  if (typeof Observer !== "function") {
    upgrade();
    return NOTHING;
  }
  let started = false;
  let stopped = false;
  const observer = new Observer((entries) => {
    if (stopped || started || !entries.some((entry) => entry.isIntersecting)) return;
    started = true;
    observer.disconnect();
    upgrade();
  });
  observer.observe(element);
  return {
    stop: () => {
      stopped = true;
      observer.disconnect();
    },
  };
}
