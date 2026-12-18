import assert from "node:assert/strict";
import { test } from "vitest";
import { groupCatalogBySource, questionTimeoutLabel, toolOverviewCards, vscodeChoiceLabel } from "./tool-catalog.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings.ts";
import type { ToolCatalogEntry } from "../../api/schema/tools.ts";

function settings(change: (next: Settings) => void): Settings {
  const next: Settings = structuredClone(DEFAULT_SETTINGS);
  change(next);
  return next;
}

test("the Tools overview reads every built-in tool from the saved settings", () => {
  const cards = toolOverviewCards(DEFAULT_SETTINGS);
  assert.deepEqual(cards.map((card) => card.section), ["browser", "screen", "codemode", "notifications", "questions", "vscode"]);
  assert.deepEqual(cards.map((card) => [card.title, card.value]), [
    ["Browser", "On · headless"],
    ["Screen", "Off"],
    ["Codemode", "On"],
    ["Notification tool", "Off"],
    ["Question timeout", "Off"],
    ["VS Code", "Automatic"],
  ]);
  assert.deepEqual(cards.map((card) => card.tone), ["ok", "off", "ok", "off", "off", "accent"]);
  for (const card of cards) assert.ok(card.note.length > 0, `${card.title} says what it does`);
});

test("a changed setting changes its card, so the overview cannot drift from its section", () => {
  const cards = toolOverviewCards(settings((next) => {
    next.browser = { enabled: false, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] };
    next.screen = { enabled: true };
    next.codemode = { enabled: false };
    next.notifications = { ...next.notifications, tool: true };
    next.questions = { timeoutMinutes: 15 };
    next.vscode = { enabled: false, executable: "", provider: "configured", licenseAcceptedAt: "" };
  }));
  assert.deepEqual(cards.map((card) => [card.value, card.tone]), [
    ["Off", "off"],
    ["On", "ok"],
    ["Off", "off"],
    ["On", "ok"],
    ["15 minutes", "accent"],
    ["Custom path", "accent"],
  ]);
  assert.equal(toolOverviewCards(settings((next) => { next.browser.headless = false; }))[0]?.value, "On · visible window");
});

test("the VS Code card names the saved choice, and a custom executable wins over the picker", () => {
  assert.equal(vscodeChoiceLabel(DEFAULT_SETTINGS.vscode), "Automatic");
  assert.equal(vscodeChoiceLabel({ ...DEFAULT_SETTINGS.vscode, provider: "managed" }), "HUI's server");
  assert.equal(vscodeChoiceLabel({ ...DEFAULT_SETTINGS.vscode, provider: "path" }), "Found on PATH");
  assert.equal(
    vscodeChoiceLabel({ ...DEFAULT_SETTINGS.vscode, provider: "managed", executable: "/usr/bin/code" }),
    "Custom path",
    "a saved path takes precedence over the picker",
  );
});

test("the question timeout reads as minutes or Off", () => {
  assert.equal(questionTimeoutLabel(0), "Off");
  assert.equal(questionTimeoutLabel(15), "15 minutes");
  assert.equal(questionTimeoutLabel(60), "60 minutes");
});

const TOOL = (name: string, source: string): ToolCatalogEntry => ({
  name,
  source,
  description: `${name} from ${source}`,
  defaultEnabled: true,
});

test("catalog tools group by source, alphabetically, keeping each source's own order", () => {
  const tools = [TOOL("read", "hui"), TOOL("bash", "pi"), TOOL("browser", "hui"), TOOL("mcp_call", "acme-mcp")];
  const groups = groupCatalogBySource(tools);
  assert.deepEqual(groups.map((group) => group.source), ["acme-mcp", "hui", "pi"]);
  assert.deepEqual(groups.map((group) => group.tools.map((tool) => tool.name)), [["mcp_call"], ["read", "browser"], ["bash"]]);
  assert.deepEqual(tools.map((tool) => tool.name), ["read", "bash", "browser", "mcp_call"], "the catalog is not reordered");
});

test("an empty catalog has no groups", () => {
  assert.deepEqual(groupCatalogBySource([]), []);
});
