/**
 * The shell's toast seam: one announced notice at a time, drawn in HUI's own app-toast box.
 *
 * It owns the whole notice, not a box: `ToastSurface` is the one visible slot and its timers — a success clears itself
 * in 6 s, a caller that passes `timeoutMs` (the archive's 15 s to be undone) decides its own, and a pointer or focus
 * inside the box holds the countdown — and `renderToast` is the markup either way: the level's role on the message, the
 * triangle only where a level warns, and the box classes the pages' stylesheets already select
 * (`chat-operation-toast`, `action-toast` and, for an archive, `session-archive-toast` with the flat × glyph its dismiss
 * has always drawn). It owns no placement: `styles/openclaw-chat.css` puts the box on screen.
 *
 * `@ui-sdk/web`'s `createToaster` is not used: it stacks up to three toasts in a `role=region` and gives the message no
 * `role=status`/`alert` or `aria-atomic`, so HUI's single announced notice stays in this seam.
 *
 * A caller keeps no copy of the notice it showed: `show()` answers the id, `update(id)` rewrites that one, `dismiss(id)`
 * only closes it, and `onClose` tells the caller its notice is gone so the record it kept can go too. Two notices do not
 * share the corner, which is why the surface has a pending slot: an archive notice with its Restore keeps the slot while
 * a chat or action notice waits behind it, and an action notice it displaced comes back when the archive closes. A chat
 * note has nothing to act on, so a newer notice drops it instead of queueing it.
 *
 * One app draws the slot: the shell's own surface is the only box on the page, and an embedded pane posts through
 * `ToastRelay` to it, so a pane's chat note and an archive the shell shows wait in the same queue instead of stacking
 * two boxes in one corner.
 */
import { html, nothing, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import { icons } from "../../lib/icons.ts";

export type ToastLevel = "info" | "success" | "warning" | "error";

export type ToastOptions = {
  level: ToastLevel;
  message: string;
  /** The one thing the operator can do from the notice, such as an archived session's Restore. */
  action?: { label: string; disabled?: boolean; onSelect(): void };
  /** How long it stays, in ms. Without one a success clears itself after 6 s and every other level stays. */
  timeoutMs?: number;
  /** The dismiss button's accessible name; "Dismiss notification" unless a caller says otherwise. */
  dismissLabel?: string;
  /** What the notice is about: the box class it wears, and how it gives way to another notice. */
  kind?: "chat" | "action" | "archive";
  /**
   * What the caller does once this notice is gone: dismissed, cleared by its timeout, replaced or dropped by another
   * notice. It runs exactly once, and never for an `update` that keeps the same notice, so a caller can forget the id it
   * kept without a newer notice losing its own record.
   */
  onClose?: (id: number) => void;
};

export type ToastNotice = ToastOptions & { id: number };

/** What a controller keeps instead of its own toast: the one page-wide surface, and the id it answered. */
export type ToastPort = {
  show(options: ToastOptions): number;
  /** Rewrites the notice `id` names — visible or waiting behind the one that is — and answers whether it found it. */
  update(id: number, options: Partial<ToastOptions>): boolean;
  dismiss(id?: number, options?: { keepPending?: boolean }): void;
  /** Whether this notice is on screen or waiting behind the one that is. */
  has(id: number): boolean;
  readonly notice: ToastNotice | undefined;
};

/**
 * The port an app's controllers post through when the visible slot belongs to someone else: a pane's note, archive and
 * action outcome reach the shell's one surface instead of a second box beside it. What it talks to is resolved at every
 * call — the shell's surface when one was handed in, this app's own until then — so a controller keeps one stable port
 * from construction and nothing has to be wired again when a property lands.
 */
export class ToastRelay implements ToastPort {
  readonly #target: () => ToastPort;

  constructor(target: () => ToastPort) {
    this.#target = target;
  }

  show(options: ToastOptions): number {
    return this.#target().show(options);
  }

  update(id: number, options: Partial<ToastOptions>): boolean {
    return this.#target().update(id, options);
  }

  dismiss(id?: number, options?: { keepPending?: boolean }): void {
    this.#target().dismiss(id, options);
  }

  has(id: number): boolean {
    return this.#target().has(id);
  }

  get notice(): ToastNotice | undefined {
    return this.#target().notice;
  }
}

/** The timers a surface schedules with, so a test (or the E2E page clock) owns time instead of waiting it out. */
export type ToastClock = {
  setTimeout(run: () => void, ms: number): number;
  clearTimeout(id: number): void;
};

/**
 * What the box reports. A pointer and a focus are held apart: the countdown stays paused while either is inside, and
 * only the second one leaving starts it again.
 */
export type ToastHandlers = {
  onDismiss(): void;
  onPointerEnter(): void;
  onPointerLeave(): void;
  onFocusIn(): void;
  onFocusOut(): void;
};

/**
 * The page's timers, looked up when they are scheduled rather than captured when this module loads: the E2E page clock
 * replaces `setTimeout` and `clearTimeout` after the app is up, and a captured pair would leave the surface on the real
 * clock.
 */
const defaultToastClock: ToastClock = {
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms) as unknown as number,
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

/** Only an error interrupts assistive technology; every other level is polite status. */
export function toastRole(level: ToastLevel): "alert" | "status" {
  return level === "error" ? "alert" : "status";
}

/** Only the levels that need a mark carry one: info and success are words alone, as upstream's notes are. */
export function toastIcon(level: ToastLevel): boolean {
  return level === "warning" || level === "error";
}

/** What the notice is, as the box class a page's stylesheet already selects; a notice of no kind wears none. */
function toastKindClass(kind: ToastOptions["kind"]): string {
  if (kind === "chat") return "chat-operation-toast";
  if (kind === "action") return "action-toast";
  if (kind === "archive") return "session-archive-toast";
  return "";
}

/** A success clears itself; every other level waits for the next notice or a dismissal. */
function defaultTimeout(level: ToastLevel): number | undefined {
  return level === "success" ? 6_000 : undefined;
}

/**
 * One notice, as markup. A pointer or focus inside holds it while the operator reads it, and the handlers are the
 * surface's own, so a page owns neither the timers nor the ARIA.
 */
export function renderToast(notice: ToastNotice, handlers: ToastHandlers): TemplateResult {
  const action = notice.action;
  return html`<div
    class="app-toast ${toastKindClass(notice.kind)}"
    data-level=${notice.level}
    @pointerenter=${handlers.onPointerEnter}
    @pointerleave=${handlers.onPointerLeave}
    @focusin=${handlers.onFocusIn}
    @focusout=${handlers.onFocusOut}
  >
    ${toastIcon(notice.level) ? html`<span class="app-toast__icon" aria-hidden="true">${icons.alertTriangle}</span>` : nothing}
    <span class="app-toast__message" role=${toastRole(notice.level)} aria-atomic="true">${notice.message}</span>
    ${action
      ? html`<button type="button" class="app-toast__action" ?disabled=${action.disabled === true} @click=${action.onSelect}>${action.label}</button>`
      : nothing}
    <button type="button" class="app-toast__dismiss" aria-label=${notice.dismissLabel ?? "Dismiss notification"} @click=${handlers.onDismiss}>${
      notice.kind === "archive" ? html`<span aria-hidden="true">×</span>` : icons.close
    }</button>
  </div>`;
}

/**
 * The page's one notice: a visible slot, the notice waiting behind it and the visible notice's timer.
 *
 * A newer notice usually takes the slot, and the notice it displaced is dropped. An archive notice is the exception: it
 * carries the only undo an operator gets, so it takes the slot from an action notice (which waits in the pending slot)
 * and keeps it while a chat or action notice arrives behind it. A notice promoted from pending starts its own timeout
 * then, never what was left of one it had before.
 *
 * Every notice that leaves the surface — dismissed, timed out, replaced or dropped — tells its caller through `onClose`
 * exactly once, so a controller that keeps the id it was answered can forget it without guessing which notice went.
 */
export class ToastSurface implements ReactiveController {
  #visible: ToastNotice | undefined;
  #pending: ToastNotice | undefined;
  #nextId = 0;
  #timer: number | undefined;
  /** A pointer inside the box, and focus inside it: either holds the countdown, and only both leaving frees it. */
  #hovered = false;
  #focused = false;
  readonly #host: ReactiveControllerHost;
  readonly #clock: ToastClock;

  constructor(host: ReactiveControllerHost, clock: ToastClock = defaultToastClock) {
    this.#host = host;
    this.#clock = clock;
    host.addController(this);
  }

  /** The notice on screen, which a long action reads back before it says something else. */
  get notice(): ToastNotice | undefined {
    return this.#visible;
  }

  /** Whether this notice is on screen or waiting behind the one that is. */
  has(id: number): boolean {
    return this.#visible?.id === id || this.#pending?.id === id;
  }

  /** Shows a notice and answers the id `update()` and `dismiss()` take; the newest notice is the one that is drawn. */
  show(options: ToastOptions): number {
    const notice: ToastNotice = { ...options, id: ++this.#nextId };
    const visible = this.#visible;
    if (!visible) {
      this.#present(notice);
      return notice.id;
    }
    if (notice.kind === "archive") {
      // The undo is the newest one: an action notice it displaces waits, and a chat note is dropped.
      const queuesItsPredecessor = visible.kind === "action";
      if (queuesItsPredecessor) this.#queue(visible);
      this.#present(notice, queuesItsPredecessor);
      return notice.id;
    }
    // An archive with an undo holds the corner until it is dismissed: the newer notice waits its turn.
    if (visible.kind === "archive" && visible.action) {
      this.#queue(notice);
      return notice.id;
    }
    this.#present(notice);
    return notice.id;
  }

  /**
   * Rewrites the notice `id` names — on screen or waiting behind the one that is — and answers whether it found it. A
   * notice that keeps its id is never closed, so a long action can narrate itself without losing the caller's record; an
   * id no notice has changes nothing, which is how a late answer to a notice that is gone stops at the surface.
   */
  update(id: number, options: Partial<ToastOptions>): boolean {
    const visible = this.#visible;
    if (visible?.id === id) {
      const notice: ToastNotice = { ...visible, ...options, id };
      this.#visible = notice;
      this.#clearTimer();
      this.#schedule(notice);
      this.#host.requestUpdate();
      return true;
    }
    const pending = this.#pending;
    if (pending?.id === id) {
      this.#pending = { ...pending, ...options, id };
      this.#host.requestUpdate();
      return true;
    }
    return false;
  }

  /**
   * Closes the visible notice — only this id when one is given — and promotes the pending notice unless told not to. An
   * id that names the notice waiting behind the visible one closes that one instead, so a note cleared while an archive
   * holds the corner never shows once the archive closes.
   */
  dismiss(id?: number, options: { keepPending?: boolean } = {}): void {
    const visible = this.#visible;
    if (id !== undefined && this.#pending?.id === id) {
      const queued = this.#pending;
      this.#pending = undefined;
      this.#close(queued);
      this.#host.requestUpdate();
      return;
    }
    if (!visible) return;
    if (id !== undefined && visible.id !== id) return;
    this.#clearTimer();
    this.#visible = undefined;
    this.#close(visible);
    if (!options.keepPending && this.#pending) {
      const pending = this.#pending;
      this.#pending = undefined;
      // The box stays on screen with the notice that waited, so a pointer or focus inside it still holds it.
      this.#present(pending);
      return;
    }
    // Nothing is drawn any more: no pointer or focus can still be inside a box that is gone.
    this.#release();
    this.#host.requestUpdate();
  }

  /** A pointer arrived inside the visible notice: its countdown stops where it is. */
  onPointerEnter = (): void => {
    this.#hovered = true;
    this.#clearTimer();
  };

  /** The pointer left: the notice gets its whole timeout again once nothing else holds it. */
  onPointerLeave = (): void => {
    this.#hovered = false;
    this.#resume();
  };

  /** Focus arrived inside the visible notice: the countdown stops where it is, as for a pointer. */
  onFocusIn = (): void => {
    this.#focused = true;
    this.#clearTimer();
  };

  /** Focus left: the notice gets its whole timeout again once neither a pointer nor a focus holds it. */
  onFocusOut = (): void => {
    this.#focused = false;
    this.#resume();
  };

  /** The page that drew the notice is gone: nothing it held outlives it. */
  hostDisconnected(): void {
    this.#clearTimer();
    this.#visible = undefined;
    this.#pending = undefined;
    this.#release();
  }

  render(): TemplateResult | typeof nothing {
    const visible = this.#visible;
    if (!visible) return nothing;
    return renderToast(visible, {
      onDismiss: () => this.dismiss(visible.id),
      onPointerEnter: this.onPointerEnter,
      onPointerLeave: this.onPointerLeave,
      onFocusIn: this.onFocusIn,
      onFocusOut: this.onFocusOut,
    });
  }

  /** Puts a notice in the visible slot, with its own timer, and closes the notice it replaces — unless that one was
   * moved to the waiting slot instead, where it is still the operator's to read. */
  #present(notice: ToastNotice, displacedIsQueued = false): void {
    const displaced = this.#visible;
    this.#clearTimer();
    this.#visible = notice;
    if (displaced && displaced.id !== notice.id && !displacedIsQueued) this.#close(displaced);
    this.#schedule(notice);
    this.#host.requestUpdate();
  }

  /** Puts a notice in the waiting slot, closing whatever waited there before it. */
  #queue(notice: ToastNotice): void {
    const displaced = this.#pending;
    this.#pending = notice;
    if (displaced && displaced.id !== notice.id) this.#close(displaced);
  }

  /** Tells the caller its notice is gone. Each notice leaves the surface once, so this runs once. */
  #close(notice: ToastNotice): void {
    notice.onClose?.(notice.id);
  }

  /** A pointer or focus left: the visible notice gets its whole timeout again, unless the other one still holds it. */
  #resume(): void {
    if (this.#hovered || this.#focused) return;
    const visible = this.#visible;
    if (!visible) return;
    this.#clearTimer();
    this.#schedule(visible);
  }

  #release(): void {
    this.#hovered = false;
    this.#focused = false;
  }

  #schedule(notice: ToastNotice): void {
    // A notice presented while a pointer or focus is already inside the box is held from the start.
    if (this.#hovered || this.#focused) return;
    const timeout = notice.timeoutMs ?? defaultTimeout(notice.level);
    if (timeout === undefined) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = undefined;
      this.dismiss(notice.id);
    }, timeout);
  }

  #clearTimer(): void {
    if (this.#timer === undefined) return;
    this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
