/**
 * `<hui-tool-code>` in Node: the markup its pure template draws for every state (short, folded, opened, JSON or plain)
 * and the size guard that keeps a huge JSON block from becoming one span per token. The element measures itself with a
 * ResizeObserver in the browser; the template is a pure function and is proven here without a DOM.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { HuiToolCode, MAX_JSON_HIGHLIGHT_CHARS, renderJsonTokens, renderToolCodeTemplate } from "./tool-code-block.ts";

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, in order. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol") return "";
  if (typeof value !== "object" || value === null) return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

/** The values bound to a static part ending with `part`, such as `@click=`, in drawing order. */
function bound(value: unknown, part: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    for (const child of value) bound(child, part, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      if (text.endsWith(part)) found.push(template.values?.[index]);
    });
    for (const child of template.values) bound(child, part, found);
  }
  return found;
}

test("coloured JSON draws spans for keys, strings, numbers and literals, and plain text draws none", () => {
  const json = markup(renderToolCodeTemplate({ text: '{\n  "key": "value",\n  "n": 1,\n  "ok": true\n}', json: true, overflows: false, expanded: false, id: "tool-code-1" }));
  assert.match(json, /<span class=tool-json__key>"key"<\/span>/u);
  assert.match(json, /<span class=tool-json__string>"value"<\/span>/u);
  assert.match(json, /<span class=tool-json__number>1<\/span>/u);
  assert.match(json, /<span class=tool-json__literal>true<\/span>/u);
  const plain = markup(renderToolCodeTemplate({ text: '{"key": "value"}', json: false, overflows: false, expanded: false, id: "tool-code-2" }));
  assert.doesNotMatch(plain, /tool-json__/u);
  assert.match(plain, /\{"key": "value"\}/u);
});

test("a block that fits is marked short, draws no toggle and opens nothing", () => {
  const html = markup(renderToolCodeTemplate({ text: "short text", json: false, overflows: false, expanded: false, id: "tool-code-3" }));
  assert.match(html, /<div class=tool-code is-short>/u);
  assert.match(html, /<pre class="tool-code__content" id=tool-code-3>/u);
  assert.doesNotMatch(html, /tool-code__toggle|Show all|Show less|is-open/u, "a short block has no fade state and no toggle");
});

test("a long block folds behind Show all and opens to Show less, each naming the content it controls", () => {
  const closedTemplate = renderToolCodeTemplate({ text: "long text", json: false, overflows: true, expanded: false, id: "tool-code-4" });
  const closed = markup(closedTemplate);
  assert.match(closed, /<div class=tool-code>/u);
  assert.match(closed, /<pre class="tool-code__content" id=tool-code-4>/u);
  assert.match(closed, /aria-expanded=false/u);
  assert.match(closed, /aria-controls=tool-code-4/u);
  assert.match(closed, />Show all<\/button>/u);
  assert.doesNotMatch(closed, /Show less|is-open|is-short/u);
  const [toggle] = bound(closedTemplate, "@click=");
  assert.equal(typeof toggle, "function", "the button toggles the block");
  let toggles = 0;
  const counted = renderToolCodeTemplate({ text: "long text", json: false, overflows: true, expanded: false, id: "tool-code-4", onToggle: () => { toggles += 1; } });
  (bound(counted, "@click=")[0] as () => void)();
  assert.equal(toggles, 1, "the click reaches the handler the element hands the template");

  const open = markup(renderToolCodeTemplate({ text: "long text", json: false, overflows: true, expanded: true, id: "tool-code-4" }));
  assert.match(open, /<div class=tool-code is-open>/u);
  assert.match(open, /aria-expanded=true/u);
  assert.match(open, /aria-controls=tool-code-4/u);
  assert.match(open, />Show less<\/button>/u);
  assert.doesNotMatch(open, /Show all|is-short/u);
});

test("a huge JSON block prints plain so a phone never gets one span per token", () => {
  const huge = JSON.stringify(Array.from({ length: 2000 }, (_, index) => ({ item: `value-${index}`, index, ok: index % 2 === 0 })), null, 2);
  assert.ok(huge.length > MAX_JSON_HIGHLIGHT_CHARS, `the fixture is longer than the ${MAX_JSON_HIGHLIGHT_CHARS}-character guard`);
  assert.equal(renderJsonTokens(huge), huge, "past the guard the text is returned untokenised");
  const drawn = markup(renderToolCodeTemplate({ text: huge, json: true, overflows: true, expanded: false, id: "tool-code-5" }));
  assert.doesNotMatch(drawn, /tool-json__/u);
  assert.ok(drawn.includes(huge), "the whole text is still drawn");
  const normal = markup(renderToolCodeTemplate({ text: '{"a": 1}', json: true, overflows: false, expanded: false, id: "tool-code-6" }));
  assert.match(normal, /<span class=tool-json__key>"a"<\/span>/u, "a normal JSON block still colours its tokens");
});

test("each code element owns a unique content id", () => {
  const first = new HuiToolCode();
  const second = new HuiToolCode();
  const idOf = (html: string) => /<pre class="tool-code__content" id=(tool-code-\d+)>/u.exec(html)?.[1];
  const one = idOf(markup(first.render()));
  const two = idOf(markup(second.render()));
  assert.ok(one && two, "both elements name their content");
  assert.notEqual(one, two, "two elements never share a content id");
});
