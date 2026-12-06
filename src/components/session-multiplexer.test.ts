/**
 * The split pane's tab strip is `<hui-tabs>` (`components/ui-sdk/tabs.ts`): this file proves what the multiplexer hands it
 * — every tab of a spot in tab order, the box and control classes its sheet pins, the icon, the label span, the close
 * button and the pane each one shows — and that the roles, the tab stop and the arrow keys left this file for the strip.
 * The strip's own markup is proven in `components/ui-sdk/tabs.test.ts`; the pane layout in `session-multiplexing.test.ts`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = readFileSync(new URL("./session-multiplexer.ts", import.meta.url), "utf8");

/** The strip's own code: its render, from the method to the next member. */
const renderTabs = source.slice(source.indexOf("  private renderTabs("), source.indexOf("  override render() {"));

test("the strip is HUI's own tabs element, with the class and the name its sheet pins", () => {
  assert.match(renderTabs, /<hui-tabs class="hui-pane-tabs" aria-label="Panel tabs" \.value=\$\{shownId\}/u,
    "the strip takes the pane-tabs class the cell's layout and drop geometry read, and names its list");
  assert.match(renderTabs, /\.tabs=\$\{tabs\.map\(\(tab\): HuiTab => \{/u, "one tab per pane of the spot, in tab order");
  assert.match(renderTabs, /value: tab\.id,/u, "a tab's value is its pane");
});

test("every tab keeps the box, the controls and the labels the pane-tabs sheet draws", () => {
  assert.match(renderTabs, /boxClass: `hui-pane-tab \$\{shown \? "hui-pane-tab--active" : ""\}`/u, "the active tab keeps its class");
  assert.match(renderTabs, /boxAttributes: \{ "data-tab-pane": tab\.id \}/u, "and the handle a drop finds it by");
  assert.match(renderTabs, /buttonClass: "hui-pane-tab__select"/u);
  assert.match(renderTabs, /labelClass: "hui-pane-tab__label"/u);
  assert.match(renderTabs, /closeClass: "hui-pane-tab__close"/u);
  assert.match(renderTabs, /icon: icons\.messageSquare/u, "the same icon the tab drew before");
  assert.match(renderTabs, /tooltip: label,/u, "the tab's name on hover, as HUI's tooltip");
  assert.match(renderTabs, /closeLabel: `Close \$\{label\}`/u, "the close button names the tab it closes");
  assert.match(renderTabs, /draggable: true/u, "a pane tab still drags to another pane");
  assert.match(renderTabs, /onClose: \(\) => this\.onClosePane\(tab\.id\)/u, "and closes through the pane callback");
});

test("a picked tab focuses its pane, and the strip moves the focus to it in its new cell", () => {
  assert.match(renderTabs, /@hui-tab-select=\$\{\(event: CustomEvent<\{ value: string \}>\) => select\(event\.detail\.value\)\}/u,
    "both paths report the tab the operator picked");
  assert.match(renderTabs, /if \(id !== shownId\) this\.focusTab = id;\n      this\.onFocusPane\(id\);/u, "selection still goes through onFocusPane");
  assert.match(source, /void this\.querySelector<HTMLElement>\(`\[data-tab-pane="\$\{CSS\.escape\(id\)\}"\]`\)\?\.closest<HuiTabs>\("hui-tabs"\)\?\.focusTab\(\);/u,
    "the tab is focused through the strip once it has drawn it in its new cell");
});

test("the hand-rolled tablist is gone: no role, no tab stop and no arrow keys of its own", () => {
  assert.doesNotMatch(source, /role="tablist"|role="tab"|role="presentation"/u, "the strip owns the roles on both paths");
  assert.doesNotMatch(source, /aria-selected|aria-controls=/u, "and the selection state");
  assert.doesNotMatch(source, /tabindex=\$\{shown/u);
  assert.doesNotMatch(renderTabs, /@keydown=/u, "the arrows, Home, End, Enter and Space belong to the strip");
});

test("a press on a tab's own control is a drag of that tab, as it was when the control was a div", () => {
  assert.match(source, /const DRAG_HANDLES = "\.hui-pane-move-handle, \.hui-pane-tab__select";/u);
  // Both the pointerdown gate and the dragstart's own control check treat that one control as the tab's handle, so a
  // pane drag still starts from the tab and never from its close button.
  assert.equal(source.match(/matches\(DRAG_HANDLES\)/gu)?.length, 2);
});
