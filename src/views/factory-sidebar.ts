/**
 * The Software Factory's floating Chief of Staff assistant bubble (pinned to the bottom-right corner) and its elevated
 * chat popover hosting General Chief's live embedded HUI session (`<hui-app embedded-pane>`). Keeping Chief in a
 * floating bubble/popover gives the Control Room and Task View full width while keeping one-click access to Chief with
 * HUI's exact native session chat and composer alignment. The popover's Escape rides on a capture-and-bubble pair on the
 * window while it is open — not on the widget's own subtree — so one press closes it with focus anywhere in the page,
 * every inner Escape consumer and overlay keeps the first press, and a hover card that consumes Escape in document
 * capture still lets the popover close with it.
 */
import { html, nothing, type Part, type TemplateResult } from "lit";
import { AsyncDirective } from "lit/async-directive.js";
import { directive } from "lit/directive.js";
import type { FactoryChiefResponse } from "../api/schema/factory.ts";
import { hoverCardShowing } from "../components/badge-hovercard.ts";
import { hasOpenWebAwesomePopup } from "../lib/web-awesome.ts";

export type FactoryChiefPopoverHandlers = {
  onToggleOpen: () => void;
  onToggleFullscreen: () => void;
  onOpenChief: () => void;
  onOpenSession: (sessionId: string) => void;
};

export type FactoryChiefPopoverProps = {
  open: boolean;
  fullscreen: boolean;
  chief: FactoryChiefResponse | undefined;
  chiefLoading: boolean;
  chiefError: string;
  /** The embedded live Chief of Staff session chat rendered by `src/hui-app.ts`. */
  chiefChat: TemplateResult | undefined;
  handlers: FactoryChiefPopoverHandlers;
};

const chatIcon = html`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
const closeIcon = html`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const expandIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`;
const maximizeIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
const minimizeIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`;

export type ChiefEscapeOptions = {
  open: boolean;
  fullscreen: boolean;
  handlers: Pick<FactoryChiefPopoverHandlers, "onToggleOpen" | "onToggleFullscreen">;
};

/**
 * A layer on top of the page that owns Escape before the Chief popover does: a native dialog in the press's path or
 * open anywhere in the page, or a Web Awesome popup, menu or select (`lib/web-awesome.ts`). The press is that layer's,
 * so the popover leaves it alone and closes on the next one. A `<details>` fold in the transcript owns nothing: Escape
 * in one is still the popover's, so it is no guard here.
 */
function innerOverlayOwnsEscape(event: Event, path: readonly EventTarget[], scope: Document | undefined): boolean {
  const dialogInPath = path.some((target) => {
    const element = target as Partial<HTMLElement> & { open?: unknown };
    return element.localName === "dialog" && element.open === true;
  });
  if (dialogInPath) return true;
  // A modal elsewhere in the page (the command palette, a dialog) keeps the press for itself wherever focus sits.
  if (scope?.querySelector("dialog[open]")) return true;
  return hasOpenWebAwesomePopup(pressWithPath(event, path), scope);
}

/** The elements a press travels. A synthetic press in a test may carry no `composedPath` at all. */
function pressPath(event: Event): readonly EventTarget[] {
  return typeof event.composedPath === "function" ? event.composedPath() : [];
}

/** `hasOpenWebAwesomePopup` reads the press's path, so hand it a press that reports the path already read. */
function pressWithPath(event: Event, path: readonly EventTarget[]): Event {
  return typeof event.composedPath === "function" ? event : ({ composedPath: () => path } as unknown as Event);
}

/** Whether a press is one the popover could act on: an Escape this input is not composing. */
function isPlainEscape(event: KeyboardEvent): boolean {
  return event.key === "Escape" && !event.isComposing;
}

/**
 * Registers the window Escape the Chief popover's dismissal rides on, and returns the teardown that removes both
 * listeners with the capture flags they were added with. Two phases, for two different questions:
 *
 * - The capture listener runs before anything inside the page, which is the only way to see a press that a hover card
 *   takes for itself: `BadgeHovercardController.#keyDown` listens on the document in capture and closes the card with
 *   `preventDefault` + `stopPropagation`, so the press would never reach a window bubble listener. When the controller
 *   reports a card open (`hoverCardShowing`), that press is going to be consumed there, so the popover takes it now
 *   without stopping it and the card closes as it wants to. Nothing else happens in capture: the press is left alone.
 * - The bubble listener runs after every inner element and document listener, including `hui-app`'s document-bubble
 *   global Escape, so a dictation cancel, a composer picker, a reasoning fold, the position rail or a dialog keeps the
 *   first press and the popover closes on the next one. It runs only for the press this binding's own capture saw.
 */
export function bindChiefEscape(
  isOpen: () => boolean,
  onEscape: () => void,
  target: Pick<Window, "addEventListener" | "removeEventListener"> | undefined = typeof window === "undefined" ? undefined : window,
  scope: Document | undefined = typeof document === "undefined" ? undefined : document,
  hoverCardOpen: () => boolean = hoverCardShowing,
): () => void {
  if (!target) return () => undefined;
  // The press this binding's capture phase saw and left to the page: only that same press may close the popover.
  let pending: Event | undefined;

  const onCapture = (event: KeyboardEvent) => {
    pending = undefined;
    if (!isPlainEscape(event) || event.defaultPrevented || !isOpen()) return;
    if (innerOverlayOwnsEscape(event, pressPath(event), scope)) return;
    if (hoverCardOpen()) {
      event.preventDefault();
      onEscape();
      return;
    }
    pending = event;
  };

  const onBubble = (event: KeyboardEvent) => {
    if (pending !== event || !isPlainEscape(event)) return;
    pending = undefined;
    if (!isOpen()) return;
    // An inner handler — an open dialog, the composer's picker, dictation, a reasoning fold, the position rail — took
    // this press already.
    if (event.defaultPrevented) return;
    event.preventDefault();
    onEscape();
  };

  target.addEventListener("keydown", onCapture, true);
  target.addEventListener("keydown", onBubble, false);
  return () => {
    target.removeEventListener("keydown", onCapture, true);
    target.removeEventListener("keydown", onBubble, false);
  };
}

/** Which dismissal an Escape asks the open popover for: leaving fullscreen comes first, then closing it. */
export function dismissChiefPopover(options: Pick<ChiefEscapeOptions, "fullscreen" | "handlers">): void {
  if (options.fullscreen) options.handlers.onToggleFullscreen();
  else options.handlers.onToggleOpen();
}

/** How `ChiefEscapeBinding` puts a binding on the page: `bindChiefEscape`, replaced in tests by a counted one. */
export type ChiefEscapeBinder = (isOpen: () => boolean, onEscape: () => void) => () => void;

/**
 * One binding per widget: the binding holds the widget's latest open state and handlers, which a rerender moves while
 * the listeners do not change, and it is what the directive (and the view tests, without a DOM) drive.
 *
 * A closed popover leaves no listener on the window at all, and a widget lit has disconnected never adds one: lit can
 * deliver a directive update while the node is off the page, so an update alone is not proof that the widget is live.
 */
export class ChiefEscapeBinding {
  readonly #bind: ChiefEscapeBinder;
  #options: ChiefEscapeOptions | undefined;
  #connected = false;
  #teardown: (() => void) | undefined;

  constructor(bind: ChiefEscapeBinder = (isOpen, onEscape) => bindChiefEscape(isOpen, onEscape)) {
    this.#bind = bind;
  }

  update(options: ChiefEscapeOptions, connected: boolean): void {
    this.#options = options;
    this.#connected = connected;
    this.sync();
  }

  disconnected(): void {
    this.#connected = false;
    this.unbind();
  }

  reconnected(): void {
    this.#connected = true;
    this.sync();
  }

  private sync() {
    if (this.#connected && this.#options?.open === true) this.bind();
    else this.unbind();
  }

  private bind() {
    if (this.#teardown) return;
    this.#teardown = this.#bind(
      () => this.#options?.open === true,
      () => {
        // The latest options, so a handler a rerender replaced is the one Escape calls.
        if (this.#options) dismissChiefPopover(this.#options);
      },
    );
  }

  private unbind() {
    this.#teardown?.();
    this.#teardown = undefined;
  }
}

/** The widget's Escape binding as a lit directive: it only forwards the render lifecycle to `ChiefEscapeBinding`. */
class ChiefEscapeDirective extends AsyncDirective {
  readonly #binding = new ChiefEscapeBinding();

  /** Draws nothing: the binding goes on the page in `update`, not in the markup this returns. */
  render(_options: ChiefEscapeOptions) {
    return nothing;
  }

  override update(_part: Part, [options]: [ChiefEscapeOptions]) {
    this.#binding.update(options, this.isConnected);
    return nothing;
  }

  protected override disconnected() {
    this.#binding.disconnected();
  }

  protected override reconnected() {
    this.#binding.reconnected();
  }
}

/** Binds the popover's window Escape for as long as the widget says it is open. */
const chiefEscape = directive(ChiefEscapeDirective);

/** Floating bottom-right Chief of Staff bubble and chat popover (with fullscreen toggle). */
export function renderFactoryChiefWidget(props: FactoryChiefPopoverProps): TemplateResult {
  const chief = props.chief;
  return html`<div class="factory-chief-widget" data-testid="factory-chief-widget" data-open=${String(props.open)} data-fullscreen=${String(props.fullscreen)}>
    ${chiefEscape({ open: props.open, fullscreen: props.fullscreen, handlers: props.handlers })}
    ${props.open ? html`<section id="factory-chief-popover" class="factory-chief-popover ${props.fullscreen ? "factory-chief-popover--fullscreen" : ""}"
      role="dialog" aria-label="Chief of Staff" data-testid="factory-chief-popover">
      <header class="factory-chief-popover__head">
        <div class="factory-chief-popover__identity">
          <span class="factory-chief-popover__dot" aria-hidden="true"></span>
          <h2 class="factory-chief-popover__title">Chief of Staff</h2>
        </div>
        <div class="factory-chief-popover__actions">
          <button type="button" class="btn btn--ghost btn--icon" data-testid="factory-chief-fullscreen"
            aria-label=${props.fullscreen ? "Exit fullscreen" : "Fullscreen Chief of Staff"}
            data-hui-tooltip=${props.fullscreen ? "Exit fullscreen" : "Fullscreen"}
            aria-pressed=${String(props.fullscreen)}
            @click=${() => props.handlers.onToggleFullscreen()}>${props.fullscreen ? minimizeIcon : maximizeIcon}</button>
          ${chief ? html`<button type="button" class="btn btn--ghost btn--icon" data-testid="factory-open-chief-session"
            aria-label="Open full conversation" data-hui-tooltip="Open full conversation"
            @click=${() => props.handlers.onOpenSession(chief.sessionId)}>${expandIcon}</button>` : nothing}
          <button type="button" class="btn btn--ghost btn--icon" data-testid="factory-chief-close"
            aria-label="Close Chief of Staff" data-hui-tooltip="Close (Esc)"
            @click=${() => props.handlers.onToggleOpen()}>${closeIcon}</button>
        </div>
      </header>
      <div class="factory-chief-popover__body" data-testid="factory-sidebar-chief">
        ${props.chiefError
          ? html`<div class="factory-chief-popover__state">
              <p class="factory-error" role="alert">${props.chiefError}</p>
              <button type="button" class="btn btn--sm" data-testid="factory-open-chief"
                ?disabled=${props.chiefLoading} @click=${() => props.handlers.onOpenChief()}>Retry</button>
            </div>`
          : props.chiefChat
            ? props.chiefChat
            : html`<div class="factory-chief-popover__state">
                <p class="factory-empty" role="status">${props.chiefLoading ? "Connecting to Chief of Staff…" : "Chief of Staff is ready."}</p>
                ${!props.chiefLoading ? html`<button type="button" class="btn btn--sm primary" data-testid="factory-open-chief"
                  @click=${() => props.handlers.onOpenChief()}>Start conversation</button>` : nothing}
              </div>`}
      </div>
    </section>` : nothing}
    <button type="button" class="factory-chief-fab ${props.open ? "factory-chief-fab--open" : ""}"
      data-testid="factory-chief-fab"
      aria-label=${props.open ? "Close Chief of Staff" : "Chat with Chief of Staff"}
      aria-expanded=${String(props.open)}
      aria-controls="factory-chief-popover"
      data-hui-tooltip=${props.open ? "Close Chief of Staff" : "Chief of Staff"}
      @click=${() => props.handlers.onToggleOpen()}>
      ${props.open ? closeIcon : chatIcon}
    </button>
  </div>`;
}
