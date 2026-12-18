/**
 * The Work pane's tab strip is `<hui-tabs>` (`components/ui-sdk/tabs.ts`) and its views are the library's panels: this
 * file proves what the pane hands both — the tabs in mount order with their box and control classes, icons, tooltips,
 * the Delete key their sheet announces, their close and drag handlers, and one panel per view, kept mounted, named by the
 * strip's root. It also proves what stayed here: the reorder and close keys, which are actions, not tab navigation.
 * The strip's own markup is proven in `components/ui-sdk/tabs.test.ts`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const source = readFileSync(new URL("./work-pane.ts", import.meta.url), "utf8");

/** One method's own body, from its declaration to the next member at the same depth. */
const member = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end));

const renderTabs = member("  private renderTabs(", "  private renderLauncherMenu(");
const renderSession = member("  private renderSession(", "  override render()");
const tabAction = member("  private tabAction(", "  private readonly loadReopenable");

test("the strip is HUI's own tabs element, with the Work pane's own class and name", () => {
  assert.match(renderTabs, /<hui-tabs class="work-pane__tabs" aria-label="Work views" \.value=\$\{active === undefined \? "" : this\.tabValue\(this\.sessionId, active\)\}/u,
    "the strip takes the pane-tabs class the header's layout reads, and the name its list wears");
  assert.match(renderTabs, /\.rootId=\$\{this\.tabsRoot\}/u, "the pane names its library root, so its views' panels find it");
  assert.match(renderTabs, /\.tabs=\$\{views\.map\(\(view, index\): HuiTab => \{/u);
  assert.match(renderTabs, /value: this\.tabValue\(this\.sessionId, view\.key\)/u, "a view's tab value is scoped to its conversation");
});

test("every tab keeps the classes, the icon, the name and the keys its sheet draws", () => {
  assert.match(renderTabs, /label: title,/u);
  assert.match(renderTabs, /icon: view\.kind\.tabIcon\?\.\(view\.ref\) \?\? view\.kind\.icon/u, "the view's own icon, as the tab drew it");
  assert.match(renderTabs, /boxClass: `work-pane__tab \$\{selected \? "work-pane__tab--active" : ""\}`/u, "the active tab keeps its class");
  assert.match(renderTabs, /boxAttributes: \{ "data-key": view\.key \}/u, "and the handle its own keys and drag look it up by");
  assert.match(renderTabs, /buttonClass: "work-pane__tab-select"/u);
  assert.match(renderTabs, /labelClass: "work-pane__tab-label"/u);
  assert.match(renderTabs, /closeClass: "work-pane__tab-close"/u);
  assert.match(renderTabs, /tooltip: title,/u);
  assert.match(renderTabs, /shortcut: "Delete",/u, "the Delete key on the control, which closes the view");
  assert.match(renderTabs, /closeLabel: `Close \$\{title\}`/u);
  assert.match(renderTabs, /draggable: !this\.narrow,/u, "a tab drags where the pane is wide enough to show the strip");
});

test("a tab closes and drags through the pane's own handlers, and a picked tab is activated", () => {
  assert.match(renderTabs, /onClose: \(\) => this\.close\(this\.sessionId, view\.key\)/u);
  assert.match(renderTabs, /onDragStart: \(event: DragEvent\) => this\.dragStart\(event, view\.key\)/u);
  assert.match(renderTabs, /onDragOver: \(event: DragEvent\) => this\.dragOver\(event\)/u);
  assert.match(renderTabs, /onDrop: \(event: DragEvent\) => this\.drop\(event, index\)/u, "a tab lands where it is dropped");
  assert.match(renderTabs, /onDragEnd: \(\) => \{ this\.draggingKey = ""; \}/u);
  assert.match(renderTabs, /@hui-tab-select=\$\{\(event: CustomEvent<\{ value: string \}>\) => \{/u, "both paths report the tab the operator picked");
  assert.match(renderTabs, /if \(picked\) this\.activate\(picked\.key\);/u, "and activating a view is still the pane's own call");
});

test("the views are the library's panels: kept mounted, inert behind the active one and named by the strip's root", () => {
  assert.match(renderSession, /<ui-tabs-panel class="work-pane__view \$\{active \? "work-pane__view--active" : ""\}" value=\$\{this\.tabValue\(sessionId, view\.key\)\}/u,
    "each view keeps its own box class and names the tab it belongs to");
  assert.match(renderSession, /keep-mounted for=\$\{this\.tabsRoot\} role="tabpanel" id=\$\{`work-view-\$\{id\}`\} aria-labelledby=\$\{`work-tab-\$\{id\}`\}/u,
    "it stays mounted while another view shows, and keeps the role and ids a browser below the library's floor draws");
  assert.match(renderSession, /\?inert=\$\{!active\} aria-hidden=\$\{String\(!active\)\}/u,
    "hidden the way the pane already hid it");
  assert.match(source, /buttonId: `work-tab-\$\{id\}`,\s*controls: `work-view-\$\{id\}`/u,
    "the fallback strip points each tab at its own panel");
  assert.doesNotMatch(source, /role="tablist"|role="tab"|aria-selected/u, "and the strip's");
});

test("the focus after a re-render goes through the strip, which draws the tab again first", () => {
  assert.match(source, /const strip = this\.querySelector<HuiTabs>\("hui-tabs"\);/u);
  assert.match(source, /void strip\?\.focusTab\(target\.tab\);/u, "a named tab is focused once the strip has drawn it");
  assert.match(source, /void strip\.focusTab\(\);/u, "the active tab is the strip's own roving stop");
  assert.match(source, /private readonly tabsRoot = `hui-work-tabs-\$\{\+\+workPaneRoots\}`;/u, "and the root's id is the pane's own");
});

test("the strip's keys are the pane's actions: reorder and close, never a selection", () => {
  assert.match(tabAction, /if \(event\.altKey && event\.shiftKey && \(event\.key === "ArrowLeft" \|\| event\.key === "ArrowRight"\)\)/u,
    "Alt+Shift+Arrow reorders");
  assert.match(tabAction, /this\.pendingFocus = \{ tab: this\.tabValue\(this\.sessionId, view\.key\) \};/u, "and the moved tab keeps the focus");
  assert.match(tabAction, /if \(event\.key === "Delete" \|\| event\.key === "Backspace"\)/u, "Delete and Backspace close");
  assert.doesNotMatch(tabAction, /event\.key === "Home"|event\.key === "End"|event\.key === "Enter"|event\.key === " "/u,
    "the arrows, Home, End, Enter and Space select through the strip");
  assert.match(renderTabs, /@keydown=\$\{\(event: KeyboardEvent\) => this\.tabAction\(event, views\)\}/u, "and the strip reports those keys here");
});
