/**
 * Keeps native browser controls out of the pages HUI draws with its own control layer, and the UI SDK out of the boot
 * path: no page draws a native date or range input itself, no file under `src/` imports the library statically, and
 * nothing imports the library's stylesheet — in a module or in a stylesheet.
 *
 * The patterns are semantic, not formatting: they forbid the attribute value a native control needs (`type=date`,
 * `type = 'date'`, `type="date"`) and the import form that puts the library in a chunk the first paint waits for,
 * whatever whitespace or quoting a file happens to use. A call site is proven by the tag it draws, never by a comment
 * that mentions it, and a helper that writes `type="${args.type}"` is proven by the types it declares it accepts.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

/** The attribute as HTML allows it: `type=date`, `type = "date"` and `type='date'` are one control. */
const typeAttribute = (value) => new RegExp(`type\\s*=\\s*["']?${value}(?=["'\\s/>])`, "u");
/** The import forms a module can write, with or without whitespace: `import … from`, `import(…)` and a bare `import`. */
const importsStylesheet = (specifier) => new RegExp(`(?:^|[\\s;])(?:import|export)\\s*(?:[^;]*?\\bfrom\\s*)?["'\`]${specifier}["'\`]`, "mu");
/** A comment, so a file that only mentions a selector or an attribute never satisfies an assertion about drawing it. */
const withoutComments = (source) => source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/(^|[^:"'`])\/\/[^\n]*/gu, "$1");

/** The control layer itself draws the native fallback a browser without the library keeps: that is where it belongs. */
const CONTROL_LAYER = "src/components/ui-sdk/";
/**
 * The control layer is not one exemption: each native control it draws is pinned to the file that owns that control's
 * fallback, so a second file in the layer cannot quietly draw one too.
 */
const CONTROL_LAYER_OWNERS = {
  date: [`${CONTROL_LAYER}date-range.ts`],
  range: [`${CONTROL_LAYER}slider.ts`],
};
/** The module that turns a Settings page's requested field into markup, so a native type is declared there, not drawn. */
const SETTINGS_LAYOUT = "src/views/settings-layout.ts";
/**
 * The native controls whose own picker a HUI control replaces: drawing one is a decision a reader sees, never an
 * accident, and asking the Settings layout helper for one is the same decision.
 */
const OWNED_TYPES = ["date", "time", "datetime-local", "range"];
const SOURCES = readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name: `src/${name}`, source: read(`src/${name}`) }));
const STYLESHEETS = readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".css"))
  .map((name) => ({ name: `src/${name}`, source: read(`src/${name}`) }));
/**
 * The Settings pages, derived the way `scripts/settings-patterns.test.mjs` derives them: every `settings*.ts` view
 * except the layout module, which is the helper itself, and every module under `src/components/settings/`.
 */
const SETTINGS_PAGES = SOURCES
  .filter(({ name }) => !name.endsWith(".test.ts"))
  .filter(({ name }) => (name.startsWith("src/views/settings") && name !== SETTINGS_LAYOUT) || name.startsWith("src/components/settings/"))
  .map(({ name }) => name);

/**
 * The controls still drawn natively, named one by one with why. Nothing is skipped silently: a file that draws a native
 * control has to appear here, and the entry has to name the attribute it keeps — or, for the module that writes
 * `type="${args.type ?? "text"}"`, every native type it declares it can render.
 *
 * `src/components/ui-sdk/` is not listed because it is not an exception: it owns the native fallback itself, pinned by
 * `CONTROL_LAYER_OWNERS` above.
 */
const NATIVE_BY_DECISION = [
  { file: "src/views/bots.ts", types: ["time", "datetime-local"], why: "P1: a phone's OS wheel schedules a bot routine, and the beta segmented field needs a real-device check" },
  {
    file: SETTINGS_LAYOUT,
    types: ["datetime-local", "date", "time"],
    // The helper draws no literal: it writes the type a page asks for, so the control it keeps native is the union it
    // declares it accepts (`SettingsInputArgs`), and that declaration is what this entry is proven against.
    declares: true,
    why: "P1: they are Settings' own fields and still the browser's picker until the control layer converts them to HUI's controls, after a date-time field is checked on a phone",
  },
];

const nativeAllowed = (file, type) => NATIVE_BY_DECISION.some((decision) => decision.file === file && decision.types.includes(type))
  || (CONTROL_LAYER_OWNERS[type] ?? []).includes(file);

/**
 * The input types a module declares it can render: the string literals of its `type` property, read from the declaration
 * rather than from one exact line or a comment. A helper that writes `type="${args.type ?? "text"}"` names the control
 * it can draw nowhere else, so this list is the control.
 */
function declaredInputTypes(file) {
  const declarations = [...withoutComments(read(file)).matchAll(/(?:^|\n)\s*type\?\s*:\s*([^;\n]+)/gu)];
  assert.ok(declarations.length > 0, `${file} declares the input types it can render`);
  // One declaration, so this reads that union rather than guessing between two.
  assert.equal(declarations.length, 1, `${file} declares the input types it renders in one place`);
  const types = [...declarations[0][1].matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
  assert.ok(types.length > 0, `${file} declares the input types it can render`);
  return types;
}

/** Each `<hui-slider …` opening tag, read to its own closing `>`: the call site, never a line that mentions it. */
function sliderTags(file) {
  const source = withoutComments(read(file));
  const tags = [];
  const needle = "<hui-slider";
  for (let start = source.indexOf(needle); start >= 0; start = source.indexOf(needle, start + 1)) {
    // The tag's attributes hold template values, and those hold quotes, braces and `>` of their own: only a `>` outside
    // a value ends the tag.
    let quote;
    let depth = 0;
    let at = start + needle.length;
    for (; at < source.length; at += 1) {
      const char = source[at];
      if (quote) {
        if (char === "\\") at += 1;
        else if (char === quote) quote = undefined;
      } else if (char === "\"" || char === "'" || char === "`") quote = char;
      else if (char === "$" && source[at + 1] === "{") {
        depth += 1;
        at += 1;
      } else if (depth > 0) depth += char === "}" ? -1 : char === "{" ? 1 : 0;
      else if (char === ">") break;
    }
    tags.push(source.slice(start, at + 1));
  }
  return tags;
}

test("the page this change converts draws no native date input", () => {
  assert.equal(typeAttribute("date").test(read("src/components/usage.ts")), false, "the Usage range is HUI's control (src/components/ui-sdk/date-range.ts)");
});

test("one module draws a native range: the slider's own fallback for a browser below the SDK's floor", () => {
  const drawing = SOURCES
    .filter(({ name, source }) => !name.endsWith(".test.ts") && typeAttribute("range").test(source))
    .map(({ name }) => name);
  assert.deepEqual(drawing, [`${CONTROL_LAYER}slider.ts`], "every slider on a page is HUI's <hui-slider> (src/components/ui-sdk/slider.ts)");
});

test("one module draws a native date input: the date range's own fallback", () => {
  const drawing = SOURCES
    .filter(({ name, source }) => !name.endsWith(".test.ts") && typeAttribute("date").test(source))
    .map(({ name }) => name);
  assert.deepEqual(drawing, [`${CONTROL_LAYER}date-range.ts`], "every date field on a page is HUI's <hui-date-range> (src/components/ui-sdk/date-range.ts)");
});

test("a slider question and the effort panel draw HUI's slider, in both of its phases", () => {
  for (const file of ["src/components/questionnaire-card.ts", "src/views/effort-selector.ts"]) {
    const tags = sliderTags(file);
    assert.ok(tags.length > 0, `${file} draws HUI's slider`);
    // The live value paints itself and every commit is the caller's own: neither one waits for a re-render. The handler
    // is proven on the tag the file draws, so a comment about it proves nothing.
    assert.ok(tags.some((tag) => tag.includes("@hui-input=${")), `${file} hears the slider's live value on the element it draws`);
  }
  const effort = read("src/views/effort-selector.ts");
  assert.ok(sliderTags("src/views/effort-selector.ts").some((tag) => tag.includes("@hui-change=${")), "the effort panel commits the level the drag ends on");
  assert.match(effort, /label="Thinking effort"/u, "the thumb keeps the name its panel had");
  assert.match(effort, /\.valueText=\$\{/u, "a screen reader hears the level, never its index");
  assert.match(read("src/components/questionnaire-card.ts"), /labelledby=\$\{`\$\{this\.idPrefix\}-title`\}/u, "a question's own title names the thumb");
});

test("a native control a HUI control owns is never drawn without a stated decision", () => {
  const problems = SOURCES
    // A test asserting a fallback is not the app drawing one.
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .flatMap(({ name, source }) =>
      OWNED_TYPES.filter((type) => typeAttribute(type).test(source) && !nativeAllowed(name, type)).map((type) => `${name} draws a native ${type} input`));
  assert.deepEqual(problems, [], "name the file in NATIVE_BY_DECISION with why it stays native, or draw HUI's control");
});

test("every decision to keep a native control names the file, the attributes and the reason", () => {
  for (const decision of NATIVE_BY_DECISION) {
    assert.ok(decision.types.length > 0, decision.file);
    assert.ok(decision.why.trim().length > 0, decision.file);
    // An exception that outlives its control is a lie about the code: the file must still draw what it is excused for, or
    // still declare that it can draw it.
    const known = decision.declares ? declaredInputTypes(decision.file) : undefined;
    for (const type of decision.types) {
      assert.equal(
        known ? known.includes(type) : typeAttribute(type).test(read(decision.file)),
        true,
        decision.declares
          ? `${decision.file} no longer declares a native ${type} input it can render: drop it from its entry in NATIVE_BY_DECISION`
          : `${decision.file} no longer draws a native ${type} input: drop its entry from NATIVE_BY_DECISION`,
      );
    }
  }
  const declared = NATIVE_BY_DECISION.map((decision) => decision.file);
  assert.equal(new Set(declared).size, declared.length, "one entry per file, so a reader sees every exception at once");
  // The other half of the same rule: an entry cannot under-cover its control either. A native type the helper starts
  // accepting is an exception a reader has to see, not one the type union implies.
  const helper = NATIVE_BY_DECISION.find((decision) => decision.declares);
  assert.ok(helper, "the module that turns a requested type into a field has an entry");
  assert.deepEqual(
    OWNED_TYPES.filter((type) => declaredInputTypes(helper.file).includes(type)).sort(),
    [...helper.types].sort(),
    `${helper.file} declares a native type its entry does not name`,
  );
});

test("a Settings page asks only for the native types the helper declares it renders", () => {
  assert.ok(SETTINGS_PAGES.includes("src/views/settings-automation.ts"), "the derived page set covers the Settings pages");
  const declared = declaredInputTypes(SETTINGS_LAYOUT);
  const asked = SETTINGS_PAGES.flatMap((name) => [...withoutComments(read(name)).matchAll(/\btype\s*:\s*"([^"]+)"/gu)]
    .map((match) => ({ file: name, type: match[1] })));
  // A scan that reads nothing would agree with every page: the pages do ask for types, they are just not native ones.
  assert.ok(asked.length > 0, "the scan reads the field types Settings pages ask for");
  const undeclared = asked
    .filter(({ type }) => OWNED_TYPES.includes(type) && !declared.includes(type))
    .map(({ file, type }) => `${file} asks ${SETTINGS_LAYOUT} for a native ${type} field, which it does not declare`);
  assert.deepEqual(undeclared, [], `${SETTINGS_LAYOUT} has to declare every native type a page asks it for, and the entry in NATIVE_BY_DECISION has to name it`);
});

test("the control layer's native fallbacks are pinned to the files that own them, and are still drawn there", () => {
  for (const [type, files] of Object.entries(CONTROL_LAYER_OWNERS)) {
    for (const file of files) {
      assert.equal(typeAttribute(type).test(read(file)), true, `${file} owns the native ${type} fallback, so it has to draw it`);
    }
  }
});

test("the UI SDK is imported only dynamically, and only by its loader", () => {
  // `import("@ui-sdk/…")` is the one allowed form: it downloads at the point of use. Anything else — `import … from`,
  // `import{x}from"…"`, a bare `import "@ui-sdk/…"`, a re-export — puts the library in the module graph every boot pays for.
  const staticImport = /(?:^|[\s;])(?:import|export)\s*(?:[^;]*?\bfrom\s*)?["'`]@ui-sdk\//mu;
  const problems = SOURCES.filter(({ source }) => staticImport.test(source)).map(({ name }) => `${name} imports @ui-sdk/ statically`);
  assert.deepEqual(problems, [], "import the entry inside components/ui-sdk/loader.ts with await import()");

  const loaders = SOURCES.filter(({ source }) => /import\(\s*["']@ui-sdk\//u.test(source)).map(({ name }) => name);
  assert.deepEqual(loaders, ["src/components/ui-sdk/loader.ts"], "the loader is the only module that imports the library, at the point of use");
});

test("the library is never imported: not by a module, and not by a stylesheet", () => {
  const problems = SOURCES.filter(({ source }) => importsStylesheet("@ui-sdk/core/web.css").test(source)).map(({ name }) => name);
  assert.deepEqual(problems, [], "HUI styles them in styles/ui-sdk-controls.css");

  // The library's stylesheet is one `@import` away from being in every boot: a `.css` file under `src/` may name the
  // library only in a comment explaining why it is not imported.
  const sheets = STYLESHEETS.filter(({ source }) => /@ui-sdk\//u.test(withoutComments(source))).map(({ name }) => name);
  assert.deepEqual(sheets, [], "no stylesheet under src/ imports or names @ui-sdk/ outside a comment");
});
