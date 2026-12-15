import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { foldClosed } from "./fold-motion.ts";

const TOKENS: Record<string, string> = { "--duration-normal": "180ms", "--ease-out": "cubic-bezier(0.16, 1, 0.3, 1)" };

/** A page with motion on it, unless it asks for none, whose sheet resolves the two tokens the fold reads. */
function fakePage(reduced: boolean) {
  vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: reduced && query.includes("reduce") }) });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => TOKENS[name] ?? "" }));
}

function fakeEvent() {
  const event = { defaultPrevented: false, preventDefault: () => { event.defaultPrevented = true; } };
  return event as unknown as Event;
}

/**
 * A fold as the helper reads it: its own `open`, a summary and a body, and the animation the body hands back. No DOM is
 * loaded here, so these are the members the helper touches and nothing more.
 */
function fakeFold(open: boolean) {
  const played: { keyframes: readonly Keyframe[]; timing: KeyframeAnimationOptions }[] = [];
  let cancelled = false;
  let settle: { resolve: () => void; reject: (error: Error) => void } = { resolve: () => {}, reject: () => {} };
  const body = {
    tagName: "DIV",
    getClientRects: () => [{}],
    animate(keyframes: readonly Keyframe[], timing: KeyframeAnimationOptions) {
      played.push({ keyframes, timing });
      const finished = new Promise<void>((resolve, reject) => {
        settle = { resolve: () => resolve(), reject: (error) => reject(error) };
      });
      return { finished, cancel: () => { cancelled = true; settle.reject(new Error("cancelled")); } };
    },
  };
  const details = { open, children: [{ tagName: "SUMMARY" }, body] } as unknown as HTMLDetailsElement;
  return { details, played, cancelled: () => cancelled, settle: () => settle };
}

test("a fold the browser already holds closed keeps its own toggle", () => {
  fakePage(false);
  const fold = fakeFold(false);
  const event = fakeEvent();
  assert.equal(foldClosed(fold.details, event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(fold.played.length, 0, "a closed fold has no body to play out");
});

test("a page asking for reduced motion closes at once", () => {
  fakePage(true);
  const fold = fakeFold(true);
  const event = fakeEvent();
  assert.equal(foldClosed(fold.details, event), false);
  assert.equal(event.defaultPrevented, false);
  assert.equal(fold.played.length, 0);
  assert.equal(fold.details.open, true, "the browser's own toggle closes it");
});

test("an open fold plays its body out and closes when the animation lands", async () => {
  fakePage(false);
  const fold = fakeFold(true);
  const event = fakeEvent();
  assert.equal(foldClosed(fold.details, event), true);
  assert.equal(event.defaultPrevented, true, "the native toggle would close it before the body had played");
  assert.equal(fold.details.open, true, "the fold stays open while its body is on screen");
  const played = fold.played[0];
  assert.deepEqual(played?.timing, { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" });
  assert.equal(played?.keyframes[0]?.opacity, 1);
  assert.equal(played?.keyframes.at(-1)?.opacity, 0);
  fold.settle().resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fold.details.open, false, "it closes on the body's last frame");
});

test("a second click during the close leaves the fold open", async () => {
  fakePage(false);
  const fold = fakeFold(true);
  foldClosed(fold.details, fakeEvent());
  const reopen = fakeEvent();
  assert.equal(foldClosed(fold.details, reopen), true);
  assert.equal(reopen.defaultPrevented, true, "a click on a closing fold means keep it, not close it again");
  assert.equal(fold.cancelled(), true);
  assert.equal(fold.played.length, 1, "no second animation stacks on the first");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fold.details.open, true);
});
