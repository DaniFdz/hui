/**
 * The hover card seam: the one surface HUI's preview cards are drawn on — the pull-request and Jira marks in a session row,
 * the GitHub embed cards a message unfurls, and every `[data-hui-tooltip]` — and the only module that decides which of the
 * two cards a preview gets.
 *
 * Below the overlay floor in `support.ts` it is HUI's own card, moved here out of `badge-hovercard.ts` unchanged: a `div`
 * the caller fills and owns, appended to the containing `openclaw-modal-dialog` (or the body) and promoted to the top
 * layer with the Popover API, placed under the anchor by `hovercardPlacement()` when it opens and again whenever its
 * caller asks for it (`position()`). Following the page is the caller's: the controllers that own a card's timers and its
 * anchor listen for scroll and resize, so the seam listens for neither.
 *
 * At or above the floor a card is drawn inside the library's `<ui-hover-card>` once its entry has downloaded
 * (`loader.ts`), never before: the first open draws HUI's own card and starts the download, so a page that never shows a
 * card pays nothing for it, and every open after the entry lands draws the library's — its content in the top layer,
 * placed against the badge with the same side, gap, inset and padding `hovercardPlacement()` gives below the floor, and
 * following its anchor itself.
 *
 * Both paths draw the same `div`, and its class, id, role, `data-state` and markup are the caller's on either. HUI keeps
 * every timer and the open state: the library is given no trigger and no `delay`, so it never waits on a pointer or a
 * focused link of its own, and a close it still starts itself — an outside press, a window blur or a focus-out — reaches
 * the caller as `onDismiss`, so the state the caller holds goes with it. HUI also keeps the `data-side` the cards' gap
 * bridge is drawn from, mirrored off the library's own placement, and the anchor's `aria-describedby`. A download that
 * fails leaves HUI's own card in place; the next open asks again.
 */
import { html, nothing, render, type TemplateResult } from "lit";

import {
  HOVERCARD_GAP,
  HOVERCARD_INSET,
  HOVERCARD_VIEWPORT_PADDING,
  hovercardPlacement,
  type HovercardPlacement,
} from "../../lib/hovercard-placement.ts";
import { promoteToPopoverTopLayer } from "../openclaw/menu-surface.ts";
import { loadHoverCard } from "./loader.ts";
import { supportsUiSdkHoverCards } from "./support.ts";

/** Which card a preview is drawn on: the library's once its entry has landed at or above the floor, HUI's own until then
 * and below it. */
export type HoverCardMode = "sdk" | "fallback";

/** What one open asks for: the card it draws, and whether it starts the entry's download. */
export type HoverCardPlan = { surface: HoverCardMode; download: boolean };

/** What this page knows about the entry at the moment a card opens. */
export type HoverCardState = { aboveFloor: boolean; loaded: boolean; loading: boolean };

/**
 * The decision, on its own so it is a fact a test reads rather than a path it drives: below the floor nothing downloads
 * and HUI's card is the card; above it the first open draws HUI's card and starts the download, one download however many
 * cards open while it runs, and every open after it lands draws the library's.
 */
export function hoverCardPlan(state: HoverCardState): HoverCardPlan {
  if (!state.aboveFloor) return { surface: "fallback", download: false };
  if (state.loaded) return { surface: "sdk", download: false };
  return { surface: "fallback", download: !state.loading };
}

/** What a test replaces to stand the library's card up without the library. */
export type HoverCardEntryParts = {
  /** The overlay floor, `support.ts`'s own check unless a test stands the library's card up in Node. */
  aboveFloor?: () => boolean;
  /** The entry's download, `loader.ts`'s own unless a test stands the library's card up in Node. */
  download?: () => Promise<unknown>;
};

/**
 * The entry as far as one page knows it: whether the card even has a library path on this browser, and whether the
 * elements that path draws are registered yet. One instance serves every card, so one card's download is every card's and
 * a card that opens while it runs draws HUI's own.
 */
export class HoverCardEntry {
  readonly #aboveFloor: () => boolean;
  readonly #download: () => Promise<unknown>;
  #loading = false;
  #loaded = false;

  constructor(parts: HoverCardEntryParts = {}) {
    this.#aboveFloor = parts.aboveFloor ?? supportsUiSdkHoverCards;
    this.#download = parts.download ?? loadHoverCard;
  }

  /** What this open draws, and the download it starts when it is the first one above the floor. */
  plan(): HoverCardPlan {
    const plan = hoverCardPlan({ aboveFloor: this.#aboveFloor(), loaded: this.#loaded, loading: this.#loading });
    if (plan.download) this.#start();
    return plan;
  }

  /** One download, shared by every card that opens while it runs. */
  #start(): void {
    this.#loading = true;
    void this.#download().then(() => {
      this.#loading = false;
      this.#loaded = true;
    }, () => {
      // A download that never arrived is not remembered as done: the card stays HUI's own and the next open asks again.
      this.#loading = false;
    });
  }
}

/** The page's entry: the first card to open above the floor downloads it, and every card after reads the same answer. */
export const hoverCardEntry = new HoverCardEntry();

/** The id a card's anchor names it by: the card's first class and a suffix, as every HUI card has had. */
export function hoverCardId(className: string): string {
  return `${className.split(" ")[0]}-${Math.random().toString(36).slice(2)}`;
}

/** What either card carries from its caller. */
export type HoverCardSurfaceOptions = {
  /** The card's classes; the first one is also the id prefix. */
  className: string;
  /** The id the anchor's `aria-describedby` names. */
  id: string;
  /** The card is a preview beside its anchor, never a dialog. */
  role: "tooltip";
  /** The `data-state` the card draws its own ink from. */
  dataState?: string;
};

/**
 * One card's markup: HUI's own `div`, and above the floor the library's two parts around that same `div`.
 *
 * The content carries the placement `hovercardPlacement()` gives below the floor — under the anchor (`side`), its leading
 * edge pulled in by the badge's inset (`align` with `align-offset`), the gap clear of the anchor (`side-offset`) and the
 * viewport's padding kept (`collision-padding`) — so a card that upgrades does not move. The card's own class, id, role
 * and `data-state` are written once here, so both cards are the same box.
 */
export function hoverCardMarkup(mode: HoverCardMode, options: HoverCardSurfaceOptions): TemplateResult {
  const card = html`<div
    class=${options.className}
    id=${options.id}
    role=${options.role}
    data-state=${options.dataState ?? nothing}
  ></div>`;
  if (mode === "fallback") return card;
  return html`<ui-hover-card>
    <ui-hover-card-content
      side="bottom"
      align="start"
      side-offset=${HOVERCARD_GAP}
      align-offset=${-HOVERCARD_INSET}
      collision-padding=${HOVERCARD_VIEWPORT_PADDING}
    >${card}</ui-hover-card-content>
  </ui-hover-card>`;
}

/** The little of a card a placement writes, so a test can hand a plain object. */
export type PlacedCard = {
  style: { left: string; top: string; maxHeight: string };
  dataset: { side?: string };
};

/** HUI's own placement, written onto the card: the side it landed on, the box it starts at, and the room it may take. */
export function placeFallback(card: PlacedCard, placement: HovercardPlacement): void {
  card.dataset.side = placement.side;
  card.style.left = `${placement.left}px`;
  card.style.top = `${placement.top}px`;
  card.style.maxHeight = placement.maxHeight === undefined ? "" : `${placement.maxHeight}px`;
}

/** The little of an anchor `aria-describedby` needs, so a test can hand a plain object. */
export type DescribedAnchor = {
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
};

/** Points the anchor's `aria-describedby` at the card the pointer or the keyboard opened. */
export function describeAnchor(anchor: DescribedAnchor, id: string): void {
  anchor.setAttribute("aria-describedby", id);
}

/** Takes the card off the anchor's `aria-describedby`, unless something else has named the anchor since. */
export function clearDescribed(anchor: DescribedAnchor, id: string): void {
  if (anchor.getAttribute("aria-describedby") === id) anchor.removeAttribute("aria-describedby");
}

/** What one close of the library's card runs: the caller's own, and the teardown that takes the surface off the page. */
export type HoverCardDismissalParts = {
  /** Takes the surface off the page: the observer, the listener, the root and the anchor's `aria-describedby`. */
  remove: () => void;
  /** A close the library started, so the caller clears the state it holds. */
  onDismiss?: () => void;
};

/**
 * The library's card as HUI holds it: whether it is still open, and what a close is worth.
 *
 * A close the library starts is a dismissal — the caller is told once, and the surface then goes. A close HUI starts is
 * not one: `close()` removes without telling anyone. Neither is a second close of either kind, because both flags are set
 * before anything a close runs, so a callback that closes the card again, or the `openchange` a library fires as it lets
 * go, is a no-op rather than a second removal. This is HUI's own bookkeeping and no DOM, so a test drives it with two
 * counters.
 */
export class HoverCardDismissal {
  readonly #remove: () => void;
  readonly #onDismiss: (() => void) | undefined;
  #open = true;
  #closed = false;

  constructor(parts: HoverCardDismissalParts) {
    this.#remove = parts.remove;
    this.#onDismiss = parts.onDismiss;
  }

  /** Whether HUI still holds the card open: a close the library starts while it does is a dismissal. */
  get open(): boolean {
    return this.#open;
  }

  /** Whether the surface is gone: every close after the first is a no-op. */
  get closed(): boolean {
    return this.#closed;
  }

  /** The library closed a card HUI still held: the caller is told once, and then the surface goes. */
  dismissed(): void {
    if (this.#closed) return;
    this.#end();
    this.#onDismiss?.();
    this.#remove();
  }

  /** HUI closes the card: the surface goes, and the caller is not told — it is the one closing it. */
  close(): void {
    if (this.#closed) return;
    this.#end();
    this.#remove();
  }

  /** The card's life ends before either close runs anything, so nothing it runs can close it a second time. */
  #end(): void {
    this.#open = false;
    this.#closed = true;
  }
}

/** The library's root as HUI drives it: its own `open` state, which is safe to write before the element upgrades. */
type CardRoot = HTMLElement & { open?: boolean };

/** The library's content as HUI drives it: `anchor` is the element it is placed against — a property, and never a
 * selector string, because the badge itself is the anchor and HUI writes no trigger. */
type CardContent = HTMLElement & { anchor?: HTMLElement | null };

/** What a caller keeps of an open card: the box it fills, and the two things it does with it. */
export type HoverCardHandle = {
  /** The card `div` the caller renders into and attaches its pointer listeners to, on either path. */
  element: HTMLDivElement;
  /** Re-places HUI's own card below the floor, which measures it and runs `hovercardPlacement()` again. Above it the
   * library places and follows its own content, so this only re-reads the library's `data-side` into the card's own. */
  position(): void;
  /** Takes the card off the page and the anchor's `aria-describedby` with it. */
  close(): void;
};

/** What one open is handed. */
export type HoverCardOptions = {
  /** The element the card hangs from: the badge, the embed, the control a tooltip explains. */
  anchor: HTMLElement;
  /** The card's classes; the first one is also the id prefix. */
  className: string;
  /** Always a tooltip: a preview beside its anchor is read as one, never as a dialog. */
  role: "tooltip";
  /** The `data-state` the card draws its own ink from. */
  dataState?: string;
  /** Whether the card describes its anchor. Every card HUI draws today does; the anchor is what a screen reader names the
   * preview by, and the card is the description. */
  describe?: boolean;
  /** A close the library started — an outside press, a window blur or a focus-out — so the caller clears the state it
   * holds. */
  onDismiss?: () => void;
};

/** Opens one card on the surface this page gets, and hands back the box to fill. */
export function openHoverCard(options: HoverCardOptions): HoverCardHandle {
  // The card always names itself: the id is HUI's to make, and no caller supplies one.
  const id = hoverCardId(options.className);
  if (options.describe) describeAnchor(options.anchor, id);
  const plan = hoverCardEntry.plan();
  // A library that drew something other than its two parts leaves the card on HUI's own surface instead of on nothing.
  return (plan.surface === "sdk" ? openSdkCard(options, id) : undefined) ?? openFallbackCard(options, id);
}

/** The card `div` HUI's own surface is. It is the last resort, so it is drawn, not looked for. */
function drawCard(options: HoverCardSurfaceOptions): HTMLDivElement {
  const staged = document.createElement("div");
  render(hoverCardMarkup("fallback", options), staged);
  return staged.firstElementChild as HTMLDivElement;
}

/** HUI's own card: portaled, promoted to the top layer and placed under the anchor, as it has always been. */
function openFallbackCard(options: HoverCardOptions, id: string): HoverCardHandle {
  const anchor = options.anchor;
  const card = drawCard({ className: options.className, id, role: options.role, dataState: options.dataState });
  // A modal navigation drawer makes body siblings inert; stay inside it.
  (anchor.closest("openclaw-modal-dialog") ?? document.body).append(card);
  promoteToPopoverTopLayer(card);
  let closed = false;
  const place = () => {
    if (closed) return;
    // Measure the card as it wants to be, not as the last placement capped it.
    card.style.maxHeight = "";
    placeFallback(card, hovercardPlacement(
      anchor.getBoundingClientRect(),
      { width: card.offsetWidth, height: card.offsetHeight },
      { width: innerWidth, height: innerHeight },
    ));
  };
  // Placed once here, and then whenever the caller's `position()` asks: a controller that owns the card's anchor is what
  // follows the page, and it is also what closes a card whose anchor left it.
  place();
  return {
    element: card,
    position: place,
    close() {
      if (closed) return;
      closed = true;
      card.remove();
      clearDescribed(anchor, id);
    },
  };
}

/**
 * The library's card: its root and content around the same `div`, portaled where HUI's own card goes, with the content
 * placed against the badge itself. `undefined` when the drawn markup is not the two parts this seam writes.
 */
function openSdkCard(options: HoverCardOptions, id: string): HoverCardHandle | undefined {
  const marker = document.createElement("div");
  render(hoverCardMarkup("sdk", {
    className: options.className,
    id,
    role: options.role,
    dataState: options.dataState,
  }), marker);
  const root = marker.firstElementChild as CardRoot | null;
  const content = root?.firstElementChild as CardContent | null;
  const card = content?.firstElementChild as HTMLDivElement | null;
  if (!root || !content || !card) return undefined;
  content.anchor = options.anchor;
  (options.anchor.closest("openclaw-modal-dialog") ?? document.body).append(root);
  // The library writes the side it landed on after it places the content, so HUI's own `data-side` follows it: the cards'
  // gap bridge is drawn from it, and HUI never waits for the library's own open state to say where the card is.
  const mirror = () => {
    const side = content.dataset["side"];
    if (side) card.dataset.side = side;
  };
  const observer = new MutationObserver(mirror);
  observer.observe(content, { attributes: true, attributeFilter: ["data-side"] });
  // The library's `openchange`: a `false` while HUI holds the card open is the library closing it, and what that close is
  // worth — told once, then gone, or nothing at all — is the dismissal's to decide.
  const heard = (event: Event) => {
    if ((event as CustomEvent<{ value?: boolean }>).detail?.value === false) dismissal.dismissed();
  };
  // The one teardown either close runs, so the surface leaves the page the same way whichever one it was: the observer
  // and the listener go, the library's root lets go of the card, and the card and the anchor's `aria-describedby` with it.
  const dismissal = new HoverCardDismissal({
    onDismiss: options.onDismiss,
    remove: () => {
      observer.disconnect();
      root.removeEventListener("openchange", heard);
      if (root.open) root.open = false;
      root.remove();
      clearDescribed(options.anchor, id);
    },
  });
  const handle: HoverCardHandle = {
    element: card,
    position: mirror,
    close: () => dismissal.close(),
  };
  root.addEventListener("openchange", heard);
  root.open = true;
  mirror();
  return handle;
}
