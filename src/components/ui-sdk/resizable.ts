/**
 * `<hui-resizable-divider>`: the split workspace's divider, drawn with HUI's own `<resizable-divider>` and, once the UI
 * SDK's resizable entry has loaded, with `<ui-resizable>`, two panels that draw nothing and the library's handle over the
 * same geometry.
 *
 * The contract is the one `<resizable-divider>` had: `splitRatio`, `minRatio`, `maxRatio`, `resizeExtent`, `orientation`
 * (the divider's own, never the group's) and `label`; the `resize` and `resize-end` events with `detail.splitRatio`; and a
 * `focus()` that reaches whichever path takes the keys. The pane layout and the ratio's persistence stay HUI's
 * (`lib/session/pane-geometry.ts`, `hui-app.ts`): this element only reports what the operator did, in the same events.
 *
 * The group is a proxy. HUI's panes stay where they are and the host is the divider's own six-pixel rectangle from
 * `styles/app.css`; the group spans the pair — `left: -before - 4px`, `width: extent + 14px` — with its panels sized from
 * the split so the drag crosses the same pixels HUI's layout does. It takes no pointer events but its handle's fourteen
 * pixels, today's six plus the four either side that the fallback's `:host::before` gave it; a coarse pointer gets the
 * library's own 24-pixel band. Only `styles/ui-sdk-controls.css` sizes the library's parts.
 *
 * `beforePaneId` names the pane before the divider in the caller's layout, and the handle's `aria-controls` is that pane's
 * element while the page holds it, never the measurement panel the library points it at and never an id that is not in the
 * page. The library rewrites the attribute whenever its layout changes, so this element puts it right after every write
 * and observes the attribute for the next one.
 *
 * It upgrades only above the floor in `support.ts` and only once it is first seen (`first-view.ts`), never while a pointer
 * is down, so a drag in progress is never swapped out from under the pointer; a failed download leaves HUI's divider as
 * the divider and only a reload retries the import (see `loader.ts`).
 */
import { LitElement, html, nothing } from "lit";
import "../resizable-divider.ts";
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadResizable } from "./loader.ts";
import { supportsUiSdkResizable } from "./support.ts";

/** What either path reports: the before pane's share of the pair. */
export type DividerResize = { splitRatio: number };
/** What the library reports; its layout is `unknown` until this control narrows it. */
type LayoutDetail = { value?: unknown; reason?: unknown };

/** The library's root, as much as HUI reads of it: the layout it was last given. */
type UiResizableRoot = HTMLElement & { layout?: number[] };

/** How differently the page may hold a ratio before the group is told again, in percentage points. */
const LAYOUT_EPSILON = 0.01;

/** A pixel length the library parses back: rounded so a split of a third is not a hundred digits of float noise. */
const px = (value: number): string => `${Math.round(value * 1000) / 1000}px`;

/** A share in percent, the unit the library's panel bounds are written in. */
const percent = (share: number): string => `${Math.round(share * 1e6) / 1e4}%`;

/** The page's element for a pane: what the handle's `aria-controls` names. */
export const paneElementId = (paneId: string): string => `hui-pane-${paneId}`;

/**
 * The handle's `aria-controls` for the pane before a divider: that pane's element id while the page holds it, and nothing
 * when it does not, so the attribute is neither dangling nor pointed at a measurement panel. `exists` is the page's own
 * lookup, which a test hands its own answer to.
 */
export function dividerControls(beforePaneId: string | undefined, exists: (id: string) => boolean): string | undefined {
  if (!beforePaneId) return undefined;
  const id = paneElementId(beforePaneId);
  return exists(id) ? id : undefined;
}

/**
 * The ratio the library's layout reports: its first panel's share in percent, narrowed to the range the caller gave the
 * divider, or nothing for an array this divider is not.
 */
export function dividerRatio(value: unknown, minRatio: number, maxRatio: number): number | undefined {
  if (!Array.isArray(value) || typeof value[0] !== "number" || !Number.isFinite(value[0])) return undefined;
  return Math.min(maxRatio, Math.max(minRatio, value[0] / 100));
}

/** One id per divider instance, naming its two measurement panels for the library's layout. */
let dividerSequence = 0;

export class HuiResizableDivider extends LitElement {
  /** No decorators: this module also loads in Node tests (see `resizable.test.ts`). */
  static override properties = {
    splitRatio: { type: Number },
    minRatio: { type: Number },
    maxRatio: { type: Number },
    resizeExtent: { type: Number },
    orientation: { reflect: true },
    label: {},
    beforePaneId: { attribute: "before-pane" },
    upgraded: { state: true },
  };
  /** The before pane's share of the pair, 0..1. */
  declare splitRatio: number;
  /** How far the divider may move so neither side drops below its minimum. */
  declare minRatio: number;
  declare maxRatio: number;
  /** Both panes together in pixels: what a drag moves across, which the caller's layout owns. */
  declare resizeExtent: number | undefined;
  /** The divider's own orientation, as `<resizable-divider>` means it. */
  declare orientation: "vertical" | "horizontal";
  /** The separator's accessible name. */
  declare label: string;
  /** The pane the handle controls: its cell is `#hui-pane-<id>` in the caller's layout. */
  declare beforePaneId: string | undefined;
  /** True once the library's elements are registered, so this render is the group. */
  declare private upgraded: boolean;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  #starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded control. */
  #connected = false;
  /** The wait for this divider to be on screen, dropped when it leaves the page. */
  #view: FirstView | undefined;
  /** How many pointers are down on this divider: an upgrade never replaces the path a finger is dragging. */
  #pointers = 0;
  /** True when the first view arrived mid-drag: the upgrade runs once the last pointer lifts. */
  #deferred = false;
  /** The focus the swap drops, put back once the library's handle joins the tab order. */
  #refocus = false;
  /** The library's handle whose `aria-controls` is kept on the caller's pane. */
  #handle: HTMLElement | undefined;
  #observer: MutationObserver | undefined;
  /** This divider's own panel ids, stable for its lifetime so the library's layout keeps its keys. */
  readonly #key = `hui-divider-${++dividerSequence}`;

  constructor() {
    super();
    this.splitRatio = 0.5;
    this.minRatio = 0.15;
    this.maxRatio = 0.85;
    this.resizeExtent = undefined;
    this.orientation = "vertical";
    this.label = "Resize";
    this.beforePaneId = undefined;
    this.upgraded = false;
  }

  override createRenderRoot() {
    return this;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#connected = true;
    this.addEventListener("pointerdown", this.#pointerDown);
    const view = this.ownerDocument?.defaultView;
    view?.addEventListener("pointerup", this.#pointerUp);
    view?.addEventListener("pointercancel", this.#pointerUp);
    // Nothing is downloaded for a divider nobody can see yet, and a divider drawn mid-drag waits for the lift.
    if (!this.upgraded) this.#view = onFirstView(this, () => this.#requestUpgrade());
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#connected = false;
    this.#refocus = false;
    this.#deferred = false;
    this.#pointers = 0;
    this.#view?.stop();
    this.#view = undefined;
    this.removeEventListener("pointerdown", this.#pointerDown);
    const view = this.ownerDocument?.defaultView;
    view?.removeEventListener("pointerup", this.#pointerUp);
    view?.removeEventListener("pointercancel", this.#pointerUp);
    this.#stopObserving();
  }

  /** No new render path while a pointer is down: the deferred upgrade runs when the last one lifts. */
  #pointerDown = () => {
    this.#pointers += 1;
  };

  #pointerUp = () => {
    this.#pointers = Math.max(0, this.#pointers - 1);
    if (this.#pointers > 0 || !this.#deferred) return;
    // The upgrade clears the flag once it actually swaps; a download still in flight picks the lift up in its `finally`.
    void this.#upgrade();
  };

  #requestUpgrade(): void {
    this.#view = undefined;
    if (this.#pointers > 0) {
      this.#deferred = true;
      return;
    }
    void this.#upgrade();
  }

  /**
   * Replaces HUI's divider with the library's group once its entry is registered. The focus is read before the swap and
   * put on the handle once it is focusable, so a keyboard operator who reached the divider keeps it across the swap; a
   * focus read after the render would find the fallback already gone.
   */
  async #upgrade(): Promise<void> {
    if (this.#starting || this.upgraded || !supportsUiSdkResizable()) return;
    this.#starting = true;
    try {
      await loadResizable();
      if (!this.#connected || this.upgraded) return;
      // A pointer that went down while the entry downloaded owns the fallback's drag: the swap waits for the lift.
      if (this.#pointers > 0) {
        this.#deferred = true;
        return;
      }
      this.#deferred = false;
      this.#refocus = this.#holdsFocus();
      this.upgraded = true;
      await this.updateComplete;
      if (!this.#connected) return;
      // The handle joins the tab order once the library has measured its panels; the observer puts the focus on it then.
      this.#focusWhenReady();
    } catch {
      // The entry did not load: HUI's divider is still the divider. Only a reload retries a failed import (loader.ts).
      this.#deferred = false;
    } finally {
      this.#starting = false;
      // The lift may have come while the download was still in flight; nothing else knows the entry has landed now.
      if (this.#connected && !this.upgraded && this.#deferred && this.#pointers === 0) void this.#upgrade();
    }
  }

  /** Whether the focus a swap would drop is inside this control. */
  #holdsFocus(): boolean {
    const active = this.ownerDocument?.activeElement;
    return Boolean(active) && active !== this && this.contains(active);
  }

  /** Moves focus to the separator, as calling `focus()` on `<resizable-divider>` did. */
  override focus(options?: FocusOptions): void {
    this.#separator()?.focus(options);
  }

  /** The element that takes the keys in whichever control is drawn. */
  #separator(): HTMLElement | undefined {
    return (this.upgraded ? this.querySelector<HTMLElement>("ui-resizable-handle") : this.querySelector<HTMLElement>("resizable-divider")) ?? undefined;
  }

  /** Puts the dropped focus on the handle, now or as soon as the library makes it focusable. */
  #focusWhenReady(): void {
    const handle = this.querySelector<HTMLElement>("ui-resizable-handle");
    if (!this.#refocus || !handle || handle.tabIndex < 0) return;
    this.#refocus = false;
    handle.focus({ preventScroll: true });
  }

  /** The pane before this divider, as the page names it. */
  #controls(): string | undefined {
    const document = this.ownerDocument;
    return dividerControls(this.beforePaneId, (id) => Boolean(document?.getElementById(id)));
  }

  /** Writes the handle's `aria-controls` from the page as it is now, so the library's panel id never stays. */
  #syncControls(): void {
    const handle = this.#handle;
    if (!handle || !handle.isConnected) return;
    const wanted = this.#controls();
    const current = handle.getAttribute("aria-controls");
    if (wanted === undefined) {
      if (current !== null) handle.removeAttribute("aria-controls");
    } else if (current !== wanted) {
      handle.setAttribute("aria-controls", wanted);
    }
    this.#focusWhenReady();
  }

  /** Watches the handle the library keeps rewriting, and the tab stop it adds once its panels are measured. */
  #observe(handle: HTMLElement | undefined): void {
    if (handle === this.#handle) {
      this.#syncControls();
      return;
    }
    this.#stopObserving();
    this.#handle = handle;
    if (!handle) return;
    const Observer = this.ownerDocument?.defaultView?.MutationObserver;
    if (typeof Observer === "function") {
      this.#observer = new Observer(() => this.#syncControls());
      this.#observer.observe(handle, { attributes: true, attributeFilter: ["aria-controls", "tabindex"] });
    }
    this.#syncControls();
  }

  #stopObserving(): void {
    this.#observer?.disconnect();
    this.#observer = undefined;
    this.#handle = undefined;
  }

  /** The two panes together, and the before pane's share of them: the group's own geometry in pixels. */
  #split(): { extent: number; before: number } {
    const extent = Math.max(0, this.resizeExtent ?? 0);
    const ratio = Math.min(1, Math.max(0, this.splitRatio));
    return { extent, before: ratio * extent };
  }

  /** The host hands its numbers to the sheet that places the group, so the library's own inline `display` survives. */
  #measure(): void {
    const { extent, before } = this.#split();
    const write = (name: string, value: string) => {
      if (this.style.getPropertyValue(name) !== value) this.style.setProperty(name, value);
    };
    write("--hui-divider-before", `${before}px`);
    write("--hui-divider-extent", `${extent}px`);
  }

  /** Tells the group the split HUI's layout holds, unless the pointer is moving it or it already agrees. */
  #tellLayout(): void {
    const root = this.querySelector<UiResizableRoot>("ui-resizable");
    if (!root) return;
    // A drag owns the layout until it ends: writing it back would fight the library's own frame.
    if (this.querySelector("ui-resizable-handle")?.hasAttribute("data-dragging")) return;
    const wanted = Math.min(1, Math.max(0, this.splitRatio)) * 100;
    const current = root.layout;
    if (Array.isArray(current) && typeof current[0] === "number" && Math.abs(current[0] - wanted) <= LAYOUT_EPSILON) return;
    root.layout = [wanted, 100 - wanted];
  }

  protected override updated(): void {
    this.#measure();
    if (!this.upgraded) {
      this.#stopObserving();
      return;
    }
    this.#tellLayout();
    this.#observe(this.querySelector<HTMLElement>("ui-resizable-handle") ?? undefined);
  }

  /** One split reported while it moves: the library's own frame of a drag, a key or a fitted layout. */
  #layoutChange = (event: CustomEvent<LayoutDetail>) => {
    // HUI's own write of the split, and any other imperative change, is already on screen; reporting it back would loop.
    if (event.detail?.reason === "imperative") return;
    const splitRatio = dividerRatio(event.detail?.value, this.minRatio, this.maxRatio);
    if (splitRatio === undefined) return;
    this.#emit("resize", splitRatio);
  };

  /** The interaction ended: persist it, for a drag or a key, never for a layout the page was told to fit. */
  #layoutCommit = (event: CustomEvent<LayoutDetail>) => {
    const reason = event.detail?.reason;
    if (reason !== "drag" && reason !== "step-key") return;
    const splitRatio = dividerRatio(event.detail?.value, this.minRatio, this.maxRatio);
    if (splitRatio === undefined) return;
    this.#emit("resize-end", splitRatio);
  };

  #emit(type: "resize" | "resize-end", splitRatio: number): void {
    this.dispatchEvent(new CustomEvent<DividerResize>(type, { detail: { splitRatio }, bubbles: true, composed: true }));
  }

  /** HUI's divider, below the floor and until the entry loads: one separator, as it always drew it. */
  #fallback() {
    return html`<resizable-divider
      data-testid="pane-divider"
      .splitRatio=${this.splitRatio}
      .minRatio=${this.minRatio}
      .maxRatio=${this.maxRatio}
      .resizeExtent=${this.resizeExtent}
      .orientation=${this.orientation}
      label=${this.label}
    ></resizable-divider>`;
  }

  /**
   * The same divider as the library's group. The panels' sizes are the split in pixels and their bounds the ratios as
   * percentages, so a drag in the group moves exactly the pixels HUI's layout moves; a panel names its share for the
   * library's `aria-controls` and is hidden from the page, which reads the real pane the handle names instead.
   */
  #sdk() {
    const { extent, before } = this.#split();
    const after = Math.max(0, extent - before);
    return html`<ui-resizable
      orientation=${this.orientation === "vertical" ? "horizontal" : "vertical"}
      step="2"
      large-step="5"
      @layoutchange=${this.#layoutChange}
      @layoutcommit=${this.#layoutCommit}
    >
      <ui-resizable-panel
        id="${this.#key}-before"
        default-size=${px(before)}
        min-size=${percent(this.minRatio)}
        max-size=${percent(this.maxRatio)}
        aria-hidden="true"
      ></ui-resizable-panel>
      <ui-resizable-handle data-testid="pane-divider" aria-label=${this.label || nothing}></ui-resizable-handle>
      <ui-resizable-panel
        id="${this.#key}-after"
        default-size=${px(after)}
        min-size=${percent(1 - this.maxRatio)}
        max-size=${percent(1 - this.minRatio)}
        aria-hidden="true"
      ></ui-resizable-panel>
    </ui-resizable>`;
  }

  override render() {
    return this.upgraded ? this.#sdk() : this.#fallback();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-resizable-divider")) customElements.define("hui-resizable-divider", HuiResizableDivider);
