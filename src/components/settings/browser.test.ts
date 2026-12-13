/**
 * Settings → Tools → Browser's cookie import: the row is an action, not a setting, so it saves nothing and the 4-second
 * status poll must leave its answer alone. The two pure helpers are what the row has of its own: the path a submission
 * sends and the report as the lines the gateway wrote it in.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import { COOKIE_PATH_SENTENCE, cookieImportPath, cookieReportLines } from "./browser.ts";

const source = readFileSync(new URL("./browser.ts", import.meta.url), "utf8");

/** One method's own text, from its declaration to the next one, so a rule is checked against its owner alone. */
function method(start: string, end: string): string {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `${start} is in the module`);
  const to = source.indexOf(end, from);
  assert.notEqual(to, -1, `${end} follows it`);
  return source.slice(from, to);
}

test("site secrets is its own card, not a card inside the browser card", () => {
  // Inside the main card its heading sat on the card's border and its card doubled the surface. Every card in the
  // Browser section is now a sibling of the others, drawn at the section's own indentation.
  const render = method("override render() {", "if (typeof customElements");
  assert.match(render, /\n        \$\{this\.#renderSecrets\(\)\}\n/u, "the site-secrets block sits at the section's level");
  assert.doesNotMatch(render, /\n            \$\{this\.#renderSecrets\(\)\}/u, "and not inside the main card");
});

test("the secret fields and the origin allowlist are the shell's own fields", () => {
  // A field is a settings row: its title on the left, the shell's input on the right. The site-secret form drew a
  // page-local label column of 340px boxes, and the allowlist a page-local box instead of the shell's textarea.
  assert.doesNotMatch(source, /browser-settings__(?:label|secret-fields|origins-input)/u, "no page-local field styling");
  for (const field of ["Secret name", "Secret origin", "Secret value"]) {
    assert.match(source, new RegExp(`as: "label",\\s*\\n\\s*title: "${field}"`, "u"), `${field} is a label row`);
  }
  assert.match(source, /title: "Allowed origins",\s*\n\s*description,\s*\n\s*stacked: true/u, "the allowlist sits in a stacked row");
});

test("an empty cookie field is refused with the route's own sentence, and a typed path is trimmed", () => {
  assert.deepEqual(cookieImportPath(""), { error: "Give an absolute path to the cookie file." });
  assert.deepEqual(cookieImportPath("  \n\t "), { error: COOKIE_PATH_SENTENCE }, "whitespace is no path either");
  assert.equal(COOKIE_PATH_SENTENCE, "Give an absolute path to the cookie file.", "the sentence the route answers with");
  assert.deepEqual(cookieImportPath("  /home/you/cookies.json \n"), { path: "/home/you/cookies.json" });
});

test("the import report keeps the gateway's lines, in its order", () => {
  assert.deepEqual(cookieReportLines("imported 2 cookies for 2 domains (0 expired dropped)\ndomains: .example.com, .example.org"), [
    "imported 2 cookies for 2 domains (0 expired dropped)",
    "domains: .example.com, .example.org",
  ]);
  assert.deepEqual(
    cookieReportLines("imported 1 cookie for 1 domain (3 expired dropped)\ndomains: .example.com\nThey apply when the managed browser next starts."),
    ["imported 1 cookie for 1 domain (3 expired dropped)", "domains: .example.com", "They apply when the managed browser next starts."],
  );
  assert.deepEqual(cookieReportLines(""), [], "no report draws nothing");
});

test("a tab's preview is the row's own child, under its URL and its opener", () => {
  const tab = method("#renderTab(tab: BrowserTabView) {", "override render() {");
  const description = tab.slice(tab.indexOf("description:"), tab.indexOf("below:"));
  assert.ok(description.length > 0, "the row states its URL and its opener in the description");
  assert.match(description, /browser-tab__url/u);
  assert.match(description, /Opened by /u);
  assert.doesNotMatch(description, /browser-tab__preview/u, "the preview is not small muted body text");
  // The image and its fallback note sit in the row's below slot, which is what the sheet lays out full width.
  const below = tab.slice(tab.indexOf("below:"));
  assert.match(below, /<img class="browser-tab__preview" src=\$\{preview\.image\}/u);
  assert.match(below, /<p class="browser-tab__preview-note">\$\{preview\.error\}<\/p>/u);
  const css = readFileSync(new URL("../../styles/tools.css", import.meta.url), "utf8");
  assert.match(css, /\.browser-tab \{ flex-wrap: wrap; \}/u);
  assert.match(css, /\.browser-tab__preview \{ flex: 1 0 100%; width: 100%; max-width: 480px;/u, "the preview is the row's own flex child, so the sheet is unchanged");
});

test("an import writes no setting and the status poll leaves its report alone", () => {
  const import_ = method("async #importCookies(event: SubmitEvent) {", "#renderCookieImport() {");
  assert.doesNotMatch(import_, /#save\(|onChange/u, "the path is an action, not a setting");
  const refresh = method("async #refresh(keepError = false) {", "/** Capture a tab when it first appears");
  assert.doesNotMatch(refresh, /#cookieReport|#cookieError|#importing/u, "the 4-second poll never clears what an import answered");
});
