import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { AUTONOMY_CHOICES, AUTONOMY_DESCRIPTIONS, autonomyDescription, effortLevelLabel, effortState, renderEffortGauge, renderEffortPanelBody, renderEffortSelector, shownThinking } from "./effort-selector.ts";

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

test("a stop names its own model's level, so the same stop is High on one model and Maximum on another", () => {
  // PI's levels for a reasoning model with no map end at High; Opus's map starts at Low. A Durable session appends
  // Ultra to both, so both scales hold six stops and stop 4 is a different level on each: a stop reports the levels its
  // panel was handed.
  const fixture = valueText("high", ["off", "minimal", "low", "medium", "high", "ultra"]);
  const opus = valueText("high", ["low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.equal(fixture(4), "High");
  assert.equal(opus(4), "Maximum");
  assert.equal(opus(2), "High", "the level both models share sits on its own model's stop");
  assert.equal(opus(5), "Ultra", "and Ultra is the last stop of each");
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
  assert.match(styles, /\.chat-controls__reasoning-range > input\[type="range"\]::-webkit-slider-thumb\s*\{[^}]*width: calc\(24px \+ 10px \* var\(--effort-fill, 0\)\);[^}]*height: calc\(18px \+ 4px \* var\(--effort-fill, 0\)\);/su);
  // One pseudo-element per rule: a list that mixed `::-webkit-slider-*` and `::-moz-range-*` was dropped whole by the
  // engine that knew only one of them, so the development server painted neither track nor thumb.
  assert.doesNotMatch(styles, /::-webkit-slider-[a-z-]+\s*,\s*\n[^;{}]*::-moz-range-/u, "a pseudo-element list spans at most one engine");
  assert.match(styles, /\.chat-controls__reasoning-range > input\[type="range"\]::-moz-range-thumb\s*\{[^}]*width: calc\(24px \+ 10px \* var\(--effort-fill, 0\)\);/su, "Firefox's own thumb rule keeps the same size");
  // The unset thumb stays muted, and the ring lands on the thumb that holds the focus, with a `:focus-within` rule for a
  // browser without `:has()`.
  assert.match(styles, /\.chat-controls__reasoning-range--unset ui-slider-thumb\s*\{\s*background: var\(--muted\);/u);
  assert.match(styles, /\.chat-controls__reasoning-range ui-slider-thumb:has\(:focus-visible\)\s*\{\s*outline: none;\s*box-shadow: var\(--focus-ring\);/u);
  const fallback = /@supports not selector\(:has\(\*\)\)\s*\{([\s\S]*?)\n\}/u.exec(styles);
  const withoutHas = fallback?.[1] ?? "";
  assert.ok(withoutHas, "a browser without :has() keeps a focus ring through :focus-within");
  assert.match(withoutHas, /\.chat-controls__reasoning-range ui-slider-thumb:focus-within\s*\{\s*outline: none;\s*box-shadow: var\(--focus-ring\);/u);
  assert.match(withoutHas, /\.questionnaire-card__slider ui-slider-thumb:focus-within/u, "the questionnaire's knob keeps its ring too");
  // The spectrum layer, not the library's track, is what the eye sees.
  assert.match(styles, /\.chat-controls__reasoning-range ui-slider-track,[^{]*\{[^}]*background: transparent;/su);
  assert.match(styles, /\[data-effort-boost="ultra"\] \.chat-controls__effort-gauge-orbit\s*\{\s*animation: chat-effort-ultra-orbit 2\.6s linear infinite;/su);
  assert.match(styles, /\[data-effort-boost="max"\] \.chat-controls__effort-gauge-arc\s*\{\s*animation: chat-effort-max-breathe/su);
  assert.match(styles, /\[data-effort-boost="ultra"\] \.chat-controls__reasoning-spectrum::after\s*\{\s*animation: chat-effort-ultra-shine 2\.6s linear infinite;/su);
  assert.match(styles, /\.chat-controls__reasoning-slider\[data-effort-boost="ultra"\] \.chat-controls__reasoning-range ui-slider-thumb\s*\{\s*animation: chat-effort-ultra-thumb 1\.8s var\(--ease-in-out\) infinite;/su);
  // Every stop still reads: passed, current, ahead.
  for (const state of ["passed", "current", "ahead"]) assert.match(styles, new RegExp(`\\.chat-controls__reasoning-dot\\[data-state="${state}"\\] \\{`, "u"));
  assert.match(styles, /@media \(prefers-reduced-motion: no-preference\)/u);
});

/** Every value bound to a static part ending with `part`, such as `.valueText=`, in drawing order. */
function bound(value: unknown, part: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    for (const child of value) bound(child, part, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      if (text.endsWith(part)) found.push(template.values?.[index]);
    });
    for (const child of template.values) bound(child, part, found);
  }
  return found;
}

/** The format the panel hands its slider, which is what a screen reader announces as the thumb's value. */
function valueText(level: string, levels: readonly string[], unset?: { label: string; action: string }): (at: number) => string {
  const drawn = bound(renderEffortSelector({ label: "Default reasoning", level, levels, disabled: false, unset, onSelect: () => {}, onToggle: () => {} }), ".valueText=");
  assert.equal(drawn.length, 1, "one slider, one format");
  return drawn[0] as (at: number) => string;
}

test("the unset level is announced as the state the header shows, never as the stop it sits on", () => {
  const levels = ["off", "low", "medium", "high"];
  // Settings → Models → Default reasoning on "Use PI default": the header reads PI default, so the thumb says the same
  // thing instead of the Off it happens to sit on.
  const unset = valueText("", levels, { label: "PI default", action: "Use PI default" });
  assert.equal(unset(0), "PI default");
  assert.equal(unset(2), "Medium", "every stop the operator can reach is still its own level");
  // A panel with no unset state announces its levels only.
  assert.equal(valueText("high", levels)(0), "Off");
  assert.equal(valueText("high", levels)(3), "High");
});

/** The markup a render function draws, with its bound values written out. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (!value || typeof value !== "object") return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
  const template = value as { strings?: readonly string[]; values?: unknown[] };
  if (!template.strings || !template.values) return "";
  return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
}

test("the panel body is placement-free, so the model picker and Settings draw the same controls", () => {
  const body = markup(renderEffortPanelBody({
    label: "Thinking",
    level: "high",
    levels: ["off", "low", "medium", "high"],
    disabled: false,
    fast: { on: true, onSelect: () => {} },
    autonomy: { mode: "off", onSelect: () => {} },
    onSelect: () => {},
  })).replace(/\s+/gu, " ");
  assert.doesNotMatch(body, /<details|<summary/u, "the body brings no trigger and no popover of its own");
  assert.match(body, /class="chat-controls__reasoning-panel"/u);
  assert.match(body, /<span class="chat-controls__effort-heading">Effort<\/span> <span class="chat-controls__effort-value" aria-hidden="true" \.textContent=High>/u);
  assert.match(body, /label="Thinking effort"/u);
  assert.match(body, /role="radiogroup" aria-label="Speed"/u);
  assert.match(body, /role="radiogroup" aria-label="Autonomy"/u);
  // The two modes are all on the panel: Off is a real choice, and Autonomous says what it does.
  assert.match(body, /aria-checked=true[^>]*>Off<\/button>/u);
  assert.match(body, /aria-checked=false[^>]*>Autonomous<\/button>/u);
  // Each one names its own mode, so the sheet can tint Autonomous apart from Off and from Speed.
  for (const mode of ["off", "autonomous"]) {
    assert.match(body, new RegExp(`class="chat-controls__speed-option" data-autonomy-option=${mode} `, "u"));
  }
  assert.equal(body.split("data-autonomy-option=").length - 1, 2, "the Speed pair is not an Autonomy choice");
  // Each option explains itself on hover and focus, and the line under the group explains the mode that is on, so the
  // two words are never a choice with no consequence.
  for (const [mode, description] of Object.entries(AUTONOMY_DESCRIPTIONS)) {
    const start = body.indexOf(`data-autonomy-option=${mode} `);
    assert.ok(start >= 0, `${mode} option is drawn`);
    const tag = body.slice(start, body.indexOf(">", start));
    assert.ok(tag.includes(`data-hui-tooltip=${description}`), `${mode} carries its own sentence`);
  }
  assert.ok(body.includes(`<p class="chat-controls__autonomy-hint">${AUTONOMY_DESCRIPTIONS.off}</p>`), "the panel says what the mode that is on does");
  // The pressed option keeps the panel's neutral card and a stronger edge, and only its text names the mode, so Autonomy
  // reads as quietly as Speed beside it.
  for (const [mode, tone] of [["autonomous", "--warn"]] as const) {
    const rule = new RegExp(`\\.chat-controls__speed-option\\[aria-checked="true"\\]\\[data-autonomy-option="${mode}"\\] \\{([^}]*)\\}`, "u").exec(styles)?.[1] ?? "";
    assert.match(rule, new RegExp(`border-color: var\\(--border-strong\\);\\s*color: var\\(${tone}\\);`, "u"), `${mode} takes the stronger edge and its own text colour`);
    assert.doesNotMatch(rule, /background/u, "no tinted box under the pressed mode");
  }
  // The same body, unaltered, is what the standalone trigger holds.
  const standalone = markup(renderEffortSelector({
    label: "Thinking", level: "high", levels: ["off", "low", "medium", "high"], disabled: false,
    fast: { on: true, onSelect: () => {} }, autonomy: { mode: "off", onSelect: () => {} }, onSelect: () => {}, onToggle: () => {},
  })).replace(/\s+/gu, " ");
  assert.ok(standalone.includes(body.trim()), "the trigger's panel is the body, not a second copy of it");
  assert.match(standalone, /^<details class=chat-controls__inline-select chat-controls__effort-picker /u);
});

test("the panel leaves out Effort, Speed or Autonomy where the model or the session does not carry them", () => {
  const one = markup(renderEffortPanelBody({ label: "Thinking", level: "high", levels: ["high"], disabled: false, onSelect: () => {} }));
  assert.doesNotMatch(one, /chat-controls__reasoning-panel/u, "one level is nothing to slide");
  assert.doesNotMatch(one, /Speed|Autonomy/u);
});

test("a disabled Autonomy leaves Effort and Speed usable", () => {
  const body = markup(renderEffortPanelBody({
    label: "Thinking", level: "high", levels: ["off", "low", "high"], disabled: false,
    fast: { on: false, onSelect: () => {} }, autonomy: { mode: "off", onSelect: () => {}, disabled: true }, onSelect: () => {},
  })).replace(/\s+/gu, " ");
  assert.match(body, /label="Thinking effort"[^>]*\?disabled=false/u);
  assert.match(body, /aria-label="Speed">[^<]*<button[^>]*\?disabled=false/u);
  assert.match(body, /aria-label="Autonomy">[^<]*<button[^>]*\?disabled=true/u);
});

test("each Autonomous mode is one sentence the switch, the panel and the tooltips share", () => {
  // Every mode the control offers has its own sentence, in the order the control draws them, and Autonomous says what
  // Settings → Sessions promises: it drives the task to a verified outcome and reports.
  assert.deepEqual(Object.keys(AUTONOMY_DESCRIPTIONS).sort(), AUTONOMY_CHOICES.map(([value]) => value).sort());
  for (const [value, text] of AUTONOMY_CHOICES) {
    const description = AUTONOMY_DESCRIPTIONS[value];
    assert.ok(description.length > 20, `${value} says what the mode does, not just its name`);
    assert.ok(description.endsWith("."), `${value} is one sentence`);
    assert.notEqual(description.toLocaleLowerCase(), text.toLocaleLowerCase(), `${value} explains itself instead of repeating its label`);
    assert.equal(autonomyDescription(value), description);
  }
  assert.match(AUTONOMY_DESCRIPTIONS.off, /waits for you.*no supervisor continues it/u);
  assert.match(AUTONOMY_DESCRIPTIONS.autonomous, /drives the task.*reports when it is done/u);
  // A mode HUI does not know reads as Off, the mode Settings falls back to.
  assert.equal(autonomyDescription("plan-first" as never), AUTONOMY_DESCRIPTIONS.off);
});

test("the panel's Autonomy hint is one muted line under the choices, wrapping inside the popover", () => {
  assert.match(styles, /\.chat-controls__autonomy-hint \{[^}]*margin: 0;[^}]*color: var\(--muted\);[^}]*font-size: 11px;[^}]*line-height: 1\.45;[^}]*overflow-wrap: anywhere;/su);
  assert.doesNotMatch(styles, /\.chat-controls__autonomy-hint \{[^}]*width:[^}]*\}/su, "the line takes the popover's own width and never widens it");
});

test("the gauge reads a level at a glance and carries the bolt only in fast mode", () => {
  const slow = markup(renderEffortGauge(effortState("high", ["off", "low", "high"]), false)).replace(/\s+/gu, " ");
  assert.match(slow, /class="chat-controls__effort-gauge [^"]*" style=--effort-fill: 1 data-effort-boost=max aria-hidden="true"/u);
  assert.match(slow, /stroke-dashoffset=0/u, "the arc fills to the level");
  assert.doesNotMatch(slow, /chat-controls__effort-fast-badge/u);
  const fast = markup(renderEffortGauge(effortState("high", ["off", "low", "high"]), true)).replace(/\s+/gu, " ");
  assert.match(fast, /chat-controls__effort-fast-badge/u);
  // Ultra is its own mark: the orbit joins the dial.
  assert.match(markup(renderEffortGauge(effortState("ultra", ["off", "high", "ultra"]), false)), /chat-controls__effort-gauge-orbit/u);
});

test("a level reads as its own word, and an unset one as the caller's name for it", () => {
  assert.equal(effortLevelLabel("high", ["off", "low", "high"]), "High");
  assert.equal(effortLevelLabel("max", ["off", "low", "high"]), "High", "a level the model lacks reads what PI sends instead");
  assert.equal(effortLevelLabel("", ["off", "low", "high"], { label: "PI default" }), "PI default");
  assert.equal(effortLevelLabel("", ["off", "low", "high"]), "Off", "without an unset state the first stop is its own word");
});
