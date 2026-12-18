import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import "./agent-time-split.ts";

test("agent-time-split registers and renders a decorative tick strip with one accessible stop per part", () => {
  assert.equal(customElements.get("hui-agent-time-split") !== undefined, true);
  const source = readFileSync(new URL("./agent-time-split.ts", import.meta.url), "utf8");
  assert.match(source, /class="ats-strip" aria-hidden="true"/u, "the strip is decoration");
  assert.match(source, /aria-label=\$\{label\}/u, "each part reads its name, time and share");
  assert.match(source, /@pointerenter=.*this\.#setActive\(slice\.id\)/u);
  assert.match(source, /@focus=\$\{\(\) => this\.#setActive\(slice\.id\)\}/u);
  assert.match(source, /this\.live && sliceIndex === firstPositive/u, "the last tick of the first positive part shimmers live");
  assert.match(source, /normalizeTimeSlices\(this\.slices\)/u);
});

test("agent-time-split CSS stays blur-free, honors reduced motion and steps the legend aside under 420px", () => {
  const css = readFileSync(new URL("../styles/agent-time-split.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /backdrop-filter\s*:/u);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/u);
  assert.match(css, /@container \(max-width: 420px\)/u);
  assert.match(css, /\.ats-legend \{\s*display: none;\s*\}/u);
  assert.match(css, /\.ats-part__label \{\s*display: block;\s*\}/u);
});
