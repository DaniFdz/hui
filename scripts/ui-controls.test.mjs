/**
 * Keeps native browser controls out of the pages HUI draws with its own control layer, and the UI SDK out of the boot
 * path: no page draws a native date, time, colour or range input itself, no file under `src/` imports the library
 * statically, and nothing imports the library's stylesheet — in a module or in a stylesheet.
 *
 * The patterns are semantic, not formatting: they forbid the attribute value a native control needs (`type=date`,
 * `type = 'date'`, `type="date"`) and the import form that puts the library in a chunk the first paint waits for,
 * whatever whitespace or quoting a file happens to use. A call site is proven by the tag it draws, never by a comment
 * that mentions it, and the Settings layout helper — which writes `type="${args.type}"` and draws no literal — is proven
 * by the wrapper each of its branches returns directly, and by the types it declares it accepts.
 *
 * It also keeps each surface the library draws in one seam: an overlay, a tab strip, the sidebar tree, the command
 * palette, the composer menus' listbox and the split divider are drawn by `src/components/ui-sdk/` and by the surface
 * that owns them, never hand-rolled beside them. The shell's toast is the same kind of seam, for a reason of its own:
 * the library's toaster stacks three notices in a region and announces none of them, so HUI keeps its one announced
 * notice in `toast.ts`. The two primitives HUI retired last — the switch and the progress bar — are HUI-owned:
 * a page draws `<hui-switch>` or `<hui-progress>`, each wrapper paints HUI's own control first and upgrades in place to
 * the library's, and the Web Awesome tags they replaced are drawn nowhere.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
 * The control layer is not one exemption: each native control it draws is pinned to the files that own that control's
 * fallback, so a second file in the layer cannot quietly draw one too. A date is two controls — the range's two native
 * fields and the single field's fallback — and the single date field owns both of its native types.
 */
const CONTROL_LAYER_OWNERS = {
  date: [`${CONTROL_LAYER}date-field.ts`, `${CONTROL_LAYER}date-range.ts`],
  "datetime-local": [`${CONTROL_LAYER}date-field.ts`],
  time: [`${CONTROL_LAYER}time-field.ts`],
  color: [`${CONTROL_LAYER}color-field.ts`],
  range: [`${CONTROL_LAYER}slider.ts`],
};
/** The module that turns a Settings page's requested field into markup, so a native type is declared there, not drawn. */
const SETTINGS_LAYOUT = "src/views/settings-layout.ts";
/**
 * The native controls whose own picker a HUI control replaces: drawing one is a decision a reader sees, never an
 * accident, and asking the Settings layout helper for one is the same decision.
 */
const OWNED_TYPES = ["date", "time", "datetime-local", "color", "range"];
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

/** Whether the control layer owns this native control's fallback in this file, which is where it belongs. */
const nativeAllowed = (file, type) => (CONTROL_LAYER_OWNERS[type] ?? []).includes(file);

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

/**
 * The body of `renderSettingsInput`, read to its own closing brace. The helper draws no literal date or time: it writes
 * the type a page asks for, so the control it draws is proven by the branch that tests a type and the wrapper it returns
 * from it, which is the tag a reader of the source sees.
 */
function renderSettingsInputBody() {
  const source = withoutComments(read(SETTINGS_LAYOUT));
  const start = source.indexOf("export function renderSettingsInput(");
  assert.ok(start >= 0, `${SETTINGS_LAYOUT} exports renderSettingsInput, the helper every Settings field is drawn with`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === "{") depth += 1;
    else if (source[at] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, at + 1);
    }
  }
  assert.fail(`${SETTINGS_LAYOUT}: renderSettingsInput has no end`);
}

/**
 * The branch `renderSettingsInput` writes for each type it draws with a wrapper: the condition exactly as the helper
 * writes it, from `if (` to its closing `)`, and the tag that branch has to return. A branch is proven by what it
 * returns first — its condition, `{`, then that `return` — so a nested `if` that returns the wrapper and falls through to
 * the native field below is not the branch a reader sees, and the requested type would reach the browser's own picker.
 */
const WRAPPER_BRANCH = {
  date: { condition: `if (args.type === "date" || args.type === "datetime-local")`, wrapper: "hui-date-field" },
  "datetime-local": { condition: `if (args.type === "date" || args.type === "datetime-local")`, wrapper: "hui-date-field" },
  time: { condition: `if (args.type === "time")`, wrapper: "hui-time-field" },
};

/** The condition as a pattern: the characters it has that a regular expression would read. */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Which modules draw one native control, comments excluded: the tag a file draws, never a line that mentions it. */
function drawers(type) {
  return SOURCES
    .filter(({ name, source }) => !name.endsWith(".test.ts") && typeAttribute(type).test(withoutComments(source)))
    .map(({ name }) => name)
    .sort();
}

test("every native control the control layer owns is drawn in the files that own it, and nowhere else", () => {
  const problems = [];
  for (const [type, owners] of Object.entries(CONTROL_LAYER_OWNERS)) {
    // A missing file is a readable violation, not an unhandled ENOENT: the report names what the pin expected.
    for (const owner of owners) {
      if (!existsSync(new URL(owner, root))) problems.push(`${owner} is pinned as the owner of the native ${type} fallback, but the file does not exist`);
    }
    const drawn = drawers(type);
    if (drawn.join() !== [...owners].sort().join()) {
      problems.push(`native ${type} inputs are drawn by ${drawn.join(", ") || "nothing"}; ${CONTROL_LAYER} pins ${[...owners].sort().join(", ")}`);
    }
  }
  assert.deepEqual(problems, [], "a native fallback belongs to the one module that draws that control (src/components/ui-sdk/)");
});

test("the Settings layout helper returns its control from the branch for each native date or time type it declares", () => {
  const body = renderSettingsInputBody();
  const declared = declaredInputTypes(SETTINGS_LAYOUT);
  const problems = [];
  // A native field drawn above the wrapper is the same bug from the other side: the helper writes one `return html\`<input`
  // for every other type, and nothing may take a declared date or time type down it first.
  const wrapperReturn = body.search(/return html`\s*<hui-(?:date|time)-field[\s>]/u);
  const nativeReturn = body.search(/return html`\s*<input[\s>]/u);
  if (nativeReturn >= 0 && (wrapperReturn < 0 || nativeReturn < wrapperReturn)) {
    problems.push(`${SETTINGS_LAYOUT} returns a native <input> before the wrapper a declared date or time type needs`);
  }
  for (const type of OWNED_TYPES.filter((owned) => declared.includes(owned))) {
    const branch = WRAPPER_BRANCH[type];
    const owners = CONTROL_LAYER_OWNERS[type].join(", ");
    if (!branch) {
      problems.push(`${SETTINGS_LAYOUT} declares it renders a native ${type} field, but no wrapper is pinned for that type (${owners})`);
      continue;
    }
    if (!body.includes(branch.condition)) {
      problems.push(`${SETTINGS_LAYOUT} declares it renders a native ${type} field, but renderSettingsInput has no branch for it (${owners})`);
      continue;
    }
    // The branch's own first statement, read from the condition the helper writes: a wrapper reached through a nested
    // `if` is not this branch, and falling through to the native field would draw the browser's picker. The whitespace
    // between `html\`` and the tag is a template's own, not the branch's.
    const direct = new RegExp(`${escapeRegExp(branch.condition)}\\s*\\{\\s*return html\`\\s*<${branch.wrapper}[\\s>]`, "u");
    if (!direct.test(body)) {
      problems.push(`the ${type} branch of ${SETTINGS_LAYOUT} does not return <${branch.wrapper}> from that branch (${owners})`);
    }
  }
  assert.deepEqual(problems, [], "a date or time field reaches a Settings page as HUI's control, never as the browser's picker");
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

test("a native control a HUI control owns is drawn only by the module that owns its fallback", () => {
  const problems = SOURCES
    // A test asserting a fallback is not the app drawing one, and a comment mentioning a tag is not a control.
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .flatMap(({ name, source }) =>
      OWNED_TYPES.filter((type) => typeAttribute(type).test(withoutComments(source)) && !nativeAllowed(name, type))
        .map((type) => `${name} draws a native ${type} input`));
  assert.deepEqual(problems, [], `draw HUI's control (${CONTROL_LAYER})`);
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
  assert.deepEqual(undeclared, [], `${SETTINGS_LAYOUT} has to declare every native type a page asks it for`);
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

test("the menu seam draws the submenu the library's own renderer draws, tag for tag", () => {
  // The seam builds the library's submenu by hand — its wrapper, the row that opens it and the panel it opens — because the
  // library's elements take the view's children through HUI's own relocation. Nothing else checks those three tag names
  // against the package, so a rename upstream would show up here rather than as a submenu that draws nothing.
  const menu = read("src/components/ui-sdk/menu.ts");
  const tags = [...menu.matchAll(/MENU_SUB = \{ root: "([^"]+)", trigger: "([^"]+)", content: "([^"]+)" \}/gu)];
  assert.equal(tags.length, 1, "the seam names the library's submenu parts once");
  const defined = readFileSync(new URL("node_modules/@ui-sdk/web/dist/menu.js", root), "utf8");
  for (const tag of tags[0].slice(1)) {
    assert.match(defined, new RegExp(`tag: "${tag}"`, "u"), `${tag} is a part the library defines`);
  }
  // `renderMenuItems`'s `type: "submenu"` case appends the trigger first, then the panel it opens.
  assert.match(defined, /sub\.append\(trigger, content\)/u, "the wrapper holds the row, then its panel");
});

test("the library is never imported: not by a module, and not by a stylesheet", () => {
  const problems = SOURCES.filter(({ source }) => importsStylesheet("@ui-sdk/core/web.css").test(source)).map(({ name }) => name);
  assert.deepEqual(problems, [], "HUI styles them in styles/ui-sdk-controls.css");

  // The library's stylesheet is one `@import` away from being in every boot: a `.css` file under `src/` may name the
  // library only in a comment explaining why it is not imported.
  const sheets = STYLESHEETS.filter(({ source }) => /@ui-sdk\//u.test(withoutComments(source))).map(({ name }) => name);
  assert.deepEqual(sheets, [], "no stylesheet under src/ imports or names @ui-sdk/ outside a comment");
});


/**
 * The native `<select>` a page could draw instead of HUI's picker, and the hand-rolled listbox the whole app is allowed
 * to draw. Both are named one by one, with why: a file that draws one is a decision a reader sees, and the lane named
 * beside it only keeps the ones it names.
 */
const selectTag = (source) => /<select(?=[\s>])/u.test(withoutComments(source));
const PICKER = "src/components/select-picker.ts";
/** The one module that turns options into a list: every composer menu draws its list through it. */
const LISTBOX_OWNER = "src/components/ui-sdk/listbox.ts";
/** The composer's two views, which hand-rolled a listbox each before the seam: the guard proves they draw none now. */
const COMPOSER_VIEWS = ["src/views/slash-menu.ts", "src/views/local-path-menu.ts"];
/** The roles a hand-rolled listbox is: its container, and the rows it calls options. */
const LISTBOX_ROLES = ["listbox", "option"];
/**
 * The role a hand-rolled listbox is drawn with, in the forms a file writes it: authored — Lit writes `role="listbox"`,
 * `role='option'`, ``role=`option` `` and `role=listbox` alike — or written by script, `setAttribute("role", "listbox")`.
 * A role bound to an expression is read when the expression names the role it binds (`role=${isList ? "listbox" :
 * "grid"}`, `role="${isList ? "option" : "grid"}"` and `setAttribute("role", isList ? "listbox" : "grid")`). That
 * is the rule's name-based limit as well as its reach: HUI binds the roles it is not about the same way
 * (`role=${failed ? "alert" : "status"}`, `role=${props.tone}`), so a binding that never names a listbox is not evidence
 * of one, and a constant that holds a role (`role=${LISTBOX}`) is outside a rule that reads names. The attribute is read
 * whole, so `data-role` is not it.
 */
const listboxRolePattern = (roles) => new RegExp(
  String.raw`(?<![\w-])role\s*=\s*["\x60']?(?:${roles.join("|")})(?=["\x60'\s/>])`
  + String.raw`|(?<![\w-])role\s*=\s*["\x60']?\$\{[^{}]*["\x60'](?:${roles.join("|")})["\x60'][^{}]*\}`
  + String.raw`|\bsetAttribute\(\s*["\x60']role["\x60']\s*,\s*(?:\$\{)?[^;{}]*["\x60'](?:${roles.join("|")})["\x60']`,
  "u",
);
/**
 * A selector query's own selector: `querySelector('[role="option"]')` asks the DOM for a row the file did not draw, so
 * the first argument of the four query methods — with the generic a TypeScript call site writes before the `(` — is
 * removed before a file is read, and only that argument, never the line it sits on.
 */
const SELECTOR_QUERY = /\b(?:querySelector|querySelectorAll|closest|matches)(?:\s*<[^<>]*>)?\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/gu;
const withoutSelectorQueries = (source) => source.replace(SELECTOR_QUERY, (query) => query.slice(0, query.indexOf("(") + 1));
/** Whether a file draws one of `roles`: its comments and its selector queries are not drawings, so both go first. */
const drawsListboxRole = (source, roles = LISTBOX_ROLES) => listboxRolePattern(roles).test(withoutSelectorQueries(withoutComments(source)));
/**
 * The surfaces that still draw a native `<select>`. Empty since P2 moved the routine form's last two selects to
 * `hui-select-picker`; the seam stays for a later surface, which names itself here with why it keeps the native one.
 */
const NATIVE_SELECT_BY_DECISION = [];
/**
 * The hand-rolled listboxes HUI keeps, one per file, each with the lane that owns it. The composer's list is not one of
 * them: it is `LISTBOX_OWNER`, and `COMPOSER_VIEWS` draw theirs through it. The command palette's wrapper is named by
 * path because `COMMAND_OWNER`, in its own section below, is the same file.
 */
const LISTBOX_BY_DECISION = [
  {
    file: "src/components/jira-link-dialog.ts",
    lane: "P3",
    why: "P3: the Jira work-item search list owns its own focusable results",
  },
  {
    file: "src/views/directory-picker.ts",
    lane: "P3",
    why: "P3: New Session's directory suggestions keep focus in the path field",
  },
  {
    file: "src/views/home.ts",
    lane: "P3",
    why: "P3: New Session's branch suggestions and the chat's model list are not composer menus",
  },
  {
    file: PICKER,
    lane: "P2",
    why: "P2: the picker's below-floor fallback (support.ts) keeps its own listbox until the library can be the control",
  },
  {
    file: "src/components/ui-sdk/command.ts",
    lane: "P4",
    why: "P4: <ui-command> owns the palette's ARIA above the floor; this is its fallback below it",
  },
];

test("no page draws a native select outside the one the phase names", () => {
  const drawing = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => selectTag(source))
    .map(({ name }) => name);
  assert.deepEqual(
    drawing,
    NATIVE_SELECT_BY_DECISION.map((decision) => decision.file),
    "draw HUI's <hui-select-picker>, or name the file in NATIVE_SELECT_BY_DECISION with why it stays native",
  );
});

test("the only hand-rolled listbox on the select surface is the picker's floor fallback, and the SDK path draws the library's list", () => {
  // Which files may draw one is the whole app's question, and the guard below answers it; this rule keeps the picker's
  // own two paths apart, so a new render path cannot quietly hand-roll a listbox beside the library's.
  const source = withoutComments(read(PICKER));
  const fallback = source.slice(source.indexOf("private renderFallback()"));
  assert.ok(fallback.length > 0, `${PICKER} draws its fallback in one method`);
  assert.equal(drawsListboxRole(fallback), true, `${PICKER} draws its hand-rolled listbox in its fallback`);
  assert.equal(drawsListboxRole(source.slice(0, source.indexOf("private renderFallback()"))), false, "the SDK path never writes the listbox role itself");
  assert.match(source, /<ui-select-list\b/u, "the SDK path draws the library's list");
});

test("one seam draws a hand-rolled listbox, and every other file is a named decision", () => {
  const drawing = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => drawsListboxRole(source))
    .map(({ name }) => name)
    .toSorted();
  assert.deepEqual(
    drawing,
    [LISTBOX_OWNER, ...LISTBOX_BY_DECISION.map((decision) => decision.file)].sort(),
    [
      `draw a list with renderListbox (${LISTBOX_OWNER}), or name the file in LISTBOX_BY_DECISION with why it keeps its own`,
      `the composer's two views draw neither role: ${COMPOSER_VIEWS.join(", ")}`,
      `files that draw a listbox or an option: ${drawing.join(", ") || "none"}`,
    ].join("\n"),
  );
  // An empty scan would agree with everything: the seam draws both roles, and the two views it replaced draw neither.
  const owner = read(LISTBOX_OWNER);
  for (const role of LISTBOX_ROLES) assert.equal(drawsListboxRole(owner, [role]), true, `${LISTBOX_OWNER} draws role="${role}"`);
  for (const file of COMPOSER_VIEWS) assert.equal(drawsListboxRole(read(file)), false, `${file} draws its list through ${LISTBOX_OWNER}`);
});

test("every decision to keep a native select names why, and still draws it", () => {
  for (const decision of NATIVE_SELECT_BY_DECISION) {
    assert.ok(decision.why.trim().length > 0, decision.file);
    assert.match(decision.why, /P2/u, `${decision.file} names the phase that owns the exception`);
    assert.equal(selectTag(read(decision.file)), true, `${decision.file} no longer draws a native select: drop its entry`);
  }
  const files = NATIVE_SELECT_BY_DECISION.map((decision) => decision.file);
  assert.equal(new Set(files).size, files.length, "one entry per file, so a reader sees every exception at once");
});

test("every decision names why and its lane, and still draws it", () => {
  for (const decision of LISTBOX_BY_DECISION) {
    assert.ok(decision.why.trim().length > 0, decision.file);
    assert.ok(decision.why.startsWith(decision.lane), `${decision.file} names the lane that owns the exception (${decision.lane})`);
    assert.equal(drawsListboxRole(read(decision.file)), true, `${decision.file} no longer draws a hand-rolled listbox: drop its entry`);
  }
  const files = LISTBOX_BY_DECISION.map((decision) => decision.file);
  assert.equal(new Set(files).size, files.length, "one entry per file, so a reader sees every exception at once");
});

test("the listbox rule reads every form it exists for", () => {
  // The rule is proven on the shapes a hand-rolled listbox is written in: the four ways Lit writes an authored role, a
  // bound one that names the role it binds — quoted or not — and a script writing it literally or from an expression. Its
  // false forms are the name-based limit it states, not an escape hatch: it reads the names in the source, so a binding
  // that never names the role, or a constant that holds one, is outside it.
  const forms = [
    `role="listbox"`,
    "role='option'",
    "role=`option`",
    '<div role=listbox>',
    'role=${isList ? "listbox" : "grid"}',
    'role="${isList ? "option" : "grid"}"',
    'role=${"option"}',
    `setAttribute("role", "listbox")`,
    "setAttribute('role', 'option')",
    'setAttribute("role", isList ? "listbox" : "grid")',
  ];
  for (const form of forms) assert.equal(drawsListboxRole(form), true, `${form} draws a listbox or an option`);
  // A role a file asks the DOM for, a role it is not about, a binding it never names and a line it only talks about are
  // not drawings: each one is named here, so the guard cannot widen into a rule that flags every page.
  assert.equal(drawsListboxRole(`picker?.querySelector<HTMLButtonElement>('[role="option"]')`), false, "a selector query asks for an option; it draws none");
  assert.equal(drawsListboxRole(`input.closest(".new-session-page__directory-picker")?.querySelector('[role="option"]')`), false, "a query after a closest() call is still a query");
  assert.equal(drawsListboxRole('role=${this.role}'), false, "a bound role the file never names is not a drawing either side can claim");
  assert.equal(drawsListboxRole('role="${this.role}"'), false, "and quoting that binding does not name a role either");
  assert.equal(drawsListboxRole('role=${failed ? "alert" : "status"}'), false, "another bound role is not the palette's listbox");
  assert.equal(drawsListboxRole('setAttribute("role", isList ? "dialog" : "grid")'), false, "a bound role that names another role is not a listbox");
  assert.equal(drawsListboxRole('data-role="listbox"'), false, "a data-role is not the role attribute");
  assert.equal(drawsListboxRole('role="dialog"'), false, "another role is not a listbox");
  assert.equal(drawsListboxRole('setAttribute("role", "dialog")'), false, "another role is not a listbox");
  assert.equal(drawsListboxRole("// the option of a listbox is the seam's to draw\n"), false, "a comment that names the role draws nothing");
  assert.equal(drawsListboxRole('/* <div role="listbox"> */'), false, "a block comment that names the role draws nothing");
});

/**
 * The overlay surfaces (`src/components/ui-sdk/{dialog,drawer,menu,popover,tooltip}.ts`) are the only place HUI draws an
 * overlay: a view draws its own markup and lets the seam put the box under it. Two halves prove that. The first is a ban:
 * the Web Awesome overlay markup a page used to write for itself is drawn by the seam alone, and a page that reaches for
 * it again fails here instead of quietly keeping a second overlay path alive. The second is the support side: the
 * library's own parts are the seam's vocabulary, never a view's.
 */
const OVERLAY_SEAM = "src/components/ui-sdk/";
/** The library's parts: only the seam that hands children to them names them. */
const SDK_OVERLAY_TAGS = ["ui-menu", "ui-menu-item", "ui-menu-sub", "ui-dialog", "ui-dialog-content", "ui-drawer", "ui-drawer-content", "ui-popover", "ui-popover-content", "ui-tooltip", "ui-tooltip-content", "ui-hover-card", "ui-hover-card-content", "ui-hover-card-trigger"];
/** A drawn tag, never a mention: the opening tag a call site writes, `<wa-dropdown …` or `<wa-dropdown>`. */
const drawsTag = (source, tag) => new RegExp(`<${tag}(?=[\\s>/])`, "u").test(withoutComments(source));

test("one seam draws each overlay surface's Web Awesome markup, and no view draws its own", () => {
  // `src/components/ui-sdk/menu.ts` is the menu seam: it draws Web Awesome's dropdown below the library's floor.
  const allowed = {
    menu: ["src/components/ui-sdk/menu.ts"],
  };
  for (const [surface, tags] of Object.entries({
    menu: ["wa-dropdown", "wa-dropdown-item"],
    dialog: ["wa-dialog"],
    drawer: ["wa-drawer"],
    tooltip: ["wa-tooltip"],
  })) {
    const names = [...new Set(SOURCES
      .filter(({ name }) => !name.endsWith(".test.ts"))
      .filter(({ source }) => tags.some((tag) => drawsTag(source, tag)))
      .map(({ name }) => name))].sort();
    assert.deepEqual(names, allowed[surface] ?? [], `${surface}: draw HUI's markup and let the seam put the box under it`);
  }
  // A native `<dialog>` is an action dialog's fallback, drawn by the seam alone; every other module that drew one moved
  // onto `<hui-dialog>`. The scan names the action dialogs HUI has, so the two rules below read a set that is stated
  // rather than one that a count happens to cover: a dialog that arrives or goes is a decision here, and a conversion
  // this scan never read cannot pass by shrinking it.
  const actionDialogs = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ name }) => /^src\/components\/[^/]+-dialog\.ts$/u.test(name))
    .map(({ name }) => name)
    .sort();
  assert.deepEqual(actionDialogs, [
    "src/components/factory-close-dialog.ts",
    "src/components/factory-new-lane-dialog.ts",
    "src/components/factory-send-dialog.ts",
    "src/components/fork-dialog.ts",
    "src/components/jira-create-dialog.ts",
    "src/components/jira-link-dialog.ts",
  ], "the scan finds every action dialog the components draw");
  const native = SOURCES
    .filter(({ name }) => actionDialogs.includes(name))
    .filter(({ source }) => /<dialog[\s>]/u.test(withoutComments(source)))
    .map(({ name }) => name);
  assert.deepEqual(native, [], "an action dialog draws <hui-dialog>, so the seam owns the box on both paths");
  const converted = SOURCES
    .filter(({ name }) => actionDialogs.includes(name))
    .filter(({ source }) => drawsTag(withoutComments(source), "hui-dialog"))
    .map(({ name }) => name);
  assert.deepEqual(converted, actionDialogs, "every action dialog draws the seam's <hui-dialog>");
});

test("the library's overlay parts are the seam's vocabulary, never a view's", () => {
  const problems = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts") && !name.startsWith(OVERLAY_SEAM))
    .flatMap(({ name, source }) => SDK_OVERLAY_TAGS.filter((tag) => drawsTag(source, tag)).map((tag) => `${name} draws <${tag}>`));
  assert.deepEqual(problems, [], `draw HUI's markup and let ${OVERLAY_SEAM} place the library's parts`);
  // An empty scan would agree with everything: the seam does draw them.
  const seam = SOURCES.filter(({ name }) => name.startsWith(OVERLAY_SEAM)).filter(({ source }) => SDK_OVERLAY_TAGS.some((tag) => drawsTag(source, tag)));
  assert.ok(seam.length >= 3, "the overlay seams draw the library's parts");
});

/**
 * The tab strips and the sidebar tree, the library's second and third behaviours. HUI draws a tab in one place — the
 * `<hui-tabs>` wrapper that keeps HUI's own roving focus as its fallback — and the sidebar's own two tabs are the one
 * named decision. The tree is not hand-rolled at all: the sidebar writes the library's own parts and they stay inert
 * until `tree.ts` downloads the entry, so no file under `src/` writes `role="tree"` or `role="treeitem"`.
 *
 * `src/views/shell.ts` keeps the sidebar's two tabs because they control one shared `#sidebar-tabpanel`: `ui-tabs`
 * points `aria-controls` at the panels it owns, so moving them would drop the attribute or duplicate the panel.
 */
const TAB_OWNER = "src/components/ui-sdk/tabs.ts";
const TREE_OWNER = "src/components/ui-sdk/tree.ts";
const TABS_BY_DECISION = [];
/** The attribute as HTML allows it, and `tab` but not `tabpanel`: a tablist is a list, a panel is the surface's own. */
const TAB_ROLE = /\brole\s*=\s*["']?tab(?:list)?(?=["'\s/>])/u;
const TREE_ROLE = /\brole\s*=\s*["']?tree(?:item)?(?=["'\s/>])/u;

test("a tab is drawn by the wrapper and one named decision, and nowhere else", () => {
  const drawing = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => TAB_ROLE.test(withoutComments(source)))
    .map(({ name }) => name);
  assert.deepEqual(drawing.toSorted(), [TAB_OWNER, ...TABS_BY_DECISION.map((decision) => decision.file)].sort(), "draw a tab with <hui-tabs> (src/components/ui-sdk/tabs.ts)");
});

test("the sidebar tree is never hand-rolled: the library writes role=tree and role=treeitem", () => {
  const drawing = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => TREE_ROLE.test(withoutComments(source)))
    .map(({ name }) => name);
  assert.deepEqual(drawing, [], "write the library's <ui-tree> parts; src/components/ui-sdk/tree.ts only starts the download");
});

test("the strips and the sidebar list are drawn with the library's parts", () => {
  for (const file of ["src/components/session-multiplexer.ts", "src/components/work-pane.ts"]) {
    assert.match(read(file), /<hui-tabs\b/u, `${file} draws its strip with <hui-tabs>`);
  }
  const shell = read("src/views/shell.ts");
  assert.match(shell, /<ui-tree\b/u, "the sidebar's session list is the library's tree");
  assert.match(shell, /<ui-tree-item\b/u, "every row is a tree item");
  assert.match(shell, /<ui-tree-item-label as-child>/u, "the row's own link is the item's label");
  assert.equal(TREE_ROLE.test(withoutComments(read(TREE_OWNER))), false, "the tree module writes no tree role of its own");
});

test("a decision to keep a tab hand-rolled names the file, and the file still draws it", () => {
  for (const decision of TABS_BY_DECISION) {
    assert.ok(decision.why.trim().length > 0, decision.file);
    assert.equal(TAB_ROLE.test(withoutComments(read(decision.file))), true, `${decision.file} no longer draws a tab: drop its entry from TABS_BY_DECISION`);
  }
  assert.equal(TAB_ROLE.test(withoutComments(read(TAB_OWNER))), true, "the wrapper still owns the fallback tab");

});

/**
 * The split divider, the library's fifth behaviour. The split workspace draws its dividers in one place — the
 * `<hui-resizable-divider>` wrapper — and its fallback is HUI's own `<resizable-divider>`, which nothing outside that
 * wrapper draws or imports: a second call site would put a divider outside the seam and outside the floor check that
 * keeps the library off a page below it. The library's own parts are the seam's vocabulary, never a view's. The other
 * separators HUI draws are not this control: the Work pane's resizer, the Files and Diff panel resizers, the bot panel's
 * and the sidebar's draw their own and stay on HUI.
 */
const RESIZABLE_SEAM = "src/components/ui-sdk/resizable.ts";
const SDK_RESIZABLE_TAGS = ["ui-resizable", "ui-resizable-panel", "ui-resizable-handle"];
/** A module's static import of a file, whatever path leads to it: the one edge that puts it in the boot graph. */
const importsFile = (file) => new RegExp(`(?:^|[\\s;])(?:import|export)\\s*(?:[^;]*?\\bfrom\\s*)?["'\`][^"'\`]*${file}["'\`]`, "mu");

test("the library's resizable parts are drawn by the divider wrapper alone", () => {
  assert.ok(existsSync(new URL(RESIZABLE_SEAM, root)), `${RESIZABLE_SEAM} draws the library's resizable parts`);
  const problems = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts") && name !== RESIZABLE_SEAM)
    .flatMap(({ name, source }) => SDK_RESIZABLE_TAGS.filter((tag) => drawsTag(source, tag)).map((tag) => `${name} draws <${tag}>`));
  assert.deepEqual(problems, [], `draw a divider with <hui-resizable-divider> (${RESIZABLE_SEAM})`);
  // An empty scan would agree with everything: the wrapper does draw every part.
  for (const tag of SDK_RESIZABLE_TAGS) assert.equal(drawsTag(read(RESIZABLE_SEAM), tag), true, `${RESIZABLE_SEAM} draws <${tag}>`);
});

test("the split divider is drawn by its wrapper, and HUI's own divider is only that wrapper's fallback", () => {
  // The drawn surface first, so a surface that still reaches for the fallback fails here by name.
  const multiplexer = read("src/components/session-multiplexer.ts");
  assert.equal(drawsTag(multiplexer, "hui-resizable-divider"), true, "the split workspace draws its dividers with <hui-resizable-divider>");
  assert.ok(existsSync(new URL(RESIZABLE_SEAM, root)), `${RESIZABLE_SEAM} is the split divider's seam`);
  // Neither the fallback's tag nor its module goes anywhere else, whatever module would draw or import it.
  const drawn = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts") && name !== RESIZABLE_SEAM)
    .filter(({ source }) => drawsTag(source, "resizable-divider"))
    .map(({ name }) => name);
  assert.deepEqual(drawn, [], "draw a divider with <hui-resizable-divider> (src/components/ui-sdk/resizable.ts)");
  const importers = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => importsFile("resizable-divider\\.ts").test(withoutComments(source)))
    .map(({ name }) => name);
  assert.deepEqual(importers, [RESIZABLE_SEAM], "HUI's own divider is imported by the wrapper that keeps it as its fallback");
});

/**
 * The command palette (`src/views/command-palette.ts` + `src/components/ui-sdk/command.ts`), the library's fourth
 * behaviour. The view owns what the palette says — the ranking, the cap, the categories, the headings, each row's icon
 * and action — and the wrapper owns the listbox the rows are: HUI's own markup below the control floor, and the library's
 * `<ui-command>` tree above it. Both write the palette's listbox and option contract, so the palette's own surface may
 * write neither, and the wrapper must write both.
 *
 * The surface is derived, not listed: the file that draws the palette's box (the `<dialog>` the view keeps) or its
 * wrapper is a palette file, so a second module that starts drawing palette rows is found by the same rule. A query for
 * the box — `querySelector(".command-palette-dialog")`, which the app does to open and close the dialog — names it
 * without drawing it, so `src/hui-app.ts` is not a palette file. A listbox somewhere else — the picker's fallback, the
 * slash menu, the directory pickers, a model list — is not a palette file and is never read by it.
 */
const COMMAND_OWNER = "src/components/ui-sdk/command.ts";
/** Every class attribute's value, however it is written: a quoted string, a template, or a binding. */
const classValues = (source) => [...source.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|`([^`]*)`|\$\{([^}]*)\})/gu)]
  .map((match) => match[1] ?? match[2] ?? match[3] ?? "");
/** The palette's box: the class the view draws on its `<dialog>`, or the wrapper its rows go through. */
const isPaletteFile = (source) => classValues(source).some((value) => value.includes("command-palette-dialog"))
  || drawsTag(source, "hui-command-palette");
/**
 * The contract the rows are: the two roles HUI writes below the floor, and the ARIA a hand-rolled row needs in their
 * place, in every form a file writes an attribute — the authored value (`role="listbox"`, `aria-selected="true"`), a
 * bound one (`role=${this.role}`), or `setAttribute("role", "option")`. A palette file that wrote any of them would own
 * a second listbox however it spelled it.
 */
const commandRole = new RegExp(
  String.raw`\brole\s*=\s*(?:["'\x60]?(?:listbox|option)(?=["'\x60\s/>])|\$\{)`
  + String.raw`|\bsetAttribute\(\s*["'\x60]role["'\x60]\s*,\s*(?:["'\x60](?:listbox|option)(?=["'\x60])|\$\{)`,
  "u",
);
const commandSelection = new RegExp(
  String.raw`\baria-selected\s*=\s*|\baria-activedescendant\s*=\s*`
  + String.raw`|\bsetAttribute\(\s*["'\x60]aria-(?:selected|activedescendant)["'\x60]`,
  "u",
);
const COMMAND_PARTS = ["ui-command", "ui-command-input", "ui-command-list", "ui-command-item", "ui-command-group", "ui-command-group-label", "ui-command-empty"];

test("the command palette draws its rows through its wrapper, never its own listbox and options", () => {
  // A file is a palette file because it draws the box or the wrapper, not because it names them: the app queries the
  // dialog's class to open and close it, and drawing no rows is exactly what it is allowed to do.
  assert.equal(isPaletteFile(withoutComments(read("src/views/command-palette.ts"))), true, "the view draws the palette's box");
  // Read from the scan this file already made, never opened as text here: a test does not re-read the app's source.
  const app = SOURCES.find(({ name }) => name === "src/hui-app.ts");
  assert.ok(app, "the app is one of the sources this file scans");
  assert.equal(isPaletteFile(withoutComments(app.source)), false, "the app queries the palette's dialog; it draws none of it");

  const drawing = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts") && name !== COMMAND_OWNER)
    .filter(({ source }) => {
      const code = withoutComments(source);
      return isPaletteFile(code) && (commandRole.test(code) || commandSelection.test(code) || COMMAND_PARTS.some((tag) => drawsTag(code, tag)));
    })
    .map(({ name }) => name);
  assert.deepEqual(drawing, [], `draw the palette's rows with <hui-command-palette> (${COMMAND_OWNER})`);

  // An empty scan is not why the list above was empty: the wrapper draws the contract, on both of its paths.
  const wrapper = withoutComments(read(COMMAND_OWNER));
  assert.match(wrapper, commandRole, `${COMMAND_OWNER} draws the palette's listbox and its options`);
  assert.match(wrapper, commandSelection, `${COMMAND_OWNER} marks the option the field points at`);
  for (const tag of COMMAND_PARTS) assert.equal(drawsTag(wrapper, tag), true, `${COMMAND_OWNER} draws <${tag}>`);
});

test("the palette's listbox rule reads every form a hand-rolled listbox is written in", () => {
  // The rule is proven on the shapes it exists for, so a palette file cannot hand-roll a listbox by spelling it
  // differently: the authored attribute, a bound one, or a script writing it.
  const roles = [`role="listbox"`, "role='option'", "role=`option`", "role=${this.role}", `setAttribute("role", "listbox")`, "setAttribute('role', 'option')"];
  for (const form of roles) assert.equal(commandRole.test(form), true, `${form} draws a listbox or an option`);
  assert.equal(commandRole.test(`setAttribute("role", "dialog")`), false, "another role is not the palette's listbox");

  const selections = ["aria-selected=", "aria-selected=${String(highlighted)}", 'aria-activedescendant=${id}', `setAttribute("aria-selected", "true")`];
  for (const form of selections) assert.equal(commandSelection.test(form), true, `${form} marks a row the listbox owns`);

  // The box is a class the palette draws, never a query: the app opens the dialog without owning any of it.
  assert.equal(isPaletteFile(`html\`<dialog class="command-palette-dialog">\``), true);
  assert.equal(isPaletteFile(`html\`<hui-command-palette></hui-command-palette>\``), true);
  assert.equal(isPaletteFile(`this.renderRoot.querySelector?.(".command-palette-dialog")`), false);
});

/**
 * One hover card surface (`src/components/ui-sdk/hover-card.ts`): below the overlay floor HUI's own card, portaled into the
 * top layer with `promoteToPopoverTopLayer()`, and above it the library's `ui-hover-card`. Promoting an element is the
 * signal a card was hand-rolled — the badge cards each promoted their own before the seam existed — so outside the
 * `menu-surface.ts` helper that writes the top layer the seam is the only module allowed to. The pinned OpenClaw runtime
 * keeps its own portal for now, so it is named here with why rather than exempted as a directory.
 *
 * This is a name-based guard, not a proof that no card is hand-rolled: it catches the files that call
 * `promoteToPopoverTopLayer(` and nothing else, so a card that calls `showPopover()` itself, or one that is only
 * `position: fixed` plus a `z-index`, passes it.
 */
const CARD_SEAM = "src/components/ui-sdk/hover-card.ts";
const PORTAL_OWNER = "src/components/openclaw/menu-surface.ts";
/** The pinned ports that still portal a card of their own, and why. */
const CARD_PORTAL_BY_DECISION = [
  {
    file: "src/components/openclaw/portaled-hovercard.ts",
    why: "P5a: the pinned OpenClaw runtime keeps its own portal until it is replaced by the seam, so this file still promotes the card it mounts",
  },
];
/** The call, never the import: `promoteToPopoverTopLayer(element)` is what writes the top layer. */
const promotesCard = (source) => /promoteToPopoverTopLayer\s*\(/u.test(withoutComments(source));

test("one seam portals a hover card into the top layer, and the pinned runtime's own portal is a named decision", () => {
  const promoting = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => promotesCard(source))
    .map(({ name }) => name);
  assert.deepEqual(
    promoting.toSorted(),
    [PORTAL_OWNER, CARD_SEAM, ...CARD_PORTAL_BY_DECISION.map((decision) => decision.file)].sort(),
    "draw the preview card with <openHoverCard> (src/components/ui-sdk/hover-card.ts), or name the file in CARD_PORTAL_BY_DECISION with why it portals its own",
  );
});

test("the card seam and the pinned runtime's own portal still promote their cards", () => {
  assert.equal(promotesCard(read(CARD_SEAM)), true, `${CARD_SEAM} still portals HUI's own card below the floor`);
  for (const decision of CARD_PORTAL_BY_DECISION) {
    assert.ok(decision.why.trim().length > 0, decision.file);
    assert.match(decision.why, /^P5a/u, `${decision.file} names the phase that owns the exception`);
    assert.equal(promotesCard(read(decision.file)), true, `${decision.file} no longer portals a card: drop its entry`);
  }
  const files = CARD_PORTAL_BY_DECISION.map((decision) => decision.file);
  assert.equal(new Set(files).size, files.length, "one entry per file, so a reader sees every exception at once");
});

/**
 * The switch and the progress bar (`src/components/ui-sdk/switch.ts`, `progress.ts`): HUI owns both outright. A page draws
 * `<hui-switch>` and `<hui-progress>`, each wrapper paints HUI's own box first and upgrades in place to the library's, and
 * the Web Awesome primitives they replaced — `wa-switch` and `wa-progress-bar` — are drawn nowhere. The library's parts
 * are the wrappers' vocabulary too: only the wrapper may name the tag it hands its children to.
 *
 * The library's `<ui-progress-label>` and `<ui-progress-value>` are the one pair HUI draws nowhere: the bar shows the
 * percent beside its track itself, so no page has to ask the library for one.
 */
const RETIRED_PRIMITIVES = ["wa-switch", "wa-progress-bar"];
/** Each library tag and the wrapper allowed to draw it. */
const PRIMITIVE_SEAMS = {
  "ui-switch": "src/components/ui-sdk/switch.ts",
  "ui-switch-thumb": "src/components/ui-sdk/switch.ts",
  "ui-progress": "src/components/ui-sdk/progress.ts",
  "ui-progress-track": "src/components/ui-sdk/progress.ts",
  "ui-progress-indicator": "src/components/ui-sdk/progress.ts",
  "ui-progress-label": "src/components/ui-sdk/progress.ts",
  "ui-progress-value": "src/components/ui-sdk/progress.ts",
};
/** The two tags a page draws, and the wrapper that owns each one's fallback. */
const PRIMITIVE_OWNERS = {
  "hui-switch": "src/components/ui-sdk/switch.ts",
  "hui-progress": "src/components/ui-sdk/progress.ts",
};

test("the switch and the progress bar are HUI's own, and no page draws a primitive HUI retired", () => {
  // A test asserting a fallback is not the app drawing one, and a comment mentioning a tag is not a control: `drawsTag`
  // strips comments, and the test files are not sources. An import is not a draw either, so `src/main.ts` only fails here
  // if it still registers the Web Awesome element.
  const found = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .flatMap(({ name, source }) => [
      ...RETIRED_PRIMITIVES.filter((tag) => drawsTag(source, tag)).map((tag) => `${name} draws <${tag}>, which HUI retired`),
      ...Object.entries(PRIMITIVE_SEAMS)
        .filter(([tag, seam]) => name !== seam && drawsTag(source, tag))
        .map(([tag, seam]) => `${name} draws <${tag}>; it belongs to ${seam}`),
    ]);
  assert.equal(
    found.length,
    0,
    `${found.length} violation(s). Draw HUI's <hui-switch> or <hui-progress>: each wrapper paints HUI's own control and upgrades in place (src/components/ui-sdk/)\n${found.slice(0, 25).join("\n")}`,
  );

  // An empty scan would agree with everything: each wrapper exists and registers the tag a page draws, and it draws the
  // library's parts itself. The two surfaces that used to draw the retired primitives draw HUI's control now.
  for (const [tag, seam] of Object.entries(PRIMITIVE_OWNERS)) {
    assert.ok(existsSync(new URL(seam, root)), `${seam} defines <${tag}>`);
    assert.match(withoutComments(read(seam)), new RegExp(`customElements\\.define\\(\\s*"${tag}"`, "u"), `${seam} defines <${tag}>`);
  }
  for (const [tag, seam] of Object.entries(PRIMITIVE_SEAMS)) {
    // A tag HUI never draws is still the wrapper's if it ever does; the ones it does draw are proven here.
    assert.ok(existsSync(new URL(seam, root)), `${seam} owns <${tag}>`);
  }
  for (const tag of ["ui-switch", "ui-switch-thumb", "ui-progress", "ui-progress-track", "ui-progress-indicator"]) {
    assert.equal(drawsTag(read(PRIMITIVE_SEAMS[tag]), tag), true, `${PRIMITIVE_SEAMS[tag]} draws <${tag}>`);
  }
  for (const [file, tag] of [["src/views/settings-toggle.ts", "hui-switch"], ["src/views/home.ts", "hui-progress"]]) {
    assert.equal(drawsTag(withoutComments(read(file)), tag), true, `${file} draws <${tag}>`);
  }
});

/**
 * The shell's notice (`src/components/ui-sdk/toast.ts`) is the last seam, and the one that is HUI's by decision rather
 * than by floor: `@ui-sdk/web`'s `createToaster` stacks up to three notices in a `role=region` and gives the message
 * neither `role=status`/`alert` nor `aria-atomic`, which is exactly what HUI's single notice has to say. So the seam
 * draws the box and the rule is a ban: the name of the app-toast box appears in its source and nowhere else. The scan is
 * on the literal string, not on a quoted class attribute, so `class='app-toast'`, `class=app-toast`, a constant and a
 * `classList.add("app-toast")` are the same second toast. The seam's own announcement is pinned here too — the message
 * carries its level's role and `aria-atomic`, and only a warning or an error shows the triangle — so a page that grows a
 * second toast fails by name instead of quietly keeping one.
 *
 * One element owns the slot as well: `ToastSurface` is constructed once, in `src/hui-app.ts`, and a pane posts its
 * notices to the shell's port instead of making a box of its own.
 */
const TOAST_SEAM = "src/components/ui-sdk/toast.ts";
/** The one file that names the box, and why the library's toaster is not what draws it. */
const TOAST_BY_DECISION = [
  {
    file: TOAST_SEAM,
    why: "P6d: @ui-sdk/web's createToaster stacks up to three toasts in a role=region and gives the message no role=status/alert or aria-atomic, so HUI's single announced notice stays in the seam",
  },
];
/** The one app that owns the visible slot: the shell constructs the surface every pane and the shell itself post to. */
const TOAST_OWNER = "src/hui-app.ts";
/**
 * Whether a module names the toast box anywhere in its code: any `class="app-toast"`, `class='app-toast'`,
 * `class=app-toast`, a constant holding it, a `className` or a `classList.add`. Comments are stripped before the scan, so
 * a file that only mentions the box in prose never satisfies it, and the test files are not product sources.
 */
const namesToastBox = (source) => withoutComments(source).includes("app-toast");
/**
 * The opening tags a module draws for an element, from `<tag` through the `>` that ends it. A tag's bindings hold `${…}`
 * expressions of their own — a callback's `=>` is not the tag's end — so braces are balanced while scanning.
 */
function openingTags(source, tag) {
  const code = withoutComments(source);
  const openings = [];
  for (const match of code.matchAll(new RegExp(`<${tag}\\b`, "gu"))) {
    let depth = 0;
    let i = match.index + match[0].length;
    for (; i < code.length; i += 1) {
      const char = code[i];
      if (depth > 0) {
        if (char === "{") depth += 1;
        else if (char === "}") depth -= 1;
      } else if (code.startsWith("${", i)) {
        depth = 1;
        i += 1;
      } else if (char === ">") {
        break;
      }
    }
    openings.push(code.slice(match.index, i + 1));
  }
  return openings;
}
/** Whether an `<hui-app>` opening tag hands its pane the shell's port, which is the only slot its notices may reach. */
const bindsShellToast = (tag) => /\.paneToast\s*=\s*\$\{/u.test(tag);
/** The forms a second toast could be written in: each one has to be caught by `namesToastBox`. */
const TOAST_BOX_FORMS = [
  `<div class="app-toast">`,
  `<div class='app-toast chat-operation-toast'>`,
  `<div class=app-toast>`,
  `const BOX = "app-toast";`,
  `element.className = "app-toast";`,
  `element.classList.add("app-toast");`,
  `element.setAttribute("class", "app-toast");`,
];

test("one seam draws the shell's toast, and no page names an app-toast of its own", () => {
  const drawing = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => namesToastBox(source))
    .map(({ name }) => name)
    .sort();
  assert.deepEqual(
    drawing,
    TOAST_BY_DECISION.map((decision) => decision.file).sort(),
    "draw the shell's notice with renderToast (src/components/ui-sdk/toast.ts), or name the file in TOAST_BY_DECISION with why it draws its own",
  );

  // The scan is only as good as what it catches: every way of naming the box in code is a violation by itself, and prose
  // (a comment) is not.
  for (const form of TOAST_BOX_FORMS) assert.equal(namesToastBox(form), true, `the toast scan catches ${form}`);
  assert.equal(namesToastBox(`const other = "panel";`), false, "a name that is not the toast is not a violation");
  assert.equal(namesToastBox(`// the app-toast box lives in the seam\nconst x = 1;`), false, "a comment never draws a box");
});

test("one app owns the visible slot, and every embedded app it draws is handed that port", () => {
  const constructors = /\bnew\s+ToastSurface\s*\(/gu;
  const owners = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .filter(({ source }) => new RegExp(constructors.source, "u").test(withoutComments(source)))
    .map(({ name }) => name)
    .sort();
  assert.deepEqual(owners, [TOAST_OWNER], "a pane posts its notices to the shell's port; it never makes a second surface");
  const owner = SOURCES.find(({ name }) => name === TOAST_OWNER);
  assert.ok(owner, `${TOAST_OWNER} is a product source`);
  assert.equal([...withoutComments(owner.source).matchAll(constructors)].length, 1, `${TOAST_OWNER} makes exactly one surface, created lazily`);

  // Every <hui-app> a page draws is an embedded pane, and its own box would sit beside the shell's: the tag that draws it
  // has to bind the shell's port, so the scan reads the binding out of each tag instead of trusting the file's prose.
  const drawing = SOURCES
    .filter(({ name }) => !name.endsWith(".test.ts"))
    .flatMap(({ name, source }) => openingTags(source, "hui-app").map((tag) => ({ name, tag })));
  assert.deepEqual(
    drawing.map(({ name }) => name).sort(),
    ["src/hui-app.ts", "src/hui-app.ts", "src/views/session-pane.ts"],
    "the split pane, the bot workspace and the Factory Chief popover draw embedded apps",
  );
  assert.deepEqual(
    drawing.filter(({ tag }) => !bindsShellToast(tag)).map(({ name }) => name),
    [],
    "every <hui-app> binds .paneToast=${…}: the shell's one port, never a slot of its own",
  );
  // The scan is only as good as what it catches.
  assert.equal(bindsShellToast("<hui-app embedded-pane .paneId=${pane.id}>"), false, "an embedded app without its port fails the scan");
  assert.equal(bindsShellToast("<hui-app\n  .paneId=${pane.id}\n  .paneToast=${props.toast}\n>"), true, "and the binding is read from the tag itself");
});

test("the toast seam draws the announcement the library's toaster would drop, and only a warning or an error marks it", () => {
  assert.ok(existsSync(new URL(TOAST_SEAM, root)), `${TOAST_SEAM} draws the shell's notice`);
  const source = withoutComments(read(TOAST_SEAM));
  assert.equal(namesToastBox(source), true, `${TOAST_SEAM} draws the app-toast box`);
  assert.match(source, /aria-atomic="true"/u, "the message is announced as one whole");
  assert.match(source, /role=\$\{toastRole\(/u, "the message carries the role its level decides");
  // The triangle is the seam's decision, not the box's: info and success are words alone.
  const icon = source.match(/export function toastIcon\([^)]*\)[^{]*\{([^}]*)\}/u)?.[1] ?? "";
  assert.ok(icon, `${TOAST_SEAM} decides which levels carry the triangle in toastIcon`);
  assert.match(icon, /"warning"/u, "a warning carries the triangle");
  assert.match(icon, /"error"/u, "an error carries the triangle");
  assert.doesNotMatch(icon, /"info"|"success"/u, "info and success never carry the triangle");

  for (const decision of TOAST_BY_DECISION) {
    assert.ok(decision.why.trim().length > 0, decision.file);
    assert.match(decision.why, /createToaster/u, `${decision.file} names the library entry it does not use`);
    assert.match(decision.why, /role=region|role="region"/u, `${decision.file} says what the library's stack gives up`);
    assert.match(decision.why, /aria-atomic/u, `${decision.file} says why the announcement stays here`);
  }
  const files = TOAST_BY_DECISION.map((decision) => decision.file);
  assert.equal(new Set(files).size, files.length, "one entry per file, so a reader sees every exception at once");
});
