/**
 * Enforces the Settings design contract: every Settings page draws its anatomy through `src/views/settings-layout.ts`,
 * a choice is `hui-select-picker` and never a native `<select>`, a boolean is the shared switch, a detail is HUI's
 * tooltip and never a native `title=`, and a state is the one state slot. `src/styles/openclaw-reference/settings.css`
 * states the same anatomy in its own comment and points at a helper module for exactly this reason.
 *
 * The file set is derived, not listed: a new module dropped into `src/components/settings/` is scanned without anyone
 * remembering to add it. An exclusion is a file that renders Settings markup but is not a Settings page, and it carries
 * its reason here; a stale exclusion (a path that no longer exists) fails, so the list cannot rot. There are no silent
 * skips.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const LAYOUT = "src/views/settings-layout.ts";
const COMPONENTS = "src/components/settings";
const PAGES = ["src/views/settings.ts", "src/views/settings-automation.ts", "src/views/worktrees.ts"];

/**
 * Surfaces that render `.settings-*` markup but are not Settings pages, with the reason each is out of the contract.
 * Empty today: every file the Settings pages render through is in the contract. Add a path here only with a reason,
 * and only for a file that is not reachable from `renderSettingsPage`.
 */
const EXCLUDED = new Map([]);

/** The layout classes the module owns. A page that writes one is hand-rolling the anatomy. */
const LAYOUT_CLASS = /\bclass="[^"]*\bsettings-(?:section|group|row|status|page__intro|page__note|input)/u;
/** A page that queries one of them is reaching into the anatomy instead of its own content. */
const LAYOUT_SELECTOR = /["'`]\.settings-(?:section|group|row|status|page__intro|page__note|input)/u;
/** A choice is `hui-select-picker`; the native element is the divergence this contract exists to stop. */
const NATIVE_SELECT = /<select\b/u;
/** A detail is `data-hui-tooltip`; `title=` is the native one. The lookbehind keeps `data-page-title=` out. */
const NATIVE_TITLE = /(?<![\w-])title=/u;
/** The two controls Settings owns are reached through the module, never imported beside it. */
const CONTROL_IMPORT = /from\s+"[^"]*settings-(?:toggle|picker)\.ts"/u;

/**
 * Native controls the control-layer migration (`@ui-sdk/web` behaviors, its own PR) replaces after this one. An entry
 * names the file and the exact line shape it exempts, so the anatomy around that control is still enforced, and a
 * stale entry (no matching line left) fails.
 */
const CONTROL_LAYER = new Map([
  ["src/components/settings/datadog.ts", { pattern: /<select\b/u, reason: "the Datadog site select moves to the control layer (@ui-sdk/web) in its own PR" }],
  ["src/components/settings/tools.ts", { pattern: /<select\b/u, reason: "the Tools session select moves to the control layer (@ui-sdk/web) in its own PR" }],
]);

const under = (path) => path === LAYOUT;

async function componentFiles() {
  const found = [];
  for (const entry of await readdir(join(root, COMPONENTS), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      found.push(posix.join(COMPONENTS, entry.name));
    }
  }
  return found;
}

const pages = [...PAGES, ...(await componentFiles())].sort();
const scanned = pages.filter((path) => !EXCLUDED.has(path) && !under(path));

const source = async (path) => (await readFile(join(root, path), "utf8"));
const lines = (text) => text.split("\n");
const near = (file, line) => `${file}:${line}`;

/** Every line of every scanned file that matches one pattern, as `file:line: code`. */
async function offenders(pattern) {
  const found = [];
  for (const path of scanned) {
    const allowance = CONTROL_LAYER.get(path)?.pattern;
    lines(await source(path)).forEach((code, index) => {
      if (allowance?.test(code)) return;
      if (pattern.test(code)) found.push(`${near(path, index + 1)}: ${code.trim()}`);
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

test("the Settings surfaces are the pages and the elements they render, derived rather than listed", async () => {
  assert.ok(scanned.includes("src/views/settings.ts"));
  assert.ok(scanned.includes("src/views/settings-automation.ts"));
  assert.ok(scanned.includes("src/views/worktrees.ts"));
  for (const name of await componentFiles()) assert.ok(scanned.includes(name), `${name} must be scanned`);
  for (const [path, reason] of EXCLUDED) {
    assert.ok(existsSync(join(root, path)), `stale exclusion: ${path} no longer exists`);
    assert.ok(reason.trim().length > 20, `exclusion ${path} needs a written reason`);
  }
  for (const [path, { pattern, reason }] of CONTROL_LAYER) {
    assert.ok(existsSync(join(root, path)), `stale control-layer allowance: ${path} no longer exists`);
    assert.ok(reason.trim().length > 20, `control-layer allowance ${path} needs a written reason`);
    assert.ok(pattern.test(await source(path)), `stale control-layer allowance: ${path} no longer holds that control; delete the entry`);
  }
});

test("a page draws its section, group, row, status, input and state through the layout module", async () => {
  report(
    await offenders(LAYOUT_CLASS),
    "use renderSettingsSection / renderSettingsGroup / renderSettingsRow / renderSettingsStatus / renderSettingsInput / renderSettingsState from src/views/settings-layout.ts",
  );
});

test("a page does not query the anatomy it does not own", async () => {
  report(await offenders(LAYOUT_SELECTOR), "address your own element with a data attribute or an id instead of a .settings-* selector");
});

test("a choice is hui-select-picker, never a native select", async () => {
  report(await offenders(NATIVE_SELECT), "use renderSettingsChoice from src/views/settings-layout.ts");
});

test("a detail is HUI's tooltip, never a native title", async () => {
  report(await offenders(NATIVE_TITLE), "use the helper's tooltip option or data-hui-tooltip, never title=");
});

test("the switch and the picker are reached through the layout module", async () => {
  report(await offenders(CONTROL_IMPORT), "use renderSettingsSwitch and renderSettingsChoice from src/views/settings-layout.ts");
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
  const unstyled = classes.filter((name) => !css.includes(name));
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
