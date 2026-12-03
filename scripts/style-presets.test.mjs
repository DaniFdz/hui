/**
 * Guards the style presets. `src/styles/style-presets.css` is the one sheet that draws a device's Style: it may change
 * type, geometry and label voice, and never a color. Four rules hold it to that, and each violation this guard names
 * starts with the rule that found it:
 *
 *   no color      a rule declares only type and geometry properties, names no color, surface or palette token, and
 *                 reads no color in a value;
 *   no new token  a custom property the sheet sets is one base.css already declares at `:root` or one of the three the
 *                 preset owns, and each owned token is both set by the block and read by a `var()`;
 *   selectors     a rule is the one `:root[data-style="grok"]` block, or that block plus a selector named in NAMED, with
 *                 no at-rule and no `!important`, and every class a named selector writes is drawn by a module in src;
 *   file          the sheet exists, opens with a header comment, and tokens.css imports it once, after the fonts.
 *
 * A fifth check, `tables`, holds this guard's own lists to their cap, their reasons and their uniqueness.
 *
 * The rules are pure functions over text (`checkPreset`, `checkImport`, `checkTables`), so the tests run each one twice:
 * on the real files, which must produce nothing, and on edited copies of the real sheet, each seeded with one violation
 * that the check must name. A rule that stopped looking therefore fails its seeded test instead of passing by finding
 * nothing. The guard reads files with node:fs/promises and nothing else: no network, no process, no clock.
 */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
/** The sheet this guard owns: the one place a device's style is drawn. */
const PRESET = "src/styles/style-presets.css";
/** The pinned OpenClaw base sheet: it declares the tokens a preset may move, and is never edited by hand. */
const BASE = "src/styles/openclaw-reference/base.css";
/** The sheet that imports the preset, after the fonts it names. */
const TOKENS = "src/styles/tokens.css";
/** Where the templates live: a class a named selector writes must be drawn by a non-test module under here. */
const SOURCES = "src";

/** The import tokens.css writes for the preset sheet. */
const PRESET_IMPORT = "./style-presets.css";
/** A font import in tokens.css points into this directory. The preset names a vendored face, so it loads after them. */
const FONT_IMPORTS = "/fonts/";

/**
 * The one block that sets the preset's custom properties, and the prefix of every other rule. The app writes the style
 * as `data-style` on the document element (`lib/appearance/store.ts`), so the HUI style, which has no rule, is untouched.
 */
const BLOCK = ':root[data-style="grok"]';

/**
 * The only elements a preset may restyle, each relative to the block, each with why it is there. The cap is a
 * DELIBERATE BRAKE: without it a style preset grows one more override at a time into a general override sheet. A
 * thirteenth element is a design decision: say which of these it replaces, or put the change in that element's own
 * stylesheet, which is where an element's look belongs.
 */
const MAX_NAMED = 12;
const NAMED = [
  { selector: ".agent-chat__empty strong", reason: "the empty chat's title, in the editorial face, and the one line the preset sizes" },
  { selector: ".bot-chat-empty span", reason: "the title line of a bot's empty chat, in the editorial face" },
  { selector: ".bot-roster__empty-title", reason: "the title of an empty bot list, in the editorial face" },
  { selector: ".page-title", reason: "the name of a page: the display weight and tracking" },
  { selector: ".settings-sidebar__title", reason: "the name of Settings: the display weight and tracking" },
  { selector: ".bot-profile__name", reason: "the name of a bot: the display weight and tracking" },
  { selector: ".session-group__label", reason: "a session group's name in the sidebar, as a mono label" },
  { selector: ".agent-chat__recents-title", reason: "the empty chat's \"Recent chats\" eyebrow, as a mono label (its pinned rule sets no face)" },
  { selector: ".sidebar-recent-sessions__toolbar", reason: "the sidebar's \"Sessions\" or \"Bots\" toolbar title, as a mono label" },
  { selector: ".settings-section__heading", reason: "a Settings section's heading, as a mono label" },
  { selector: ".settings-sidebar__group-label", reason: "a Settings sidebar group's label, as a mono label" },
];

/**
 * The tokens the preset introduces itself; every other custom property it sets must already be declared at `:root` in
 * base.css. Each must be set by the block and read by a `var()` in the sheet: a token nobody reads is dead weight
 * (`--font-display` was dropped for exactly that reason).
 */
const OWNED = [
  { token: "--font-editorial", reason: "the editorial face of an empty state's title; Fraunces is already vendored and imported, so no new font file" },
  { token: "--display-weight", reason: "the weight of the names of a page, of Settings and of a bot" },
  { token: "--display-tracking", reason: "the letter spacing of those same names" },
];

/** Base tokens the preset must leave as base.css has them: moving one would reach surfaces the preset does not name. */
const UNSET = [
  { token: "--radius-xl", reason: "it feeds the large panels and the message surfaces, which a smaller corner would only crowd" },
  { token: "--radius-full", reason: "it is the pill, which a smaller corner would only flatten" },
];

/** The base tokens a value may read with `var()`, besides the owned ones: anything else is a palette or a surface. */
const READABLE = [
  { token: "--mono", reason: "the interface's mono face, which the label rules set" },
  { token: "--control-ui-text-scale", reason: "the unit the interface's sizes are written in, so the text size setting scales a sized title" },
];

/** The properties a preset rule may declare, besides custom properties. Extend only with a reason. */
const PROPERTIES = [
  { property: "font-family", reason: "the face of a title or a label" },
  { property: "font-size", reason: "the size of a title, in the text-size unit" },
  { property: "font-weight", reason: "the editorial and display weights" },
  { property: "letter-spacing", reason: "the display tracking" },
  { property: "border-radius", reason: "geometry that a radius token does not reach" },
];

/** Properties that paint or tint, so a preset that declares one is changing a color. Any property ending in `-color` is one too. */
const COLOR_PROPERTIES = [
  "color", "border", "border-top", "border-right", "border-bottom", "border-left", "border-block", "border-inline",
  "box-shadow", "text-shadow", "fill", "stroke", "filter", "accent-color", "caret-color",
];
/** Properties whose every longhand paints or tints: `background-image` is as much a color as `background-color`. */
const COLOR_PREFIXES = ["background", "outline", "text-decoration"];
/**
 * The words that mark a custom property as color, surface or palette. A name holding one as a whole `-`-separated word
 * (or run of words) is refused even when base.css declares it, because a preset moves no color by any route.
 */
const COLOR_WORDS = [
  "bg", "text", "border", "accent", "muted", "card", "panel", "surface", "ring", "ok", "warn", "danger", "info", "focus",
  "glow", "shadow", "hover", "selected", "color", "hljs", "session-color", "scrollbar", "overlay",
];
/** Every way CSS writes a color as a function: a value that calls one is a color. */
const COLOR_FUNCTIONS = ["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix", "light-dark"];

const HEX_COLOR = /#[\da-f]{3,8}\b/iu;
const COLOR_FUNCTION = new RegExp(`(?<![\\w-])(${COLOR_FUNCTIONS.join("|")})\\s*\\(`, "iu");
const VAR_READ = /var\(\s*(--[\w-]+)/giu;
const isColorProperty = (name) => COLOR_PROPERTIES.includes(name) || name.endsWith("-color") || COLOR_PREFIXES.some((prefix) => name === prefix || name.startsWith(`${prefix}-`));

const NO_COLOR = "no color";
const NO_TOKEN = "no new token";
const SELECTORS = "selectors";
const FILE = "file";
const TABLES = "tables";

/* ── A CSS reader, good enough for the preset sheet, base.css and tokens.css ──────────────────────────────────────
 * Not a CSS parser: it reads the shapes these sheets use (comments, strings, parentheses, rules, at-rules and the
 * blocks they nest) and never throws. What it cannot read it reports in `problems`, so a sheet it misreads fails the
 * guard instead of passing it. */

/** Index of the quote closing the string opened at `open`; the last index when it never closes. */
function stringEnd(text, open) {
  for (let index = open + 1; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === text[open]) return index;
  }
  return text.length - 1;
}

/** `text` without its comments, which a string never starts and a comment never ends. */
function stripComments(text, problems) {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) {
        problems.push("a comment is never closed");
        break;
      }
      out += " ";
      index = end + 1;
    } else if (char === '"' || char === "'") {
      const end = stringEnd(text, index);
      out += text.slice(index, end + 1);
      index = end;
    } else out += char;
  }
  return out;
}

/** Index of the first of `stops` from `from` that sits outside every string, parenthesis and bracket; -1 when none does. */
function scan(text, from, stops) {
  let depth = 0;
  for (let index = from; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' || char === "'") index = stringEnd(text, index);
    else if (char === "\\") index += 1;
    else if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && stops.includes(char)) return index;
  }
  return -1;
}

/** Index of the `}` closing the `{` at `open`, counting nested braces and skipping strings; -1 when it never closes. */
function blockEnd(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' || char === "'") index = stringEnd(text, index);
    else if (char === "\\") index += 1;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** A selector list as its selectors, split on the commas outside parentheses and strings, with whitespace collapsed. */
function splitSelectors(prelude) {
  const found = [];
  let from = 0;
  for (;;) {
    const comma = scan(prelude, from, ",");
    const piece = prelude.slice(from, comma === -1 ? undefined : comma).trim().replaceAll(/\s+/gu, " ");
    if (piece) found.push(piece);
    if (comma === -1) return found;
    from = comma + 1;
  }
}

/** `name: value`, with a trailing `!important` split off; `unreadable` when there is no colon to split on. */
function declaration(piece) {
  const colon = piece.indexOf(":");
  const name = (colon === -1 ? piece : piece.slice(0, colon)).trim();
  const raw = colon === -1 ? "" : piece.slice(colon + 1).trim();
  const important = /!\s*important\s*$/iu.test(raw);
  return {
    name: name.startsWith("--") ? name : name.toLowerCase(),
    value: important ? raw.replace(/\s*!\s*important\s*$/iu, "") : raw,
    important,
    unreadable: colon === -1,
  };
}

/** An at-rule's name and parameters: `@media (pointer: coarse)` is `media` and `(pointer: coarse)`. */
function atRule(head) {
  const parts = /^@([\w-]+)\s*([\s\S]*)$/u.exec(head);
  return { kind: "at", name: (parts?.[1] ?? head).toLowerCase(), params: parts?.[2]?.trim() ?? "" };
}

/**
 * What a sheet, or the block of a rule or at-rule, holds: its own declarations and its children in order, each child a
 * `{ kind: "rule", selectors }` or a `{ kind: "at", name, params }` that carries the same two lists.
 */
function parseBlock(text, problems) {
  const declarations = [];
  const children = [];
  let at = 0;
  while (at < text.length) {
    while (at < text.length && /[\s;]/u.test(text[at])) at += 1;
    if (at >= text.length) break;
    const stop = scan(text, at, ";{}");
    const head = text.slice(at, stop === -1 ? undefined : stop).trim();
    if (stop === -1 || text[stop] === ";") {
      if (head.startsWith("@")) children.push({ ...atRule(head), declarations: [], children: [] });
      else {
        const read = declaration(head);
        if (read.unreadable) problems.push(`\`${head.slice(0, 40)}\` is neither a rule nor a declaration`);
        else declarations.push(read);
      }
      at = stop === -1 ? text.length : stop + 1;
    } else if (text[stop] === "}") {
      problems.push(`a \`}\` closes nothing, after \`${head.slice(-40)}\``);
      at = stop + 1;
    } else {
      const end = blockEnd(text, stop);
      if (end === -1) {
        problems.push(`\`${head.slice(0, 40)}\` opens a block that never closes`);
        break;
      }
      const inner = parseBlock(text.slice(stop + 1, end), problems);
      children.push(head.startsWith("@") ? { ...atRule(head), ...inner } : { kind: "rule", selectors: splitSelectors(head), ...inner });
      at = end + 1;
    }
  }
  return { declarations, children };
}

const readSheet = (text, problems) => parseBlock(stripComments(text, problems), problems);

/** Every rule of a sheet at any depth, with the at-rules it sits in left in `children` for the caller to read. */
function rulesOf(children) {
  return children.flatMap((node) => (node.kind === "rule" ? [node, ...rulesOf(node.children)] : rulesOf(node.children)));
}

/** The custom properties a sheet declares at `:root` itself, at the top level or inside a media or supports block. */
function rootTokens(children) {
  const names = new Set();
  const visit = (nodes) => {
    for (const node of nodes) {
      if (node.kind === "at") visit(node.children);
      else if (node.selectors.includes(":root")) for (const { name } of node.declarations) if (name.startsWith("--")) names.add(name);
    }
  };
  visit(children);
  return names;
}

/** Whether `words` holds `phrase` (one word, or several joined by hyphens) as a run of whole words. */
function holdsWords(words, phrase) {
  const run = phrase.split("-");
  return words.some((_, start) => run.every((word, offset) => words[start + offset] === word));
}

/** The class names a selector writes: `.page-title` is `page-title`. */
const classesOf = (selector) => [...selector.matchAll(/\.(-?[_a-z][\w-]*)/giu)].map((match) => match[1]);

const escaped = (text) => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** A string's text without its quoted parts, so a font name never reads as a hex color or a function. */
const unquoted = (value) => value.replaceAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu, '""');

/* ── The rules ──────────────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Every violation of the four rules that `css` (the preset sheet, or undefined when it does not exist) holds, as
 * `rule: message` lines; empty when it holds none. `baseCss` is base.css and `sources` the text of every non-test
 * module under src. The tables default to the real ones and are a parameter only so a test can seed a table entry.
 */
function checkPreset(css, baseCss, sources, { named = NAMED, owned = OWNED } = {}) {
  if (typeof css !== "string") return [`${FILE}: ${PRESET} does not exist`];
  const found = [];
  const add = (rule, message) => found.push(`${rule}: ${message}`);

  const problems = [];
  const sheet = readSheet(css, problems);
  const baseProblems = [];
  const baseTokens = rootTokens(readSheet(baseCss ?? "", baseProblems).children);
  for (const problem of problems) add(FILE, `${PRESET} could not be read: ${problem}`);
  for (const problem of baseProblems) add(FILE, `${BASE} could not be read: ${problem}`);
  if (!css.trimStart().startsWith("/*")) add(FILE, `${PRESET} must open with a header comment saying what the sheet owns`);
  if (baseTokens.size === 0) add(NO_TOKEN, `${BASE} declares no custom property at :root, so no token of the sheet can be checked`);

  // Selectors: the sheet is the block and the named selectors under it, as plain rules.
  for (const { name } of sheet.declarations) add(SELECTORS, `the declaration \`${name}\` sits outside any rule`);
  const atRules = [];
  const collectAtRules = (nodes) => {
    for (const node of nodes) {
      if (node.kind === "at") atRules.push(node);
      collectAtRules(node.children);
    }
  };
  collectAtRules(sheet.children);
  for (const node of atRules) add(SELECTORS, `\`@${node.name}\` is not allowed: a preset is plain rules, with no at-rule`);
  const rules = rulesOf(sheet.children);
  const permitted = new Map(named.map(({ selector }) => [`${BLOCK} ${selector}`, selector]));
  const written = new Set();
  let blocks = 0;
  for (const rule of rules) {
    if (rule.selectors.length === 0) add(SELECTORS, "a rule has no selector");
    if (rule.children.some((child) => child.kind === "rule")) add(SELECTORS, `\`${rule.selectors.join(", ")}\` nests a rule: write each rule flat`);
    for (const selector of rule.selectors) {
      if (selector === BLOCK) blocks += 1;
      else if (permitted.has(selector)) written.add(permitted.get(selector));
      else add(SELECTORS, `\`${selector}\` is neither the block nor \`${BLOCK}\` followed by a named selector`);
    }
  }
  if (blocks !== 1) add(SELECTORS, `the block \`${BLOCK}\` must appear exactly once, found ${blocks}`);
  for (const { selector } of named) {
    if (!written.has(selector)) add(SELECTORS, `the named selector \`${selector}\` has no rule in the sheet`);
    for (const name of classesOf(selector)) {
      if (!new RegExp(`(?<![\\w-])${escaped(name)}(?![\\w-])`, "u").test(sources ?? "")) {
        add(SELECTORS, `\`.${name}\` in \`${selector}\` is drawn by no non-test src/**/*.ts module, so the rule styles nothing`);
      }
    }
  }

  // Declarations: no color, no token that is not base.css's or the preset's own.
  const owners = new Set(owned.map(({ token }) => token));
  const readable = new Set([...owners, ...READABLE.map(({ token }) => token)]);
  const blockRules = rules.filter((rule) => rule.selectors.includes(BLOCK));
  const values = [];
  for (const { declarations } of rules) {
    for (const { name, value, important } of declarations) {
      values.push(value);
      if (important) add(SELECTORS, `\`${name}\` is \`!important\`: a preset wins by its selector, never by force`);
      if (name.startsWith("--")) {
        const words = name.slice(2).split("-");
        const family = COLOR_WORDS.filter((phrase) => holdsWords(words, phrase)).sort((a, b) => b.length - a.length)[0];
        if (family) add(NO_COLOR, `\`${name}\` is named for the ${family} family of color, surface and palette tokens: a preset sets none, even one base.css declares`);
        const unset = UNSET.find(({ token }) => token === name);
        if (unset) add(NO_TOKEN, `\`${name}\` must stay unset: ${unset.reason}`);
        else if (!baseTokens.has(name) && !owners.has(name)) add(NO_TOKEN, `\`${name}\` is declared at :root by neither base.css nor the preset: a preset adds no token`);
      } else if (!PROPERTIES.some(({ property }) => property === name)) {
        add(NO_COLOR, isColorProperty(name)
          ? `\`${name}\` is a color property: a preset never changes a color`
          : `\`${name}\` is not a property a preset may declare (${PROPERTIES.map(({ property }) => property).join(", ")}, and custom properties)`);
      }
      const bare = unquoted(value);
      if (HEX_COLOR.test(bare)) add(NO_COLOR, `\`${name}: ${value}\` holds a hex color`);
      const call = COLOR_FUNCTION.exec(bare);
      if (call) add(NO_COLOR, `\`${name}: ${value}\` calls ${call[1]}(), a color function`);
      for (const read of bare.matchAll(VAR_READ)) {
        if (!readable.has(read[1])) add(NO_COLOR, `\`${name}: ${value}\` reads var(${read[1]}), which a preset may not: only ${[...readable].join(", ")}`);
      }
    }
  }

  // Each owned token is set by the block and read by a var() somewhere in the sheet.
  for (const token of owners) {
    if (!blockRules.some((rule) => rule.declarations.some(({ name }) => name === token))) add(NO_TOKEN, `the owned \`${token}\` is not set by the block`);
    if (!values.some((value) => new RegExp(`var\\(\\s*${escaped(token)}\\s*[,)]`, "u").test(value))) {
      add(NO_TOKEN, `the owned \`${token}\` is read by no var() in the sheet: a token nobody reads is dead weight`);
    }
  }
  return found;
}

/** Every violation of the file rule's import half: tokens.css imports the preset sheet once, after every font. */
function checkImport(tokensCss) {
  const found = [];
  const problems = [];
  const targets = readSheet(tokensCss ?? "", problems).children
    .filter((node) => node.kind === "at" && node.name === "import")
    .map((node) => /^(?:url\(\s*)?(["']?)([^"')\s]+)\1/u.exec(node.params)?.[2] ?? node.params);
  for (const problem of problems) found.push(`${FILE}: ${TOKENS} could not be read: ${problem}`);
  const presets = targets.flatMap((target, index) => (target === PRESET_IMPORT ? [index] : []));
  const lastFont = targets.findLastIndex((target) => target.startsWith(FONT_IMPORTS));
  if (lastFont === -1) found.push(`${FILE}: ${TOKENS} imports no font, so the order the preset needs cannot be checked`);
  if (presets.length === 0) found.push(`${FILE}: ${TOKENS} does not import ${PRESET_IMPORT}, so no preset ever loads`);
  else if (presets.length > 1) found.push(`${FILE}: ${TOKENS} imports ${PRESET_IMPORT} ${presets.length} times`);
  else if (lastFont !== -1 && presets[0] < lastFont) {
    found.push(`${FILE}: ${TOKENS} imports ${PRESET_IMPORT} before the font ${targets[lastFont]}: it must come after every font import`);
  }
  return found;
}

/** Whether a table entry carries a reason: a sentence on one line. */
const explained = (entry) => typeof entry.reason === "string" && entry.reason.trim().length >= 12 && !entry.reason.includes("\n");

/** Every violation of the tables themselves: the cap, a missing reason, a duplicate. */
function checkTables(named = NAMED, owned = OWNED) {
  const found = [];
  const add = (message) => found.push(`${TABLES}: ${message}`);
  if (named.length > MAX_NAMED) add(`${named.length} named selectors exceed the cap of ${MAX_NAMED}: the preset must not grow into a general override sheet`);
  const check = (entries, key, kind) => {
    const seen = new Set();
    for (const entry of entries) {
      if (typeof entry[key] !== "string" || entry[key].trim() === "") add(`a ${kind} entry names nothing`);
      if (!explained(entry)) add(`the ${kind} \`${entry[key]}\` needs a one-line reason of at least 12 characters`);
      if (seen.has(entry[key])) add(`the ${kind} \`${entry[key]}\` is listed twice`);
      seen.add(entry[key]);
    }
  };
  check(named, "selector", "named selector");
  check(owned, "token", "owned token");
  for (const { token } of owned) if (!token.startsWith("--")) add(`the owned \`${token}\` is not a custom property`);
  return found;
}

/* ── The real files ─────────────────────────────────────────────────────────────────────────────────────────────── */

const read = (path) => readFile(join(root, path), "utf8");

/** A file's text, or undefined when it does not exist: the test that needs it reports that, not the whole module. */
async function readIfPresent(path) {
  try {
    return await read(path);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Every non-test TypeScript module under a directory: the templates that draw the classes a preset names. */
async function modules(directory) {
  const found = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await modules(path));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) found.push(path);
  }
  return found;
}

const css = await readIfPresent(PRESET);
const baseCss = await read(BASE);
const tokensCss = await read(TOKENS);
const sources = (await Promise.all((await modules(SOURCES)).map(read))).join("\n");

/** The real sheet, or the one failure every test that needs it shares when it is not there. */
function sheet() {
  assert.ok(css !== undefined, `${PRESET} does not exist`);
  return css;
}

const ofRule = (found, rule) => found.filter((line) => line.startsWith(`${rule}: `));

/** Fail with the count and a bounded list, so the next agent sees the fix rather than a wall of output. */
function report(found, hint) {
  const shown = found.slice(0, 25).join("\n");
  const more = found.length > 25 ? `\n… and ${found.length - 25} more` : "";
  assert.equal(found.length, 0, `${found.length} violation(s). ${hint}\n${shown}${more}`);
}

/* ── The real sheet must pass every rule ────────────────────────────────────────────────────────────────────────── */

test("the preset sheet exists, opens with a header comment and reads cleanly", () => {
  sheet();
  report(ofRule(checkPreset(css, baseCss, sources), FILE), `${PRESET} opens with a comment saying what it owns, and holds only rules and comments`);
});

test("tokens.css imports the preset sheet once, after the font imports", () => {
  report(checkImport(tokensCss), `import "${PRESET_IMPORT}" in ${TOKENS} once, after the last "${FONT_IMPORTS}" import`);
});

test("a preset declares no color: only type and geometry, no palette token, no color in a value", () => {
  sheet();
  report(ofRule(checkPreset(css, baseCss, sources), NO_COLOR), "a preset changes type, geometry and label voice, and never a color; the allowed properties are at the top of this guard");
});

test("a preset adds no token: it sets base.css's tokens and its own three, each of which is read", () => {
  sheet();
  report(ofRule(checkPreset(css, baseCss, sources), NO_TOKEN), "set a token base.css already declares at :root, or give the preset's own token a reason in OWNED and a var() that reads it");
});

test("a preset is the block and the named selectors, plain, with no at-rule, no !important and no class nothing draws", () => {
  sheet();
  report(ofRule(checkPreset(css, baseCss, sources), SELECTORS), "write `:root[data-style=\"grok\"] <selector>` for a selector named in NAMED, whose classes a src module draws");
});

test("the named selectors stay within the cap, each with a reason and none twice", () => {
  assert.ok(NAMED.length <= MAX_NAMED, `NAMED holds ${NAMED.length} selectors; the cap of ${MAX_NAMED} keeps the preset from growing into a general override sheet`);
  for (const entry of NAMED) assert.ok(explained(entry), `the named selector ${entry.selector} needs a one-line reason`);
  assert.equal(new Set(NAMED.map(({ selector }) => selector)).size, NAMED.length, "a selector is named once");
  report(checkTables(), "keep NAMED and OWNED within their cap, each entry explained and listed once");
});

test("every table names something real: its entries are explained and the tokens exist in base.css", () => {
  const found = [];
  for (const [kind, entries, key] of [["allowed property", PROPERTIES, "property"], ["readable token", READABLE, "token"], ["unset token", UNSET, "token"]]) {
    for (const entry of entries) if (!explained(entry)) found.push(`the ${kind} ${entry[key]} needs a one-line reason`);
  }
  const baseTokens = rootTokens(readSheet(baseCss, []).children);
  for (const { token } of [...READABLE, ...UNSET]) if (!baseTokens.has(token)) found.push(`${token} is no longer declared at :root in ${BASE}: update the table`);
  for (const { token } of OWNED) if (baseTokens.has(token)) found.push(`${token} is declared at :root in ${BASE}, so it is not the preset's own: drop it from OWNED`);
  report(found, "keep every literal at the top of this guard explained and true");
});

/* ── The same rules on edited copies of the real sheet ──────────────────────────────────────────────────────────── */

/** The real sheet with `pattern` replaced; it fails when the sheet no longer holds it, so a stale seed cannot pass by changing nothing. */
function replaced(pattern, replacement) {
  return (text) => {
    assert.ok(typeof text === "string", `${PRESET} does not exist: there is nothing to seed`);
    assert.match(text, pattern, "this seed no longer applies to the real sheet: update it");
    return text.replace(pattern, () => replacement);
  };
}

/** The real sheet followed by more text. */
function appended(rules) {
  return (text) => {
    assert.ok(typeof text === "string", `${PRESET} does not exist: there is nothing to seed`);
    return `${text}\n${rules}\n`;
  };
}

/** The real sheet with `rules` in front of its header comment. */
function prepended(rules) {
  return (text) => {
    assert.ok(typeof text === "string", `${PRESET} does not exist: there is nothing to seed`);
    return `${rules}\n${text}`;
  };
}

/** A rule for a named selector under the block, so a seed needs to write only what it seeds. */
const under = (selector, declarations) => `${BLOCK} ${selector} { ${declarations} }`;

/** The header comment kept, every other comment dropped and all the whitespace of the rest collapsed to single spaces. */
function reflowed(text) {
  assert.ok(typeof text === "string", `${PRESET} does not exist: there is nothing to seed`);
  const end = text.indexOf("*/") + 2;
  return text.slice(0, end) + text.slice(end).replaceAll(/\/\*[\s\S]*?\*\//gu, "").replaceAll(/\s+/gu, " ");
}

/**
 * One seeded case: `edit` rewrites the real sheet (and `base`, `source` and `tables` the other inputs), and the check
 * must then name `expect`, a fragment of the violation, and nothing from any other rule. A case with no `expect` is a
 * sheet the check must accept.
 */
const SEEDS = [
  { name: "the real sheet, unchanged" },
  { name: "the real sheet reflowed onto one line, its comments gone: formatting is not part of the rules", edit: reflowed },
  {
    name: "a comment that names every forbidden thing is not read",
    edit: appended("/* color: #fff; background: rgb(0 0 0); @media (min-width: 1px) { .card { color: red !important } } --invented: 1px; */"),
  },
  {
    name: "a string holding braces, a semicolon and a hex color is one value",
    edit: appended(under(".page-title", 'font-family: "Odd; {Name} #fff", serif;')),
  },
  {
    name: "a token holding a family word only inside a longer word, declared by base.css, is not a color token",
    edit: replaced(/font-weight: var\(--display-weight\);/u, "font-weight: var(--display-weight);\n  --okapi-size: 2px;"),
    base: (text) => `${text}\n:root { --okapi-size: 1px; }\n`,
  },

  { name: "border-radius, which the allowlist keeps although `border` is a color shorthand", edit: appended(under(".page-title", "border-radius: 3px;")) },

  { name: "a color on a named rule", rule: NO_COLOR, edit: appended(under(".page-title", "color: tomato;")), expect: "`color` is a color property" },
  {
    name: "a color token that base.css itself declares",
    rule: NO_COLOR,
    edit: appended(under(".page-title", "--accent: 1px;")),
    expect: "`--accent` is named for the accent family",
  },
  { name: "a color on the block", rule: NO_COLOR, edit: replaced(/--radius: 7px;/u, "--radius: 7px;\n  box-shadow: none;"), expect: "`box-shadow` is a color property" },
  { name: "a property outside the allowlist", rule: NO_COLOR, edit: appended(under(".page-title", "margin: 0;")), expect: "`margin` is not a property a preset may declare" },
  { name: "a hex color in the value of an owned token", rule: NO_COLOR, edit: replaced(/--display-weight: 600;/u, "--display-weight: #fff;"), expect: "`--display-weight: #fff` holds a hex color" },
  { name: "a var() outside the readable tokens", rule: NO_COLOR, edit: appended(under(".page-title", "font-weight: var(--text-strong);")), expect: "reads var(--text-strong)" },

  {
    name: "a token neither base.css nor the preset declares",
    rule: NO_TOKEN,
    edit: replaced(/font-weight: var\(--display-weight\);/u, "font-weight: var(--display-weight);\n  --invented-gap: 4px;"),
    expect: "`--invented-gap` is declared at :root by neither base.css nor the preset",
  },
  { name: "--radius-xl set", rule: NO_TOKEN, edit: replaced(/--radius-lg: 10px;/u, "--radius-lg: 10px;\n  --radius-xl: 14px;"), expect: "`--radius-xl` must stay unset" },
  { name: "--radius-full set", rule: NO_TOKEN, edit: replaced(/--radius-lg: 10px;/u, "--radius-lg: 10px;\n  --radius-full: 6px;"), expect: "`--radius-full` must stay unset" },
  { name: "an owned token the block no longer sets", rule: NO_TOKEN, edit: replaced(/--display-tracking: -0\.04em;/u, ""), expect: "the owned `--display-tracking` is not set by the block" },
  {
    name: "an owned token nothing reads",
    rule: NO_TOKEN,
    edit: replaced(/letter-spacing: var\(--display-tracking\);/u, "letter-spacing: normal;"),
    expect: "the owned `--display-tracking` is read by no var()",
  },
  {
    name: "a token base.css stopped declaring",
    rule: NO_TOKEN,
    base: replaced(/--radius-md: 10px;/u, ""),
    expect: "`--radius-md` is declared at :root by neither base.css nor the preset",
  },
  {
    name: "the dropped --font-display: owned, set by the block, read by nothing",
    rule: NO_TOKEN,
    edit: replaced(/--radius: 7px;/u, '--radius: 7px;\n  --font-display: "Fraunces", serif;'),
    tables: { owned: [...OWNED, { token: "--font-display", reason: "an editorial face for the names of a page" }] },
    expect: "the owned `--font-display` is read by no var()",
  },

  { name: "a bare selector", rule: SELECTORS, edit: appended(".card { font-weight: 600; }"), expect: "`.card` is neither the block" },
  { name: "an element that is not named, under the block", rule: SELECTORS, edit: appended(under(".card", "font-weight: 600;")), expect: `\`${BLOCK} .card\` is neither the block` },
  { name: "an :is() list", rule: SELECTORS, edit: appended(under(":is(.page-title, .card)", "font-weight: 600;")), expect: ":is(.page-title, .card)` is neither the block" },
  { name: "a second block", rule: SELECTORS, edit: appended(`${BLOCK} { --radius: 3px; }`), expect: "must appear exactly once, found 2" },
  { name: "a rule nested in a rule", rule: SELECTORS, edit: replaced(/--radius: 7px;/u, "--radius: 7px;\n  .page-title { font-weight: 600; }"), expect: "nests a rule" },
  { name: "a declaration outside any rule", rule: SELECTORS, edit: appended("font-weight: 600;"), expect: "the declaration `font-weight` sits outside any rule" },
  {
    name: "!important",
    rule: SELECTORS,
    edit: replaced(/font-weight: var\(--display-weight\);/u, "font-weight: var(--display-weight) !important;"),
    expect: "`font-weight` is `!important`",
  },
  {
    name: "a named selector with no rule",
    rule: SELECTORS,
    edit: replaced(/:root\[data-style="grok"\] \.agent-chat__recents-title,\s*/u, ""),
    expect: "the named selector `.agent-chat__recents-title` has no rule in the sheet",
  },
  {
    name: "a named class that no module draws any more",
    rule: SELECTORS,
    source: (text) => text.replaceAll("agent-chat__recents-title", "agent-chat__renamed"),
    expect: "`.agent-chat__recents-title` in `.agent-chat__recents-title` is drawn by no non-test src/**/*.ts module",
  },
  {
    name: "the dead selector that started this guard: named, written, and drawn by nothing",
    rule: SELECTORS,
    edit: appended(under(".sidebar-nav__label", "font-family: var(--mono);")),
    tables: { named: [...NAMED, { selector: ".sidebar-nav__label", reason: "a navigation group label the shell does not draw" }] },
    expect: "`.sidebar-nav__label` in `.sidebar-nav__label` is drawn by no non-test src/**/*.ts module",
  },

  { name: "a sheet that opens with a rule, not a header comment", rule: FILE, edit: prepended(under(".page-title", "font-weight: 600;")), expect: "must open with a header comment" },
  { name: "a block that never closes", rule: FILE, edit: appended(under(".page-title", "font-weight: 600;").slice(0, -2)), expect: "opens a block that never closes" },
  { name: "a sheet that does not exist", rule: FILE, edit: () => undefined, expect: `${PRESET} does not exist` },
];

test.each(SEEDS)("seeded: $name", ({ rule, expect, edit = (text) => text, base = (text) => text, source = (text) => text, tables }) => {
  const found = checkPreset(edit(css), base(baseCss), source(sources), tables);
  if (expect === undefined) {
    assert.deepEqual(found, [], "the check must accept this sheet");
    return;
  }
  assert.ok(found.some((line) => line.includes(expect)), `expected a violation holding "${expect}", got:\n${found.join("\n") || "(none)"}`);
  assert.deepEqual(found.filter((line) => !line.startsWith(`${rule}: `)), [], `the seed trips only the "${rule}" rule, so each rule is shown on its own`);
});

/** The real sheet with one more rule under the block, for the cases that run a whole list of properties or values. */
const withRule = (declarations) => checkPreset(appended(under(".page-title", declarations))(css), baseCss, sources);

test("seeded: every color property the rule lists, and the ones hyphenated from them, fails by name", () => {
  const properties = [...COLOR_PROPERTIES, ...COLOR_PREFIXES, "background-color", "background-image", "border-top-color", "outline-color", "text-decoration-color", "scrollbar-color", "column-rule-color"];
  const missed = properties.filter((property) => !withRule(`${property}: inherit;`).includes(`${NO_COLOR}: \`${property}\` is a color property: a preset never changes a color`));
  assert.deepEqual(missed, [], "these color properties were not refused");
});

test("seeded: every color function the rule lists fails by name, wherever a value holds it", () => {
  const missed = COLOR_FUNCTIONS.filter((call) => !withRule(`font-size: calc(1px * ${call}(1 2 3));`).some((line) => line.includes(`calls ${call}(), a color function`)));
  assert.deepEqual(missed, [], "these color functions were not refused");
});

test("seeded: every color, surface and palette family fails by name, as a whole word anywhere in a custom property's name", () => {
  const missed = COLOR_WORDS.filter((word) => !withRule(`--x-${word}-y: 1px;`).some((line) => line.startsWith(`${NO_COLOR}: \`--x-${word}-y\` is named for the ${word} family`)));
  assert.deepEqual(missed, [], "these families were not refused");
});

test.each([
  ["@media", "@media (min-width: 1px) { :root[data-style=\"grok\"] .page-title { font-weight: 600; } }"],
  ["@supports", "@supports (display: grid) { :root[data-style=\"grok\"] .page-title { font-weight: 600; } }"],
  ["@layer", "@layer base { :root[data-style=\"grok\"] .page-title { font-weight: 600; } }"],
  ["@font-face", "@font-face { font-family: Extra; }"],
  ["@import", '@import "./other.css";'],
])("seeded: an %s rule is refused, even around a rule the sheet allows", (name, rules) => {
  const found = checkPreset(appended(rules)(css), baseCss, sources);
  assert.ok(found.includes(`${SELECTORS}: \`${name}\` is not allowed: a preset is plain rules, with no at-rule`), `expected the ${name} refusal, got:\n${found.join("\n") || "(none)"}`);
  assert.deepEqual(found.filter((line) => !line.startsWith(`${SELECTORS}: `)), [], "an at-rule trips only the selectors rule");
});

/** The real tokens.css with `pattern` replaced; it fails when tokens.css no longer holds it. */
function importEdited(pattern, replacement) {
  assert.match(tokensCss, /@import "\.\/style-presets\.css";/u, `${TOKENS} does not import ${PRESET_IMPORT}: there is nothing to seed`);
  assert.match(tokensCss, pattern, "this seed no longer applies to tokens.css: update it");
  return tokensCss.replace(pattern, () => replacement);
}

test.each([
  { name: "the preset import removed", edit: () => importEdited(/@import "\.\/style-presets\.css";\n/u, ""), expect: "does not import ./style-presets.css" },
  {
    name: "the preset import moved above the fonts",
    edit: () => importEdited(/@import "\.\/style-presets\.css";\n/u, "").replace('@import url("/fonts/', '@import "./style-presets.css";\n@import url("/fonts/'),
    expect: `before the font ${[...tokensCss.matchAll(/@import url\("(\/fonts\/[^"]+)"\)/gu)].at(-1)?.[1]}`,
  },
  { name: "the preset imported twice", edit: () => importEdited(/@import "\.\/style-presets\.css";\n/u, '@import "./style-presets.css";\n@import "./style-presets.css";\n'), expect: "imports ./style-presets.css 2 times" },
  { name: "every font import removed, which would make the order vacuous", edit: () => importEdited(/@import url\("\/fonts\/[^"]+"\);\n/gu, ""), expect: "imports no font" },
])("seeded: tokens.css with $name is refused", ({ edit, expect }) => {
  const found = checkImport(edit());
  assert.ok(found.some((line) => line.includes(expect)), `expected a violation holding "${expect}", got:\n${found.join("\n") || "(none)"}`);
});

test.each([
  {
    name: "one named selector over the cap",
    named: [...NAMED, ...Array.from({ length: MAX_NAMED + 1 - NAMED.length }, (_, index) => ({ selector: `.extra-${index}`, reason: "one more element to override" }))],
    expect: `${MAX_NAMED + 1} named selectors exceed the cap of ${MAX_NAMED}`,
  },
  { name: "a named selector with no reason", named: [...NAMED, { selector: ".extra", reason: "" }], expect: "the named selector `.extra` needs a one-line reason" },
  { name: "a named selector listed twice", named: [...NAMED, NAMED[0]], expect: `the named selector \`${NAMED[0].selector}\` is listed twice` },
  { name: "an owned token that is not a custom property", owned: [...OWNED, { token: "font-extra", reason: "a token that forgot its dashes" }], expect: "the owned `font-extra` is not a custom property" },
  { name: "exactly the cap, every entry explained", named: Array.from({ length: MAX_NAMED }, (_, index) => ({ selector: `.extra-${index}`, reason: "an element within the cap" })) },
])("seeded: the tables with $name", ({ named = NAMED, owned = OWNED, expect }) => {
  const found = checkTables(named, owned);
  if (expect === undefined) assert.deepEqual(found, [], "the cap itself is allowed");
  else assert.ok(found.some((line) => line.includes(expect)), `expected a violation holding "${expect}", got:\n${found.join("\n") || "(none)"}`);
});
