/**
 * `<hui-menu>` and `<hui-menu-item>`: the menu seam HUI's own markup sits on, and the eight menus without submenus that
 * draw it (the terminal's, the Work pane's, a bot roster row's, the bot header's, the board's and a card's, a routine's,
 * the sidebar's Filter & sort, and a suggestion's two). A view draws one markup either way — a `slot="trigger"` button
 * and one `<hui-menu-item>` per row — and this seam draws the menu underneath it.
 *
 * Below the overlay floor in `support.ts` it draws the Web Awesome markup those views drew themselves until now: an inner
 * `<wa-dropdown>` carrying the host's `class`, `placement`, `distance`, `aria-label` and `open`, with each host's children
 * moved into one `<wa-dropdown-item>` that mirrors the host's `class`, `value`, `disabled`, `type`, `aria-*` and
 * `checked` property. That is the markup the pinned reference stylesheet selects, so
 * `styles/openclaw-reference/session-menu.css` keeps drawing the box it always has.
 *
 * Above the floor the same children move into the library's `<ui-menu>`: the view's trigger inside `<ui-menu-trigger>`, and
 * one `<ui-menu-item>` per host inside `<ui-menu-content>`, whose `side`/`align` and `sideOffset` come from the host's Web
 * Awesome placement and distance. The entry is downloaded the moment a menu first opens (`loader.ts`), never at page load,
 * and a download that fails leaves the Web Awesome markup in place instead of leaving nothing: an offline first visit
 * still opens a menu.
 *
 * The host keeps the API those views were written against. `open` is the view's to set and the live menu's to report —
 * Escape, an outside press and a selection all close it — and the five events a `wa-dropdown` fires reach the view from
 * `hui-menu` with `detail.item` set to the `<hui-menu-item>` host the operator chose, so every existing handler keeps
 * working unchanged. The menu's accessible name is the host's `aria-label`, else the trigger's, written onto the live
 * menu: the reference's `labelDropdown` reached into Web Awesome's shadow DOM and cannot reach the library's top layer, so
 * it stays where it is and does nothing here.
 *
 * `Node` and jsdom are below the floor and take the Web Awesome path, so a test reads that markup without the library. The
 * transport is exported the way `dialog.ts` exports its own, so a test hands it a floor and a download and stands the
 * library's path up without importing it.
 */
import { LitElement, html, nothing, type TemplateResult } from "lit";

import { loadMenu } from "./loader.ts";
import { supportsUiSdkOverlays } from "./support.ts";

/** Which menu a menu draws: the library's `<ui-menu>` above the overlay floor, Web Awesome's `<wa-dropdown>` below it. */
export type MenuKind = "wa" | "sdk";

/** The five events HUI's views listen for, on either path. */
export type MenuSignalName = "wa-show" | "wa-hide" | "wa-after-show" | "wa-after-hide" | "wa-select";

/** One host a choice came from: a `<hui-menu-item>` reads `value` off its attribute, as a `wa-dropdown-item` did. */
export type MenuItemHost = { readonly value: string | undefined };

/** HUI's own event for what the live menu did, with the host behind a choice. */
export type MenuSignal = { type: MenuSignalName; detail?: { item: MenuItemHost } };

/** Where the panel goes relative to its trigger: the library's two words for one Web Awesome placement. */
export type MenuSide = { side: "top" | "bottom" | "left" | "right"; align: "start" | "end" };

const COMMENT_NODE = 8;
const ELEMENT_NODE = 1;
/** The text a marker comment carries; nothing else reads HUI's own comments. */
const MARKER = "hui-menu";

/**
 * A Web Awesome placement as the library asks for it: `bottom-end` is the bottom edge aligned to the trigger's end. A
 * placement that names no side the library has — a custom value, an empty string — asks for nothing, and the library
 * places the panel itself.
 */
export function menuPlacement(placement: string | null | undefined): MenuSide | undefined {
  const [side, align = "start"] = (placement ?? "").split("-");
  if (side !== "top" && side !== "bottom" && side !== "left" && side !== "right") return undefined;
  if (align !== "start" && align !== "end") return undefined;
  return { side, align };
}

/** The library's own word for the two placement settings and the gap. */
export type MenuPlacementAttributes = {
  side?: MenuSide["side"];
  align?: MenuSide["align"];
  sideoffset: number;
};

/**
 * The distance a Web Awesome placement asks for, in the library's words: `distance` is the gap between the trigger and
 * the panel on both paths, and a menu that names none keeps Web Awesome's own zero instead of the library's default of
 * four, so a menu that upgrades never moves.
 */
export function menuPlacementAttributes(
  placement: string | null | undefined,
  distance: string | null | undefined,
): MenuPlacementAttributes {
  const side = menuPlacement(placement);
  const gap = Number(distance ?? 0);
  return {
    ...(side ? { side: side.side, align: side.align } : {}),
    sideoffset: Number.isFinite(gap) ? gap : 0,
  };
}

/** A container `arrange` can order; a real element is one. */
export type MenuContainer = {
  readonly childNodes: ArrayLike<Node>;
  insertBefore(node: Node, at: Node | null): unknown;
  readonly lastChild: ChildNode | null;
};

/**
 * Puts `nodes` in `container` in that order, moving only what is out of place, and drops what the caller no longer wants.
 *
 * It runs on every render of a menu, so it must not rebuild the panel each time: a browser re-slots every child of a
 * popover it removes and re-inserts, and a menu is drawn while the operator is looking at it. A node already at its index
 * is left alone, and only a child past the last wanted one is removed.
 */
export function arrange(container: MenuContainer, nodes: readonly Node[]): void {
  let index = 0;
  for (const node of nodes) {
    if (container.childNodes[index] !== node) container.insertBefore(node, container.childNodes[index] ?? null);
    index += 1;
  }
  while (container.childNodes.length > nodes.length) container.lastChild?.remove();
}

/** What `Relocation.order()` is told: how a child is answered for, and which children are not the wrapper's business. */
export type RelocationOptions = {
  /** The node that stands for a child the wrapper keeps in place (an item host, drawn as the item it mirrors). */
  mirror?: (node: Element) => Node | undefined;
  /** Children neither taken nor mirrored: the panel a menu drew, the trigger a menu placed itself. */
  skip?: (node: Element) => boolean;
};

/**
 * The markers a relocation left in its host: the node each stands for, and the order the host drew them in.
 *
 * A wrapper that moves a view's children has to survive the view re-rendering them: Lit removes a conditional block by
 * clearing the nodes between two of its own markers, which it can no longer find for a node this has moved, so without
 * the markers a row HUI removed would stay in the panel.
 */
export class Relocation {
  readonly #host: Node;
  readonly #markers = new Map<Node, Node>();

  constructor(host: Node) {
    this.#host = host;
  }

  /** The host's children in the order it still shows them, as the wrapper should hold them. */
  order(options: RelocationOptions = {}): Node[] {
    const ordered: Node[] = [];
    for (const node of [...this.#host.childNodes]) {
      if (node.nodeType === COMMENT_NODE) {
        const moved = this.#markers.get(node);
        if (moved) ordered.push(moved);
        continue;
      }
      if (node.nodeType !== ELEMENT_NODE) continue;
      const element = node as Element;
      const mirrored = options.mirror?.(element);
      if (mirrored) {
        ordered.push(mirrored);
        continue;
      }
      if (options.skip?.(element)) continue;
      const marker = this.#host.ownerDocument?.createComment(MARKER);
      if (!marker) continue;
      this.#host.insertBefore(marker, element);
      this.#markers.set(marker, element);
      ordered.push(element);
    }
    this.#forget();
    return ordered;
  }

  /**
   * Hands every node this took back to its host, where its marker stands. A wrapper that is replaced — a download that
   * landed hands the menu from Web Awesome to the library — must not take the children a view drew with it.
   */
  release(): void {
    for (const [marker, node] of this.#markers) {
      if (marker.parentNode === this.#host) {
        this.#host.replaceChild(node, marker);
        continue;
      }
      if (node.parentNode) node.parentNode.removeChild(node);
    }
    this.#markers.clear();
  }

  /** Forgets the markers the host dropped — Lit cleared the block they stood in — with the nodes they stood for. */
  #forget(): void {
    for (const [marker, node] of this.#markers) {
      if (marker.parentNode === this.#host) continue;
      this.#markers.delete(marker);
      if (node.parentNode) node.parentNode.removeChild(node);
    }
  }
}

/** What an inner item carries from its host: the class the pinned stylesheets draw, and the states a view sets on it. */
export type MirroredItem = {
  tag: "wa-dropdown-item" | "ui-menu-item";
  attributes: readonly (readonly [name: string, value: string])[];
  /** `checked` is a property: an attribute would read `checked=""` and show nothing. */
  checked: boolean;
};

/** The host an item is mirrored from; a real element is one. */
export type MirrorSource = {
  getAttribute(name: string): string | null;
  getAttributeNames(): readonly string[];
  readonly checked?: boolean;
};

/**
 * One host as the item its menu draws. Web Awesome's item takes the host's `type` with the rest, which is what keeps a
 * `type="checkbox"` row a checkbox below the floor. The library's item has no checkbox of its own, and HUI's chosen rows
 * carry their own trailing checkmark (`session-menu__check`, which the pinned stylesheet hides Web Awesome's behind), so
 * the state rides along as a property on both and a choice closes the menu on both.
 */
export function mirroredItem(source: MirrorSource, kind: MenuKind): MirroredItem {
  const attributes: (readonly [string, string])[] = [];
  const copy = (...names: string[]) => {
    for (const name of names) {
      const value = source.getAttribute(name);
      if (value !== null) attributes.push([name, value]);
    }
  };
  copy("class", "value", "disabled");
  if (kind === "wa") copy("type");
  for (const name of source.getAttributeNames()) {
    if (name.startsWith("aria-")) attributes.push([name, source.getAttribute(name) ?? ""]);
  }
  return { tag: kind === "wa" ? "wa-dropdown-item" : "ui-menu-item", attributes, checked: Boolean(source.checked) };
}

/** What either panel carries from its host, and the events it reports back. */
export type MenuPanelOptions = {
  /** The host's `class`, so the pinned stylesheet draws the same box on the Web Awesome path. */
  className: string;
  /** The host's `placement`, a Web Awesome word. */
  placement: string | null;
  /** The host's `distance`: the gap to the trigger, in pixels. */
  distance: string | null;
  /** The menu's accessible name: the host's `aria-label`, else its trigger's. */
  label: string | null;
  /** Whether the view asked for the menu, as far as the live menu has caught up. */
  open: boolean;
  /** Web Awesome's own five, and the library's three, forwarded to the host as HUI's own. */
  on: {
    show: (event: Event) => void;
    hide: (event: Event) => void;
    afterShow: (event: Event) => void;
    afterHide: (event: Event) => void;
    select: (event: Event) => void;
    change: (event: Event) => void;
    complete: (event: Event) => void;
    action: (event: Event) => void;
  };
};

/**
 * The panel one menu draws. Both carry the host's `class`, placement, distance and open state, so a view sets the same
 * things on either path. The trigger and the items are moved in by the element that drew the panel, because they are the
 * view's own children and HUI never re-renders what a view put in its markup.
 */
export function menuPanel(kind: MenuKind, options: MenuPanelOptions): TemplateResult {
  const label = options.label ?? nothing;
  if (kind === "wa") {
    return html`<wa-dropdown
      class=${options.className}
      placement=${options.placement ?? nothing}
      distance=${options.distance ?? nothing}
      aria-label=${label}
      .open=${options.open}
      @wa-show=${options.on.show}
      @wa-hide=${options.on.hide}
      @wa-after-show=${options.on.afterShow}
      @wa-after-hide=${options.on.afterHide}
      @wa-select=${options.on.select}
    ></wa-dropdown>`;
  }
  const position = menuPlacementAttributes(options.placement, options.distance);
  return html`<ui-menu
    .open=${options.open}
    @openchange=${options.on.change}
    @openchangecomplete=${options.on.complete}
    @action=${options.on.action}
  >
    <ui-menu-trigger></ui-menu-trigger>
    <ui-menu-content side=${position.side ?? nothing} align=${position.align ?? nothing} side-offset=${position.sideoffset}
      aria-label=${label}></ui-menu-content>
  </ui-menu>`;
}

/**
 * Writes a menu's accessible name onto the live element, and — on the Web Awesome path — onto the shadow menu it holds:
 * Web Awesome names nothing from its host's attribute, and the reference's `labelDropdown` cannot see this host's shadow
 * DOM (a `hui-menu` has none), so the write it used to make is the seam's own.
 */
export function labelMenu(kind: MenuKind, live: LiveMenu, label: string | null): void {
  if (label === null) return;
  if (kind === "sdk") {
    live.content.setAttribute("aria-label", label);
    return;
  }
  live.root.setAttribute("aria-label", label);
  const menu = live.root.shadowRoot?.querySelector('[part="menu"]');
  menu?.setAttribute("aria-label", label);
  menu?.removeAttribute("aria-labelledby");
}

/** The live panel a render drew: the root the menu is, and the element that takes the items. */
export type LiveMenu = {
  kind: MenuKind;
  root: HTMLElement & { open?: boolean };
  /** The element that takes the items: the dropdown itself, or the library's content. */
  content: HTMLElement;
};

/** What a transport is handed, and what a test replaces to stand the library's path up without the library. */
export type MenuTransportOptions = {
  /** Renders the element again, so the panel this path needs reaches the page. */
  refresh: () => void;
  /** The overlay floor, `support.ts`'s own check unless a test stands the library path up in Node. */
  aboveFloor?: () => boolean;
  /** The entry's download, `loader.ts`'s own unless a test stands the library path up in Node. */
  download?: () => Promise<unknown>;
};

/**
 * One menu's two paths and the road between them: which panel it draws, whether it is open, and what one event from a
 * live menu means to HUI. The element above it only draws and moves nodes, so this holds the behaviour a Node test drives
 * without a DOM — and without the library, whose entries are element definitions.
 */
export class MenuTransport {
  readonly #refresh: () => void;
  readonly #aboveFloor: () => boolean;
  readonly #download: () => Promise<unknown>;
  /** The entry's elements are registered, so the library's panel can be drawn. */
  #loaded = false;
  #loading = false;
  /** The entry never arrived: the Web Awesome markup is the menu until the next open asks again. */
  #failed = false;
  /** The menu is open, as the view asked for it or as the live menu reported it. */
  #open = false;
  #live: LiveMenu | undefined;
  /** The hosts the items were mirrored from, by value, so an event that carries one finds the row it stands for. */
  readonly #hosts = new Map<string, MenuItemHost>();

  constructor(options: MenuTransportOptions) {
    this.#refresh = options.refresh;
    this.#aboveFloor = options.aboveFloor ?? supportsUiSdkOverlays;
    this.#download = options.download ?? loadMenu;
  }

  /** The panel this menu draws: Web Awesome's until the library's entry lands, and always when it never does. */
  get kind(): MenuKind {
    return this.#loaded ? "sdk" : "wa";
  }

  /** Whether the menu is open, as the view asked for it or as the live menu reported it. */
  get open(): boolean {
    return this.#open;
  }

  /** Opens or closes the menu from HUI's side, and starts the entry's download the first time one opens. */
  want(open: boolean): void {
    this.#open = open;
    if (open) this.#start();
    else this.#failed = false;
    this.#settle();
  }

  /** The panel this render drew. The one this path uses is opened if the menu asks for it. */
  drew(live: LiveMenu | undefined): void {
    this.#live = live;
    this.#settle();
  }

  /** The hosts this render mirrored, so `wa-select` can hand a view back the row the operator chose. */
  hosts(hosts: readonly MenuItemHost[]): void {
    this.#hosts.clear();
    for (const host of hosts) {
      if (host.value !== undefined) this.#hosts.set(host.value, host);
    }
  }

  /**
   * One event from the live menu as HUI's own: Web Awesome's five on its path, and the library's `openchange`,
   * `openchangecomplete` and `action` on the other, which are the same five. `undefined` for an event HUI does not
   * report, so a listener can stay bound to the panel it was drawn for.
   */
  heard(name: string, detail: { value?: unknown; item?: { value?: string } } = {}): MenuSignal | undefined {
    switch (name) {
      case "wa-show":
        this.#open = true;
        return { type: "wa-show" };
      case "wa-hide":
        this.#open = false;
        return { type: "wa-hide" };
      case "wa-after-show":
        return { type: "wa-after-show" };
      case "wa-after-hide":
        return { type: "wa-after-hide" };
      case "wa-select":
        return this.#selected(detail.item?.value);
      case "openchange":
        this.#open = detail.value === true;
        return { type: this.#open ? "wa-show" : "wa-hide" };
      case "openchangecomplete":
        return { type: detail.value === true ? "wa-after-show" : "wa-after-hide" };
      case "action":
        return this.#selected(typeof detail.value === "string" ? detail.value : undefined);
      default:
        return undefined;
    }
  }

  /** A choice, with the host behind its value: a value no host reports is no choice HUI made. */
  #selected(value: string | undefined): MenuSignal | undefined {
    const item = value === undefined ? undefined : this.#hosts.get(value);
    return item ? { type: "wa-select", detail: { item } } : undefined;
  }

  #settle(): void {
    const live = this.#live;
    if (!live || live.root.open === this.#open) return;
    // Above the floor the panel the view sees is the library's, and its elements must be registered before it opens: the
    // download starts in `want()`, and finishes by rendering again.
    if (live.kind === "sdk" && !this.#loaded) return;
    live.root.open = this.#open;
  }

  /** One download, started when a menu first opens, shared by every render until it lands. */
  #start(): void {
    if (this.#loading || this.#loaded || this.#failed || !this.#aboveFloor()) return;
    this.#loading = true;
    void this.#download().then(() => {
      this.#loading = false;
      this.#loaded = true;
      this.#refresh();
    }, () => {
      // The entry never arrived (an offline first visit, a chunk a deploy renamed): the Web Awesome markup is the menu,
      // so an operator still gets one. Only a reload retries a failed import (see `loader.ts`); the next open asks again.
      this.#loading = false;
      this.#failed = true;
      this.#refresh();
    });
  }
}

/** Whether a node is the trigger a view drew: the one child that is not a row, a label or a separator. */
function isTrigger(node: Node): boolean {
  return node instanceof Element && node.getAttribute("slot") === "trigger";
}

/** The panel this element drew: the root to write to, and where the items go. */
function drawnPanel(host: HTMLElement): LiveMenu | undefined {
  const dropdown = host.querySelector<HTMLElement>(":scope > wa-dropdown");
  if (dropdown) return { kind: "wa", root: dropdown, content: dropdown };
  const menu = host.querySelector<HTMLElement>(":scope > ui-menu");
  const content = menu?.querySelector<HTMLElement>(":scope > ui-menu-content");
  if (!menu || !content) return undefined;
  return { kind: "sdk", root: menu, content };
}

/**
 * `<hui-menu-item>`: one row of a menu, holding the children the view drew for it and drawing no box of its own.
 *
 * Its children live in the item its menu draws — Web Awesome's below the floor, the library's above it — and it keeps
 * nothing else. The host is the row an event reports (`detail.item`) and the row a view sets state on, so `value`,
 * `disabled` and `checked` stay readable where they always were.
 */
export class HuiMenuItem extends LitElement {
  static override properties = {
    value: { type: String },
    disabled: { type: Boolean },
    checked: { type: Boolean, attribute: false },
  };
  /** What a view's handler reads off `detail.item`, and what `getAttribute("value")` still finds on the host. */
  declare value: string | undefined;
  /** Whether the row is disabled, mirrored as the attribute Web Awesome reads and the one the library does. */
  declare disabled: boolean;
  /** Whether the row reads as chosen: HUI's menus show it in their trailing `slot="details"` checkmark. */
  declare checked: boolean;

  /** The item this host's children live in, and which panel it was made for. */
  #inner: { kind: MenuKind; el: HTMLElement & { checked?: boolean } } | undefined;
  /** The attributes this mirrored onto the inner item, so one a view removes is removed there too. */
  #names: readonly string[] = [];
  readonly #children: Relocation;

  constructor() {
    super();
    this.#children = new Relocation(this);
  }

  override createRenderRoot() {
    return this;
  }

  /**
   * The item this host is drawn as, for the panel that is live: its children are moved in, and its attributes and
   * `checked` are mirrored from this host. A panel of the other kind — the download landed — replaces it.
   */
  mirror(kind: MenuKind): HTMLElement {
    if (this.#inner?.kind !== kind) {
      this.#children.release();
      this.#inner = { kind, el: this.ownerDocument.createElement(kind === "wa" ? "wa-dropdown-item" : "ui-menu-item") };
      this.#names = [];
    }
    const inner = this.#inner.el;
    const mirrored = mirroredItem(this, kind);
    const names = mirrored.attributes.map(([name]) => name);
    // The library's item carries its own `role`, `tabindex` and `data-slot`; only what this wrote is this one's to remove.
    for (const name of this.#names) {
      if (!names.includes(name)) inner.removeAttribute(name);
    }
    for (const [name, value] of mirrored.attributes) inner.setAttribute(name, value);
    inner.checked = mirrored.checked;
    this.#names = names;
    arrange(inner, this.#children.order());
    return inner;
  }

  /** A property a view sets on the host reaches no attribute, so the menu is told here. */
  protected override updated(): void {
    this.#announce();
  }

  /** The menu around this row mirrors the whole list, and it is the menu that knows the list. */
  #announce(): void {
    const menu = this.parentElement;
    if (menu instanceof HuiMenu) menu.mirror();
  }
}

/**
 * `<hui-menu>`: renders one of the two panels around the trigger and the rows its caller drew, and offers the contract of
 * a `wa-dropdown` — `open` and the five events — so a view keeps the code it had.
 */
export class HuiMenu extends LitElement {
  static override properties = {
    placement: { type: String },
    distance: { type: String },
    open: { type: Boolean, reflect: true },
  };
  /** The Web Awesome placement the panel sits at, mapped to the library's `side`/`align` above the floor. */
  declare placement: string | undefined;
  /** The gap between the trigger and the panel, in pixels, on either path. */
  declare distance: string | undefined;
  /** Whether the menu is open: the view sets it, and the live menu reports its own closes back into it. */
  declare open: boolean;

  readonly #transport: MenuTransport;
  readonly #children: Relocation;
  /** The trigger a view drew, once it is inside the panel that holds it. */
  #trigger: HTMLElement | undefined;
  /** Reads the menu's rows again after Lit or a view changed them: one added, one removed, one disabled. */
  readonly #observer: MutationObserver | undefined;

  constructor() {
    super();
    this.#children = new Relocation(this);
    this.#transport = new MenuTransport({ refresh: () => this.requestUpdate() });
    // A view re-renders a menu's rows without touching the menu itself, and a menu a view never opens has no state for Lit
    // to update: the rows and the states they mirror have to be read again when they change.
    this.#observer = typeof MutationObserver === "undefined"
      ? undefined
      : new MutationObserver((records) => {
        const live = this.#panel();
        if (!live || records.some((record) => !live.root.contains(record.target))) this.mirror();
      });
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#observer?.observe(this, { attributes: true, childList: true, subtree: true });
  }

  override disconnectedCallback(): void {
    this.#observer?.disconnect();
    super.disconnectedCallback();
  }

  /**
   * Reads the trigger and the rows onto the panel that is live. The element does it after every render, and a row whose
   * own state changed asks it to.
   */
  mirror(): void {
    const live = this.#panel();
    if (!live) return;
    const hosts: HuiMenuItem[] = [];
    const items = this.#children.order({
      mirror: (element) => {
        if (!(element instanceof HuiMenuItem)) return undefined;
        hosts.push(element);
        return element.mirror(live.kind);
      },
      skip: (element) => element === live.root || isTrigger(element),
    });
    this.#transport.hosts(hosts);
    // A view that renames the menu renames the dropdown the pinned stylesheet draws, without rendering again.
    if (live.kind === "wa" && live.root.getAttribute("class") !== this.className) live.root.setAttribute("class", this.className);
    const trigger = this.#trigger;
    if (live.kind === "wa") {
      arrange(live.root, trigger ? [trigger, ...items] : items);
    } else {
      arrange(live.root.querySelector(":scope > ui-menu-trigger") ?? live.root, trigger ? [trigger] : []);
      arrange(live.content, items);
    }
    labelMenu(live.kind, live, this.#label());
    // Our own writes are not news: a second read would mirror the same rows onto the panel again.
    this.#observer?.takeRecords();
  }

  protected override willUpdate(): void {
    // A menu is closed until something opens it: a Lit boolean property whose attribute was never there reads undefined,
    // which is not a third state a menu has.
    this.#transport.want(this.open === true);
  }

  protected override updated(): void {
    this.#trigger ??= this.#hostTrigger();
    const live = this.#panel();
    if (!live) return;
    // The rows first: a menu the panel opens on a state HUI already had must open with its rows in it, not empty.
    this.mirror();
    this.#transport.drew(live);
  }

  override render(): TemplateResult {
    return menuPanel(this.#transport.kind, {
      className: this.className,
      placement: this.getAttribute("placement"),
      distance: this.getAttribute("distance"),
      label: this.#label(),
      open: this.#transport.open,
      on: {
        show: (event) => this.#heard(event, "wa"),
        hide: (event) => this.#heard(event, "wa"),
        afterShow: (event) => this.#heard(event, "wa"),
        afterHide: (event) => this.#heard(event, "wa"),
        select: (event) => this.#heard(event, "wa"),
        change: (event) => this.#heard(event, "sdk"),
        complete: (event) => this.#heard(event, "sdk"),
        action: (event) => this.#heard(event, "sdk"),
      },
    });
  }

  /** The trigger the view drew: still in the host, or the one this moved into the panel already. */
  #hostTrigger(): HTMLElement | undefined {
    for (const node of this.childNodes) {
      if (isTrigger(node)) return node as HTMLElement;
    }
    return this.querySelector<HTMLElement>(
      ':scope > wa-dropdown > [slot="trigger"], :scope > ui-menu > ui-menu-trigger > [slot="trigger"]',
    ) ?? undefined;
  }

  /** The menu's accessible name: the host's, as `labelDropdown` reads it, else the trigger's. */
  #label(): string | null {
    return this.getAttribute("aria-label") ?? (this.#trigger ?? this.#hostTrigger())?.getAttribute("aria-label") ?? null;
  }

  /** The panel this render drew, when it is the one this menu's path asks for. */
  #panel(): LiveMenu | undefined {
    const live = drawnPanel(this);
    return live?.kind === this.#transport.kind ? live : undefined;
  }

  /**
   * One event from the live menu. HUI re-reports it from its own element, so a view's handler reads `currentTarget` as the
   * host and `detail.item` as the row it drew; the panel's own event never reaches the view, so nothing runs twice. A
   * panel that is no longer the one this menu draws — a close the replaced dropdown reports while the library's opens —
   * is not news either.
   */
  #heard(event: Event, kind: MenuKind): void {
    if (event.target === this || kind !== this.#transport.kind) return;
    const detail = (event as CustomEvent<{ value?: unknown; item?: { value?: string } }>).detail ?? {};
    const signal = this.#transport.heard(event.type, detail);
    event.stopPropagation();
    if (!signal) return;
    if (this.open !== this.#transport.open) this.open = this.#transport.open;
    this.dispatchEvent(new CustomEvent(signal.type, { detail: signal.detail, bubbles: true, composed: true }));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-menu": HuiMenu;
    "hui-menu-item": HuiMenuItem;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-menu")) {
  customElements.define("hui-menu", HuiMenu);
  customElements.define("hui-menu-item", HuiMenuItem);
}
