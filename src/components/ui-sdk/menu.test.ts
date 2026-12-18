/**
 * `<hui-menu>` in Node: the panel each path draws, what one row carries, and what one event from a live menu means.
 *
 * The library never loads here — Node is below the Popover API floor, and a test that stands the library's path up replaces
 * the two things this module asks it for: the floor check and the entry's download. Everything else is the module's own
 * code, driven through the transport and the three DOM helpers the element hands its panels to, so no test imports the
 * library and nothing here needs a DOM.
 *
 * A live panel is the least the transport reads: an `open` state that counts its writes, and the element its items go to.
 * A row is the least `mirroredItem` reads: its attributes and whether it is checked. A wrapper is the least `arrange` and
 * `Relocation` read: children that can be moved, inserted before a marker, and removed. That is enough to prove what HUI
 * decides rather than what either library draws: the markup of both panels, the class and state a host's row carries, one
 * open state written both ways, nothing downloaded before a menu opens, the Web Awesome markup kept when a download never
 * lands, and each of the library's three events reported as the Web Awesome one a view already listens for.
 */
import assert from "node:assert/strict";
import { nothing } from "lit";
import { test } from "vitest";

import {
  arrange,
  firstControl,
  focusLost,
  keepPanelKeys,
  labelMenu,
  MENU_SUB,
  menuEntry,
  MenuTransport,
  menuPanel,
  menuPlacement,
  menuPlacementAttributes,
  menuSub,
  submenuShift,
  mirroredItem,
  Relocation,
  submenuEnters,
  type LiveMenu,
  type MenuElement,
  type MenuItemHost,
  type MenuPanelOptions,
  type MenuTransportOptions,
} from "./menu.ts";

/**
 * A rendered template as a page reads it. Attributes print the way a page holds them, a handler prints as `fn`, and
 * `nothing` prints as its own name: Lit removes the attribute it is bound to, which is a statement a test can make and an
 * empty string cannot.
 */
function view(value: unknown): string {
  if (value === nothing) return "nothing";
  if (typeof value === "function") return "fn";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return value.map(view).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, index) => part + view(template.values[index])).join("");
  }
  return value === undefined || value === null ? "" : String(value);
}

const PANEL: MenuPanelOptions = {
  className: "session-menu sidebar-session-sort-menu",
  placement: "bottom-end",
  distance: "4",
  label: "Options for Fix the thing",
  open: false,
  on: {
    show: () => {},
    hide: () => {},
    afterShow: () => {},
    afterHide: () => {},
    select: () => {},
    change: () => {},
    complete: () => {},
    action: () => {},
  },
};

/** One panel's markup with the template's own line breaks collapsed, so an assertion reads like the tag it draws. */
function markup(kind: "wa" | "sdk", overrides: Partial<MenuPanelOptions> = {}): string {
  return view(menuPanel(kind, { ...PANEL, ...overrides })).replace(/\s+/gu, " ").replace(/>\s+</gu, "><").replace(/\s+>/gu, ">");
}

test("below the floor the seam draws the Web Awesome dropdown the views drew themselves, with the host's class on it", () => {
  assert.equal(
    markup("wa"),
    '<wa-dropdown class="session-menu sidebar-session-sort-menu" placement="bottom-end" distance="4" '
      + 'aria-label="Options for Fix the thing" .open=false @wa-show=fn @wa-hide=fn @wa-after-show=fn '
      + '@wa-after-hide=fn @wa-select=fn></wa-dropdown>',
    "one dropdown carrying everything the view once set on its own, and the five listeners re-reporting from the host",
  );
});

test("a menu with no placement, distance or label says so: Web Awesome's own defaults apply rather than HUI's guesses", () => {
  assert.equal(
    markup("wa", { placement: null, distance: null, label: null }),
    '<wa-dropdown class="session-menu sidebar-session-sort-menu" placement=nothing distance=nothing aria-label=nothing '
      + '.open=false @wa-show=fn @wa-hide=fn @wa-after-show=fn @wa-after-hide=fn @wa-select=fn></wa-dropdown>',
  );
});

test("above the floor the same children go into the library's menu: the placement mapped, the trigger wrapped, the content named", () => {
  assert.equal(
    markup("sdk", { open: true }),
    '<ui-menu .open=true @openchange=fn @openchangecomplete=fn @action=fn @checkedchange=fn><ui-menu-trigger></ui-menu-trigger>'
      + '<ui-menu-content side="bottom" align="end" side-offset=4 aria-label="Options for Fix the thing"></ui-menu-content></ui-menu>',
    "the library's own three events, its trigger wrapper, and the gap and name the view's markup carried",
  );
  assert.doesNotMatch(markup("sdk"), /wa-/u, "nothing of the Web Awesome path is drawn above the floor");
});

test("a menu with no placement lets the library place the panel, and keeps Web Awesome's zero gap rather than the library's four", () => {
  assert.match(
    markup("sdk", { placement: null, distance: null }),
    /<ui-menu-content side=nothing align=nothing side-offset=0 aria-label="Options for Fix the thing"><\/ui-menu-content>/u,
  );
});

test("every placement a HUI menu names maps to the library's side and align", () => {
  assert.deepEqual(menuPlacement("bottom-end"), { side: "bottom", align: "end" });
  assert.deepEqual(menuPlacement("bottom-start"), { side: "bottom", align: "start" });
  assert.deepEqual(menuPlacement("top-end"), { side: "top", align: "end" });
  assert.deepEqual(menuPlacement("top-start"), { side: "top", align: "start" });
  assert.deepEqual(menuPlacement("right-end"), { side: "right", align: "end" });
  assert.equal(menuPlacement(""), undefined);
  assert.equal(menuPlacement(null), undefined);
  assert.deepEqual(menuPlacement("bottom"), { side: "bottom", align: "start" }, "half a placement is the side's start");
  assert.equal(menuPlacement("middle-end"), undefined, "a side the library does not have is left to the library");
  assert.equal(menuPlacement("bottom-middle"), undefined, "so is an align it does not have");
});

test("the gap is the host's distance on both paths, and a menu that names none keeps Web Awesome's zero", () => {
  assert.deepEqual(menuPlacementAttributes("top-end", "8"), { side: "top", align: "end", sideoffset: 8 });
  assert.deepEqual(menuPlacementAttributes("bottom-end", null), { side: "bottom", align: "end", sideoffset: 0 });
  assert.deepEqual(menuPlacementAttributes(null, "4"), { sideoffset: 4 });
});

/** A row as a view drew it: its attributes, its `checked` property, and the children it holds. */
function row(attributes: Record<string, string> = {}, checked = false) {
  const values = new Map(Object.entries(attributes));
  return {
    getAttribute: (name: string) => values.get(name) ?? null,
    getAttributeNames: () => [...values.keys()],
    checked,
  };
}

test("a row carries its class, value, state and ARIA onto the item of whichever path is live", () => {
  const source = row({ class: "session-menu__item", value: "edit", disabled: "", type: "checkbox", "aria-keyshortcuts": "E", "aria-disabled": "true" }, true);
  assert.deepEqual(mirroredItem(source, "wa"), {
    tag: "wa-dropdown-item",
    attributes: [["class", "session-menu__item"], ["value", "edit"], ["disabled", ""], ["type", "checkbox"], ["aria-keyshortcuts", "E"], ["aria-disabled", "true"]],
    checked: true,
    disabled: true,
  });
  assert.deepEqual(mirroredItem(source, "sdk"), {
    tag: "ui-menu-checkbox-item",
    attributes: [["class", "session-menu__item"], ["value", "edit"], ["disabled", ""], ["aria-keyshortcuts", "E"], ["aria-disabled", "true"]],
    checked: true,
    disabled: true,
  }, "the library's item draws no checkbox of its own, and HUI's chosen rows carry their own checkmark");
});

test("a row a view left plain keeps only what it has: no empty attributes are invented", () => {
  assert.deepEqual(mirroredItem(row({ value: "end" }), "wa"), { tag: "wa-dropdown-item", attributes: [["value", "end"]], checked: false, disabled: false });
});

test("a row's data- attributes reach the item the page renders, where its text lives", () => {
  const source = row({ "data-testid": "session-copy-markdown", "data-url": "http://localhost:8787", class: "session-menu__item" });
  for (const kind of ["wa", "sdk"] as const) {
    assert.deepEqual(
      mirroredItem(source, kind).attributes,
      [["class", "session-menu__item"], ["data-testid", "session-copy-markdown"], ["data-url", "http://localhost:8787"]],
      kind,
    );
  }
});

test("the accessible name goes on the live element, and on the shadow menu Web Awesome names nothing from", () => {
  const shadow = { aria: {} as Record<string, string | null>, querySelector: () => null };
  const dropdown = { setAttribute: (name: string, value: string) => { shadow.aria[name] = value; }, shadowRoot: null as unknown };
  labelMenu("wa", { kind: "wa", root: dropdown as unknown as LiveMenu["root"], content: dropdown as unknown as HTMLElement }, "Filter & sort");
  assert.deepEqual(shadow.aria, { "aria-label": "Filter & sort" });

  const labelled: string[] = [];
  const menu = { shadowRoot: { querySelector: () => ({ setAttribute: (n: string, v: string) => labelled.push(`${n}=${v}`), removeAttribute: (n: string) => labelled.push(`-${n}`) }) } };
  const root = { setAttribute: () => {}, shadowRoot: menu.shadowRoot };
  labelMenu("wa", { kind: "wa", root: root as unknown as LiveMenu["root"], content: root as unknown as HTMLElement }, "Board options");
  assert.deepEqual(labelled, ["aria-label=Board options", "-aria-labelledby"], "the reference's labelDropdown write, from the seam");

  const content = { setAttribute: (name: string, value: string) => labelled.push(`content ${name}=${value}`) };
  labelMenu("sdk", { kind: "sdk", root: root as unknown as LiveMenu["root"], content: content as unknown as HTMLElement }, "Board options");
  assert.deepEqual(labelled.slice(2), ["content aria-label=Board options"], "and the library's content takes the same name");
});

test("a menu that opened with nothing focused enters its first row, or its panel when it holds no row", () => {
  const row = { focus: () => undefined };
  const content = {
    focus: () => undefined,
    querySelector: (selector: string) => (selector.includes("ui-menu-item") ? row : null),
  };
  assert.equal(menuEntry(content as unknown as HTMLElement), row as unknown as HTMLElement, "the first row, as a dropdown entered");
  const panel = { focus: () => undefined, querySelector: () => null };
  assert.equal(menuEntry(panel as unknown as HTMLElement), panel as unknown as HTMLElement, "a panel with no row is its own entry");
});

test("only a page whose focus fell out of itself is entered, never a field a menu's opening focused", () => {
  const body = {} as HTMLElement;
  const field = {} as HTMLElement;
  assert.equal(focusLost({ activeElement: null, body }), true);
  assert.equal(focusLost({ activeElement: body, body }), true);
  assert.equal(focusLost({ activeElement: field, body }), false);
});

/** A document as `menuSub` builds into: elements that remember their tag and the children they were given. */
function elementFactory() {
  const made: FakeNode[] = [];
  const tags: string[] = [];
  const factory = {
    made,
    tags,
    createElement(tag: string) {
      const created = Object.assign(new FakeNode(1), {
        localName: tag,
        append: (...nodes: FakeNode[]) => {
          for (const node of nodes) created.insertBefore(node, null);
        },
      });
      made.push(created);
      tags.push(tag);
      return created as unknown as MenuElement;
    },
  };
  return factory;
}

test("a row that opens a panel draws the library's submenu: its wrapper around the row and the panel", () => {
  const factory = elementFactory();
  const sub = menuSub(factory);
  assert.deepEqual(factory.tags, [MENU_SUB.root, MENU_SUB.trigger, MENU_SUB.content]);
  assert.deepEqual(factory.tags, ["ui-menu-sub", "ui-menu-sub-trigger", "ui-menu-sub-content"], "the library's own three parts");
  assert.deepEqual((sub.root as unknown as FakeNode).children, [sub.trigger, sub.content], "the wrapper holds the row, then its panel");
});

/** A child of a row, as a view drew it: an element, and the slot a row's panel carries. */
const slotted = (name: string, slot: string): FakeNode => Object.assign(new FakeNode(1), {
  localName: name,
  getAttribute: (attribute: string) => (attribute === "slot" ? slot : null),
});

test("a wrapper that moved a host's children still answers for them, in the order the host drew them", () => {
  const host = new FakeNode();
  const [icon, panel, label] = [slotted("span", "icon"), slotted("div", "submenu"), slotted("span", "")];
  for (const child of [icon, panel, label]) host.insertBefore(child, null);
  const relocation = new Relocation(node(host));
  const row = new FakeNode();
  arrange(row as unknown as Parameters<typeof arrange>[0], relocation.order());
  assert.deepEqual(host.children.map((child) => child.nodeType), [8, 8, 8], "the host keeps a marker for each child");
  assert.deepEqual(relocation.drawn(), [icon, panel, label], "and the wrapper reads them back through those markers");
  const added = slotted("span", "details");
  host.insertBefore(added, host.children[2]!);
  assert.deepEqual(relocation.drawn(), [icon, panel, added, label], "a child the host draws between them lands in its own place");
});

test("a row that opens a panel is read in two halves: the row it is, and the panel it opens", () => {
  const host = new FakeNode();
  const [icon, label, panel, shortcut] = [slotted("span", "icon"), slotted("span", ""), slotted("div", "submenu"), slotted("kbd", "details")];
  for (const child of [icon, label, panel, shortcut]) host.insertBefore(child, null);
  const relocation = new Relocation(node(host));
  const isPanel = (child: Element) => (child as unknown as { getAttribute?: (name: string) => string | null }).getAttribute?.("slot") === "submenu";
  const row = new FakeNode();
  const content = new FakeNode();
  arrange(row as unknown as Parameters<typeof arrange>[0], relocation.order({ only: (child) => !isPanel(child) }));
  arrange(content as unknown as Parameters<typeof arrange>[0], relocation.order({ only: (child) => isPanel(child) }));
  assert.deepEqual(row.children, [icon, label, shortcut], "the row keeps its glyph, its label and its shortcut, in the view's order");
  assert.deepEqual(content.children, [panel], "and the panel holds the child the view drew for it");
  assert.deepEqual(relocation.order({ only: (child) => isPanel(child) }), [panel as unknown as Node], "a second read finds the same child");
});

test("a child the host already gave a panel is answered for again, so a state it changed since reaches the item", () => {
  const host = new FakeNode();
  const child = slotted("hui-menu-item", "");
  host.insertBefore(child, null);
  const relocation = new Relocation(host as unknown as Node);
  const panel = new FakeNode();
  let disabled = false;
  const mirror = (): Node => {
    const item = slotted("wa-dropdown-item", "");
    if (disabled) Object.assign(item, { disabled: "" });
    return item as unknown as Node;
  };
  const first = relocation.order({ mirror });
  arrange(panel as unknown as Parameters<typeof arrange>[0], first);
  disabled = true;
  const second = relocation.order({ mirror });
  arrange(panel as unknown as Parameters<typeof arrange>[0], second);
  assert.notEqual(second[0], first[0], "the row is mirrored again rather than replayed");
  assert.equal((second[0] as unknown as { disabled?: string }).disabled, "", "and it carries the state the host has now");
  assert.deepEqual(panel.children, [second[0]], "the panel holds that one row, not both");
});

test("a panel of rows keeps the library's own focus; a panel of plain controls is the seam's to enter, unless a pointer opened it", () => {
  assert.equal(submenuEnters({ rows: true, hovered: false }), false, "the library focuses the first row itself");
  assert.equal(submenuEnters({ rows: true, hovered: true }), false);
  assert.equal(submenuEnters({ rows: false, hovered: false }), true, "a click or a key enters the panel");
  assert.equal(submenuEnters({ rows: false, hovered: true }), false, "a pointer resting on the row takes no focus");
});

/** A panel as `firstControl` reads one: the controls it holds, each with what a control's own state says. */
function controlPanel(controls: readonly { inert?: boolean; hidden?: boolean; disabled?: boolean; tabIndex?: number }[]) {
  const made = controls.map((control) => ({
    closest: (selector: string) => (control.inert && selector === "[inert]" ? {} : null),
    getAttribute: (name: string) => (control.hidden && name === "aria-hidden" ? "true" : null),
    disabled: control.disabled ?? false,
    tabIndex: control.tabIndex ?? 0,
  }));
  const panel = { querySelectorAll: () => made };
  return { panel: panel as unknown as HTMLElement, made: made as unknown as HTMLElement[] };
}

test("the seam enters the first control a panel offers, not one it hid from the keyboard", () => {
  assert.equal(firstControl(controlPanel([]).panel), undefined);
  assert.equal(firstControl(controlPanel([{ inert: true }, { hidden: true }, { disabled: true }, { tabIndex: -1 }, { tabIndex: 0 }]).panel)?.tabIndex, 0);
  const offered = controlPanel([{ inert: true }, { tabIndex: 0 }]);
  assert.equal(firstControl(offered.panel), offered.made[1], "the first one the panel still offers");
});

test("a panel of plain controls keeps Enter, Space and Tab, and leaves every other key to the library", () => {
  const handlers: ((event: Event) => void)[] = [];
  const panel = { addEventListener: (_type: string, handler: (event: Event) => void) => handlers.push(handler) };
  keepPanelKeys(panel as unknown as Element);
  keepPanelKeys(panel as unknown as Element);
  assert.equal(handlers.length, 1, "a row read again does not stack listeners on its panel");
  for (const key of ["Enter", " ", "Tab", "Escape", "ArrowLeft", "ArrowRight", "a"]) {
    let stopped = 0;
    handlers[0]!({ key, stopPropagation: () => { stopped += 1; } } as unknown as Event);
    assert.equal(stopped, ["Enter", " ", "Tab"].includes(key) ? 1 : 0, key);
  }
});

/** A node as `arrange` and `Relocation` read one: its type, its children, and where it is. */
class FakeNode {
  readonly nodeType: number;
  children: FakeNode[] = [];
  parent?: FakeNode;
  readonly data?: string;

  constructor(nodeType = 1, data?: string) {
    this.nodeType = nodeType;
    this.data = data;
  }

  get childNodes(): FakeNode[] {
    return this.children;
  }

  get lastChild(): FakeNode | undefined {
    return this.children.at(-1);
  }

  get parentNode(): FakeNode | undefined {
    return this.parent;
  }

  get ownerDocument(): { createComment: (data: string) => FakeNode } {
    return { createComment: (data: string) => new FakeNode(8, data) };
  }

  insertBefore(node: FakeNode, at: FakeNode | null): FakeNode {
    node.parent?.children.splice(node.parent.children.indexOf(node), 1);
    const index = at ? this.children.indexOf(at) : -1;
    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
    node.parent = this;
    return node;
  }

  replaceChild(node: FakeNode, at: FakeNode): FakeNode {
    const index = this.children.indexOf(at);
    node.parent?.children.splice(node.parent.children.indexOf(node), 1);
    this.children[index] = node;
    node.parent = this;
    at.parent = undefined;
    return at;
  }

  removeChild(node: FakeNode): FakeNode {
    this.children.splice(this.children.indexOf(node), 1);
    node.parent = undefined;
    return node;
  }

  remove(): void {
    this.parent?.removeChild(this);
  }
}

const node = (fake: FakeNode): Node => fake as unknown as Node;
const element = (name: string): FakeNode => Object.assign(new FakeNode(1), { localName: name });

test("a container takes the wanted nodes in order, moving only what is out of place", () => {
  const container = new FakeNode();
  const [first, second, third] = [element("a"), element("b"), element("c")];
  container.insertBefore(second, null);
  container.insertBefore(first, null);
  const moves: string[] = [];
  const real = {
    childNodes: container.children,
    insertBefore: (n: FakeNode, at: FakeNode | null) => {
      moves.push(`${(n as unknown as { localName: string }).localName} before ${(at as unknown as { localName?: string })?.localName ?? "none"}`);
      return container.insertBefore(n, at);
    },
    get lastChild() { return container.lastChild ?? null; },
  };
  arrange(real as unknown as Parameters<typeof arrange>[0], [node(first), node(second)]);
  assert.deepEqual(container.children, [first, second], "b, then a: the first two are the ones asked for");
  assert.deepEqual(moves, ["a before b"], "only the node out of place moved");
  arrange(real as unknown as Parameters<typeof arrange>[0], [node(first), node(second), node(third)]);
  assert.deepEqual(container.children, [first, second, third]);
  arrange(real as unknown as Parameters<typeof arrange>[0], [node(first)]);
  assert.deepEqual(container.children, [first], "and a node nobody wants any more goes");
});

test("a relocated child is read in the host's own order, and a marker stands where it was", () => {
  const host = new FakeNode();
  const [label, item, separator] = [element("div"), element("hui-menu-item"), element("div")];
  for (const child of [label, item, separator]) host.insertBefore(child, null);
  const panel = new FakeNode();
  const relocation = new Relocation(node(host));
  const take = () => {
    const ordered = relocation.order({ skip: (node) => (node as unknown as FakeNode) === item });
    arrange(panel as unknown as Parameters<typeof arrange>[0], ordered);
    return ordered;
  };
  assert.deepEqual(take(), [node(label), node(separator)], "the row stays in the host and is answered for by the caller");
  assert.deepEqual(panel.children, [label, separator], "the panel holds what the host drew, in the host's order");
  assert.deepEqual(host.children.map((child) => child.nodeType), [8, 1, 8], "a comment stands where each moved child was");
  assert.equal(host.children[1], item, "and the row is still the host's own child");
  assert.deepEqual(take(), [node(label), node(separator)], "a second read finds them through the markers instead of taking them again");
  const added = element("div");
  host.insertBefore(added, host.children[2]!);
  assert.deepEqual(take(), [node(label), node(added), node(separator)], "and a child the host draws between them lands in its own place");
});

test("a block the host dropped takes the node it moved with it", () => {
  const host = new FakeNode();
  const [kept, gone] = [element("div"), element("div")];
  for (const child of [kept, gone]) host.insertBefore(child, null);
  const relocation = new Relocation(node(host));
  const panel = new FakeNode();
  for (const moved of relocation.order()) panel.insertBefore(moved as unknown as FakeNode, null);
  assert.equal(panel.children.length, 2);
  // Lit clears a conditional block by removing the nodes between its own markers: the marker goes, the node stayed here.
  const marker = host.children[1]!;
  host.removeChild(marker);
  const remaining = relocation.order();
  assert.deepEqual(remaining, [node(kept)], "the row the host dropped is not offered to the panel again");
  assert.equal(gone.parent, undefined, "and the node it moved is removed, not left to a panel nobody reads again");
});

test("a wrapper that is replaced hands the view's children back, in the place its marker holds", () => {
  const host = new FakeNode();
  const [first, second] = [element("div"), element("div")];
  host.insertBefore(first, null);
  host.insertBefore(second, null);
  const relocation = new Relocation(node(host));
  relocation.order();
  relocation.release();
  assert.deepEqual(host.children, [first, second], "the host holds its own children again, in its own order");
  assert.equal(relocation.order().length, 2, "and takes them again for the panel that replaced the last one");
});

/** A live panel as the transport drives it: the `open` state it writes, how often it wrote it, and its own closes. */
function liveMenu(kind: "wa" | "sdk", open = false) {
  const writes: boolean[] = [];
  const root = {
    get open() {
      return open;
    },
    set open(value: boolean) {
      writes.push(value);
      open = value;
    },
  };
  // An Escape, an outside press or a selection: the menu closes itself, and HUI is told rather than asked.
  const close = () => {
    open = false;
  };
  return { menu: { kind, root, content: {} } as unknown as LiveMenu, writes, close };
}

/** A transport with the floor and the download under the test's control: nothing else about it is replaced. */
function transport(options: Partial<MenuTransportOptions> = {}) {
  const downloads = { count: 0, fail: false };
  const refreshes: number[] = [];
  const made = new MenuTransport({
    refresh: () => refreshes.push(1),
    aboveFloor: () => true,
    download: () => {
      downloads.count += 1;
      return downloads.fail ? Promise.reject(new Error("the entry did not load")) : Promise.resolve({});
    },
    ...options,
  });
  return { transport: made, downloads, refreshes };
}

/** The microtask queue the download resolves in, drained: no timer decides what a test waits for. */
const settled = () => Promise.resolve();

test("nothing is downloaded before a menu opens, and the first open is what asks for the entry", async () => {
  const { transport: menu, downloads } = transport();
  assert.equal(menu.kind, "wa", "the Web Awesome markup is what a menu draws until the library lands");
  menu.drew(liveMenu("wa").menu);
  menu.want(true);
  assert.equal(downloads.count, 1, "one open, one download");
  await settled();
  assert.equal(menu.kind, "sdk", "and the panel is the library's from then on");
});

test("below the floor nothing is downloaded and the Web Awesome dropdown is the menu", () => {
  const { transport: menu, downloads } = transport({ aboveFloor: () => false });
  const panel = liveMenu("wa");
  menu.drew(panel.menu);
  menu.want(true);
  assert.equal(downloads.count, 0);
  assert.equal(menu.kind, "wa");
  assert.deepEqual(panel.writes, [true], "the dropdown is the one that opened");
});

test("an entry that never arrives leaves the Web Awesome markup in place, and the next open asks again", async () => {
  const { transport: menu, downloads, refreshes } = transport();
  downloads.fail = true;
  const panel = liveMenu("wa");
  menu.drew(panel.menu);
  menu.want(true);
  await settled();
  assert.equal(menu.kind, "wa", "a menu still opens when the download did not");
  assert.deepEqual(panel.writes, [true]);
  assert.equal(refreshes.length, 1, "and the element is asked to draw again, so the markup it keeps is the one on the page");
  menu.want(false);
  menu.want(true);
  await settled();
  assert.equal(downloads.count, 2, "the next open starts the download again");
});

test("HUI's own open is written through to whichever panel is live, once per change", async () => {
  const { transport: menu } = transport();
  const panel = liveMenu("wa");
  menu.drew(panel.menu);
  menu.want(true);
  menu.want(true);
  assert.deepEqual(panel.writes, [true], "a second open writes nothing");
  menu.want(false);
  assert.deepEqual(panel.writes, [true, false]);
  await settled();
  menu.want(true);
  assert.deepEqual(panel.writes, [true, false, true], "the same element opened again, now as the library's menu");
});

test("a menu the library opens before its entry landed is opened once it does, not at page load", async () => {
  const { transport: menu } = transport();
  const before = liveMenu("wa");
  menu.drew(before.menu);
  menu.want(true);
  menu.want(true);
  const library = liveMenu("sdk");
  menu.drew(library.menu);
  await settled();
  menu.drew(liveMenu("sdk").menu);
  assert.deepEqual(before.writes, [true], "Web Awesome held it until the library arrived");
});

test("the library's close is HUI's close, so a view's own state and the panel's agree", () => {
  const { transport: menu } = transport();
  const panel = liveMenu("wa");
  menu.drew(panel.menu);
  menu.want(true);
  panel.close();
  assert.deepEqual(menu.heard("openchange", { value: false }), { type: "wa-hide" });
  assert.equal(menu.open, false);
  menu.want(false);
  assert.deepEqual(panel.writes, [true], "and nothing writes a close the menu already made");
});

test("all five Web Awesome events are re-reported with the row behind a choice", () => {
  const { transport: menu } = transport();
  const edit: MenuItemHost = { value: "edit" };
  const archive: MenuItemHost = { value: "archive" };
  menu.hosts([edit, archive]);
  assert.deepEqual(menu.heard("wa-show"), { type: "wa-show" });
  assert.deepEqual(menu.heard("wa-after-show"), { type: "wa-after-show" });
  assert.deepEqual(menu.heard("wa-hide"), { type: "wa-hide" });
  assert.deepEqual(menu.heard("wa-after-hide"), { type: "wa-after-hide" });
  assert.deepEqual(menu.heard("wa-select", { item: { value: "archive" } }), { type: "wa-select", detail: { item: archive } });
  assert.equal(menu.heard("wa-select", { item: { value: "delete" } }), undefined, "a value no row reports is no choice HUI made");
});

test("the library's three events are the same five, and a choice carries the host row its value names", () => {
  const { transport: menu } = transport();
  const rename: MenuItemHost = { value: "rename" };
  menu.hosts([rename]);
  assert.deepEqual(menu.heard("openchange", { value: true }), { type: "wa-show" });
  assert.equal(menu.open, true);
  assert.deepEqual(menu.heard("openchangecomplete", { value: true }), { type: "wa-after-show" });
  assert.deepEqual(menu.heard("action", { value: "rename" }), { type: "wa-select", detail: { item: rename } });
  assert.deepEqual(menu.heard("openchange", { value: false }), { type: "wa-hide" });
  assert.deepEqual(menu.heard("openchangecomplete", { value: false }), { type: "wa-after-hide" });
  assert.equal(menu.open, false);
  assert.equal(menu.heard("payloadchange", {}), undefined, "an event HUI has no use for is not reported");
});

test("a menu that lists its rows again reports only the rows it has", () => {
  const { transport: menu } = transport();
  const first: MenuItemHost = { value: "edit" };
  menu.hosts([first]);
  menu.hosts([{ value: "hide" }]);
  assert.equal(menu.heard("action", { value: "edit" }), undefined);
  assert.deepEqual(menu.heard("action", { value: "hide" })?.detail?.item, { value: "hide" });
});


test("a submenu the library placed past an edge is shifted back inside the viewport", () => {
  const viewport = { width: 390, height: 844 };
  // The Icon panel on a phone: placed to the right of a row that already reaches x=292, so its 224px run past the edge.
  assert.deepEqual(submenuShift({ left: 279, right: 503, top: 667, bottom: 817 }, viewport), { x: -121, y: 0 });
  // A panel that fits is left where the library put it.
  assert.deepEqual(submenuShift({ left: 100, right: 324, top: 300, bottom: 450 }, viewport), { x: 0, y: 0 });
  // A panel off the left or the bottom moves the other way.
  assert.deepEqual(submenuShift({ left: -20, right: 204, top: 900, bottom: 1020 }, viewport), { x: 28, y: -184 });
});
