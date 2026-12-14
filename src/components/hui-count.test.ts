/**
 * `<hui-count>` in Node, which has no DOM, so this reads the source: the shape of the count, the guards that keep the
 * first paint and the view's own re-renders from animating, the one loop a change starts and where it ends, the
 * reduced-motion path that starts none, and the text node the element writes into instead of replacing.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = readFileSync(new URL("./hui-count.ts", import.meta.url), "utf8");
/** The code below the module's own header, which names the parts it leaves alone. */
const code = source.slice(source.indexOf("*/") + 2);
const styles = readFileSync(new URL("../styles/hui-count.css", import.meta.url), "utf8");
/** The one place a count is decided. */
const change = source.slice(source.indexOf("set value(next: number)"), source.indexOf("disconnectedCallback"));
/** One frame of it: the travel, its end, and the frame that follows only while there is travel left. */
const frame = change.slice(change.indexOf("const step = (now: number) => {"), change.indexOf("const frame = this.#frame"));

test("the element is plain, and the number the view wrote inside it is the one it shows", () => {
  assert.match(source, /const Base = \(typeof HTMLElement === "undefined" \? class \{\} : HTMLElement\) as typeof HTMLElement;/u, "a Node import of a view is harmless");
  assert.match(source, /export class HuiCount extends Base \{/u, "a LitElement would render over that text");
  assert.doesNotMatch(source, /LitElement|lit-html/u);
  assert.match(source, /loadViewAssets\(\(\) => import\("\.\.\/styles\/hui-count\.css"\)\);/u);
  assert.match(source, /if \(typeof customElements !== "undefined" && !customElements\.get\("hui-count"\)\) customElements\.define\("hui-count", HuiCount\);/u);
  assert.match(source, /interface HTMLElementTagNameMap \{\s*"hui-count": HuiCount;/u);
  assert.match(change, /if \(previous === undefined \|\| !this\.isConnected\) return;/u, "the first value is the text already there, so nothing travels on first paint");
});

test("a change of value starts one loop, and the number already on screen starts none", () => {
  assert.match(change, /if \(next === previous\) return;/u, "a re-render with the same number draws nothing");
  assert.match(source, /const DURATION_MS = 420;/u);
  assert.match(source, /const easeOut = \(t: number\) => 1 - \(1 - t\) \*\* 3;/u);
  assert.equal(source.match(/requestAnimationFrame\(/gu)?.length, 2, "one frame requested, and one more from inside the loop");
  assert.equal(source.match(/cancelAnimationFrame\(/gu)?.length, 2, "a new value and a disconnect cancel the frame in flight");
  assert.match(frame, /if \(travelled === 1\) \{\s*node\.nodeValue = this\.#formatted\(next\);\s*this\.#frame = 0;\s*return;\s*\}/u,
    "the loop writes the exact value at its end and asks for no frame after it");
  assert.match(frame, /this\.#frame = requestAnimationFrame\(step\);$/mu, "the only frame after the first is the one the travel still needs");
  assert.doesNotMatch(source, /setInterval|setTimeout/u, "nothing wakes an idle page");
  assert.match(change, /queueMicrotask\(\(\) => \{\s*if \(this\.#frame === frame\) node\.nodeValue = this\.#formatted\(previous\);\s*\}\);/u,
    "the frame the view paints first shows the number it leaves, not the one it arrives at");
});

test("a new value or a disconnect ends the count in flight", () => {
  assert.match(change, /this\.#value = next;\s*cancelAnimationFrame\(this\.#frame\);\s*this\.#frame = 0;/u, "a value arriving mid-count takes the loop over");
  const detached = source.slice(source.indexOf("disconnectedCallback() {"));
  assert.match(detached, /node\.nodeValue = this\.#formatted\(this\.#value\);/u, "a count cut short leaves the number it was going to settle on");
  assert.match(detached, /cancelAnimationFrame\(this\.#frame\);\s*this\.#frame = 0;/u, "and a detached element leaves no frame behind");
});

test("reduced motion writes the final value and starts nothing", () => {
  const reduced = change.slice(change.indexOf("if (prefersReducedMotion())"));
  const first = change.indexOf("requestAnimationFrame(");
  assert.ok(change.indexOf("if (prefersReducedMotion())") < first, "the window is asked before any frame is requested");
  assert.match(reduced, /^\s*if \(prefersReducedMotion\(\)\) \{\s*node\.nodeValue = this\.#formatted\(next\);\s*return;\s*\}/u, "the settled number, where the old one was");
});

test("the count writes the view's own text node, never the element's text", () => {
  assert.doesNotMatch(code, /textContent|innerText|innerHTML/u, "assigning text would detach the node the view keeps writing into");
  assert.match(change, /const node = this\.#text\(\);\s*if \(!node\) return;/u, "the node is resolved once, before the loop");
  assert.equal(change.match(/node\.nodeValue = /gu)?.length, 4, "every write of the count goes through that node");
  assert.match(source, /#text\(\): Text \| null \{/u);
  assert.match(source, /node\.nodeType === TEXT_NODE/u, "only a text node is written, and anything else is left to the view");
  assert.match(source, /node\.nodeType === TEXT_NODE && node\.nodeValue\?\.trim\(\)/u,
    "a newline or an indent before the number is never the text a count animates in place of it");
});

test("nothing animates outside a change of value", () => {
  assert.doesNotMatch(source.slice(0, source.indexOf("set value(")), /requestAnimationFrame|cancelAnimationFrame/u);
  assert.doesNotMatch(source.slice(source.indexOf("disconnectedCallback() {")), /requestAnimationFrame/u);
});

test("it formats nothing itself and calls the format the view handed it", () => {
  assert.match(source, /#formatted\(value: number\): string \{\s*return \(this\.#format \?\? String\)\(value\);/u);
  assert.match(source, /set format\(next: \(\(value: number\) => string\) \| undefined\) \{/u);
  assert.doesNotMatch(source, /toFixed|toLocaleString|Intl\./u, "one place decides what a number reads like");
});

test("the stylesheet keeps the line box of the number it replaces", () => {
  assert.match(styles, /hui-count \{\s*font-variant-numeric: tabular-nums;/u, "a custom element already inherits the line box and the font");
  assert.doesNotMatch(styles, /min-width/u, "a wide-to-narrow count is the number's own width, never a guessed one");
  assert.doesNotMatch(styles, /backdrop-filter|\banimation\b/u, "the loop is the element's; this sheet draws nothing moving");
});
