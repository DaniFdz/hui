/**
 * `<hui-working-label>` in Node, which has no DOM: the shape of the roll, the guard that keeps the view's own
 * re-renders from animating, the one cross-fade a label change starts and the reduced-motion path that starts none,
 * and the stylesheet's shimmer with the block that stops it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = readFileSync(new URL("./working-label.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles/working-label.css", import.meta.url), "utf8");
const roll = source.slice(source.indexOf("#rollTo(label: string)"), source.indexOf('if (typeof customElements !== "undefined"'));
const REDUCED = "if (previous === undefined || prefersReducedMotion())";

test("a label change is one cross-fade, and the label the view hands back unchanged draws nothing", () => {
  assert.match(source, /loadViewAssets\(\(\) => import\("\.\.\/styles\/working-label\.css"\)\);/u);
  assert.match(roll, /if \(label === this\.#shown\) return;/u, "a re-render with the label already on screen starts nothing");
  assert.equal(source.match(/\.animate\(/gu)?.length, 2, "the outgoing line and the incoming one, in one cross-fade");
  assert.match(roll, /from\.animate\(\[\{ transform: "translateY\(0\)", opacity: 1 \}, \{ transform: "translateY\(-0\.4em\)", opacity: 0 \}\], options\);/u);
  assert.match(roll, /to\.animate\(\[\{ transform: "translateY\(0\.4em\)", opacity: 0 \}, \{ transform: "translateY\(0\)", opacity: 1 \}\], options\);/u);
  assert.match(roll, /\{ duration: 220, easing: "cubic-bezier\(0\.16, 1, 0\.3, 1\)" \};/u);
  assert.match(roll, /for \(const animation of this\.#roll\) animation\.cancel\(\);\s*this\.#roll = \[\];/u, "a label mid-roll cancels the one before it");
  assert.match(roll, /leaving\.addEventListener\("finish", \(\) => \{/u, "the roll ends on its own");
  assert.doesNotMatch(source, /requestAnimationFrame/u, "one animation is the whole life of a label change");
});

test("reduced motion writes the new label where it is and starts no animation", () => {
  const reduced = roll.slice(roll.indexOf(REDUCED));
  assert.ok(roll.indexOf(REDUCED) > 0, "the roll asks the window before it animates");
  assert.ok(roll.indexOf(REDUCED) < roll.indexOf(".animate("), "nothing starts before that answer");
  assert.ok(roll.indexOf("to.textContent = label;") < roll.indexOf(REDUCED), "the incoming line already carries the final text");
  assert.match(reduced.slice(0, reduced.indexOf("from.textContent = previous;")), /from\.textContent = "";\s*return;/u, "and the line it replaces is empty");
});

test("the live region reads the current label alone", () => {
  assert.match(source, /hui-working-label__line--from" aria-hidden="true"/u, "the line on its way out is never announced");
  assert.doesNotMatch(source, /hui-working-label__line--to" aria-hidden/u, "the line carrying the current label is the one read");
});

test("the shimmer moves only for a reader who allows motion, and stands still for one who does not", () => {
  const gate = styles.indexOf("@media (prefers-reduced-motion: no-preference)");
  const reduced = styles.slice(styles.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(styles.slice(gate, styles.indexOf("@media (prefers-reduced-motion: reduce)")), /animation: huiWorkingLabelSweep 4\.2s ease-in-out infinite;/u);
  assert.doesNotMatch(styles.slice(0, gate), /animation:/u, "nothing sweeps outside the gate");
  assert.match(reduced, /\.hui-working-label::after \{ animation: none; opacity: 0; \}/u);
  assert.doesNotMatch(reduced, /infinite/u, "no endless animation is left under reduced motion");
  assert.doesNotMatch(styles, /backdrop-filter/u);
});
