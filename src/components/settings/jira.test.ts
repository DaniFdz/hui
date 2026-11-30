/**
 * Settings → Integrations → Jira, read as a source: the note under the API token field is a description, so it draws
 * the section description's typography instead of a bare paragraph of muted text. The element's behaviour lives in the
 * gateway and `src/lib/jira.ts`; this file only holds the markup the migration had to keep in the one vocabulary.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = readFileSync(new URL("./jira.ts", import.meta.url), "utf8");

test("the token note is the layout module's description, not a paragraph of muted text", () => {
  assert.match(source, /renderSettingsDescription\(html`HUI verifies the token with Jira,/u, "the note is a description");
  assert.doesNotMatch(source, /<p>\$\{renderSettingsMuted\(/u, "the note never wraps itself in a paragraph again");
  assert.doesNotMatch(source, /\brenderSettingsMuted\b/u, "an unused helper is dropped from the element");
  // Its copy, and the fact it is the token the page stores, are unchanged.
  assert.match(source, /stores it only in <code>~\/\.config\/hui\/jira\.json<\/code> \(readable by you only\)/u);
});
