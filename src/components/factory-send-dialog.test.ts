/**
 * `<hui-factory-send-dialog>` in Node: the confirmation a drafted spec opens — its editable title and Markdown, the
 * three HUI pickers (never a native select), the pending draft it claims, the Launch and Cancel callbacks, and the
 * gateway's sentence when a launch is refused. No DOM: the dialog's markup is a pure render function, and its
 * element-level rules are read from the source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { renderFactorySendDialog, type FactorySendDialogProps } from "./factory-send-dialog.ts";

/** The markup a Lit template draws, without a DOM. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

function props(overrides: Partial<FactorySendDialogProps> = {}): FactorySendDialogProps {
  return {
    form: { title: "Ship the inbox", spec: "# Ship the inbox\n\n## Goal\n\nMake the inbox usable.", group: "factory", pipeline: "default-sdlc", pool: "default" },
    error: "",
    launching: false,
    groups: [{ value: "default", label: "Default" }, { value: "factory", label: "factory" }],
    pipelines: [{ value: "default-sdlc", label: "default-sdlc" }],
    pools: [{ value: "default", label: "default" }],
    onUpdateDraft: () => undefined,
    onLaunch: () => undefined,
    onDismiss: () => undefined,
    ...overrides,
  };
}

const draw = (overrides: Partial<FactorySendDialogProps> = {}): string =>
  markup(renderFactorySendDialog(props(overrides))).replace(/\s+/gu, " ").replaceAll('"', "");

test("the dialog confirms a drafted spec: its title, its Markdown, the group, pipeline and worker pool, and the two actions", () => {
  const html = draw();
  assert.match(html, /<hui-dialog class=hui-modal-dialog factory-send-dialog data-testid=factory-send-dialog/u);
  assert.match(html, /<form class=exec-approval-card factory-send-dialog__form/u, "the modal draws the shared card background, not a transparent box");
  assert.match(html, /aria-labelledby=factory-send-title/u);
  assert.match(html, />Send to Factory</u);
  assert.match(html, /Review the spec before it becomes a lane\. Nothing runs until you launch it\./u);
  assert.match(html, /Lane title[\s\S]{0,200}?name=title maxlength=200/u);
  assert.match(html, /value=Ship the inbox/u);
  assert.match(html, /Spec[\s\S]{0,200}?name=spec rows=12/u);
  assert.match(html, /\.value=# Ship the inbox ## Goal Make the inbox usable\./u);
  assert.equal(html.split("<hui-select-picker").length - 1, 3, "the group, pipeline and worker pool are HUI pickers");
  assert.doesNotMatch(html, /<select/u, "never a native select");
  assert.match(html, />Cancel</u);
  assert.match(html, />Launch lane</u);
});

test("a pending draft says which draft the launch claims, and a refusal keeps the gateway's own sentence", () => {
  const html = draw({
    form: { title: "From dispatch", spec: "Do it", group: "default", pipeline: "", pool: "", draftId: "draft-7" },
    error: "No worker can take this lane right now.",
  });
  assert.match(html, /Confirming draft draft-7\./u);
  assert.match(html, /role=alert data-testid=factory-send-error>No worker can take this lane right now\./u);
});

test("while the launch is in flight both actions rest and the dialog refuses to be dismissed", () => {
  const html = draw({ launching: true });
  assert.match(html, /dismissible=false/u);
  assert.match(html, /<button type=submit class=btn primary \?disabled=true>Launching…<\/button>/u);
  assert.match(html, /<button type=button class=btn \?disabled=true @click=[\s\S]{0,80}?>Cancel<\/button>/u);
});

test("the element reports every edit, the launch and the close to its owner, and never draws a native tooltip", () => {
  const source = readFileSync(new URL("./factory-send-dialog.ts", import.meta.url), "utf8");
  assert.match(source, /props\.onUpdateDraft\(\{ title: /u);
  assert.match(source, /props\.onUpdateDraft\(\{ spec: /u);
  assert.match(source, /props\.onUpdateDraft\(\{ group: value \}\)/u);
  assert.match(source, /props\.onUpdateDraft\(\{ pipeline: value \}\)/u);
  assert.match(source, /props\.onUpdateDraft\(\{ pool: value \}\)/u);
  assert.match(source, /props\.onLaunch\(\)/u);
  assert.match(source, /props\.onDismiss\(\)/u);
  assert.doesNotMatch(source, /(?<![\w-])title=/u, "a detail is HUI's tooltip, never a native title");
  assert.match(source, /customElements\.get\("hui-factory-send-dialog"\)/u, "the element registers itself once");
});
