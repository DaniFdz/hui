/**
 * The Tools and Tool catalog pages take their spacing from the Settings shell: the section elements pass their
 * sections through so the shell spaces every one of them the same, a shipped or live tool row is a settings row with
 * the contract's 16px inset and 48px height, and the catalog's controls use the shared control height. Scans the
 * stylesheets the way scripts/settings-patterns.test.mjs scans the markup, so a page-local padding cannot come back.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const tools = readFileSync(new URL("./tools.css", import.meta.url), "utf8");
const settings = readFileSync(new URL("./openclaw-reference/settings.css", import.meta.url), "utf8");
const settingsPage = readFileSync(new URL("../views/settings.ts", import.meta.url), "utf8");

/** The declarations of the first rule whose selector line matches, or "" when the sheet has no such rule. */
function declarations(sheet: string, selector: RegExp): string {
  const match = new RegExp(`(?:^|\\n)\\s*${selector.source}\\s*\\{([^}]*)\\}`, "u").exec(sheet);
  return match?.[1] ?? "";
}

/** The declarations of a selector inside the phone block, which re-states layout the wide sheet already gives. */
function phoneDeclarations(sheet: string, selector: RegExp): string {
  const start = sheet.indexOf("@media (max-width: 720px)");
  assert.ok(start >= 0, "the phone block is still there");
  const end = sheet.indexOf("\n}\n", start);
  const block = sheet.slice(start, end === -1 ? undefined : end);
  const match = new RegExp(`\\n\\s*${selector.source}\\s*\\{([^}]*)\\}`, "u").exec(block);
  return match?.[1] ?? "";
}

test("every section on Settings → Tools takes the shell's separation", () => {
  // The shell separates sections by --space-8 and, with a page intro, adds the difference back between two sections.
  // The browser, VS Code and dictation elements draw sections too, so the same rule must name them; a margin of their
  // own put 20px gaps beside 40px ones on Settings → Tools.
  assert.match(declarations(settings, /\.settings-page/u), /gap:\s*var\(--space-8\)/u, "the shell separates sections by --space-8");
  const separation = declarations(
    tools,
    /\.settings-page:has\(> \.settings-page__intro\) > :is\(\.settings-section, hui-browser-settings, hui-vscode-settings, hui-dictation-settings\) \+ :is\(\.settings-section, hui-browser-settings, hui-vscode-settings, hui-dictation-settings\)/u,
  );
  assert.match(separation, /margin-top:\s*calc\(var\(--space-8\) - var\(--space-5\)\)/u, "a section-bearing host is spaced like a section");
  for (const host of ["hui-browser-settings", "hui-vscode-settings", "hui-dictation-settings"]) {
    assert.doesNotMatch(tools, new RegExp(`${host}\\s*\\{[^}]*margin:`, "u"), `${host} sets no margin of its own`);
    assert.doesNotMatch(tools, new RegExp(`${host} \\.settings-section\\s*\\{[^}]*margin:`, "u"), `${host} keeps the shell's rhythm for its own section`);
  }
});

test("a shipped tool row is a settings row", () => {
  const row = declarations(settings, /\.settings-row/u);
  assert.match(row, /padding:\s*var\(--space-3\) var\(--space-4\)/u, "the contract insets a row by 12px and 16px");
  assert.match(row, /min-height:\s*48px/u, "the contract gives a row a 48px minimum height");
  const own = declarations(tools, /\.tool-catalog__row/u);
  assert.doesNotMatch(own, /padding|min-height/u, "the shipped-tool row adds no padding or height of its own");
});

test("a live tool row is as tall and inset as any other settings row", () => {
  const summary = declarations(tools, /\.tools-definition summary/u);
  assert.match(summary, /min-height:\s*48px/u, "a live row keeps the row's 48px minimum height");
  assert.match(summary, /padding:\s*var\(--space-3\) var\(--space-4\)/u, "a live row keeps the row's 12px and 16px inset");
  assert.doesNotMatch(declarations(tools, /\.tools-definition/u), /padding/u, "the disclosure adds no padding around its row");
});

test("a prompt is spaced by the stack it sits in", () => {
  // Inside the inspection the section's own gap spaces it; in the catalog the stack's gap does. A margin of its own
  // added 20px on top of either and made the last block sit further from the one above it.
  assert.doesNotMatch(declarations(tools, /\.tools-prompt/u), /margin/u, "a prompt adds no margin of its own");
});

test("a block heading inside a section takes the section's rhythm", () => {
  // "Site secrets" and "Open tabs" head their own cards inside the Browser section. A 20px/8px margin of their own put
  // 32px above them and 8 below; the body's gap is the separator, so the heading only nudges itself nearer its card.
  const heading = declarations(tools, /\.browser-settings__subheading/u);
  assert.match(heading, /margin:\s*var\(--space-2\) 0 0/u, "a block heading adds one step above and none below");
});

test("a section's status stays on its heading's line on a phone", () => {
  // The shell stacks a header's actions under its copy at 640px, which is right for a button and wrong for the status
  // the Browser and VS Code sections report: it left the status alone below the description, far from its heading.
  const phone = phoneDeclarations(tools, /\.settings-section__header:has\(\.settings-section__copy\):has\(> \.settings-section__actions > \.settings-status\)/u);
  assert.match(phone, /flex-direction:\s*row/u, "a status-only header keeps the heading's line");
});

test("no rule insets one side of a row", () => {
  // A row's 16px left and right inset come from the shell's .settings-row. A page-local one-sided padding or margin
  // would move the control away from the edge its text starts at, which is what made the shots look uneven.
  for (const match of tools.matchAll(/([^{}]+)\{([^}]*)\}/gu)) {
    const selector = match[1] ?? "";
    const body = match[2] ?? "";
    if (!/row|control|flag|tag/u.test(selector)) continue;
    for (const declaration of body.split(";").map((part) => part.trim())) {
      if (!/^(?:padding|margin)-(?:left|right):/u.test(declaration)) continue;
      // Pushing a control to the row's right edge with auto is alignment, not an inset.
      assert.match(declaration, /^margin-(?:left|right):\s*auto$/u, `${selector.trim()} insets one side: ${declaration}`);
    }
  }
});

test("the inspection's controls keep the shared control height", () => {
  // The shell sizes a control at 32px wide-screen and 44px on a phone; a page-local 40px was neither.
  assert.doesNotMatch(tools, /\.tools-inspect[^{]*\{[^}]*min-height:\s*40px/u, "no page-local control height");
});

test("At a glance declines the section card the layout module offers", () => {
  // The cards are the surfaces; the section therefore passes card: "none" with its reason, which the layout module
  // requires. Inside a card the overview's text sat one border deeper than the rows below it.
  assert.match(
    settingsPage,
    /section: "overview",[\s\S]{0,1200}?card: "none",\s*\n\s*reason: "/u,
    "At a glance draws no card around its cards",
  );
});

test("the overview draws exactly one surface", () => {
  // The section declines its own card (each card is a surface wide, the list is one on a phone), so the wide grid
  // draws no box of its own and the phone list draws the one the section would otherwise have drawn. A card around
  // the cards put their text one border deeper than every row on the page.
  const wide = declarations(tools, /\.tools-overview/u);
  assert.doesNotMatch(wide, /border:|background:/u, "the wide grid draws no surface of its own");
  const phone = phoneDeclarations(tools, /\.tools-overview/u);
  assert.match(phone, /border:\s*1px solid/u, "the phone list draws the section's one surface");
  assert.match(phone, /background:\s*var\(--card\)/u, "the phone list draws the section's one surface");
  const card = phoneDeclarations(tools, /\.tools-overview__card/u);
  assert.match(card, /padding:\s*var\(--space-3\) var\(--space-4\)/u, "an overview row is inset like every other row");
});
