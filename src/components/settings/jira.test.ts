/**
 * Settings → Integrations → Jira, read as a source: the note under the API token field keeps the small muted typography
 * a row description has, as a paragraph the element owns rather than a layout class it would have to hand-roll. The
 * element's behaviour lives in the gateway and `src/lib/jira.ts`; this file only holds the markup the migration kept.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = readFileSync(new URL("./jira.ts", import.meta.url), "utf8");
const sheet = readFileSync(new URL("../../styles/app.css", import.meta.url), "utf8");

test("the token note keeps the description typography without writing a layout class", () => {
  assert.match(source, /<p class="jira-settings__note">HUI verifies the token with Jira,/u, "the note is the element's own paragraph");
  assert.doesNotMatch(source, /class="settings-(?:row|section|page)/u, "the element writes no anatomy class");
  assert.doesNotMatch(source, /\brenderSettingsMuted\b/u, "an unused helper stays out of the element");
  // The sheet gives that paragraph the same small muted line a row description has.
  assert.match(sheet, /\.jira-settings__note \{[^}]*font-size: var\(--control-ui-text-sm\)[^}]*color: var\(--muted\)/u);
  // Its copy, and the fact it is the token the page stores, are unchanged.
  assert.match(source, /stores it only in <code>~\/\.config\/hui\/jira\.json<\/code> \(readable by you only\)/u);
});
