import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { effortState, shownThinking } from "./effort-selector.ts";

const source = readFileSync(new URL("./effort-selector.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles/openclaw-chat.css", import.meta.url), "utf8");

test("the effort scale is gradual from Off to the model's highest level", () => {
  const levels = ["off", "minimal", "low", "medium", "high"];
  assert.deepEqual(levels.map((level) => effortState(level, levels).fraction), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(levels.map((level) => effortState(level, levels).index), [0, 1, 2, 3, 4]);
  assert.equal(effortState("low", levels).boost, "");
  assert.equal(effortState("high", levels).boost, "max", "the model's own highest level keeps its glow");
});

test("a saved level the model lacks fits to its highest PI level, never to Ultra", () => {
  assert.deepEqual(effortState("xhigh", ["off", "minimal", "low", "medium", "high"]), {
    level: "high", unset: false, index: 4, fraction: 1, boost: "max",
  });
  assert.equal(shownThinking("xhigh", ["off", "minimal", "low", "medium", "high", "ultra"]), "high");
  assert.equal(shownThinking("max", ["off", "low", "medium", "high"]), "high");
});

test("Ultra is its own stop with its own boost, and a runtime without it sends the model's highest", () => {
  const durable = ["off", "low", "medium", "high", "max", "ultra"];
  assert.deepEqual(effortState("ultra", durable), { level: "ultra", unset: false, index: 5, fraction: 1, boost: "ultra" });
  assert.equal(effortState("max", durable).boost, "max");
  assert.equal(shownThinking("ultra", ["off", "low", "high"]), "high");
});

test("no level is the unset state, not Off", () => {
  assert.deepEqual(effortState("", ["off", "low", "high"]), { level: "off", unset: true, index: 0, fraction: 0, boost: "" });
});

test("an empty model report offers PI's levels", () => {
  assert.deepEqual(effortState("", undefined).level, "off");
  assert.equal(effortState("max", []).boost, "max");
  assert.equal(effortState("high", []).boost, "");
  assert.equal(effortState("ultra", undefined).level, "max", "a runtime without Ultra sends the highest level");
});

test("the selector draws every stop, the gauge's filled arc and Ultra's orbit", () => {
  assert.match(source, /data-state=\$\{at < state\.index \? "passed" : at === state\.index \? "current" : "ahead"\}/u);
  assert.match(source, /stroke-dasharray="100" stroke-dashoffset=\$\{100 - state\.fraction \* 100\}/u);
  assert.match(source, /class="chat-controls__reasoning-spectrum"/u);
  assert.match(source, /state\.boost === "ultra" \? html`<circle class="chat-controls__effort-gauge-orbit"/u);
  assert.match(source, /class="chat-controls__effort-default-action"/u);
});

test("the slider is HUI's <hui-slider>, holding the level's index and the panel's own fill", () => {
  assert.match(source, /<hui-slider\b/u);
  assert.match(source, /min="0"\s+max=\$\{levels\.length - 1\}\s+step="1"/u, "one step per level");
  // One level is a large step here: the library's ten would jump from Off to Ultra on a six-level scale.
  assert.match(source, /largeStep=\$\{effortLargeStep\(levels\)\}/u);
  assert.doesNotMatch(source, /largeStep=\$\{levels\.length/u);
  assert.match(source, /return Math\.max\(1, Math\.round\(\(levels\.length - 1\) \/ 10\)\);/u);
  assert.match(source, /\.value=\$\{state\.index\}/u, "the thumb sits on the level the model offers");
  assert.match(source, /\.fill=\$\{state\.fraction\}/u, "and the paint follows the same fraction");
  assert.match(source, /label="Thinking effort"/u, "the name the native range had");
  assert.match(source, /data-effort-boost=\$\{state\.boost \|\| nothing\}/u, "the glow states stay on the control");
  assert.match(source, /\.valueText=\$\{/u, "a screen reader hears the effort word, never the index");
});

test("a drag paints the panel before the selection renders, and commits once when it ends", () => {
  const live = source.slice(source.indexOf("@hui-input="), source.indexOf("@hui-change="));
  assert.match(live, /slider\.style\.setProperty\("--effort-fill", String\(fraction\)\);/u, "the host carries the fill to its thumb");
  assert.match(live, /rail\.style\.setProperty\("--effort-fill", String\(fraction\)\);/u, "and the rail to the spectrum");
  assert.match(live, /value\.textContent = THINKING_LABELS\[next\];/u, "the header's word follows the thumb");
  assert.match(live, /slider\.dataset\["effortBoost"\] = next === "ultra" \? "ultra"/u, "the glow follows it too");
  assert.match(live, /dot\.setAttribute\("data-state", index < at \? "passed" : index === at \? "current" : "ahead"\)/u);
  // The drag changes no state: only the commit reports the level the operator chose.
  assert.doesNotMatch(live, /onSelect\(/u);
  assert.match(source, /@hui-change=\$\{\(event: CustomEvent<SliderChange>\) => setValue\(Math\.round\(event\.detail\.value\), event\.currentTarget as Element\)\}/u);
});

test("the styles fill, grow and animate with the level; Ultra moves differently from Maximum", () => {
  assert.match(styles, /\.chat-controls__reasoning-spectrum::before\s*\{[^}]*clip-path: inset\(0 calc\(\(1 - var\(--effort-fill, 0\)\) \* 100%\) 0 0\);/su);
  // The SDK's thumb takes the geometry the native one had.
  assert.match(styles, /\.chat-controls__reasoning-range ui-slider-thumb\s*\{[^}]*width: calc\(24px \+ 10px \* var\(--effort-fill, 0\)\);[^}]*height: calc\(18px \+ 4px \* var\(--effort-fill, 0\)\);/su);
  // A browser below the SDK's floor keeps the same thumb on HUI's native range.
  assert.match(styles, /\.chat-controls__reasoning-range > input\[type="range"\]::-webkit-slider-thumb,[^{]*\{[^}]*width: calc\(24px \+ 10px \* var\(--effort-fill, 0\)\);[^}]*height: calc\(18px \+ 4px \* var\(--effort-fill, 0\)\);/su);
  // The unset thumb stays muted, and the ring lands on the thumb that holds the focus.
  assert.match(styles, /\.chat-controls__reasoning-range--unset ui-slider-thumb\s*\{\s*background: var\(--muted\);/u);
  assert.match(styles, /\.chat-controls__reasoning-range ui-slider-thumb:has\(:focus-visible\)\s*\{\s*outline: none;\s*box-shadow: var\(--focus-ring\);/u);
  // The spectrum layer, not the library's track, is what the eye sees.
  assert.match(styles, /\.chat-controls__reasoning-range ui-slider-track,[^{]*\{[^}]*background: transparent;/su);
  assert.match(styles, /\[data-effort-boost="ultra"\] \.chat-controls__effort-gauge-orbit\s*\{\s*animation: chat-effort-ultra-orbit 2\.6s linear infinite;/su);
  assert.match(styles, /\[data-effort-boost="max"\] \.chat-controls__effort-gauge-arc\s*\{\s*animation: chat-effort-max-breathe/su);
  assert.match(styles, /\[data-effort-boost="ultra"\] \.chat-controls__reasoning-spectrum::after\s*\{\s*animation: chat-effort-ultra-shine 2\.6s linear infinite;/su);
  assert.match(styles, /\.chat-controls__reasoning-slider\[data-effort-boost="ultra"\] \.chat-controls__reasoning-range ui-slider-thumb\s*\{\s*animation: chat-effort-ultra-thumb 1\.8s ease-in-out infinite;/su);
  // Every stop still reads: passed, current, ahead.
  for (const state of ["passed", "current", "ahead"]) assert.match(styles, new RegExp(`\\.chat-controls__reasoning-dot\\[data-state="${state}"\\] \\{`, "u"));
  assert.match(styles, /@media \(prefers-reduced-motion: no-preference\)/u);
});
