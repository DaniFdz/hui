/**
 * The browser Work view: the larger live view of one session's agent browser, inside a Work pane tab. Streaming, tabs
 * and pointer marks come from the shared browser view controller; this element fits the frame to the view and stops
 * streaming while the view is hidden. It watches, and while a tab waits for its operator it is also where they drive
 * it: their pointer, wheel and keys go to it, a paste and Cmd/Ctrl+C/V use this device's clipboard, and
 * Continue ends the wait. With no wait holding the tab, the toolbar offers to take it,
 * which stops the agent's run and leaves the tab open for the operator. The Work pane owns the tab, its caption and
 * closing (`views/work/browser.ts`).
 */
import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { HuiElement } from "../lit/hui-element.ts";
import { connectBrowserView } from "../api/browser.ts";
import type { BrowserHandoff, BrowserViewControl } from "../api/schema/browser.ts";
import { BrowserViewController } from "../controllers/browser-view-controller.ts";
import { browserTabOptions, browserViewEmptyMessage, browserViewStatus, drivingActivity, drivingLabel, fitFrame, handoffNotice, insertableText, operatorDriving, operatorKey, operatorPoint, relativeTime, takeoverAvailable, touchMoved, touchWheel, type Size } from "../lib/browser-view.ts";
import { renderPicker } from "../views/settings-picker.ts";

const INPUT_HIGH_WATER = 256 * 1024;
const INPUT_LOW_WATER = 64 * 1024;
const INPUT_QUEUE_LIMIT = 128;
const WHEEL_DELTA_LIMIT = 100_000;

type DrivingControl = Exclude<BrowserViewControl, { action: "select" | "takeover" | "continue" }>;
type InputControl<T = DrivingControl> = T extends DrivingControl ? Omit<T, "since" | "by"> : never;

/** The larger live view beside the chat: follows the agent's current tab
 * unless the operator picks another, and marks where the agent clicks. */
@customElement("hui-browser-pane")
export class BrowserPane extends HuiElement {
  @property() ownerSessionId = "";
  @property({ type: Boolean }) visible = true;
  @property({ type: Boolean }) enabled = true;
  @state() private box: Size | undefined;
  @state() private now = Date.now();
  private moveFrame: number | undefined;
  private pendingMove: (() => void) | undefined;
  /** The button held on the page, kept across a pointercancel whose own button is -1. */
  private pressedButton: "left" | "right" | undefined;
  private heldPointer: { tabId: string; x: number; y: number; button: "left" | "right" } | undefined;
  private deliveredPointer: { tabId: string; x: number; y: number; button: "left" | "right" } | undefined;
  private inputHandoff: BrowserHandoff | undefined;
  private touches = new Map<number, { clientX: number; clientY: number }>();
  private touchStart: { clientX: number; clientY: number } | undefined;
  private touchMulti = false;
  private wheelFrame: number | undefined;
  private inputQueue: BrowserViewControl[] = [];
  @state() private inputPaused = false;
  @state() private inputRefused = false;
  @state() private inputRefusalCode = "";
  private creditPaused = false;
  private highFrames = 0;
  private continuing = false;
  private pendingSelection: { tabId: string | null; timer: ReturnType<typeof setTimeout>; select: boolean } | undefined;
  @state() private cancelledLocalInput = 0;
  private readonly browser = new BrowserViewController(this, connectBrowserView, () => this.resetInput(false), () => this.validateInput());
  /** The last copied selection written to this device's clipboard. */
  private lastClipboardSeq = 0;
  /** A held press that became a long press: the page gets one context click, not two. */
  private longPress: ReturnType<typeof setTimeout> | undefined;
  private longPressed = false;
  private secondaryGesture = false;
  private pendingPrimary: { pointerId: number; at: { clientX: number; clientY: number }; detail: number } | undefined;
  private clock: ReturnType<typeof setInterval> | undefined;
  private resizeObserver: ResizeObserver | undefined;

  constructor() {
    super();
    this.browser.onInput((accepted, reason) => {
      if (!accepted) { this.inputRefused = true; this.inputRefusalCode = reason ?? ""; }
      if (this.inputHandoff && this.wheelFrame === undefined) this.wheelFrame = requestAnimationFrame(() => this.flushInput());
    });
  }

  override connectedCallback() {
    super.connectedCallback();
    this.clock = setInterval(() => { if (this.visible) this.now = Date.now(); }, 5_000);
  }

  protected override willUpdate(changed: PropertyValues) {
    this.validateInput();
    // Hidden views (another tab, a collapsed pane, another conversation) stop streaming.
    if (!changed.has("ownerSessionId") && !changed.has("visible")) return;
    if (changed.has("ownerSessionId")) { this.resetInput(); this.cancelledLocalInput = 0; this.inputRefused = false; this.inputRefusalCode = ""; }
    if (this.visible && this.ownerSessionId) this.browser.connect(this.ownerSessionId, "stream");
    else { this.resetInput(); this.browser.disconnect(); }
  }

  override updated() {
    const clipboard = this.browser.clipboard;
    if (clipboard && clipboard.seq !== this.lastClipboardSeq) {
      this.lastClipboardSeq = clipboard.seq;
      this.browser.clipboard = undefined;
      void this.writeClipboard(clipboard.text);
    }
    const surface = this.querySelector<HTMLElement>(".hui-browser-surface");
    if (!surface || this.resizeObserver) return;
    this.resizeObserver = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const style = getComputedStyle(surface);
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      this.box = { width: surface.clientWidth - padX, height: surface.clientHeight - padY };
    });
    this.resizeObserver.observe(surface);
  }

  override disconnectedCallback() {
    clearInterval(this.clock);
    this.resetInput();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    super.disconnectedCallback();
  }

  /** Release a page press and discard queued input before the pane stops streaming. */
  private resetInput(release = true) {
    clearTimeout(this.longPress);
    this.longPress = undefined;
    if (this.pendingSelection) clearTimeout(this.pendingSelection.timer);
    this.pendingSelection = undefined;
    const queuedRelease = release && this.deliveredPointer && this.inputQueue.some((item) => item.action === "pointer" && item.kind === "up" && item.button === this.deliveredPointer?.button);
    this.cancelledLocalInput += this.inputQueue.length - (queuedRelease ? 1 : 0);
    if (release && this.deliveredPointer && this.inputHandoff) this.browser.send({ action: "pointer", kind: "up", ...this.deliveredPointer, since: this.inputHandoff.since, by: this.inputHandoff.by });
    this.heldPointer = undefined;
    this.deliveredPointer = undefined;
    this.inputHandoff = undefined;
    if (this.moveFrame !== undefined) cancelAnimationFrame(this.moveFrame);
    this.moveFrame = undefined;
    this.pendingMove = undefined;
    this.pressedButton = undefined;
    this.touches.clear();
    this.touchStart = undefined;
    this.touchMulti = false;
    if (this.wheelFrame !== undefined) cancelAnimationFrame(this.wheelFrame);
    this.wheelFrame = undefined;
    this.inputQueue = [];
    this.inputPaused = false;
    this.creditPaused = false;
    this.highFrames = 0;
    this.continuing = false;
    this.longPressed = false;
    this.secondaryGesture = false;
    this.pendingPrimary = undefined;
  }

  private select(tabId: string | null) {
    if (this.pendingSelection) { this.pendingSelection.tabId = tabId; return; }
    if (!this.inputHandoff || !this.inputValid()) {
      this.resetInput();
      this.browser.select(tabId);
      return;
    }
    // Freeze the gesture before changing tabs; accepted input and its release
    // must keep their original lease and stay in order.
    if (this.moveFrame !== undefined) cancelAnimationFrame(this.moveFrame);
    this.moveFrame = undefined;
    const move = this.pendingMove;
    this.pendingMove = undefined;
    move?.();
    if (this.heldPointer) this.sendInput({ action: "pointer", kind: "up", ...this.heldPointer });
    this.continuing = true;
    const deadline = this.inputHandoff.inputDeadline ? Date.parse(this.inputHandoff.inputDeadline) : NaN;
    const delay = Number.isFinite(deadline) ? Math.max(0, Math.min(5_000, deadline - Date.now())) : 5_000;
    const timer = setTimeout(() => this.finishSelection(true), delay);
    this.pendingSelection = { tabId, timer, select: true };
    if (!this.inputQueue.length) this.finishSelection(false);
    else if (this.wheelFrame === undefined) this.wheelFrame = requestAnimationFrame(() => this.flushInput());
  }

  private finishSelection(cancel: boolean) {
    const selection = this.pendingSelection;
    if (!selection) return;
    this.resetInput(cancel);
    if (selection.select) this.browser.select(selection.tabId);
  }

  private continueHandoff(tabId: string) {
    if (this.continuing) return;
    if (!this.inputHandoff) {
      const handoff = this.browser.view?.handoff;
      if (!handoff || handoff.tabId !== tabId || this.browser.connection !== "live" || !operatorDriving(this.browser.view)) return;
      this.inputHandoff = { ...handoff };
    }
    if (!this.inputValid() || this.inputHandoff.tabId !== tabId) { this.resetInput(false); return; }
    // A pending move and release belong before Continue, even behind an earlier wheel.
    if (this.moveFrame !== undefined) cancelAnimationFrame(this.moveFrame);
    this.moveFrame = undefined;
    const move = this.pendingMove;
    this.pendingMove = undefined;
    move?.();
    if (this.heldPointer) this.sendInput({ action: "pointer", kind: "up", ...this.heldPointer });
    clearTimeout(this.longPress);
    this.longPress = undefined;
    this.continuing = true;
    this.inputQueue.push({ action: "continue", tabId, since: this.inputHandoff.since, by: this.inputHandoff.by });
    if (this.wheelFrame === undefined) this.wheelFrame = requestAnimationFrame(() => this.flushInput());
  }

  /** The operator takes the watched tab: the agent's run stops and the tab waits for them. */
  private takeControl() {
    const tabId = this.browser.view?.watching;
    if (!tabId) return;
    this.browser.send({ action: "takeover", tabId });
  }

  /** Text pasted onto the driving frame goes into the page's focused field at its caret. */
  private paste(event: ClipboardEvent) {
    const tabId = this.browser.view?.handoff?.tabId;
    const text = insertableText(event.clipboardData?.getData("text") ?? "");
    if (!tabId || !text) return;
    event.preventDefault();
    this.sendInput({ action: "insert", tabId, text });
  }

  /** Write the page's copied selection to this device's clipboard; a browser that refuses still gets the
   * legacy copy path. The value never enters a text node, a tooltip or a log. */
  private async writeClipboard(text: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {}
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    try {
      document.execCommand("copy");
    } finally {
      area.remove();
      this.querySelector<HTMLElement>(".hui-browser-frame")?.focus();
    }
  }

  private copy() {
    const tabId = this.browser.view?.handoff?.tabId;
    if (tabId) this.sendInput({ action: "copy", tabId });
  }

  /** Their input reaches the browser only through the tab's wait, never by viewing it. */
  private pointer(at: { clientX: number; clientY: number }, kind: "down" | "move" | "up", element: HTMLElement, button: "left" | "right", clickCount = 1) {
    const handoff = this.browser.view?.handoff;
    const frame = this.browser.frame?.tabId === handoff?.tabId ? this.browser.frame : undefined;
    if (!handoff || !frame) return;
    const point = operatorPoint(at, element.getBoundingClientRect(), frame);
    if (!point) return;
    this.sendInput({ action: "pointer", tabId: handoff.tabId, kind, x: point.x, y: point.y, button, clickCount });
  }

  /** A right click at the pointer: the page's own context menu, from a long press or a secondary click. */
  private contextAt(at: { clientX: number; clientY: number }, element: HTMLElement) {
    this.pointer(at, "down", element, "right", 1);
    this.pointer(at, "up", element, "right", 1);
  }

  private contextMenu(event: MouseEvent) {
    event.preventDefault();
    // A physical secondary button already has its own forwarded down/up pair.
    if (this.longPressed || (event.button === 2 && this.secondaryGesture)) return;
    this.contextAt(event, event.currentTarget as HTMLElement);
  }

  /** Moves arrive faster than a phone link wants to carry them: one per frame. */
  private move(event: PointerEvent) {
    if (event.pointerType === "touch") { this.touchMove(event); return; }
    const element = event.currentTarget as HTMLElement;
    const at = { clientX: event.clientX, clientY: event.clientY };
    if (this.longPressed && (event.buttons & 1)) return;
    if (this.pendingPrimary) {
      if (event.pointerId !== this.pendingPrimary.pointerId || !touchMoved(this.pendingPrimary.at, at)) return;
      if (this.longPress) { clearTimeout(this.longPress); this.longPress = undefined; }
      const pending = this.pendingPrimary;
      this.pendingPrimary = undefined;
      this.pressedButton = "left";
      this.pointer(pending.at, "down", element, "left", pending.detail);
    }
    const button = this.pressedButton ?? "left";
    this.pendingMove = () => this.pointer(at, "move", element, button);
    if (this.moveFrame !== undefined) return;
    this.moveFrame = requestAnimationFrame(() => {
      this.moveFrame = undefined;
      const send = this.pendingMove;
      this.pendingMove = undefined;
      send?.();
    });
  }

  private touchMove(event: PointerEvent) {
    const previous = [...this.touches.values()];
    if (!this.touches.has(event.pointerId)) return;
    const at = { clientX: event.clientX, clientY: event.clientY };
    this.touches.set(event.pointerId, at);
    const element = event.currentTarget as HTMLElement;
    if (this.touchMulti) {
      const current = [...this.touches.values()];
      const handoff = this.browser.view?.handoff;
      const frame = this.browser.frame?.tabId === handoff?.tabId ? this.browser.frame : undefined;
      if (previous.length !== 2 || current.length !== 2 || !handoff || !frame) return;
      const wheel = touchWheel([previous[0]!, previous[1]!], [current[0]!, current[1]!], element.getBoundingClientRect(), frame);
      if (!wheel) return;
      this.sendInput({ action: "wheel", tabId: handoff.tabId, ...wheel });
      return;
    }
    if (!this.touchStart || this.longPressed) return;
    if (!this.pressedButton && !touchMoved(this.touchStart, at)) return;
    if (this.longPress) { clearTimeout(this.longPress); this.longPress = undefined; }
    if (!this.pressedButton) {
      this.pressedButton = "left";
      this.pointer(this.touchStart, "down", element, "left");
    }
    this.pendingMove = () => this.pointer(at, "move", element, "left");
    if (this.moveFrame === undefined) this.moveFrame = requestAnimationFrame(() => {
      this.moveFrame = undefined;
      const send = this.pendingMove; this.pendingMove = undefined; send?.();
    });
  }

  /** Invalidate gestures immediately on each state, even if Lit batches several updates. */
  private validateInput() {
    if (!this.inputHandoff || this.inputValid()) return;
    if (this.pendingSelection && this.browser.connection === "live" && this.sameHandoff()) return;
    if (this.browser.connection !== "live" || !this.sameHandoff()) { this.resetInput(false); return; }
    // Another viewer changed what this viewer watches, but this lease still
    // exists. Drain its accepted controls without accepting new gestures.
    if (this.moveFrame !== undefined) cancelAnimationFrame(this.moveFrame);
    this.moveFrame = undefined;
    this.pendingMove = undefined;
    if (this.heldPointer) this.inputQueue.push({ action: "pointer", kind: "up", ...this.heldPointer, since: this.inputHandoff.since, by: this.inputHandoff.by });
    this.heldPointer = undefined;
    this.continuing = true;
    const deadline = this.inputHandoff.inputDeadline ? Date.parse(this.inputHandoff.inputDeadline) : NaN;
    const delay = Number.isFinite(deadline) ? Math.max(0, Math.min(5_000, deadline - Date.now())) : 5_000;
    this.pendingSelection = { tabId: null, select: false, timer: setTimeout(() => this.finishSelection(true), delay) };
    if (this.wheelFrame !== undefined) cancelAnimationFrame(this.wheelFrame);
    this.flushInput();
  }

  private sameHandoff() {
    const current = this.browser.view?.handoff, input = this.inputHandoff;
    return Boolean(current && input && current.tabId === input.tabId && current.since === input.since && current.by === input.by);
  }

  private inputValid() {
    return this.browser.connection === "live" && operatorDriving(this.browser.view) && this.sameHandoff();
  }

  /** Keep controls behind a wheel in order, and send at most one wheel in each frame. */
  private sendInput(input: InputControl) {
    const handoff = this.browser.view?.handoff;
    if (this.inputHandoff && !this.inputValid()) { this.resetInput(this.browser.connection === "live" && this.sameHandoff()); return; }
    if (this.continuing || !handoff || this.browser.connection !== "live" || !operatorDriving(this.browser.view)) return;
    if (!this.inputHandoff) { this.cancelledLocalInput = 0; this.inputHandoff = { ...handoff }; }
    const control: DrivingControl = { ...input, since: this.inputHandoff.since, by: this.inputHandoff.by };
    const release = control.action === "pointer" && control.kind === "up" && this.heldPointer?.button === control.button;
    if (control.action === "pointer" && control.kind === "up" && !release) return;
    if (!release && (this.inputPaused || this.inputQueue.length >= INPUT_QUEUE_LIMIT - 2)) {
      this.inputPaused = true;
      if (this.wheelFrame === undefined) this.wheelFrame = requestAnimationFrame(() => this.flushInput());
      return;
    }
    if (control.action === "pointer" && control.kind === "down" && this.heldPointer) return;
    if (control.action === "pointer") {
      if (control.kind === "down") this.heldPointer = { tabId: control.tabId, x: control.x, y: control.y, button: control.button };
      else if (control.kind === "up") this.heldPointer = undefined;
      else if (this.heldPointer) this.heldPointer = { ...this.heldPointer, x: control.x, y: control.y };
    }
    if (!this.inputQueue.length && control.action !== "wheel" && !this.inputPaused && this.browser.bufferedAmount <= INPUT_HIGH_WATER && this.browser.unacknowledgedInput < (release ? 8 : (this.heldPointer ? 7 : 8))) {
      this.deliverInput(control);
      if (this.browser.bufferedAmount > INPUT_LOW_WATER && this.wheelFrame === undefined) this.wheelFrame = requestAnimationFrame(() => this.flushInput());
      return;
    }
    const last = this.inputQueue.at(-1);
    if (control.action === "wheel" && last?.action === "wheel" && last.tabId === control.tabId) {
      last.x = control.x; last.y = control.y;
      last.deltaX += control.deltaX; last.deltaY += control.deltaY;
    } else this.inputQueue.push(control);
    if (this.wheelFrame === undefined) this.wheelFrame = requestAnimationFrame(() => this.flushInput());
  }

  private deliverInput(control: BrowserViewControl) {
    this.browser.send(control);
    if (control.action !== "pointer") return;
    if (control.kind === "down") this.deliveredPointer = { tabId: control.tabId, x: control.x, y: control.y, button: control.button };
    else if (control.kind === "up") this.deliveredPointer = undefined;
    else if (this.deliveredPointer) this.deliveredPointer = { ...this.deliveredPointer, x: control.x, y: control.y };
  }

  private flushInput() {
    this.wheelFrame = undefined;
    if (!this.inputValid() && !(this.pendingSelection && this.browser.connection === "live" && this.sameHandoff())) { this.resetInput(false); return; }
    const buffered = this.browser.bufferedAmount;
    if (buffered > INPUT_HIGH_WATER) {
      if (++this.highFrames >= 2) this.inputPaused = true;
      this.wheelFrame = requestAnimationFrame(() => this.flushInput());
      return;
    }
    this.highFrames = 0;
    if (this.browser.unacknowledgedInput >= 8) this.creditPaused = true;
    if (this.creditPaused && this.browser.unacknowledgedInput > 4) {
      this.inputPaused = true;
      return; // Acknowledgements, rather than animation frames, wake the queue.
    }
    this.creditPaused = false;
    if (this.inputPaused && buffered > INPUT_LOW_WATER) {
      this.wheelFrame = requestAnimationFrame(() => this.flushInput());
      return;
    }
    this.inputPaused = false;
    let sentWheel = false;
    while (this.inputQueue.length) {
      const next = this.inputQueue[0]!;
      const release = next.action === "pointer" && next.kind === "up";
      const press = next.action === "pointer" && next.kind === "down";
      if (this.browser.unacknowledgedInput >= (release ? 8 : (this.deliveredPointer || press ? 7 : 8))) {
        this.creditPaused = true;
        this.inputPaused = true;
        return;
      }
      if (next.action === "wheel" && sentWheel) break;
      if (next.action === "wheel") {
        const deltaX = Math.max(-WHEEL_DELTA_LIMIT, Math.min(WHEEL_DELTA_LIMIT, next.deltaX));
        const deltaY = Math.max(-WHEEL_DELTA_LIMIT, Math.min(WHEEL_DELTA_LIMIT, next.deltaY));
        next.deltaX -= deltaX;
        next.deltaY -= deltaY;
        if (next.deltaX === 0 && next.deltaY === 0) this.inputQueue.shift();
        this.deliverInput({ ...next, deltaX, deltaY });
        sentWheel = true;
        // A remainder must precede every later control, not just the next wheel.
        if (next.deltaX !== 0 || next.deltaY !== 0) break;
      } else {
        this.inputQueue.shift();
        this.deliverInput(next);
        if (next.action === "continue") { this.resetInput(false); return; }
      }
      if (this.browser.bufferedAmount > INPUT_HIGH_WATER) break;
    }
    if (!this.inputQueue.length && this.pendingSelection) { this.finishSelection(false); return; }
    if (this.inputQueue.length || this.browser.bufferedAmount > INPUT_LOW_WATER) this.wheelFrame = requestAnimationFrame(() => this.flushInput());
  }

  private wheel(event: WheelEvent) {
    const handoff = this.browser.view?.handoff;
    const frame = this.browser.frame?.tabId === handoff?.tabId ? this.browser.frame : undefined;
    if (!handoff || !frame) return;
    event.preventDefault();
    const point = operatorPoint(event, (event.currentTarget as HTMLElement).getBoundingClientRect(), frame);
    if (!point) return;
    this.sendInput({ action: "wheel", tabId: handoff.tabId, x: point.x, y: point.y, deltaX: event.deltaX, deltaY: event.deltaY });
  }

  private key(event: KeyboardEvent) {
    const handoff = this.browser.view?.handoff;
    if (!handoff) return;
    const key = operatorKey(event);
    if (!key) return;
    this.secondaryGesture = false;
    if (!this.touches.size) this.longPressed = false;
    if (event.ctrlKey || event.metaKey) {
      const chord = event.key.toLowerCase();
      // The browser's own paste event is what the page answers.
      if (chord === "v") return;
      // Copy the page's selection to this device's clipboard, not the browser's.
      if (chord === "c") { event.preventDefault(); this.copy(); return; }
    }
    // The page gets Tab, Enter and the arrows; the app keeps none of them while the operator drives.
    event.preventDefault();
    this.sendInput({ action: "key", tabId: handoff.tabId, key });
  }

  private down(event: PointerEvent) {
    event.preventDefault();
    const element = event.currentTarget as HTMLElement;
    if (this.inputHandoff && !this.inputValid()) this.resetInput(this.browser.connection === "live" && this.sameHandoff());
    if (this.browser.connection !== "live" || !operatorDriving(this.browser.view) || this.inputPaused) return;
    this.inputHandoff ??= { ...this.browser.view!.handoff! };
    element.focus();
    try { element.setPointerCapture?.(event.pointerId); } catch { /* Synthetic pointers may not be active. */ }
    if (event.pointerType === "touch") {
      const at = { clientX: event.clientX, clientY: event.clientY };
      this.touches.set(event.pointerId, at);
      if (this.touches.size === 1 && !this.touchMulti) {
        this.touchStart = at;
        this.longPressed = false;
        this.longPress = setTimeout(() => {
          this.longPress = undefined;
          this.longPressed = true;
          this.contextAt(at, element);
        }, 450);
      } else {
        this.touchMulti = true;
        if (this.longPress) { clearTimeout(this.longPress); this.longPress = undefined; }
        if (this.moveFrame !== undefined) cancelAnimationFrame(this.moveFrame);
        this.moveFrame = undefined; this.pendingMove = undefined;
        // A second finger can arrive after selection already began; release that press before scrolling.
        if (this.heldPointer) {
          this.sendInput({ action: "pointer", kind: "up", ...this.heldPointer });
        }
        this.pressedButton = undefined;
      }
      return;
    }
    const button = event.button === 2 ? "right" : "left";
    this.secondaryGesture = button === "right";
    this.longPressed = false;
    if (button === "right") {
      this.pressedButton = button;
      this.pointer(event, "down", element, button, event.detail);
      return;
    }
    const at = { clientX: event.clientX, clientY: event.clientY };
    this.pendingPrimary = { pointerId: event.pointerId, at, detail: event.detail };
    this.longPress = setTimeout(() => {
      this.longPress = undefined;
      if (!this.pendingPrimary || !this.inputValid() || this.continuing) return;
      this.pendingPrimary = undefined;
      this.longPressed = true;
      this.contextAt(at, element);
    }, 450);
  }

  private up(event: PointerEvent) {
    if (!this.inputHandoff || !this.inputValid()) {
      if (this.inputHandoff) this.resetInput(this.browser.connection === "live" && this.sameHandoff());
      return;
    }
    const element = event.currentTarget as HTMLElement;
    try { element.releasePointerCapture?.(event.pointerId); } catch { /* Capture may already be gone. */ }
    if (event.pointerType === "touch") {
      if (!this.touches.has(event.pointerId)) return;
      this.touches.delete(event.pointerId);
      if (this.longPress) { clearTimeout(this.longPress); this.longPress = undefined; }
      if (!this.touchMulti) {
        if (this.moveFrame !== undefined) cancelAnimationFrame(this.moveFrame);
        this.moveFrame = undefined;
        const move = this.pendingMove; this.pendingMove = undefined; move?.();
        if (this.pressedButton) this.pointer(event, "up", element, this.pressedButton);
        else if (event.type !== "pointercancel" && !this.longPressed) {
          this.pointer(event, "down", element, "left");
          this.pointer(event, "up", element, "left");
        }
        this.pressedButton = undefined;
      }
      if (!this.touches.size) { this.touchMulti = false; this.touchStart = undefined; }
      return;
    }
    if (this.moveFrame !== undefined) cancelAnimationFrame(this.moveFrame);
    this.moveFrame = undefined;
    const move = this.pendingMove; this.pendingMove = undefined; move?.();
    if (this.longPress) { clearTimeout(this.longPress); this.longPress = undefined; }
    const pending = this.pendingPrimary;
    this.pendingPrimary = undefined;
    if (pending && pending.pointerId === event.pointerId && event.type !== "pointercancel") {
      this.pointer(pending.at, "down", element, "left", pending.detail);
      this.pointer(event, "up", element, "left", event.detail);
    } else if (this.pressedButton) {
      // A delivered press must be released even on cancel; the page may interpret that release as a click.
      this.pointer(event, "up", element, this.pressedButton, event.detail);
    }
    this.pressedButton = undefined;
  }

  override render() {
    const { view, action, pointer, connection } = this.browser;
    // Only the watched tab's frame; another tab's would sit under the wrong title.
    const frame = this.browser.frame?.tabId === view?.watching ? this.browser.frame : undefined;
    const watching = view?.tabs.find((tab) => tab.id === view.watching);
    const size = frame && this.box ? fitFrame(this.box, frame) : undefined;
    const status = browserViewStatus(view, connection);
    const live = connection === "live" && Boolean(view?.running && view.watching);
    const handoff = view?.handoff;
    const driving = connection === "live" && operatorDriving(view);
    const notice = handoff ? handoffNotice(handoff) : undefined;
    const outcome = watching?.inputOutcome;
    // Only while the operator holds the tab: the words say whether the agent waits or was stopped.
    const activity = driving && handoff ? drivingActivity(handoff) : undefined;
    const frameLabel = driving && handoff ? drivingLabel(handoff) : undefined;
    const activityText = activity?.line ?? action?.text;
    // The tab caption already says "Browser"; the bar appears once there is a tab to choose or to stop watching.
    const picking = Boolean(view && view.tabs.length > 0 && view.watching);
    return html`${picking || (view && !view.following) ? html`<div class="hui-browser-toolbar">
      <div class="hui-browser-title">
        ${view && picking
          ? renderPicker({
              label: "Browser tab",
              value: view.watching,
              options: browserTabOptions(view),
              className: "hui-browser-picker",
              showOptionTooltips: false,
              onChange: (id) => this.select(id === view.current ? null : id),
            })
          : nothing}
      </div>
      <div class="hui-browser-actions">
        ${takeoverAvailable(view, connection) ? html`<button type="button" class="btn btn--ghost btn--sm" @click=${this.takeControl}>Take control</button>` : nothing}
        ${view && !view.following ? html`<button type="button" class="btn btn--ghost btn--sm" @click=${() => this.select(null)}>Follow agent</button>` : nothing}
      </div>
    </div>` : nothing}
    ${this.cancelledLocalInput ? html`<div class="hui-browser-handoff" role="status">${this.cancelledLocalInput} queued input(s) were cancelled before sending.</div>` : nothing}
    <div class="hui-browser-meta">
      <span class="hui-browser-url" data-hui-tooltip=${watching?.url || nothing}>${watching?.url || "No page"}</span>
      <span role="status" class="hui-browser-status">${live ? html`<span class="hui-browser-status__dot" aria-hidden="true"></span>` : nothing}${status}</span>
    </div>
    ${this.browser.streamPaused ? html`<div class="hui-browser-handoff" role="status">No new browser frame</div>` : nothing}
    ${connection === "incompatible" ? html`<div class="hui-browser-handoff" role="alert"><p class="hui-browser-handoff__text">The browser view and gateway use incompatible protocols. Reload HUI to try again; input is disabled.</p><button type="button" class="btn btn--sm" @click=${() => location.reload()}>Reload HUI</button></div>` : nothing}
    ${handoff && notice && connection === "live"
      ? html`<div class="hui-browser-handoff">
          <p class="hui-browser-handoff__text"><strong>${notice.lead}</strong> ${notice.detail} <span role="status">${this.inputRefused ? `Some input was refused${this.inputRefusalCode ? ` (${this.inputRefusalCode})` : ""} and may not have reached the page. ` : ""}${this.inputPaused ? "Input paused until the connection catches up. New input is not sent." : ""}</span></p>
          ${driving
            ? html`<button type="button" class="btn btn--sm hui-browser-handoff__done" @click=${() => this.continueHandoff(handoff.tabId)}>I'm done — continue</button>`
            : html`<button type="button" class="btn btn--sm" @click=${() => this.select(handoff.tabId)}>Show tab ${handoff.tabId}</button>`}
        </div>`
      : watching && (watching.quarantined || outcome) ? html`<div class="hui-browser-handoff" role="status"><p class="hui-browser-handoff__text">
          ${outcome?.cancelled ? `${outcome.cancelled} queued input(s) were cancelled. ` : ""}${outcome?.dropped ? `${outcome.dropped} queued input(s) were not dispatched. ` : ""}${outcome?.uncertain ? "Input may still execute. " : ""}${outcome?.releaseUnconfirmed ? "Input release was not confirmed. " : ""}${watching.quarantined ? "This tab is quarantined until input settles or the tab closes." : ""}
        </p></div>` : nothing}
    <div class="hui-browser-surface">
      ${frame && size && watching
        ? html`<div class="hui-browser-frame ${driving ? "hui-browser-frame--driving" : ""}" style=${`width:${size.width}px;height:${size.height}px`}
            tabindex=${driving ? 0 : nothing}
            aria-label=${frameLabel ?? nothing}
            @pointerdown=${driving ? this.down : nothing}
            @pointermove=${driving ? this.move : nothing}
            @pointerup=${driving ? this.up : nothing}
            @pointercancel=${driving ? this.up : nothing}
            @wheel=${driving ? this.wheel : nothing}
            @keydown=${driving ? this.key : nothing}
            @paste=${driving ? this.paste : nothing}
            @contextmenu=${driving ? this.contextMenu : nothing}>
            <img src=${frame.src} alt=${`Live view of ${watching.title || watching.url}`} draggable="false" />
            ${pointer ? keyed(pointer.key, html`<span class="hui-browser-pointer" aria-hidden="true" style=${`left:${pointer.left}%;top:${pointer.top}%`}></span>`) : nothing}
          </div>`
        : html`<p class="hui-browser-empty">${browserViewEmptyMessage(view, connection, this.enabled)}</p>`}
    </div>
    <div class="hui-browser-activity" aria-live="polite">
      ${activityText
        ? html`<span class="hui-browser-activity__text" data-hui-tooltip=${activity?.tooltip ?? action?.text}>${activityText}</span>${action ? html`<time datetime=${action.at}>${relativeTime(action.at, Math.max(this.now, Date.parse(action.at) || 0))}</time>` : nothing}`
        : html`<span>View only · the agent controls this browser</span>`}
    </div>
    ${connection === "disconnected" ? html`<button type="button" class="btn btn--sm hui-browser-reconnect" @click=${() => this.browser.connect(this.ownerSessionId, "stream")}>Reconnect</button>` : nothing}`;
  }
}
