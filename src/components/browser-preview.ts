/**
 * The agent's browser as a card in the transcript: the shared computer-use card (`components/computer-use.ts`)
 * filled with the chat's wording. It decides between streaming and a single snapshot from the turn and the card's
 * visibility; the browser itself and its frames stay with the gateway and the shared view controller. Selecting
 * the page opens the conversation's browser view in the Work pane, and a tab waiting for the operator says so in
 * the card and offers the way into that view.
 *
 * No decorators: the chat view (and so this module) also loads in Node tests.
 */
import { html, nothing, type PropertyValues } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import { icons } from "../lib/icons.ts";
import { connectBrowserView } from "../api/browser.ts";
import { BrowserViewController } from "../controllers/browser-view-controller.ts";
import {
  browserPreviewBadge, browserPreviewDisplay, browserStepIcon, frameRatio, handoffNotice,
} from "../lib/browser-view.ts";
import {
  renderBrowserCursor, renderComputerUseCard, renderComputerUseFoot, type ComputerUseModel,
} from "./computer-use.ts";

/**
 * What the agent's browser shows, in the chat under its latest browser
 * activity. It streams while the agent's turn runs and the card is on screen,
 * then keeps the last frame; an idle card takes one fresh frame when it first
 * appears. Selecting the page opens the conversation's browser view in the
 * Work pane (where the operator answers a tab waiting for them).
 *
 * No decorators: the chat view (and so this module) also loads in Node tests.
 */
export class BrowserPreview extends HuiElement {
  static override properties = {
    sessionId: { type: String },
    live: { type: Boolean },
    pending: { type: Boolean },
    visible: { type: Boolean },
    model: { attribute: false },
    onExpand: { attribute: false },
    onScreen: { state: true },
    now: { state: true },
  };
  declare sessionId: string;
  /** The agent is working in the turn this preview belongs to. */
  declare live: boolean;
  /** The latest browser call is still running. */
  declare pending: boolean;
  /** False while the chat pane itself is hidden. */
  declare visible: boolean;
  /** The conversation's model, named in the card's head when it is known. */
  declare model: ComputerUseModel | undefined;
  declare onExpand: (() => void) | undefined;
  /** Internal: the card intersects the viewport (with a margin). */
  declare onScreen: boolean;
  /** Internal: clock for the action's relative time. */
  declare now: number;
  private readonly browser = new BrowserViewController(this, connectBrowserView);
  private observer: IntersectionObserver | undefined;
  private clock: ReturnType<typeof setInterval> | undefined;
  /** An idle preview refreshes once per mount, then stays still. */
  private snapshotTaken = false;
  /** A cached/previous frame does not count as a frame from the current stream. */
  private streamStartFrame: BrowserViewController["frame"];

  constructor() {
    super();
    this.sessionId = "";
    this.live = false;
    this.pending = false;
    this.visible = true;
    this.model = undefined;
    this.onExpand = undefined;
    this.onScreen = false;
    this.now = Date.now();
  }

  override connectedCallback() {
    super.connectedCallback();
    if (typeof IntersectionObserver === "function") {
      this.observer = new IntersectionObserver(([entry]) => { this.onScreen = Boolean(entry?.isIntersecting); }, { rootMargin: "160px 0px" });
      this.observer.observe(this);
    } else this.onScreen = true;
    this.clock = setInterval(() => { if (this.onScreen) this.now = Date.now(); }, 15_000);
  }

  override disconnectedCallback() {
    this.observer?.disconnect();
    this.observer = undefined;
    clearInterval(this.clock);
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues) {
    if (!changed.has("sessionId") && !changed.has("live") && !changed.has("visible") && !changed.has("onScreen")) return;
    if (changed.has("sessionId")) {
      this.browser.disconnect();
      this.snapshotTaken = false;
    }
    const shown = Boolean(this.sessionId) && this.visible && this.onScreen;
    if (shown && this.live) {
      this.snapshotTaken = false;
      const starting = this.browser.mode !== "stream";
      this.browser.connect(this.sessionId, "stream");
      if (starting) this.streamStartFrame = this.browser.frame;
    } else {
      if (this.browser.mode === "stream") {
        // Cancellation is not a snapshot: a hidden turn still needs its final page,
        // and even a visible stream may stop before its first frame arrives.
        this.browser.disconnect();
        if (shown && this.browser.frame && this.browser.frame !== this.streamStartFrame) this.snapshotTaken = true;
      }
      if (shown && !this.snapshotTaken) {
        this.snapshotTaken = true;
        this.browser.connect(this.sessionId, "snapshot");
      }
    }
  }

  override render() {
    const { view, frame, action, pointer, connection } = this.browser;
    const display = browserPreviewDisplay({ view, frame, connection, live: this.live, pending: this.pending });
    if (display.body === "none") return nothing;
    const expand = this.onExpand;
    const handoff = view?.handoff;
    const notice = handoff ? handoffNotice(handoff) : undefined;
    const badge = browserPreviewBadge(display, handoff);
    const page = frame
      ? html`<img src=${frame.src} width=${frame.width} height=${frame.height} draggable="false"
            alt=${`What the agent's browser shows: ${display.title}`} />
          ${pointer ? renderBrowserCursor(pointer) : nothing}`
      : html`<span class="hui-cu__empty" role="status"
          >${display.body === "loading" ? html`<span class="hui-cu__spin" aria-hidden="true"></span>` : nothing}${this.pending
            ? "Opening the page…"
            : "Waiting for the page…"}</span
        >`;
    // A tab waiting for the operator says so above the footer, with the way into the view where it can be answered.
    const extra = handoff && notice
      ? html`<div class="hui-cu__notice hui-cu__notice--handoff">
          <p class="hui-cu__notice-text"><strong>${notice.lead}</strong> ${notice.detail}</p>
          ${expand ? html`<button type="button" class="hui-cu__btn" @click=${expand}>${handoff.by === "operator" ? "Open the view" : "Take over"}</button>` : nothing}
        </div>`
      : undefined;
    const open = expand
      ? html`<button type="button" class="hui-cu__btn" @click=${expand}>${icons.panelRightOpen}<span>Open browser view</span></button>`
      : undefined;
    const foot = action || open
      ? renderComputerUseFoot({
          ...(action ? { step: { icon: browserStepIcon(action.kind), label: action.text, busy: display.chip === "live" && this.pending, time: { at: action.at, now: this.now } } } : {}),
          ...(open ? { controls: open } : {}),
        })
      : undefined;
    return renderComputerUseCard({
      ...(this.model ? { model: this.model } : {}),
      badge,
      address: display.url || "about:blank",
      ...(display.title ? { addressTooltip: display.title } : {}),
      ratio: frameRatio(frame),
      page,
      // Only a frame opens the Work pane: the placeholder is a plain page, not a button.
      ...(expand && frame ? { onPageClick: expand, pageLabel: `Open ${display.title} in the browser view` } : {}),
      ...(extra ? { extra } : {}),
      ...(foot ? { foot } : {}),
      className: `hui-browser-preview ${display.chip === "closed" ? "hui-browser-preview--closed" : ""}`,
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-browser-preview")) customElements.define("hui-browser-preview", BrowserPreview);
