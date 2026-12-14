/**
 * Closing one of the transcript's folds (`<details>`) with the motion its opening already has.
 *
 * A fold draws its body only while it is open (the transcript's activity trail and the card of calls it holds both
 * work that way), so the body leaves the page the instant the fold closes: the close is paid for first, and the fold
 * closes when the body has played out. A fold that cannot play — already closed, no Web Animations, a body the page is
 * not painting, a page asking for reduced motion — keeps the browser's own toggle, which is what it does today.
 */
import { runStatusMorphTiming } from "./chat/run-status.ts";

/** The frames `chat-fold-unfold` declares in `styles/openclaw-chat.css`, and the close that plays them the other way. */
const FOLD_OPEN: Keyframe = { opacity: 1, transform: "none" };
const FOLD_SHUT: Keyframe = { opacity: 0, transform: "translateY(4px)" };

const closing = new WeakMap<HTMLDetailsElement, Animation>();

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Takes over the click that would close `details`, when there is motion to close it with: the native toggle is
 * cancelled, the body plays out and the fold itself closes once the animation lands. `true` says the click was taken
 * over; `false` leaves it to the browser, which closes without motion.
 */
export function foldClosed(details: HTMLDetailsElement | null, event: Event): boolean {
  const body = details ? [...details.children].find((child) => child.tagName !== "SUMMARY") : undefined;
  if (!details || !body) return false;
  const running = closing.get(details);
  if (running) {
    running.cancel();
    closing.delete(details);
    event.preventDefault();
    return true;
  }
  if (!details.open || reducedMotion() || typeof body.animate !== "function" || !body.getClientRects().length) return false;
  const style = getComputedStyle(body);
  const timing = runStatusMorphTiming(style.getPropertyValue("--duration-normal"), style.getPropertyValue("--ease-out"));
  if (!timing) return false;
  event.preventDefault();
  const animation = body.animate([FOLD_OPEN, FOLD_SHUT], { duration: timing.duration, easing: timing.easing, fill: "forwards" });
  closing.set(details, animation);
  void animation.finished.then(() => {
    if (closing.get(details) !== animation) return;
    closing.delete(details);
    details.open = false;
  }, () => {
    closing.delete(details);
  });
  return true;
}
