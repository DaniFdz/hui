/**
 * Whether this window asked for less motion. A view that animates asks before it starts anything, so a reader who
 * cannot see the travel still gets the place it was going to; the stylesheets ask the same question in
 * `@media (prefers-reduced-motion: reduce)`.
 */

/** Whether this window asked for no motion: a reader that cannot see the animation still gets the final value. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
