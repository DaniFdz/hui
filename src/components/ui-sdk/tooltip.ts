/**
 * The UI SDK's tooltip surface: one `<ui-tooltip>` provider, created when a tooltip first opens, that places and dismisses
 * every `[data-hui-tooltip]` card HUI shows.
 *
 * HUI keeps the card and the policy; the library keeps the box it is drawn in. `styles/openclaw-shell.css` still draws
 * `.hui-tooltip` byte for byte, and this module still decides when it may appear — hover and focus with the delays HUI has
 * always used, the same pointer-exit grace, and never for a touch pointer. What moves to the library is where the card
 * lands and which dismissals it honours: `ui-tooltip-content` is a top-layer popover the library places against the anchor
 * HUI hands `controller.open({ anchor })`, and Escape or an outside press closes it.
 *
 * A close the library starts is read back from the controller (`isOpen()`), never guessed from a timer: the card the
 * operator sees and HUI's own state cannot disagree, so the next hover opens it again. Leadership of the delays stays
 * here on purpose — the library's own hover/focus features belong to its triggers, and HUI's anchors are plain elements
 * that already have a job, so this drives the controller instead.
 *
 * Only a browser above `supportsUiSdkOverlays()` reaches this module: below it `components/tooltip.ts` installs today's
 * controller, and Node and jsdom take that path, so no test imports the library. Nothing is downloaded until a tooltip
 * actually opens (`loader.ts`), and an entry that never arrives hands every tip back to that same card, so a page never
 * loses its tooltips to a failed chunk.
 */
import { html } from "lit";

import { BadgeHovercardController } from "../badge-hovercard.ts";
import { SESSION_MENU_OPEN_EVENT } from "../openclaw/session-progress-hovercard-target.ts";
import { loadTooltip } from "./loader.ts";

/** Hovering an anchor waits this long, so sweeping a toolbar does not flash a card at every step. */
const OPEN_DELAY_MS = 250;
/** Another tip was up a moment ago: the pointer is sweeping, so the next one appears at once. */
const SWEEP_DELAY_MS = 60;
/** Leaving an anchor, or it losing focus, with nothing else holding the card up. */
const CLOSE_DELAY_MS = 120;
/** Leaving the anchor: time to come back before the card closes. */
const POINTER_EXIT_GRACE_MS = 280;
/** How long after a close the next tip still counts as a sweep. */
const SWEEP_RESET_MS = 300;

/** The card's class, the box `styles/openclaw-shell.css` draws. */
const CARD_CLASS = "hui-tooltip";

/** The library's content element: the top-layer box it shows, places and hides, with HUI's card inside it. */
const CONTENT_TAG = "ui-tooltip-content";
/** The library's provider: one per page, `display: contents` from the library, holding that content. */
const PROVIDER_TAG = "ui-tooltip";

/** What HUI drives, of the library's `PopupController`: its open state, an imperative open and a close. */
type TooltipController = {
  isOpen(): boolean;
  /** Resolves once the tooltip closes, from whichever side; undefined on a controller that has not attached. */
  open(options?: { anchor?: Element; payload?: unknown }): Promise<unknown> | undefined;
  close(): boolean;
};

/** What the `@ui-sdk/web/tooltip` entry exports that HUI uses. */
type TooltipEntry = { createTooltipController: () => TooltipController };

/** `<ui-tooltip>` as far as HUI sets it up: HUI's controller drives it, and its content is the box it places. */
type TooltipProvider = HTMLElement & { controller: TooltipController };

/** The one provider a page gets: its elements, and the controller that opens and closes them. */
type Provider = {
  root: TooltipProvider;
  content: HTMLElement;
  card: HTMLElement;
  controller: TooltipController;
};

/** How many providers this page has made, so the card's id is unique in the document it is drawn in. */
let providers = 0;

/**
 * HUI's tooltip policy over the library's placement: one delegated listener set on the document, one provider created
 * when a tip first opens, and the library's controller called only to show, place and dismiss.
 */
export class UiTooltipOverlay {
  readonly #selector: string;
  #root: Document | null = null;
  /** The page's own window, for its timers and for `pagehide`; null in a document without one. */
  #view: Window | null = null;
  #provider: Provider | null = null;
  /** The first open's download, shared by every open while it is in flight: one entry, one provider. */
  #ready: Promise<Provider | null> | null = null;
  /** The card HUI draws below the overlay floor, installed only if the entry never arrives. */
  #legacy: BadgeHovercardController<string> | null = null;
  /** The anchor the current tip belongs to: the one the pointer is on, or the open tip's. */
  #anchor: HTMLElement | null = null;
  #openTimer: number | null = null;
  #closeTimer: number | null = null;
  #sweepTimer: number | null = null;
  /** A tip was up a moment ago, so the next one opens at once instead of waiting out the full delay. */
  #recentlyOpen = false;
  #pointerOverAnchor = false;
  /** True while the library holds the current tip open. */
  #showing = false;
  /** The anchor whose tip is being opened, while the first entry's download is still in flight. */
  #presenting: HTMLElement | null = null;

  constructor(options: { selector: string }) {
    this.#selector = options.selector;
  }

  install(root: Document): void {
    this.#root = root;
    this.#view = root.defaultView;
    root.addEventListener("pointerover", this.#pointerOver, true);
    root.addEventListener("pointerout", this.#pointerOut, true);
    root.addEventListener("focusin", this.#focusIn, true);
    root.addEventListener("focusout", this.#focusOut, true);
    root.addEventListener("keydown", this.#keyDown, true);
    root.addEventListener("click", this.#click, true);
    // A page frozen into the back/forward cache keeps its DOM: take the card down so nothing is left showing.
    this.#view?.addEventListener("pagehide", this.#pageHide);
  }

  /** Closes the tip and takes the provider off the page: nothing outlives the document it was made for. */
  destroy(): void {
    this.close();
    // `close()` keeps the sweep open for the next tip on a page that stays: this one is leaving.
    this.#stop(this.#sweepTimer);
    this.#sweepTimer = null;
    this.#unlisten();
    const provider = this.#provider;
    this.#provider = null;
    this.#ready = null;
    if (provider) {
      provider.controller.close();
      provider.root.remove();
    }
    if (this.#legacy) {
      this.#legacy.close();
      this.#legacy = null;
    }
    this.#root = null;
    this.#view = null;
  }

  /**
   * Closes the card. `resetSweep` is false when another anchor takes the tip over at once, which is what makes a sweep
   * along a toolbar keep opening at the short delay.
   */
  close(resetSweep = true): void {
    this.#stop(this.#openTimer);
    this.#openTimer = null;
    this.#clearClose();
    this.#pointerOverAnchor = false;
    this.#anchor?.removeAttribute("aria-describedby");
    this.#anchor = null;
    if (this.#showing) {
      this.#showing = false;
      this.#provider?.controller.close();
    }
    if (resetSweep && this.#recentlyOpen) {
      this.#stop(this.#sweepTimer);
      this.#sweepTimer = this.#after(SWEEP_RESET_MS, () => {
        this.#sweepTimer = null;
        if (this.#anchor === null) this.#recentlyOpen = false;
      });
    }
  }

  /** The anchor a pointer event is over, or undefined: a touch pointer never opens a tip. */
  #anchorFromEvent(event: Event): HTMLElement | null {
    if ((event as Partial<PointerEvent>).pointerType === "touch") return null;
    for (const candidate of event.composedPath()) {
      if (candidate instanceof HTMLElement && candidate.matches(this.#selector)) return candidate;
    }
    return null;
  }

  readonly #pointerOver = (event: PointerEvent) => {
    const anchor = this.#anchorFromEvent(event);
    if (!anchor) return;
    // The anchor sits inside a row whose own preview opens from the same hover: the tip replaces it.
    event.stopPropagation();
    anchor.dispatchEvent(new Event(SESSION_MENU_OPEN_EVENT, { bubbles: true }));
    this.#schedule(anchor, this.#recentlyOpen ? SWEEP_DELAY_MS : OPEN_DELAY_MS);
    this.#pointerOverAnchor = true;
  };

  readonly #pointerOut = (event: PointerEvent) => {
    const anchor = this.#anchorFromEvent(event);
    if (!anchor || anchor !== this.#anchor) return;
    if (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget)) return;
    this.#pointerOverAnchor = false;
    this.#scheduleClose(POINTER_EXIT_GRACE_MS);
  };

  readonly #focusIn = (event: FocusEvent) => {
    const anchor = this.#anchorFromEvent(event);
    if (anchor?.matches(":focus-visible")) this.#schedule(anchor, 0);
  };

  readonly #focusOut = (event: FocusEvent) => {
    if (this.#anchorFromEvent(event) === this.#anchor) this.#scheduleClose();
  };

  readonly #keyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !this.#showing) return;
    event.preventDefault();
    event.stopPropagation();
    this.close();
  };

  readonly #click = (event: Event) => {
    if (this.#anchorFromEvent(event)) this.close();
  };

  readonly #pageHide = (event: PageTransitionEvent) => {
    // A page in the back/forward cache comes back: the card goes, and the next hover opens a new one. A page going away
    // for good takes the provider with it.
    if (event.persisted) this.close();
    else this.destroy();
  };

  #schedule(anchor: HTMLElement, delay: number): void {
    this.#clearClose();
    if (anchor === this.#anchor && (this.#showing || this.#openTimer !== null)) return;
    this.close(false);
    this.#anchor = anchor;
    this.#openTimer = this.#after(delay, () => {
      this.#openTimer = null;
      this.#show();
    });
  }

  /** Held while the pointer rests on the anchor, or keyboard focus is on it. The card takes no pointer events. */
  #held(): boolean {
    if (this.#pointerOverAnchor) return true;
    const anchor = this.#anchor;
    return anchor !== null && this.#root?.activeElement === anchor && anchor.matches(":focus-visible");
  }

  #scheduleClose(delay = CLOSE_DELAY_MS): void {
    this.#clearClose();
    if (this.#held()) return;
    this.#closeTimer = this.#after(delay, () => {
      this.#closeTimer = null;
      if (!this.#held()) this.close();
    });
  }

  #clearClose(): void {
    this.#stop(this.#closeTimer);
    this.#closeTimer = null;
  }

  /** The open delay ran out: show the anchor's tip, or close if the anchor has nothing to say any more. */
  #show(): void {
    const anchor = this.#anchor;
    const text = anchor ? this.#textOf(anchor) : undefined;
    if (!anchor?.isConnected || text === undefined) {
      this.close();
      return;
    }
    void this.#present(anchor, text);
  }

  /** The tip an anchor carries, or undefined when it has none. */
  #textOf(anchor: HTMLElement): string | undefined {
    return anchor.dataset["huiTooltip"] || undefined;
  }

  /**
   * Shows `text` against `anchor` through the library's controller. The controller's `isOpen()` is read back rather than
   * assumed, and `open()`'s promise says when the tip closed, so HUI learns about a close it did not start without
   * polling.
   */
  async #present(anchor: HTMLElement, text: string): Promise<void> {
    // One hover is one open, even when the anchor was left and hovered again while the entry was still downloading.
    if (this.#presenting === anchor) return;
    this.#presenting = anchor;
    try {
      const provider = await this.#providerFor();
      // The pointer may have moved on, or the page been torn down, while the entry downloaded: only the anchor HUI still
      // holds opens.
      if (!provider || this.#anchor !== anchor || !anchor.isConnected) return;
      provider.card.textContent = text;
      const closed = provider.controller.open({ anchor, payload: text });
      if (!provider.controller.isOpen()) return;
      this.#showing = true;
      this.#recentlyOpen = true;
      anchor.setAttribute("aria-describedby", provider.card.id);
      if (closed) void closed.then(() => this.#settled(provider, anchor));
    } finally {
      if (this.#presenting === anchor) this.#presenting = null;
    }
  }

  /**
   * The tip closed, from whichever side. The library's own `isOpen()` is the state, so a close HUI did not start — Escape,
   * an outside press, the anchor leaving the page — resets HUI's state and the next hover opens the tip again.
   */
  #settled(provider: Provider, anchor: HTMLElement): void {
    if (this.#provider !== provider || this.#anchor !== anchor || provider.controller.isOpen()) return;
    this.close();
  }

  /** The one provider, created on the first tip there is something to show for. */
  #providerFor(): Promise<Provider | null> {
    return this.#ready ??= this.#create();
  }

  async #create(): Promise<Provider | null> {
    const root = this.#root;
    if (!root) return null;
    try {
      const entry = (await loadTooltip()) as Partial<TooltipEntry> | undefined;
      const create = entry?.createTooltipController;
      if (typeof create !== "function") throw new Error("the tooltip entry brought no controller");
      // The page went away while the entry downloaded.
      if (!this.#root) return null;
      const provider = this.#createProvider(root, create);
      this.#provider = provider;
      return provider;
    } catch {
      // The entry never arrived (an offline first visit, a chunk a deploy renamed): every tip in HUI falls back to the
      // card it has always drawn, rather than the page losing them.
      this.#fallback();
      return null;
    }
  }

  /**
   * The provider, its content and HUI's card. `container` is left unset on purpose: the content stays inside the
   * provider, which the library makes `display: contents`, and the library still puts it in the top layer.
   */
  #createProvider(doc: Document, create: () => TooltipController): Provider {
    providers += 1;
    const root = doc.createElement(PROVIDER_TAG) as TooltipProvider;
    const content = doc.createElement(CONTENT_TAG);
    // The library's content is the tooltip the browser exposes; HUI's card inside it is the box. Two roles would name
    // the same tip twice.
    content.setAttribute("role", "none");
    const card = doc.createElement("div");
    card.className = CARD_CLASS;
    card.id = `${CARD_CLASS}-${providers}`;
    card.setAttribute("role", "tooltip");
    content.append(card);
    root.append(content);
    const controller = create();
    // Set before the element connects: the library reads it as an option as the element is made.
    root.controller = controller;
    doc.body.append(root);
    return { root, content, card, controller };
  }

  /** The card HUI has always drawn, for a page whose entry never arrived. */
  #fallback(): void {
    const root = this.#root;
    if (!root || this.#legacy) return;
    this.#unlisten();
    this.#legacy = new BadgeHovercardController<string>({
      selector: this.#selector,
      cardClass: CARD_CLASS,
      data: (anchor) => anchor.dataset["huiTooltip"] || undefined,
      render: (text) => html`${text}`,
    });
    this.#legacy.install(root);
  }

  #unlisten(): void {
    const root = this.#root;
    if (!root) return;
    root.removeEventListener("pointerover", this.#pointerOver, true);
    root.removeEventListener("pointerout", this.#pointerOut, true);
    root.removeEventListener("focusin", this.#focusIn, true);
    root.removeEventListener("focusout", this.#focusOut, true);
    root.removeEventListener("keydown", this.#keyDown, true);
    root.removeEventListener("click", this.#click, true);
    this.#view?.removeEventListener("pagehide", this.#pageHide);
  }

  /** A delay, on the page's own clock so a test can hand it a document and drive its timers. */
  #after(delay: number, run: () => void): number {
    const view = this.#view;
    return view ? view.setTimeout(run, delay) : (globalThis.setTimeout(run, delay) as unknown as number);
  }

  #stop(handle: number | null): void {
    if (handle === null) return;
    const view = this.#view;
    if (view) view.clearTimeout(handle);
    else globalThis.clearTimeout(handle);
  }
}
