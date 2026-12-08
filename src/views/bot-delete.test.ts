import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const between = (source: string, start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

test("a roster row's ⋯ menu deletes any bot, active ones included, through the confirmation", () => {
  const row = between(read("./bots.ts"), "function botRow(", "/** An archived bot keeps its chat");
  assert.match(row, /<hui-menu-item value="delete" variant="danger" class="session-menu__item session-menu__item--destructive">[^\n]*\$\{icons\.trash\}[^\n]*Delete…<\/span><\/hui-menu-item>/u);
  assert.match(row, /if \(action === "delete"\) \{ drawer\.dialog\(event\); props\.onDelete\(bot\); \}/u, "the mobile drawer yields to the dialog");
  assert.match(between(read("./bots.ts"), "function archivedRow(", "/** Show hidden (N)"), /props\.onDelete\(bot\)/u, "Show archived keeps its trash icon");
});

test("the bot's chat header has no ⋯ menu: Archive and Delete live in the panel's Manage section", () => {
  const home = read("./home.ts");
  assert.doesNotMatch(home, /renderBotHeaderMenu|bot-header-menu|Actions for/u, "the header keeps only its panel toggle");
  const settings = read("./bot-settings.ts");
  const manage = between(settings, "function renderManage(", "export function renderBotSettings(");
  assert.match(manage, /<button type="button" class="btn btn--sm bot-settings__archive" @click=\$\{props\.manage\.onArchive\}>\$\{icons\.box\}<span>Archive bot…<\/span><\/button>/u);
  assert.match(manage, /<button type="button" class="btn btn--sm danger bot-settings__delete" @click=\$\{props\.manage\.onDelete\}>\$\{icons\.trash\}<span>Delete bot…<\/span><\/button>/u);
  assert.match(manage, /Archiving keeps its chat, memory and workspace\. Deleting removes them for good\./u);
  assert.match(settings, /\$\{renderWorkspace\(props\)\}\n\s+\$\{renderManage\(props\)\}/u, "Manage ends the page");
});

test("the delete confirmation says what goes and what stays", () => {
  const dialog = between(read("./bots.ts"), "export function renderBotDeleteDialog(", "\n}\n");
  assert.match(dialog, /\$\{bot\.name\} is deleted for good: its chat leaves HUI, and its routines, its memory and its folder\$\{bot\.worker \? .*? : ""\} \(SOUL\.md and every file in it\) go\$\{bot\.worker && bot\.status === "disconnected" \? .*? : ""\}\. A workspace you chose for it stays\. This cannot be undone\./u, "a bot on a worker names it; the rest reads the same");
  assert.doesNotMatch(dialog, /archived/u, "any bot, not only an archived one");
});
