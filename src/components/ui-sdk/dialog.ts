/**
 * `<hui-dialog>`: the one modal box HUI's action dialogs are drawn in — backlog Start, Fork, and Jira's Create and Link —
 * and the only dialog seam those components use.
 *
 * Below the overlay floor in `support.ts` it draws the native `<dialog class="hui-modal-dialog …">` the components have
 * always drawn: `showModal()` promotes it, and the browser owns the top layer, the page's inertness, the focus trap and
 * focus return, and `cancel`. Above the floor it draws the SDK's `<ui-dialog>` with `<ui-dialog-content>` inside it, whose
 * entry is downloaded the moment a dialog first opens (`loader.ts`), never at page load: the library puts the content in
 * the top layer, keeps the rest of the page inert, traps focus and closes on Escape. HUI hands it the three things today's
 * dialogs rely on. An outside press does not close it (`close-on-outside-press="false"`): a click on the backdrop never
 * has. The element focused before `showModal()` becomes the content's `finalFocus`, so focus goes back where the native
 * dialog puts it. And a host that says `dismissible="false"` — the two components whose Cancel is disabled while a request
 * runs — has Escape refused, which is what their own `cancel` guard does below the floor.
 *
 * Both boxes carry the host's `class` and `aria-labelledby`, so `styles/app.css` draws the same box on either path and the
 * accessible name is the title id the component already uses. The host draws no box of its own (`hui-dialog` is
 * `display: contents`) and owns no layout: it renders one box and moves the form the component drew inside it.
 *
 * A close the library starts — Escape, Android's back — reaches the component as its own `cancel` event, the one a native
 * `<dialog>` fires below the floor, so a component's `@cancel` handler is the same on both paths. Its `#close()` then runs
 * exactly once, and the `close()` it makes finds the dialog already closed: one gesture, one close path. A press and an
 * imperative `close()` take that same road.
 *
 * A download that fails leaves the dialog on the native box instead of on nothing: the form is handed back to the host
 * before the box that holds it is replaced, so a chunk a deploy renamed never costs an operator the dialog.
 */
import { LitElement, html, nothing, type TemplateResult } from "lit";

import type { ModalDialog } from "../../lib/modal-dialog.ts";
import { loadDialog } from "./loader.ts";
import { supportsUiSdkOverlays } from "./support.ts";

/** How a dialog is drawn: the SDK's box above the overlay floor, the native `<dialog>` below it. */
export type DialogMode = "sdk" | "native";

/**
 * The SDK's dialog as HUI drives it: the root's own `open` state — the one `<ui-dialog open>` sets, and safe to write
 * before the entry has upgraded the element — and the content, whose `finalFocus` is the element focus returns to.
 */
export type UiSdkDialogBox = {
  root: HTMLElement & { open?: boolean };
  content: HTMLElement & { finalFocus?: unknown };
};

/** What either box carries from its host, and the events it reports back. */
export type DialogBoxOptions = {
  /** The host's `class`, so the box is the one `styles/app.css` draws. */
  className: string;
  /** The host's `aria-labelledby`: the id the component's own title already has. */
  labelledBy: string | null;
  /** Whether Escape may close the box; the native box's `cancel` decides for itself, through the host. */
  dismissible: boolean;
  /** The native `<dialog>`'s `cancel`, forwarded to the host's own. */
  onCancel: (event: Event) => void;
  /** The native `<dialog>`'s `close`. */
  onClose: () => void;
  /** The SDK root's `openchange`, which is how a close the library started is heard. */
  onOpenChange: (event: Event) => void;
};

/** A comment node: Lit's own markers, which the part that owns them finds again by their place in its range. */
const COMMENT_NODE = 8;
/** The reasons the library reports for a dismissal a user asked for: what a native `<dialog>` reports as `cancel`. */
const DISMISSALS = ["escape-key", "back"];

/**
 * One of the two boxes. Both carry the host's `class` and `aria-labelledby`, so the box looks and reads the same on either
 * path, and both report their own events: the native `<dialog>`'s `cancel`, and the library's `openchange`.
 */
export function dialogBox(mode: DialogMode, options: DialogBoxOptions): TemplateResult {
  const name = options.labelledBy || nothing;
  if (mode === "native") {
    return html`<dialog
      class=${options.className}
      aria-labelledby=${name}
      @cancel=${options.onCancel}
      @close=${options.onClose}
    ></dialog>`;
  }
  // The library closes a dialog on an outside press unless it is told not to, and refuses a dismissal while the host is
  // not dismissible: the two settings today's dialogs have always had.
  return html`<ui-dialog
    close-on-outside-press="false"
    dismissible=${options.dismissible ? nothing : "false"}
    @openchange=${options.onOpenChange}
  >
    <ui-dialog-content class=${options.className} aria-labelledby=${name}></ui-dialog-content>
  </ui-dialog>`;
}

/**
 * Moves the nodes the component drew into the box, so the form it renders is the box's content: inside the SDK's focus
 * trap and its top-layer element, and inside the `<dialog>` below the floor. The box and the root that holds it stay
 * where this element rendered them, and so do comment nodes, which are a part's markers rather than content.
 */
export function adoptChildren(host: Node, box: Node): void {
  for (const node of [...host.childNodes]) {
    if (node === box || node.nodeType === COMMENT_NODE || node.contains(box)) continue;
    box.appendChild(node);
  }
}

/** Hands the box's nodes back to the host, before a box that holds them is replaced. Markers stay where they are. */
export function releaseChildren(host: Node, box: Node): void {
  for (const node of [...box.childNodes]) {
    if (node.nodeType !== COMMENT_NODE) host.appendChild(node);
  }
}

/** What a transport is handed, and what a test replaces to stand the SDK path up without the library. */
export type DialogTransportOptions = {
  /** Where HUI's `cancel` is dispatched, and whose document says what held focus before opening. */
  host: EventTarget & { ownerDocument?: Document | null };
  /** Renders the element again, so the box this path needs reaches the page. */
  refresh: () => void;
  /** The overlay floor, `support.ts`'s own check unless a test stands the SDK path up in Node. */
  aboveFloor?: () => boolean;
  /** The entry's download, `loader.ts`'s own unless a test stands the SDK path up in Node. */
  download?: () => Promise<unknown>;
};

/**
 * One dialog's two boxes and the road between them: which box a dialog is drawn in, when it is opened, and which close
 * paths a gesture is worth. The element above it only draws and adopts, so this holds the behaviour a Node test can drive
 * without a DOM or the library.
 */
export class DialogTransport {
  readonly #host: EventTarget & { ownerDocument?: Document | null };
  readonly #refresh: () => void;
  readonly #aboveFloor: () => boolean;
  readonly #download: () => Promise<unknown>;
  #mode: DialogMode;
  /** True once the entry's elements are registered, so the SDK box can be opened. */
  #loaded = false;
  #loading = false;
  /** What the component asked for: true from `showModal()` until the box closes, from whichever side. */
  #open = false;
  /** The element that held focus when this dialog opened: where the SDK returns it. */
  #focused: unknown;
  #native: ModalDialog | undefined;
  #sdk: UiSdkDialogBox | undefined;

  constructor(options: DialogTransportOptions) {
    this.#host = options.host;
    this.#refresh = options.refresh;
    this.#aboveFloor = options.aboveFloor ?? supportsUiSdkOverlays;
    this.#download = options.download ?? loadDialog;
    this.#mode = this.#aboveFloor() ? "sdk" : "native";
  }

  /** The box this dialog draws: the SDK's above the floor, and the native one below it or after a failed download. */
  get mode(): DialogMode {
    return this.#mode;
  }

  /** Whether the dialog is open, as the component asked: false again once its box has closed. */
  get open(): boolean {
    return this.#open;
  }

  /** Makes the box modal, once per open, the way `lib/modal-dialog.ts` asks on every render. */
  showModal(): void {
    if (this.#open) return;
    this.#open = true;
    // Read now rather than when the box opens: above the floor the entry downloads first, and focus may move on while it
    // does, but the dialog was opened from here.
    this.#focused = this.#host.ownerDocument?.activeElement ?? undefined;
    this.#settle();
  }

  /**
   * Closes the box from HUI's side. A second call closes nothing, and neither does the close path a component runs after
   * the library already closed itself: one gesture, one close.
   */
  close(): void {
    if (!this.#open) return;
    this.#open = false;
    const native = this.#native;
    if (native) {
      if (native.open) native.close();
      return;
    }
    const root = this.#sdk?.root;
    if (root?.open) root.open = false;
  }

  /**
   * The element rendered these boxes. The one this path uses is opened if the component has asked for it, and an entry
   * that has not arrived yet is asked for here, so nothing is downloaded before a dialog opens.
   */
  rendered(boxes: { native?: ModalDialog; sdk?: UiSdkDialogBox }): void {
    this.#native = boxes.native;
    this.#sdk = boxes.sdk;
    this.#settle();
  }

  /** The library's own report: a close HUI did not start is the `cancel` a native `<dialog>` fires below the floor. */
  readonly sdkChanged = (event: Event): void => {
    const detail = (event as CustomEvent<{ value?: boolean; reason?: string }>).detail;
    if (detail?.value !== false || !this.#open) return;
    this.#open = false;
    if (!DISMISSALS.includes(detail.reason ?? "")) return;
    this.#host.dispatchEvent(new Event("cancel", { cancelable: true }));
  };

  /**
   * The native `<dialog>`'s `cancel`: the component answers HUI's own event, exactly as it answered the dialog's, and a
   * refused cancel keeps the box open.
   */
  readonly nativeCancel = (event: Event): void => {
    if (!this.#host.dispatchEvent(new Event("cancel", { cancelable: true }))) event.preventDefault();
  };

  /** The native `<dialog>` closed, from either side, so HUI's own `open` matches the box. */
  readonly nativeClosed = (): void => {
    this.#open = false;
  };

  #settle(): void {
    if (!this.#open) return;
    const native = this.#native;
    if (native) {
      if (!native.open) native.showModal();
      return;
    }
    const sdk = this.#sdk;
    if (!sdk) return;
    if (!this.#loaded) {
      this.#start();
      return;
    }
    if (sdk.content.finalFocus !== this.#focused) sdk.content.finalFocus = this.#focused;
    if (!sdk.root.open) sdk.root.open = true;
  }

  /** One download, started when a dialog first opens, shared by every render until it lands. */
  #start(): void {
    if (this.#loading || this.#loaded) return;
    this.#loading = true;
    void this.#download().then(() => {
      this.#loading = false;
      this.#loaded = true;
      this.#refresh();
    }, () => {
      // The entry never arrived (an offline first visit, a chunk a deploy renamed): the native box is the dialog, so the
      // operator still gets the form. Only a reload retries a failed import (see `loader.ts`); the next dialog asks again.
      this.#loading = false;
      this.#mode = "native";
      this.#refresh();
    });
  }
}

/** The box this element drew, with the library's root above the floor. */
type DrawnBox =
  | { kind: "native"; box: HTMLDialogElement }
  | { kind: "sdk"; root: HTMLElement & { open?: boolean }; content: HTMLElement & { finalFocus?: unknown } };

/**
 * `<hui-dialog>`: renders one of the two boxes around the form its caller draws, and offers the contract of a native
 * `<dialog>` — `open`, `showModal()`, `close()` and `cancel` — so a component keeps the code it had.
 */
export class HuiDialog extends LitElement {
  static override properties = { dismissible: { type: String } };
  /**
   * `"false"` while Escape must not close the dialog, for as long as the component's own Cancel is disabled: forwarded to
   * the SDK box, which refuses a dismissal. Below the floor the component's `cancel` guard is what refuses it.
   */
  declare dismissible: string | undefined;

  readonly #transport: DialogTransport;
  /** The mode the box on the page was drawn for, so a box that replaces it hands its content back first. */
  #drawn: DialogMode | undefined;

  constructor() {
    super();
    this.#transport = new DialogTransport({ host: this, refresh: () => this.requestUpdate() });
  }

  override createRenderRoot() {
    return this;
  }

  /** Whether the component has asked for the box: true from `showModal()` until it closes, from either side. */
  get open(): boolean {
    return this.#transport.open;
  }

  /** Promotes the box, once per open, as `showModal()` on a native `<dialog>` does. */
  showModal(): void {
    this.#transport.showModal();
  }

  /** Closes the box from HUI's side. A dialog the library already closed closes nothing here. */
  close(): void {
    this.#transport.close();
  }

  protected override willUpdate(): void {
    // A box replaced by the other path takes the caller's form with it unless it is handed back first: Lit removes the
    // template it drew, and the form lives inside it.
    const drawn = this.#box();
    if (drawn && this.#drawn !== undefined && this.#drawn !== this.#transport.mode) releaseChildren(this, this.#node(drawn));
    this.#drawn = this.#transport.mode;
  }

  protected override updated(): void {
    const drawn = this.#box();
    if (!drawn) return;
    adoptChildren(this, this.#node(drawn));
    this.#transport.rendered(drawn.kind === "sdk"
      ? { sdk: { root: drawn.root, content: drawn.content } }
      : { native: drawn.box });
  }

  override render(): TemplateResult {
    return dialogBox(this.#transport.mode, {
      className: this.className,
      labelledBy: this.getAttribute("aria-labelledby"),
      dismissible: this.dismissible !== "false",
      onCancel: this.#transport.nativeCancel,
      onClose: this.#transport.nativeClosed,
      onOpenChange: this.#transport.sdkChanged,
    });
  }

  /** The box this render drew: the `<dialog>` below the floor, the SDK's content above it. */
  #box(): DrawnBox | undefined {
    const root = this.querySelector<HTMLElement & { open?: boolean }>(":scope > ui-dialog");
    const content = root?.querySelector<HTMLElement & { finalFocus?: unknown }>("ui-dialog-content");
    if (root && content) return { kind: "sdk", root, content };
    const native = this.querySelector<HTMLDialogElement>(":scope > dialog");
    return native ? { kind: "native", box: native } : undefined;
  }

  /** The element that holds the caller's form: the box itself. */
  #node(drawn: DrawnBox): HTMLElement {
    return drawn.kind === "sdk" ? drawn.content : drawn.box;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-dialog": HuiDialog;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-dialog")) {
  customElements.define("hui-dialog", HuiDialog);
}
