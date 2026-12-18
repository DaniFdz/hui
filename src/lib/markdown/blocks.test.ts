import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { handleCodeBlockCopy, handleCodeBlockDisclosure, updateCodeBlockWidthOverflow } from "./blocks.ts";

function fixture(options: { label?: string; clientHeight?: number; scrollHeight?: number } = {}) {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const viewportAttributes = new Map<string, string>();
  const code = { scrollWidth: 500 };
  const viewport = {
    clientWidth: 200,
    clientHeight: options.clientHeight ?? 100,
    scrollHeight: options.scrollHeight ?? 100,
    querySelector: () => code,
    setAttribute: (name: string, value: string) => viewportAttributes.set(name, value),
    removeAttribute: (name: string) => viewportAttributes.delete(name),
  };
  const lang = options.label === undefined ? null : { textContent: options.label };
  const wrapper = {
    classList: {
      contains: (name: string) => classes.has(name),
      add: (name: string) => classes.add(name),
      toggle(name: string, force = !classes.has(name)) {
        if (force) classes.add(name); else classes.delete(name);
        return force;
      },
    },
    querySelector: (selector: string) => selector === ".code-block-lang" ? lang : viewport,
  };
  const button = {
    dataset: {} as Record<string, string>,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
  };
  const target = (action: string) => ({ closest: (selector: string) => selector === ".code-block-wrapper" ? wrapper : selector === action ? button : null }) as unknown as Element;
  return { classes, attributes, viewportAttributes, code, viewport, button, target, wrapper: wrapper as unknown as HTMLElement };
}

test("code overflow offers wrapping only when the original one-pixel threshold is crossed", () => {
  const f = fixture();
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(f.classes.has("has-horizontal-overflow"));
  f.code.scrollWidth = 201;
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(!f.classes.has("has-horizontal-overflow"));
  f.code.scrollWidth = 202;
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(f.classes.has("has-horizontal-overflow"));
});

test("code reveal and wrap controls update actual state and accessible labels", () => {
  const f = fixture();
  handleCodeBlockDisclosure(f.target(".code-block-expand"));
  assert.ok(f.classes.has("is-expanded"));
  assert.equal(f.attributes.get("aria-expanded"), "true");
  handleCodeBlockDisclosure(f.target(".code-block-wrap"));
  assert.ok(f.classes.has("is-wrapped"));
  assert.ok(!f.classes.has("has-horizontal-overflow"));
  assert.equal(f.attributes.get("aria-pressed"), "true");
  assert.equal(f.button.dataset["huiTooltip"], "Disable word wrap");
  handleCodeBlockDisclosure(f.target(".code-block-wrap"));
  assert.ok(!f.classes.has("is-wrapped"));
  assert.ok(f.classes.has("has-horizontal-overflow"));
  assert.equal(f.attributes.get("aria-pressed"), "false");
  assert.equal(f.button.dataset["huiTooltip"], "Enable word wrap");
});

test("a horizontally scrolling code viewport becomes a labelled focusable region", () => {
  const f = fixture({ label: "TypeScript" });
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.equal(f.viewportAttributes.get("tabindex"), "0");
  assert.equal(f.viewportAttributes.get("role"), "region");
  assert.equal(f.viewportAttributes.get("aria-label"), "TypeScript, code");
  f.classes.add("is-wrapped");
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(!f.classes.has("has-horizontal-overflow"));
  assert.ok(!f.viewportAttributes.has("tabindex"));
  assert.ok(!f.viewportAttributes.has("role"));
  assert.ok(!f.viewportAttributes.has("aria-label"));
});

test("a vertically scrolling max-height code viewport is a region and falls back to the Code label", () => {
  const f = fixture({ clientHeight: 100, scrollHeight: 400 });
  f.classes.add("has-max-height");
  f.classes.add("is-wrapped");
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(!f.classes.has("has-horizontal-overflow"));
  assert.equal(f.viewportAttributes.get("tabindex"), "0");
  assert.equal(f.viewportAttributes.get("role"), "region");
  assert.equal(f.viewportAttributes.get("aria-label"), "Code");
  f.viewport.scrollHeight = 101;
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(!f.viewportAttributes.has("tabindex"));
  assert.ok(!f.viewportAttributes.has("role"));
  assert.ok(!f.viewportAttributes.has("aria-label"));
});

test("a block labelled code is named Code rather than Code, code", () => {
  for (const label of ["code", "Code", "CODE", "  code  "]) {
    const f = fixture({ label });
    updateCodeBlockWidthOverflow(f.wrapper);
    assert.equal(f.viewportAttributes.get("aria-label"), "Code", label);
  }
});

test("unwrapping a wide block restores its focusable region", () => {
  const f = fixture({ label: "TypeScript" });
  handleCodeBlockDisclosure(f.target(".code-block-wrap"));
  assert.ok(f.classes.has("is-wrapped"));
  assert.ok(!f.viewportAttributes.has("tabindex"), "wrapped code no longer scrolls sideways");
  handleCodeBlockDisclosure(f.target(".code-block-wrap"));
  assert.ok(!f.classes.has("is-wrapped"));
  assert.ok(f.classes.has("has-horizontal-overflow"));
  assert.equal(f.viewportAttributes.get("tabindex"), "0");
  assert.equal(f.viewportAttributes.get("role"), "region");
  assert.equal(f.viewportAttributes.get("aria-label"), "TypeScript, code");
});

test("a max-height block keeps its region while wrapped because it still scrolls vertically", () => {
  const f = fixture({ label: "TypeScript", clientHeight: 100, scrollHeight: 400 });
  f.classes.add("has-max-height");
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(f.classes.has("has-horizontal-overflow"));
  assert.equal(f.viewportAttributes.get("aria-label"), "TypeScript, code");
  handleCodeBlockDisclosure(f.target(".code-block-wrap"));
  assert.ok(f.classes.has("is-wrapped"));
  assert.ok(!f.classes.has("has-horizontal-overflow"), "wrap clears the horizontal overflow");
  assert.equal(f.viewportAttributes.get("tabindex"), "0", "the vertical overflow keeps the region");
  assert.equal(f.viewportAttributes.get("role"), "region");
  assert.equal(f.viewportAttributes.get("aria-label"), "TypeScript, code");
  f.viewport.scrollHeight = 100;
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(!f.viewportAttributes.has("tabindex"), "wrapped with nothing left to scroll drops the region");
  assert.ok(!f.viewportAttributes.has("role"));
  assert.ok(!f.viewportAttributes.has("aria-label"));
});

test("a labelled region trims the language label and a viewport that fits has no region role", () => {
  const f = fixture({ label: "  TypeScript  ", clientHeight: 100, scrollHeight: 400 });
  f.classes.add("has-max-height");
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.equal(f.viewportAttributes.get("aria-label"), "TypeScript, code");
  f.viewport.scrollHeight = 100;
  f.code.scrollWidth = 201;
  updateCodeBlockWidthOverflow(f.wrapper);
  assert.ok(!f.viewportAttributes.has("tabindex"));
  assert.ok(!f.viewportAttributes.has("role"));
  assert.ok(!f.viewportAttributes.has("aria-label"));
});

function copyFixture(content: string | { lines: string[]; textContent?: string }) {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const code = typeof content === "string"
    ? { textContent: content, querySelectorAll: () => [] }
    : {
      textContent: content.textContent ?? content.lines.join(""),
      querySelectorAll: (selector: string) => selector === ".code-block-text"
        ? content.lines.map((textContent) => ({ textContent }))
        : [],
    };
  const wrapper = { querySelector: (selector: string) => selector === "code" ? code : null };
  const button = {
    isConnected: true,
    classList: {
      toggle: (name: string, force: boolean) => { if (force) classes.add(name); else classes.delete(name); },
      remove: (...names: string[]) => { for (const name of names) classes.delete(name); },
    },
    closest: () => wrapper,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
  };
  return {
    classes,
    attributes,
    target: { closest: (selector: string) => selector === "[data-copy-code]" ? button : null } as unknown as Element,
  };
}

test("copying a code block keeps its displayed text and reports the state on the button", async () => {
  vi.useFakeTimers();
  const f = copyFixture("const value = 1;");
  const written: string[] = [];
  await handleCodeBlockCopy(f.target, (text) => { written.push(text); return true; });
  assert.deepEqual(written, ["const value = 1;"]);
  assert.ok(f.classes.has("copied"));
  assert.equal(f.attributes.get("aria-label"), "Copied");
  vi.advanceTimersByTime(1500);
  assert.ok(!f.classes.has("copied"));
  assert.equal(f.attributes.get("aria-label"), "Copy code");
  vi.useRealTimers();
});

test("a numbered code block copies its line texts joined with newlines, never the line numbers", async () => {
  const f = copyFixture({
    lines: ["const value = 1;", "const other = 2;"],
    textContent: "1const value = 1;2const other = 2;",
  });
  const written: string[] = [];
  await handleCodeBlockCopy(f.target, (text) => { written.push(text); return true; });
  assert.deepEqual(written, ["const value = 1;\nconst other = 2;"]);
});

test("a numbered code block keeps an intentional trailing blank line", async () => {
  const f = copyFixture({ lines: ["const value = 1;", ""], textContent: "1const value = 1;2" });
  const written: string[] = [];
  await handleCodeBlockCopy(f.target, (text) => { written.push(text); return true; });
  assert.deepEqual(written, ["const value = 1;\n"]);
});

test("a refused clipboard write reads Copy failed on the button", async () => {
  vi.useFakeTimers();
  const f = copyFixture("value");
  await handleCodeBlockCopy(f.target, () => false);
  assert.ok(f.classes.has("copy-failed"));
  assert.equal(f.attributes.get("aria-label"), "Copy failed");
  vi.advanceTimersByTime(2000);
  assert.ok(!f.classes.has("copy-failed"));
  assert.equal(f.attributes.get("aria-label"), "Copy code");
  vi.useRealTimers();
});
