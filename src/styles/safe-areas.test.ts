/**
 * The phone's own chrome must never cover a fixed menu, drawer or top-layer dialog. These sheets read the page's
 * `--safe-area-*` tokens (never `env()` directly, which would count an Android cutout twice when the shell pads the
 * frame) for their placement, padding and size, so a notch or home indicator stays outside their controls.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const sheet = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const rule = (css: string, selector: string) => new RegExp(`(?:^|\\n)\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, "u").exec(css)?.[1] ?? "";

/** Every @media block of a stylesheet with its own balanced body, so a phone override is read in its block. */
function mediaBlocks(css: string): Array<{ prelude: string; body: string }> {
  const blocks: Array<{ prelude: string; body: string }> = [];
  for (const match of css.matchAll(/@media([^{]+)\{/gu)) {
    let depth = 1;
    let end = match.index! + match[0].length;
    while (end < css.length && depth > 0) {
      if (css[end] === "{") depth += 1;
      else if (css[end] === "}") depth -= 1;
      end += 1;
    }
    blocks.push({ prelude: match[1]!.trim(), body: css.slice(match.index! + match[0].length, end - 1) });
  }
  return blocks;
}

const inMedia = (css: string, prelude: string, selector: string) => {
  const block = mediaBlocks(css).find((entry) => entry.prelude.includes(prelude) && rule(entry.body, selector));
  assert.ok(block, `the sheet keeps a ${prelude} block for ${selector}`);
  return rule(block!.body, selector);
};

const top = "var(--safe-area-top, 0px)";
const right = "var(--safe-area-right, 0px)";
const bottom = "var(--safe-area-bottom, 0px)";
const left = "var(--safe-area-left, 0px)";

test("modal dialogs and the command palette size themselves inside the phone's safe areas", () => {
  const app = sheet("app.css");
  const modal = rule(app, ".hui-modal-dialog");
  assert.match(modal, new RegExp(`width:\\s*min\\(540px, calc\\(100vw - 48px - ${escape(left)} - ${escape(right)}\\)\\)`, "u"));
  assert.match(modal, new RegExp(`max-width:\\s*calc\\(100vw - 48px - ${escape(left)} - ${escape(right)}\\)`, "u"));
  assert.match(modal, new RegExp(`max-height:\\s*calc\\(100dvh - 48px - ${escape(top)} - ${escape(bottom)}\\)`, "u"));

  const phoneModal = inMedia(app, "max-width: 640px", ".hui-modal-dialog");
  assert.match(phoneModal, new RegExp(`width:\\s*min\\(540px, calc\\(100vw - 24px - ${escape(left)} - ${escape(right)}\\)\\)`, "u"));
  assert.match(phoneModal, new RegExp(`max-height:\\s*min\\(90dvh, calc\\(100dvh - 32px - ${escape(top)} - ${escape(bottom)}\\)\\)`, "u"));

  for (const selector of [".pi-resource-reader-modal", ".jira-create-dialog"]) {
    const block = rule(app, selector);
    assert.match(block, new RegExp(escape(left), "u"), `${selector} keeps the side inset`);
    assert.match(block, new RegExp(escape(right), "u"), `${selector} keeps the side inset`);
  }
  const reader = rule(app, ".pi-resource-reader-modal");
  assert.match(reader, new RegExp(`--openclaw-modal-height-limit:\\s*calc\\(100dvh - 48px - ${escape(top)} - ${escape(bottom)}\\)`, "u"));
  const phoneReader = inMedia(app, "max-width: 640px", ".pi-resource-reader-modal");
  assert.match(phoneReader, new RegExp(`calc\\(100vw - 16px - ${escape(left)} - ${escape(right)}\\)`, "u"));
  assert.match(phoneReader, new RegExp(`--openclaw-modal-height-limit:\\s*min\\(90dvh, calc\\(100dvh - 32px - ${escape(top)} - ${escape(bottom)}\\)\\)`, "u"));

  const shell = sheet("openclaw-shell.css");
  const palette = rule(shell, ".command-palette-dialog.command-palette-dialog");
  assert.match(palette, new RegExp(`width:\\s*min\\(640px, calc\\(100vw - 48px - ${escape(left)} - ${escape(right)}\\)\\)`, "u"));
  assert.match(palette, new RegExp(`${escape(bottom)}`, "u"), "the palette leaves the bottom safe band below its tallest list");
  assert.match(palette, new RegExp(`margin-block-start:\\s*max\\(min\\(20dvh, 160px\\), calc\\(${escape(top)} \\+ 8px\\)\\)`, "u"));
  const phonePalette = inMedia(shell, "max-width: 640px", ".command-palette-dialog.command-palette-dialog");
  assert.match(phonePalette, new RegExp(`${escape(left)}`, "u"));
  assert.match(phonePalette, new RegExp(`min\\(90dvh, calc\\(100dvh - min\\(20dvh, 160px\\) - 12px - ${escape(bottom)}\\)\\)`, "u"));
});

test("overlay menus and drawers pad or offset themselves by the safe-area tokens", () => {
  const connectors = sheet("connectors.css");
  const drawer = rule(connectors, ".connector-drawer");
  assert.match(drawer, new RegExp(`padding:\\s*${escape(top)} ${escape(right)} ${escape(bottom)} ${escape(left)};`, "u"));
  assert.match(inMedia(connectors, "max-width: 640px", ".connector-drawer"), /padding-top:\s*0;/u, "the bottom sheet already starts below the top cutout");
  for (const selector of [".connector-dialog", ".connector-dialog__tray"]) {
    assert.match(rule(connectors, selector), new RegExp(escape(top), "u"), `${selector} keeps the top inset`);
    assert.match(rule(connectors, selector), new RegExp(escape(bottom), "u"), `${selector} keeps the bottom inset`);
  }
  assert.match(rule(connectors, ".connector-dialog"), new RegExp(escape(left), "u"));

  const shell = sheet("openclaw-shell.css");
  const attention = rule(shell, "hui-attention-popover[data-narrow]");
  assert.match(attention, new RegExp(`top:\\s*calc\\(${escape(top)} \\+ max\\(var\\(--shell-topbar-height, 58px\\), 58px\\) \\+ 8px\\)`, "u"));
  assert.match(attention, new RegExp(`left:\\s*calc\\(${escape(left)} \\+ 12px\\)`, "u"));
  assert.match(attention, new RegExp(`right:\\s*calc\\(${escape(right)} \\+ 12px\\)`, "u"));

  const factory = sheet("factory.css");
  const widget = rule(factory, ".factory-chief-widget");
  assert.match(widget, new RegExp(`right:\\s*calc\\(20px \\+ ${escape(right)}\\)`, "u"));
  assert.match(widget, new RegExp(`bottom:\\s*calc\\(20px \\+ ${escape(bottom)}\\)`, "u"));
  const fullscreen = rule(factory, ".factory-chief-popover--fullscreen");
  assert.match(fullscreen, new RegExp(`inset:\\s*calc\\(16px \\+ ${escape(top)}\\) calc\\(16px \\+ ${escape(right)}\\) calc\\(16px \\+ ${escape(bottom)}\\) calc\\(16px \\+ ${escape(left)}\\)`, "u"));
  assert.match(rule(factory, ".factory-new-lane-dialog"), new RegExp(`${escape(left)}`, "u"));

  const files = sheet("files-view.css");
  const filesNav = rule(files, ".hui-files--narrow .hui-files-nav");
  assert.match(filesNav, new RegExp(`left:\\s*${escape(left)};`, "u"));
  assert.match(filesNav, new RegExp(`bottom:\\s*${escape(bottom)};`, "u"));

  const botImport = sheet("bot-import.css");
  assert.match(rule(botImport, ".bot-import-dialog"), new RegExp(`${escape(left)}`, "u"));
  assert.match(inMedia(botImport, "max-width: 640px", ".bot-import-dialog"), new RegExp(`min\\(90dvh, calc\\(100dvh - 32px - ${escape(top)} - ${escape(bottom)}\\)\\)`, "u"));

  for (const [name, selector] of [
    ["providers.css", ".hui-provider-dialog"],
    ["local-providers.css", ".hui-local-provider-dialog"],
    ["local-providers.css", ".hui-model-metrics-dialog"],
    ["checkout-start.css", ".checkout-start-dialog .exec-approval-card"],
  ] as const) {
    const block = rule(sheet(name), selector);
    assert.match(block, new RegExp(escape(left), "u"), `${name} ${selector} keeps the left inset`);
    assert.match(block, new RegExp(escape(right), "u"), `${name} ${selector} keeps the right inset`);
  }
  assert.match(rule(sheet("providers.css"), ".hui-provider-dialog"), new RegExp(`max-height:\\s*calc\\(100dvh - var\\(--space-7\\) - ${escape(top)} - ${escape(bottom)}\\)`, "u"));
  assert.match(rule(sheet("local-providers.css"), ".hui-model-metrics-dialog"), new RegExp(`max-height:\\s*calc\\(100dvh - 40px - ${escape(top)} - ${escape(bottom)}\\)`, "u"));
});
