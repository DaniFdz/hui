/**
 * `<hui-tabs>`: one tab strip for its caller, drawn with HUI's own buttons and, once the UI SDK's tabs entry has loaded
 * and the browser is above the floor in `support.ts`, with `<ui-tabs>`, `<ui-tabs-list>` and `<ui-tabs-tab>`.
 *
 * The caller owns the selection: `value` names the selected tab, `tabs` is the strip in display order, and every press,
 * arrow, Home, End, Enter or Space reports `hui-tab-select` with the tab it picked — this element selects nothing itself.
 * Each tab hands over the classes, id, tooltip, shortcut, close button and drag handlers its surface draws them with, so
 * the surface's stylesheet paints the same box on either path. The fallback is HUI's own roving-tabindex strip, the one
 * the surfaces drew before the library; the library owns the roles, the ids, the tabindex and the keys once it is there.
 *
 * The host is the strip: it keeps the caller's class (`hui-pane-tabs`, `work-pane__tabs`) and, in the fallback, the
 * `tablist` role and the accessible name, which `ui-tabs-list` carries instead once the library draws. `ui-tabs` and
 * `ui-tabs-list` add no box of their own (`styles/ui-sdk-controls.css`), so a tab's `boxClass` lays out as it always did.
 *
 * `rootId` names the library's root for a panel drawn outside this strip — the Work pane's views — which reaches it with
 * `for`; a panel inside the strip needs nothing.
 *
 * The download waits until the strip is first seen (first-view.ts), and only `loader.ts` imports the library.
 */
import { LitElement, html, nothing } from "lit";
import { Directive, PartType, directive, type ElementPart, type PartInfo } from "lit/directive.js";
import { icons } from "../../lib/icons.ts";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadTabs } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** One tab of the strip: what it says, and every hook the surface it belongs to draws it with. */
export type HuiTab = {
  value: string;
  /** The tab's own text, or the template a surface adds a count beside: the Dashboard's Work tab says how many
   * decisions wait on the operator. */
  label: unknown;
  /** The surface's own icon: a template, or `nothing`. */
  icon?: unknown;
  /** The tab box's class, which carries the surface's selected state (`hui-pane-tab--active`). */
  boxClass?: string;
  /** The surface's handle on the tab box: `data-tab-pane`, `data-key`. */
  boxAttributes?: Record<string, string>;
  /** The class of the control that selects the tab. */
  buttonClass?: string;
  /** Its id, when something points at it. */
  buttonId?: string;
  /** The panel this tab opens, for the fallback: the library writes `aria-controls` itself once it is there. */
  controls?: string;
  /** HUI's tooltip, on the select control. */
  tooltip?: string;
  /** `aria-keyshortcuts` on the select control: the surface's action keys, which this element does not answer. */
  shortcut?: string;
  /** The close button's accessible name. No close button without `onClose`. */
  closeLabel?: string;
  /** The label span's class, so the surface's own stylesheet still finds it. */
  labelClass?: string;
  /** The close button's class. */
  closeClass?: string;
  draggable?: boolean;
  onClose?: (value: string) => void;
  onDragStart?: (event: DragEvent, value: string) => void;
  onDragOver?: (event: DragEvent, value: string) => void;
  onDrop?: (event: DragEvent, value: string) => void;
  onDragEnd?: (value: string) => void;
};

/** The attributes a tab box carries, as this element last wrote them, so a name a tab no longer holds is removed. */
export type TabAttributeState = Map<string, string>;

/**
 * Writes a tab's own attributes on its box: the map is the whole set, so a name it leaves out is dropped. A value that is
 * already there is left alone, the same rule a plain Lit binding follows.
 */
export function applyTabAttributes(element: Element, attributes: Readonly<Record<string, string>>, previous: TabAttributeState = new Map()): TabAttributeState {
  for (const name of previous.keys()) if (!(name in attributes)) element.removeAttribute(name);
  const next: TabAttributeState = new Map();
  for (const [name, value] of Object.entries(attributes)) {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    next.set(name, value);
  }
  return next;
}

/** The tab box's attributes, which are a map rather than a fixed set of bindings: an element position, not an attribute's. */
class TabAttributesDirective extends Directive {
  #written: TabAttributeState = new Map();

  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.ELEMENT) throw new Error("A tab's box attributes belong in an element position.");
  }

  override render(_attributes: Readonly<Record<string, string>> | undefined): typeof nothing {
    return nothing;
  }

  override update(part: ElementPart, [attributes]: [Readonly<Record<string, string>> | undefined]): typeof nothing {
    this.#written = applyTabAttributes(part.element, attributes ?? {}, this.#written);
    return nothing;
  }
}

const tabAttributes = directive(TabAttributesDirective);

export class HuiTabs extends LitElement {
  /** No decorators: this module also loads in Node tests (see `src/components/ui-sdk/date-range.ts`). */
  static override properties = {
    // The accessible name is the caller's `aria-label`, which is what the fallback's tablist wears; the library's list
    // wears it as an ordinary label once the library draws.
    label: { attribute: "aria-label" },
    value: {},
    tabs: { attribute: false },
    rootId: { attribute: "root-id" },
    upgraded: { state: true },
  };
  declare label: string;
  declare value: string;
  declare tabs: readonly HuiTab[];
  /** The id the library's root takes, for a panel outside the strip to name with `for`; unset, the library picks one. */
  declare rootId: string;
  /** True once the library's elements are registered, so this render is the library's. */
  declare private upgraded: boolean;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded strip. */
  #connected = false;
  /** The wait for this strip to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;
  /** The tab a key of ours picked: the focus follows it once the caller has drawn that selection. */
  #focusValue: string | undefined;

  constructor() {
    super();
    this.label = "";
    this.value = "";
    this.tabs = [];
    this.rootId = "";
    this.upgraded = false;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    // Nothing is downloaded for a strip nobody can see yet: a closed pane's strip upgrades when it opens.
    if (!this.upgraded) this.#view = onFirstView(this, () => void this.#upgrade());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.#view?.stop();
    this.#view = undefined;
  }

  /**
   * Replaces HUI's strip with the library's once its entry is registered. The tab the operator was on is read before the
   * swap and given back after it: the button they were in is replaced by the library's own.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkControls()) return;
    this.#starting = true;
    try {
      await loadTabs();
      // The strip may have left the page, or another connect may have upgraded it, while the entry downloaded.
      if (!this.#connected || this.upgraded) return;
      this.#focusValue = this.#focusedValue();
      this.upgraded = true;
      // The library writes its own roles in a queued microtask after its parts join, so the tab the operator was on can
      // only be found once that flush has run: give the focus back on the next turn, not inside this one.
      await this.updateComplete;
      await Promise.resolve();
      this.#restoreFocus();
    } catch {
      // The entry did not load: HUI's strip is still the strip. Only a reload retries a failed import (see loader.ts).
    } finally {
      this.#starting = false;
    }
  }

  /** Which tab's control holds the focus, if either does: read before the swap, so it can be given back after it. */
  #focusedValue(): string | undefined {
    const active = this.ownerDocument?.activeElement;
    if (!active) return undefined;
    const index = this.#controls().findIndex((control) => control === active);
    return index < 0 ? undefined : this.tabs[index]?.value;
  }

  /** The controls that select a tab, in strip order, on either path. */
  #controls(): HTMLElement[] {
    return [...this.querySelectorAll<HTMLElement>('[role="tab"]')];
  }

  /**
   * Focuses a tab once this strip has drawn it: the one named, or the roving stop (the selected tab, else the first). A
   * surface that shows another tab after a key press calls this when the render it caused has happened. Not `focus()`,
   * which the platform owns.
   */
  async focusTab(value?: string): Promise<void> {
    await this.updateComplete;
    if (!this.isConnected) return;
    const controls = this.#controls();
    const index = value === undefined ? -1 : this.tabs.findIndex((tab) => tab.value === value);
    const named = index < 0 ? undefined : controls[index];
    if (named) {
      named.focus({ preventScroll: true });
      return;
    }
    const root = this.querySelector<(HTMLElement & { api?: { focus?: () => void } })>("ui-tabs");
    if (root?.api?.focus) {
      root.api.focus();
      return;
    }
    const stop = controls.find((control) => control.getAttribute("tabindex") === "0");
    (stop ?? controls[0])?.focus({ preventScroll: true });
  }

  /** Reports the tab the operator picked. The caller owns `value`, so this only says which one it was. */
  #select(value: string): void {
    this.dispatchEvent(new CustomEvent<{ value: string }>("hui-tab-select", { detail: { value }, bubbles: true, composed: true }));
  }

  /** The library's own selection, forwarded: a write of ours is quiet, so this one is the operator's. */
  #valueChange = (event: Event): void => {
    const value = (event as CustomEvent<{ value?: string | null }>).detail?.value;
    if (typeof value === "string") this.#select(value);
  };

  /**
   * A key on one of the fallback's tabs: arrows and Home/End move the selection with the focus, Enter and Space pick the
   * tab they are on. A chord belongs to the surface (the Work pane reorders with Alt+Shift+Arrow and closes with
   * Delete), exactly as the library leaves it, and a press something else answered is not this strip's.
   */
  #keydown(event: KeyboardEvent, index: number): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const count = this.tabs.length;
    const next = event.key === "ArrowRight" && count ? this.tabs[(index + 1) % count]
      : event.key === "ArrowLeft" && count ? this.tabs[(index - 1 + count) % count]
        : event.key === "Home" ? this.tabs[0]
          : event.key === "End" ? this.tabs[count - 1]
            : event.key === "Enter" || event.key === " " ? this.tabs[index]
              : undefined;
    if (!next) return;
    event.preventDefault();
    this.#focusValue = next.value;
    this.#select(next.value);
  }

  /** The tab that holds the fallback's tab stop: the selected one, or the first while nothing is selected. */
  #stop(): number {
    const selected = this.tabs.findIndex((tab) => tab.value === this.value);
    return selected >= 0 ? selected : this.tabs.length ? 0 : -1;
  }

  /** The close button, when the tab has one: never a tab stop, and a press on it closes instead of selecting. */
  #close(tab: HuiTab) {
    if (!tab.onClose) return nothing;
    return html`<button type="button" class=${tab.closeClass ?? nothing} tabindex="-1" aria-label=${tab.closeLabel ?? nothing}
      data-hui-tooltip="Close tab"
      @click=${(event: Event) => { event.stopPropagation(); tab.onClose?.(tab.value); }}>${icons.close}</button>`;
  }

  /** HUI's own strip: one box per tab, a roving tab stop, and every control the tab's surface hands over. */
  #fallback() {
    const stop = this.#stop();
    return html`${this.tabs.map((tab, index) => html`<div class=${tab.boxClass ?? nothing} ${tabAttributes(tab.boxAttributes)}
      draggable=${tab.draggable ? "true" : nothing}
      @dragstart=${tab.draggable ? (event: DragEvent) => tab.onDragStart?.(event, tab.value) : nothing}
      @dragover=${tab.draggable ? (event: DragEvent) => tab.onDragOver?.(event, tab.value) : nothing}
      @drop=${tab.draggable ? (event: DragEvent) => tab.onDrop?.(event, tab.value) : nothing}
      @dragend=${tab.draggable ? () => tab.onDragEnd?.(tab.value) : nothing}
    ><button type="button" class=${tab.buttonClass ?? nothing} id=${tab.buttonId ?? nothing} role="tab"
        aria-selected=${String(tab.value === this.value)} tabindex=${index === stop ? "0" : "-1"}
        aria-controls=${tab.controls ?? nothing} aria-keyshortcuts=${tab.shortcut ?? nothing}
        data-hui-tooltip=${tab.tooltip ?? nothing}
        @click=${() => this.#select(tab.value)}
        @keydown=${(event: KeyboardEvent) => this.#keydown(event, index)}
      >${tab.icon ?? nothing}<span class=${tab.labelClass ?? nothing}>${tab.label}</span></button>${this.#close(tab)}</div>`)}`;
  }

  /** The library's strip: it owns the roles, the ids, the tab stop and the keys, so this only draws its parts. */
  #sdk() {
    return html`<ui-tabs id=${this.rootId || nothing} .value=${this.value} activation="automatic" @valuechange=${this.#valueChange}>
      <ui-tabs-list aria-label=${this.label || nothing}>${this.tabs.map((tab) => html`<ui-tabs-tab value=${tab.value}
        class=${tab.boxClass ?? nothing} ${tabAttributes(tab.boxAttributes)}
        draggable=${tab.draggable ? "true" : nothing}
        @dragstart=${tab.draggable ? (event: DragEvent) => tab.onDragStart?.(event, tab.value) : nothing}
        @dragover=${tab.draggable ? (event: DragEvent) => tab.onDragOver?.(event, tab.value) : nothing}
        @drop=${tab.draggable ? (event: DragEvent) => tab.onDrop?.(event, tab.value) : nothing}
        @dragend=${tab.draggable ? () => tab.onDragEnd?.(tab.value) : nothing}
      ><button type="button" class=${tab.buttonClass ?? nothing} id=${tab.buttonId ?? nothing}
        data-hui-tooltip=${tab.tooltip ?? nothing} aria-keyshortcuts=${tab.shortcut ?? nothing}
      >${tab.icon ?? nothing}<span class=${tab.labelClass ?? nothing}>${tab.label}</span></button>${this.#close(tab)}</ui-tabs-tab>`)}</ui-tabs-list>
    </ui-tabs>`;
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#fallback();
  }

  override updated() {
    this.#syncRole();
    // The fallback's own render restores the focus here; an upgrade restores it after the library has drawn (see #upgrade).
    if (this.upgraded) return;
    this.#restoreFocus();
  }

  /** Gives the tab the operator was on its focus back, once the path that drew it has a control to focus. */
  #restoreFocus(): void {
    const value = this.#focusValue;
    this.#focusValue = undefined;
    if (value === undefined || value !== this.value) return;
    const index = this.tabs.findIndex((tab) => tab.value === value);
    this.#controls()[index]?.focus({ preventScroll: true });
  }

  /** The strip's role: the fallback's boxes are a tablist like the surface's own was, and the library's list is one. */
  #syncRole(): void {
    if (this.upgraded) {
      if (this.getAttribute("role") === "tablist") this.removeAttribute("role");
    } else if (this.getAttribute("role") !== "tablist") {
      this.setAttribute("role", "tablist");
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-tabs")) customElements.define("hui-tabs", HuiTabs);
