/**
 * The composer's attachment rail as a horizontal scrollport: the pure geometry that says whether chips are hidden and
 * on which side, the binder that keeps one rail measured and writes that geometry onto it as `data-scrollable`,
 * `data-at-start` and `data-at-end` for the CSS masks, and the lit directive that owns one binding per rail slot.
 * Attributes only — the rail element outlives its view's re-renders, so nothing here asks lit for a render.
 */
import { noChange, type ElementPart } from "lit";
import { AsyncDirective } from "lit/async-directive.js";
import { directive } from "lit/directive.js";

export type AttachmentRailState = { scrollable: boolean; atStart: boolean; atEnd: boolean };

/** One pixel absorbs subpixel rounding at either edge. */
const EDGE_SLOP = 1;

/**
 * Where the rail sits in its own content. `atStart` means the leading edge is at the content start and `atEnd` means
 * the trailing edge is at the content end, which is what the masks in `styles/openclaw-reference/chat/composer.css`
 * select on. A rail at both edges hides nothing — its chips all fit, or it overflows by no more than the tolerance — so
 * it is never scrollable: no mask rule matches that state, and a rail overflowing by two pixels would otherwise fade in
 * and out for nothing.
 *
 * The offset is the absolute value, so an engine that reports a negative `scrollLeft` — right-to-left text — is read as
 * its own distance from the start. HUI ships a left-to-right document and the stylesheet this feeds is left-to-right
 * only (`linear-gradient(to right, …)`, and the remove target's `right: -18px` overhang): this is one engine's geometry
 * read correctly, not a second writing direction supported.
 */
export function attachmentRailState(scrollLeft: number, scrollWidth: number, clientWidth: number): AttachmentRailState {
  const max = Math.max(0, scrollWidth - clientWidth);
  const offset = Math.min(max, Math.abs(scrollLeft));
  const atStart = offset <= EDGE_SLOP;
  const atEnd = offset >= max - EDGE_SLOP;
  return { scrollable: !(atStart && atEnd), atStart, atEnd };
}

type AttachmentRailBinding = {
  frame: number | null;
  /** Settle on the next frame too: a face that loads after attach moves the chips with no child change. */
  settle: boolean;
  onScroll: () => void;
};

function setEdge(rail: HTMLElement, key: "scrollable" | "atStart" | "atEnd", value: boolean) {
  const next = String(value);
  // Assigning the value it already has would invalidate the attributes the masks select on for nothing, and scrolling
  // remeasures on every frame.
  if (rail.dataset[key] !== next) rail.dataset[key] = next;
}

function measure(rail: HTMLElement) {
  // A detached rail has no geometry worth reading, and writing attributes onto it would only invite a layout.
  if (!rail.isConnected) return;
  const state = attachmentRailState(rail.scrollLeft, rail.scrollWidth, rail.clientWidth);
  setEdge(rail, "scrollable", state.scrollable);
  setEdge(rail, "atStart", state.atStart);
  setEdge(rail, "atEnd", state.atEnd);
}

function measureOnNextFrame(rail: HTMLElement, binding: AttachmentRailBinding) {
  if (binding.frame !== null) return;
  binding.frame = requestAnimationFrame(() => {
    binding.frame = null;
    measure(rail);
    if (binding.settle) {
      binding.settle = false;
      measureOnNextFrame(rail, binding);
    }
  });
}

/**
 * Keeps one rail measured, and returns the teardown that removes everything it attached and cancels its pending frame.
 * The teardown never asks whether the rail is still connected: lit reports a disconnect before it removes the node, and
 * a binding dropped while its element stays in the document has to be able to stop its own work all the same.
 */
export function bindAttachmentRail(rail: HTMLElement): () => void {
  const binding: AttachmentRailBinding = { frame: null, settle: true, onScroll: () => measureOnNextFrame(rail, binding) };
  rail.addEventListener("scroll", binding.onScroll, { passive: true });
  // The rail keeps its element across chip changes, so its own box can hold still while the chips inside it change
  // width: a chip arriving or leaving, and the class that decides a chip's width, are what move the content. A width
  // change of the rail itself is the container's — a window or sidebar resize. The `data-` edges written here are not
  // in the filter, so a measure never schedules the next one.
  const resize = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => measureOnNextFrame(rail, binding))
    : undefined;
  const mutation = typeof MutationObserver === "function"
    ? new MutationObserver(() => measureOnNextFrame(rail, binding))
    : undefined;
  resize?.observe(rail);
  mutation?.observe(rail, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  measureOnNextFrame(rail, binding);
  return () => {
    resize?.disconnect();
    mutation?.disconnect();
    rail.removeEventListener("scroll", binding.onScroll);
    if (binding.frame !== null) cancelAnimationFrame(binding.frame);
    binding.frame = null;
  };
}

/**
 * One rail per template slot. The directive binds the element it is drawn on, stops everything it attached when lit
 * disconnects it, and binds that same element again when the template comes back — so nothing here has to guess which
 * element left, and two rails in one host are two instances that cannot interfere.
 */
class AttachmentRailObserver extends AsyncDirective {
  private element: HTMLElement | undefined;
  private teardown: (() => void) | undefined;

  override update(part: ElementPart) {
    const element = part.element as HTMLElement;
    if (element !== this.element) {
      this.unbind();
      this.element = element;
    }
    this.bind();
    return noChange;
  }

  // An element directive writes attributes instead of drawing a value.
  render() {
    return noChange;
  }

  protected override disconnected() {
    this.unbind();
  }

  protected override reconnected() {
    this.bind();
  }

  private bind() {
    // lit hands a part its element before that element is in the document, and only then reports it connected, so the
    // first binding comes from `update` or `reconnected`, whichever happens first.
    if (!this.teardown && this.element) this.teardown = bindAttachmentRail(this.element);
  }

  private unbind() {
    this.teardown?.();
    this.teardown = undefined;
  }
}

export const observeAttachmentRail = directive(AttachmentRailObserver);
