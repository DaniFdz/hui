/**
 * Enforces the Settings design contract: every Settings page draws its anatomy through `src/views/settings-layout.ts`,
 * a choice is `hui-select-picker` and never a native `<select>`, a Web Awesome `<wa-select>` or its `<wa-option>` rows,
 * a boolean is the shared switch, a detail is HUI's tooltip and never a native `title`, and a state is the one state
 * slot. `src/styles/openclaw-reference/settings.css` states the same anatomy in its own comment and points at a helper
 * module for exactly this reason.
 *
 * The file set is derived, not listed: every `src/views/settings*.ts` module, every module under
 * `src/components/settings/` (recursively) and the list filter those pages render are scanned, so a new module is
 * covered without anyone remembering to add it. An exclusion is a file that renders Settings markup but is not a
 * Settings page, and it carries its reason here; a stale exclusion (a path that no longer exists) fails, so the list
 * cannot rot. A control the control-layer migration still owns is exempted per line, for the native-select rule only,
 * and an exemption that no longer finds its control fails. There are no silent skips.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const LAYOUT = "src/views/settings-layout.ts";
const VIEWS = "src/views";
const COMPONENTS = "src/components/settings";
/** A component every Settings list renders, so it is part of the surface even though it does not live there. */
const SHARED = ["src/components/list-filter.ts"];
/** Settings pages whose module name does not start with settings: the Worktrees page owns its own render. */
const OTHER_PAGES = ["src/views/worktrees.ts"];

/**
 * Surfaces that render `.settings-*` markup but are not Settings pages, with the reason each is out of the contract.
 * Empty today. Add a path here only with a reason, and only for a file that is not reachable from `renderSettingsPage`.
 */
const EXCLUDED = new Map([]);

/** The layout classes the module owns. A page that writes one is hand-rolling the anatomy. */
const LAYOUT_CLASS = /\bclass=(["'`])(?:(?!\1).)*?\bsettings-(?:section|group|row|status|page__intro|page__note|input)/u;
/** The same classes handed to a class helper or a template as a whole quoted token (`classes("settings-row")`). */
const LAYOUT_LITERAL = /(["'`])settings-(?:section|group|row|status|page__intro|page__note|input)(?:__[a-z0-9-]+)?\1/u;
/** A page that queries one of them is reaching into the anatomy instead of its own content. */
const LAYOUT_SELECTOR = /["'`]\.settings-(?:section|group|row|status|page__intro|page__note|input)/u;
/** A choice is `hui-select-picker`; the native element and the Web Awesome one are the divergence this contract stops. */
const NATIVE_SELECT = /<select\b/u;
const WA_SELECT = /<wa-select\b/u;
const WA_OPTION = /<wa-option\b/u;
/** A detail is `data-hui-tooltip`; `title=` is the native one. The lookbehind keeps `data-page-title=` out. */
const NATIVE_TITLE = /(?<![\w-])title=/u;
/** The attribute slot must not become a way back to the native tooltip. */
const SLOT_TITLE = /\bdata:\s*\{[^}]*\btitle:/u;
/** The two controls Settings owns are reached through the module, never imported beside it. */
const CONTROL_IMPORT = /from\s+"[^"]*settings-(?:toggle|picker)\.ts"/u;
/** A section that declines its card must say why. */
const CARD_REASON = /\bcard:\s*"none",?\s*\n?\s*reason:\s*("[^"]*"|`[^`]*`)/u;

/**
 * Native controls the control-layer migration (`@ui-sdk/web` behaviors, its own PR) replaces after this one. An entry
 * names the file and the one rule it exempts on that line, so every other rule still applies to it, and an entry that
 * no longer finds its control fails. Empty since P2 moved the last two Settings selects to `hui-select-picker`; the
 * seam stays for the surfaces the later phases still own.
 */
const CONTROL_LAYER = new Map();

async function sources(directory) {
  const found = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await sources(path)));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) found.push(path);
  }
  return found;
}

const views = (await sources(VIEWS)).filter((path) => posix.basename(path).startsWith("settings") && path !== LAYOUT);
const pages = [...views, ...OTHER_PAGES, ...(await sources(COMPONENTS)), ...SHARED].sort();
const included = pages.filter((path) => !EXCLUDED.has(path));

const source = async (path) => (await readFile(join(root, path), "utf8"));
const lines = (text) => text.split("\n");

/** Every line of every scanned file that matches one pattern, as `file:line: code`, minus the rule's exemptions. */
async function offenders(pattern) {
  const found = [];
  for (const path of included) {
    const allowance = CONTROL_LAYER.get(path);
    lines(await source(path)).forEach((code, index) => {
      if (allowance?.rules.includes(pattern) && allowance.line.test(code)) return;
      if (pattern.test(code)) found.push(`${path}:${index + 1}: ${code.trim()}`);
      pattern.lastIndex = 0;
    });
  }
  return found;
}

/** Every quoted token a scanned file hands anywhere, for the literal rule. */
async function literalOffenders(pattern) {
  const found = [];
  for (const path of included) {
    const allowance = CONTROL_LAYER.get(path);
    lines(await source(path)).forEach((code, index) => {
      if (allowance?.rules.includes(pattern) && allowance.line.test(code)) return;
      if (pattern.test(code)) found.push(`${path}:${index + 1}: ${code.trim()}`);
      pattern.lastIndex = 0;
    });
  }
  return found;
}

/** Fail with the count and a bounded list, so the next agent sees the fix rather than a wall of output. */
function report(found, hint) {
  const shown = found.slice(0, 25).join("\n");
  const more = found.length > 25 ? `\n… and ${found.length - 25} more` : "";
  assert.equal(found.length, 0, `${found.length} violation(s). ${hint}\n${shown}${more}`);
}

test("the Settings surfaces are derived: every settings view, every element, and the list they share", async () => {
  assert.ok(included.includes("src/views/settings.ts"));
  assert.ok(included.includes("src/views/settings-automation.ts"));
  assert.ok(included.includes("src/views/worktrees.ts"));
  for (const path of pages.filter((path) => !EXCLUDED.has(path))) assert.ok(included.includes(path), `${path} must be scanned`);
  assert.ok(!included.includes(LAYOUT), "the layout module owns the anatomy; it is the one file the rule does not scan");
  for (const [path, reason] of EXCLUDED) {
    assert.ok(existsSync(join(root, path)), `stale exclusion: ${path} no longer exists`);
    assert.ok(reason.trim().length > 20, `exclusion ${path} needs a written reason`);
  }
  for (const [path, { line, reason }] of CONTROL_LAYER) {
    assert.ok(existsSync(join(root, path)), `stale control-layer allowance: ${path} no longer exists`);
    assert.ok(reason.trim().length > 20, `control-layer allowance ${path} needs a written reason`);
    assert.ok(line.test(await source(path)), `stale control-layer allowance: ${path} no longer holds that control; delete the entry`);
  }
});

test("a page draws its section, group, row, status, input and state through the layout module", async () => {
  const found = [...await offenders(LAYOUT_CLASS), ...await literalOffenders(LAYOUT_LITERAL)];
  report(
    found,
    "use renderSettingsSection / renderSettingsGroup / renderSettingsRow / renderSettingsStatus / renderSettingsInput / renderSettingsState from src/views/settings-layout.ts",
  );
});

test("a page does not query the anatomy it does not own", async () => {
  report(await offenders(LAYOUT_SELECTOR), "address your own element with a data attribute or an id instead of a .settings-* selector");
});

test("a choice is hui-select-picker, never a native or Web Awesome select", async () => {
  const found = [...await offenders(NATIVE_SELECT), ...await offenders(WA_SELECT), ...await offenders(WA_OPTION)];
  report(found, "use renderSettingsChoice from src/views/settings-layout.ts: no <select>, <wa-select> or <wa-option>");
});

/**
 * The Bots panel is not a derived Settings page, so the rule above never scans it, and the routine form is where the two
 * native selects the control layer replaced could come back unnoticed. The form is sliced out of `src/views/bots.ts` so
 * the assertion is about it and not the rest of the file, and the two choices are asserted first so an empty slice cannot
 * pass the ban by finding nothing. The ban is deliberately this form's own: other views outside Settings draw their
 * choices through `renderPicker` too, and this rule neither speaks for them nor replaces the surface rule above.
 */
test("the Bots routine form draws its schedule choices with hui-select-picker", async () => {
  const bots = await source("src/views/bots.ts");
  const start = bots.indexOf("function renderRoutineForm(");
  assert.ok(start >= 0, "src/views/bots.ts draws the routine form");
  const next = bots.indexOf("\nfunction ", start + 1);
  const form = bots.slice(start, next === -1 ? undefined : next);
  const found = [];
  for (const pattern of [NATIVE_SELECT, WA_SELECT, WA_OPTION]) {
    for (const code of lines(form)) {
      if (pattern.test(code)) found.push(`src/views/bots.ts (renderRoutineForm): ${code.trim()}`);
      pattern.lastIndex = 0;
    }
  }
  // The ban is reported first, so it names any native select the form draws again; the two choices are asserted after
  // it, so a slice that finds no markup cannot pass the ban by being empty.
  report(found, "draw the routine's unit and weekday with renderPicker from src/views/settings-picker.ts");
  assert.equal(form.match(/renderPicker\(\{/gu)?.length, 2, "the routine's unit and weekday are both renderPicker choices");
  assert.match(form, /name: "unit"/u);
  assert.match(form, /name: "weekday"/u);
});

test("a detail is HUI's tooltip, never a native title", async () => {
  const found = [...await offenders(NATIVE_TITLE), ...await offenders(SLOT_TITLE)];
  report(found, "use the helper's tooltip option or data-hui-tooltip, never title= or a title in an attribute slot");
});

test("the switch and the picker are reached through the layout module", async () => {
  report(await offenders(CONTROL_IMPORT), "use renderSettingsSwitch and renderSettingsChoice from src/views/settings-layout.ts");
});

test("a section that declines its card says why, and the reason is a sentence", async () => {
  const shallow = [];
  for (const path of included) {
    const text = await source(path);
    for (const match of text.matchAll(new RegExp(CARD_REASON.source, "gu"))) {
      const line = text.slice(0, match.index).split("\n").length;
      const reason = match[1].slice(1, -1).trim();
      if (reason.length < 20) shallow.push(`${path}:${line}: card declined with "${reason}"`);
    }
    const declined = (text.match(/\bcard:\s*"none"/gu) ?? []).length;
    const explained = (text.match(new RegExp(CARD_REASON.source, "gu")) ?? []).length;
    if (declined > explained) shallow.push(`${path}: ${declined} declined card(s) but ${explained} reason(s)`);
  }
  report(shallow, 'a section that declines its card carries `reason: "<why>"`, at least a sentence long');
});

test("every class the layout module writes has a rule in a stylesheet", async () => {
  assert.ok(existsSync(join(root, LAYOUT)), `${LAYOUT} is the contract's owner: a page cannot draw the anatomy without it`);
  const sheets = [];
  for (const path of await stylesheets("src/styles")) sheets.push(await source(path));
  const css = sheets.join("\n");
  // The module's own comments and imports name files, not classes: strip them, and skip `data-settings-*` attributes.
  const layout = (await source(LAYOUT))
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/^\s*\/\/.*$/gmu, "")
    .replaceAll(/^import[\s\S]*?;$/gmu, "");
  const classes = [...new Set(layout.match(/(?<!data-)\bsettings-[a-z0-9_-]*[a-z0-9]/gu) ?? [])].sort();
  assert.ok(classes.length > 10, "the layout module must write the anatomy classes");
  const unstyled = classes.filter((name) => !new RegExp(`\\.${name}(?![\\w-])`, "u").test(css));
  assert.deepEqual(unstyled, [], "a layout class with no rule is dead markup: delete it or give it a rule in a HUI-owned sheet");
});

async function stylesheets(directory) {
  const found = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await stylesheets(path)));
    else if (entry.name.endsWith(".css")) found.push(path);
  }
  return found;
}
