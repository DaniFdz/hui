/**
 * `<hui-factory-close-dialog>` in Node: the confirmation a finished lane opens — what closing it does, the two answers
 * before anything is sent, the worktree guard's refusal with the lines it was composed into and the forced close that
 * follows, and the pending state that rests both actions and refuses a dismiss. No DOM: the markup is a pure render
 * function, and the element-level rules are read from the source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { renderFactoryCloseDialog, type FactoryCloseDialogProps } from "./factory-close-dialog.ts";

/** The markup a Lit template draws, without a DOM. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

function props(overrides: Partial<FactoryCloseDialogProps> = {}): FactoryCloseDialogProps {
  return {
    title: "Close the old reader",
    pending: false,
    onConfirm: () => undefined,
    onDismiss: () => undefined,
    ...overrides,
  };
}

const draw = (overrides: Partial<FactoryCloseDialogProps> = {}): string =>
  markup(renderFactoryCloseDialog(props(overrides))).replace(/\s+/gu, " ").replaceAll("\"", "");

test("the dialog names the lane it closes, says what closing does, and offers Cancel and Close lane", () => {
  const html = draw();
  assert.match(html, /<hui-dialog class=hui-modal-dialog factory-close-dialog data-testid=factory-close-dialog/u);
  assert.match(html, /aria-labelledby=factory-close-title/u);
  assert.match(html, /<h2 class=exec-approval-title factory-close-dialog__title id=factory-close-title>Close “Close the old reader”\?</u);
  assert.match(html, /Closing stops the lane and dismisses its open decision cards as superseded\./u);
  assert.match(html, /Its checkout is removed when nothing would be lost, the branch of a lane that never opened a pull request is kept, its artifacts and ledger record stay, and its leader conversation is archived\./u);
  assert.doesNotMatch(html, /leader conversation stay/u, "closing archives the leader conversation, it does not leave it as it was");
  assert.doesNotMatch(html, /data-testid=factory-close-error/u, "no guard refused this close");
  assert.doesNotMatch(html, /data-testid=factory-close-risks/u);
  assert.match(html, />Cancel</u);
  assert.match(html, /data-testid=factory-close-confirm \?disabled= @click=\(\) => props\.onConfirm\(false\)>Close lane</u);
  assert.doesNotMatch(html, /factory-close-force/u, "the forced close is offered only once the guard refused");
});

test("the worktree guard's refusal stays up with its sentence and the lines it was composed into, and the forced close replaces Close lane", () => {
  const html = draw({
    riskLines: ["Uncommitted changes in 2 files: src/store.ts, src/readers.ts.", "2 unpushed commits on factory/old-reader."],
    error: "The lane's worktree has uncommitted or unpushed work.",
  });
  assert.match(html, /<div class=factory-close-dialog__alert role=alert data-testid=factory-close-error>/u);
  assert.match(html, /<p class=factory-close-dialog__error>The lane's worktree has uncommitted or unpushed work\.<\/p>/u);
  assert.match(html, /data-testid=factory-close-risks>[\s\S]{0,200}?<li class=factory-close-dialog__risk>Uncommitted changes in 2 files: src\/store\.ts, src\/readers\.ts\.<\/li>[\s\S]{0,120}?<li class=factory-close-dialog__risk>2 unpushed commits on factory\/old-reader\.<\/li>/u);
  assert.match(html, />Keep it open</u);
  assert.match(html, /data-testid=factory-close-force \?disabled= @click=\(\) => props\.onConfirm\(true\)>Close and discard the worktree</u);
  assert.doesNotMatch(html, /data-testid=factory-close-confirm/u, "the plain close is gone once the guard refused it");
  assert.doesNotMatch(html, />Cancel</u);
});

test("while the close is in flight both actions rest and the dialog refuses to be dismissed", () => {
  const plain = draw({ pending: true });
  assert.match(plain, /dismissible=false/u);
  assert.match(plain, /<button type=button class=btn \?disabled=true @click=\(\) => props\.onDismiss\(\)>Cancel<\/button>/u);
  assert.match(plain, /data-testid=factory-close-confirm \?disabled=true/u);

  const guarded = draw({ pending: true, riskLines: ["Uncommitted changes in 1 file: src/store.ts."], error: "The lane's worktree has uncommitted or unpushed work." });
  assert.match(guarded, /dismissible=false/u);
  assert.match(guarded, /<button type=button class=btn \?disabled=true @click=\(\) => props\.onDismiss\(\)>Keep it open<\/button>/u);
  assert.match(guarded, /data-testid=factory-close-force \?disabled=true/u);
});

test("the element reports both answers to its owner, opens its modal box, and never draws a native tooltip", () => {
  const source = readFileSync(new URL("./factory-close-dialog.ts", import.meta.url), "utf8");
  assert.match(source, /props\.onConfirm\(false\)/u);
  assert.match(source, /props\.onConfirm\(true\)/u);
  assert.match(source, /props\.onDismiss\(\)/u);
  assert.match(source, /event\.preventDefault\(\);/u, "the dialog's own cancel is answered by the element's own rule");
  assert.match(source, /if \(!props\.pending\) props\.onDismiss\(\)/u);
  assert.match(source, /ensureModal\(dialog\)/u);
  assert.match(source, /dismissible=\$\{props\.pending \? "false" : nothing\}/u);
  assert.doesNotMatch(source, /\stitle=/u, "a detail is HUI's tooltip, never a native title");
  assert.match(source, /customElements\.get\("hui-factory-close-dialog"\)/u, "the element registers itself once");
});
