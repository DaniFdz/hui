import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import { ROUTABLE_SETTINGS_PAGES } from "../../lib/navigation.ts";
import { SETTINGS_COPY, SETTINGS_PAGES } from "../../lib/settings/pages.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Settings lists Extensions under Agents & Tools and routes it", () => {
  const page = SETTINGS_PAGES.find((entry) => entry.id === "extensions");
  assert.deepEqual(page, { id: "extensions", label: "Extensions", group: "Agents & Tools", icon: "package" });
  assert.ok(ROUTABLE_SETTINGS_PAGES.includes("extensions"));
  assert.match(SETTINGS_COPY.intros.extensions ?? "", /gateway modules/u);
});

test("the page renders the extensions element and the element uses the gateway surface", () => {
  const settings = read("../../views/settings.ts");
  assert.match(settings, /import "\.\.\/components\/settings\/extensions\.ts";/u);
  assert.match(settings, /case "extensions": return html`[\s\S]*hui-extensions-settings/u);
  const element = read("./extensions.ts");
  assert.match(element, /loadExtensions/u);
  assert.match(element, /setExtensionEnabled/u);
  assert.match(element, /renderSettingsSwitch\(\{ label: extensionToggleLabel\(extension\)/u);
  // Its rows sit outside a card, and the layout module only lets a section decline one by saying why: the disclosures
  // each extension contributes would be boxed with the next extension's row.
  assert.match(element, /card: "none",\s*reason: "[^"]{20,}"/u, "the extension rows decline the card with a written reason");
  assert.match(element, /renderSettingsSection\(\{/u, "the page draws its section through the vocabulary");
  assert.match(element, /tooltip: this\.panelAvailable \? `Open \$\{extension\.panel\.title\}` : "Open a conversation first"/u, "the panel button's detail is HUI's tooltip");
  assert.doesNotMatch(element, /(?<![\w-])title=/u, "no native title is left in the element");
  assert.match(element, /data-extension-state/u);
  assert.match(element, /data-extensions-empty/u);
  assert.match(element, /Prompt and tools/u);
  assert.match(element, /data-testid="extension-prompt"/u);
  assert.match(element, /data-testid="extension-tool"/u);
  // The disclosures sit in a row's description, which is small muted body text, so they carry their own classes and
  // the sheet states the typography they had before (src/styles/tools.css).
  assert.match(element, /<details class="extension-contributions">\s*<summary class="extension-contributions__summary">Prompt and tools<\/summary>/u, "the disclosure and its summary are page-owned");
  assert.match(element, /<summary class="extension-contributions__subsection">\$\{section\.title\}/u, "a prompt subsection is a page-owned summary");
  assert.match(element, /<span class="extension-contributions__tool" data-testid="extension-tool">/u, "a contributed tool line is page-owned");
  const tools = read("../../styles/tools.css");
  assert.match(tools, /\.extension-contributions__summary \{ font-size: var\(--control-ui-text-md\); font-weight: 500; color: var\(--text-strong\); \}/u, "the summary keeps the row label's type");
  assert.match(tools, /\.extension-contributions__subsection, \.extension-contributions__tool \{ font-size: var\(--control-ui-text-sm\); color: var\(--muted\); \}/u, "the subsections and tools keep the description's type");
  assert.match(tools, /\.extension-contributions__text \{/u, "the prompt text keeps its own rule");
  assert.match(element, /data-extension-reload/u);
  assert.match(element, /reloadExtension/u);
  assert.match(element, /extension\.version/u);
  assert.match(element, /extension\.mode === "process"/u);
  assert.match(element, /role="alert"/u);
});
