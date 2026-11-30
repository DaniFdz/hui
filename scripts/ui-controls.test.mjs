/**
 * Keeps native browser controls out of the pages HUI draws with its own control layer, and the UI SDK out of the boot
 * path: no page draws a native date or range input itself, no file under `src/` imports the library statically, and
 * nothing imports the library's stylesheet.
 *
 * The patterns are semantic, not formatting: they forbid the attribute value a native control needs (`type="date"`,
 * however it is spaced or quoted) and the import form that puts the library in a chunk the first paint waits for —
 * never the way a file happens to be laid out.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

/** The attribute as HTML allows it: `type = "date"`, `type='date'` and `type="date"` are one control. */
const typeAttribute = (value) => new RegExp(`type\\s*=\\s*["']${value}["']`, "u");
/** An import of a stylesheet, in any of the forms a module can write. */
const importsStylesheet = (specifier) => new RegExp(`(?:^|[\\s;])(?:import|export)\\s*(?:[^;]*?\\bfrom\\s*)?["']${specifier}["']`, "mu");

/** The control layer itself draws the native fallback a browser without the library keeps: that is where it belongs. */
const CONTROL_LAYER = "src/components/ui-sdk/";
const SOURCES = readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name: `src/${name}`, source: read(`src/${name}`) }));

/**
 * The controls still drawn natively, named one by one with why. Nothing is skipped silently: a file that draws a native
 * control has to appear here, and the entry has to name the attribute it keeps.
 *
 * `src/components/ui-sdk/` is not listed because it is not an exception: it owns the native fallback itself.
 */
const NATIVE_BY_DECISION = [
  { file: "src/views/bots.ts", types: ["time", "datetime-local"], why: "P1: a phone's OS wheel schedules a bot routine, and the beta segmented field needs a real-device check" },
  { file: "src/views/settings-automation.ts", types: ["datetime-local"], why: "P1: the automation schedule keeps the browser's date-time picker until a date-time field is checked on a phone" },
];

const nativeAllowed = (file, type) => NATIVE_BY_DECISION.some((decision) => decision.file === file && decision.types.includes(type));

test("the page this change converts draws no native date input", () => {
  assert.equal(typeAttribute("date").test(read("src/components/usage.ts")), false, "the Usage range is HUI's control (src/components/ui-sdk/date-range.ts)");
});

test("one module draws a native range: the slider's own fallback for a browser below the SDK's floor", () => {
  const drawing = SOURCES
    .filter(({ name, source }) => !name.endsWith(".test.ts") && typeAttribute("range").test(source))
    .map(({ name }) => name);
  assert.deepEqual(drawing, [`${CONTROL_LAYER}slider.ts`], "every slider on a page is HUI's <hui-slider> (src/components/ui-sdk/slider.ts)");
});

test("a slider question and the effort panel draw HUI's slider, in both of its phases", () => {
  for (const file of ["src/components/questionnaire-card.ts", "src/views/effort-selector.ts"]) {
    const source = read(file);
    assert.match(source, /<hui-slider\b/u, `${file} draws HUI's slider`);
    // The live value paints itself and every commit is the caller's own: neither one waits for a re-render.
    assert.match(source, /@hui-input=\$\{/u, `${file} hears the slider's live value`);
  }
  const effort = read("src/views/effort-selector.ts");
  assert.match(effort, /@hui-change=\$\{/u, "the effort panel commits the level the drag ends on");
  assert.match(effort, /label="Thinking effort"/u, "the thumb keeps the name its panel had");
  assert.match(effort, /\.valueText=\$\{/u, "a screen reader hears the level, never its index");
  assert.match(read("src/components/questionnaire-card.ts"), /labelledby=\$\{`\$\{this\.idPrefix\}-title`\}/u, "a question's own title names the thumb");
});

test("a native control a HUI control owns is never drawn without a stated decision", () => {
  const owned = ["date", "time", "datetime-local", "range"];
  const problems = SOURCES
    // A test asserting a fallback is not the app drawing one.
    .filter(({ name }) => !name.startsWith(CONTROL_LAYER) && !name.endsWith(".test.ts"))
    .flatMap(({ name, source }) =>
      owned.filter((type) => typeAttribute(type).test(source) && !nativeAllowed(name, type)).map((type) => `${name} draws a native ${type} input`));
  assert.deepEqual(problems, [], "name the file in NATIVE_BY_DECISION with why it stays native, or draw HUI's control");
});

test("every decision to keep a native control names the file, the attributes and the reason", () => {
  for (const decision of NATIVE_BY_DECISION) {
    assert.ok(decision.types.length > 0, decision.file);
    assert.ok(decision.why.trim().length > 0, decision.file);
  }
  const declared = NATIVE_BY_DECISION.map((decision) => decision.file);
  assert.equal(new Set(declared).size, declared.length, "one entry per file, so a reader sees every exception at once");
});

test("the UI SDK is imported only dynamically, and only by its loader", () => {
  // `import("@ui-sdk/…")` is the one allowed form: it downloads at the point of use. Anything else — `import … from`,
  // a bare `import "@ui-sdk/…"`, a re-export — puts the library in the module graph every boot pays for.
  const staticImport = /(?:^|[\s;])(?:import|export)\s+(?:[^;]*?\bfrom\s+)?["']@ui-sdk\//mu;
  const problems = SOURCES.filter(({ source }) => staticImport.test(source)).map(({ name }) => `${name} imports @ui-sdk/ statically`);
  assert.deepEqual(problems, [], "import the entry inside components/ui-sdk/loader.ts with await import()");

  const loaders = SOURCES.filter(({ source }) => /import\(\s*["']@ui-sdk\//u.test(source)).map(({ name }) => name);
  assert.deepEqual(loaders, ["src/components/ui-sdk/loader.ts"], "the loader is the only module that imports the library, at the point of use");
});

test("the library's stylesheet is never imported: HUI styles the parts it draws", () => {
  const problems = SOURCES.filter(({ source }) => importsStylesheet("@ui-sdk/core/web.css").test(source)).map(({ name }) => name);
  assert.deepEqual(problems, [], "HUI styles them in styles/ui-sdk-controls.css");
});
