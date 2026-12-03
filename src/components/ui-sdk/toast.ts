/**
 * The shell's toast seam: one announced notice at a time, drawn in HUI's own app-toast box.
 *
 * It owns the whole notice, not a box: `ToastSurface` is the one visible slot and its timers (the 6 s a success clears
 * itself in, the 15 s an archive notice waits to be undone, the pause a pointer or focus inside it earns), and
 * `renderToast` is the markup either way — the level's role on the message, the triangle only where a level warns, and
 * the box classes the pages' stylesheets already select (`chat-operation-toast`, `action-toast` and, for an archive,
 * `session-archive-toast` with the flat × glyph its dismiss has always drawn). It owns no placement:
 * `styles/openclaw-chat.css` puts the box on screen.
 *
 * `@ui-sdk/web`'s `createToaster` is not used: it stacks up to three toasts in a `role=region` and gives the message no
 * `role=status`/`alert` or `aria-atomic`, so HUI's single announced notice stays in this seam.
 *
 * A caller keeps no copy of the notice it showed: `show()` answers the id, `dismiss(id)` only closes that one, and the
 * surface's `notice` is what a longer action reads back before it replaces the text it is still working on. Two notices
 * do not share the corner, which is why the surface has a pending slot: an archive notice with its Restore keeps the
 * slot while the newer notice waits, and the notice it displaced comes back when the archive closes.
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
};

export type ToastNotice = ToastOptions & { id: number };

/** What a controller keeps instead of its own toast: the one page-wide surface, and the id it answered. */
export type ToastPort = {
  show(options: ToastOptions): number;
  dismiss(id?: number, options?: { keepPending?: boolean }): void;
  readonly notice: ToastNotice | undefined;
};

/** The timers a surface schedules with, so a test (or the E2E page clock) owns time instead of waiting it out. */
export type ToastClock = {
  setTimeout(run: () => void, ms: number): number;
  clearTimeout(id: number): void;
};

export type ToastHandlers = {
  onDismiss(): void;
  onPause(): void;
  onResume(): void;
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
    @pointerenter=${handlers.onPause}
    @pointerleave=${handlers.onResume}
    @focusin=${handlers.onPause}
    @focusout=${handlers.onResume}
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
 */
export class ToastSurface implements ReactiveController {
  #visible: ToastNotice | undefined;
  #pending: ToastNotice | undefined;
  #nextId = 0;
  #timer: number | undefined;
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

  /** Shows a notice and answers the id `dismiss()` takes; the newest notice is the one that is drawn. */
  show(options: ToastOptions): number {
    const notice: ToastNotice = { ...options, id: ++this.#nextId };
    const visible = this.#visible;
    if (!visible) {
      this.#present(notice);
      return notice.id;
    }
    if (notice.kind === "archive") {
      // The undo is the newest one: an action notice it displaces waits, and a chat note is dropped.
      if (visible.kind === "archive") {
        this.#present(notice);
      } else {
        if (visible.kind === "action") this.#pending = visible;
        this.#present(notice);
      }
      return notice.id;
    }
    // An archive with an undo holds the corner until it is dismissed: the newer notice waits its turn.
    if (visible.kind === "archive" && visible.action) {
      this.#pending = notice;
      return notice.id;
    }
    this.#present(notice);
    return notice.id;
  }

  /**
   * Closes the visible notice — only this id when one is given — and promotes the pending notice unless told not to. An
   * id that names the notice waiting behind the visible one closes that one instead, so a note cleared while an archive
   * holds the corner never shows once the archive closes.
   */
  dismiss(id?: number, options: { keepPending?: boolean } = {}): void {
    const visible = this.#visible;
    if (id !== undefined && this.#pending?.id === id) {
      this.#pending = undefined;
      this.#host.requestUpdate();
      return;
    }
    if (!visible) return;
    if (id !== undefined && visible.id !== id) return;
    this.#clearTimer();
    this.#visible = undefined;
    if (!options.keepPending && this.#pending) {
      const pending = this.#pending;
      this.#pending = undefined;
      this.#present(pending);
      return;
    }
    this.#host.requestUpdate();
  }

  /** A pointer or focus inside the visible notice: its countdown stops where it is. */
  pause = (): void => {
    this.#clearTimer();
  };

  /** The pointer or focus left: the notice gets its whole timeout again, not what was left of it. */
  resume = (): void => {
    const visible = this.#visible;
    if (!visible) return;
    this.#clearTimer();
    this.#schedule(visible);
  };

  /** The page that drew the notice is gone: nothing it held outlives it. */
  hostDisconnected(): void {
    this.#clearTimer();
    this.#visible = undefined;
    this.#pending = undefined;
  }

  render(): TemplateResult | typeof nothing {
    const visible = this.#visible;
    if (!visible) return nothing;
    return renderToast(visible, { onDismiss: () => this.dismiss(visible.id), onPause: this.pause, onResume: this.resume });
  }

  /** Puts a notice in the visible slot, with its own timer. */
  #present(notice: ToastNotice): void {
    this.#clearTimer();
    this.#visible = notice;
    this.#schedule(notice);
    this.#host.requestUpdate();
  }

  #schedule(notice: ToastNotice): void {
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
